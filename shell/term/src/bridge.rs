//! `murcott-term bridge`: many attachments over one pair of pipes, for a host
//! that is not written in Rust. BRIDGE.md is the protocol.

use crate::client::{Attachment, Client, Input};
use crate::types::*;
use crate::wire::{self, Frame};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs::File;
use std::io::{ErrorKind, Write};
use std::os::fd::AsFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

const OPEN: u8 = 16;
const OPENED: u8 = 17;
const REFUSED: u8 = 18;
const CONNECT: Duration = Duration::from_secs(5);
const FLUSH: Duration = Duration::from_secs(2);
/// The client refuses a write that could never fit its queue; pieces always can.
const PIECE: usize = 64 << 10;

struct Bridge {
    socket: PathBuf,
    /// Made by the first OPEN and again after a loss, so the bridge may start before the Core.
    core: Mutex<Option<Client>>,
    /// `None` while the Core has not answered yet.
    streams: Mutex<HashMap<u32, Option<View>>>,
    out: Mutex<File>,
}

#[derive(Clone)]
struct View {
    input: Input,
    /// Sent to the host and not reported as drawn. The Core adds up whatever it
    /// is told, so a host that reports too much would switch flow control off.
    undrawn: Arc<AtomicUsize>,
}

/// Serves standard input and output until the input ends, then lets go of
/// every terminal. This thread never writes output: a host that is slow to
/// read must still be heard.
pub fn bridge(socket: &Path) -> Result<()> {
    let failed = |e: std::io::Error| Error::Invalid(format!("standard output: {e}"));
    let out = File::from(std::io::stdout().as_fd().try_clone_to_owned().map_err(failed)?);
    let bridge = Arc::new(Bridge {
        socket: socket.into(),
        core: Mutex::default(),
        streams: Mutex::default(),
        out: Mutex::new(out),
    });
    let mut from = std::io::stdin().lock();
    let mut last = 0;
    let end = loop {
        match wire::read_frame(&mut from) {
            Ok(frame) if frame.kind != OPEN => bridge.forward(frame),
            Ok(frame) if frame.channel > last => {
                last = frame.channel;
                lock(&bridge.streams).insert(last, None);
                let bridge = bridge.clone();
                thread::spawn(move || bridge.serve(frame.channel, &frame.payload));
            }
            Ok(_) => {} // a number used before may still have frames under way
            Err(e) if e.kind() == ErrorKind::InvalidData => break Err(Error::Invalid(format!("standard input: {e}"))),
            Err(_) => break Ok(()),
        }
    };
    let open: Vec<View> = lock(&bridge.streams).values().flatten().cloned().collect();
    open.iter().for_each(|view| view.input.detach());
    // An OPEN under way may hold this lock while it connects; it has nothing to flush.
    if let Ok(core) = bridge.core.try_lock()
        && let Some(core) = core.as_ref()
    {
        let _ = core.flush(FLUSH);
    }
    end
}

impl Bridge {
    /// One stream from OPEN to its last frame, on a thread of its own.
    fn serve(&self, channel: u32, request: &[u8]) {
        let Attachment { input, output, .. } = match self.open(request) {
            Ok(attachment) => attachment,
            Err(e) => {
                lock(&self.streams).remove(&channel);
                return self.send_json(channel, REFUSED, &json!({"kind": word(&e), "message": e.to_string()}));
            }
        };
        let view = View { input, undrawn: Arc::default() };
        let wanted = match lock(&self.streams).get_mut(&channel) {
            Some(slot) => {
                *slot = Some(view.clone());
                true
            }
            None => false,
        };
        if !wanted {
            view.input.detach(); // the host let go in the meantime
        } else {
            self.send_json(channel, OPENED, &json!({}));
        }
        while let Some(event) = output.recv() {
            match event {
                StreamEvent::Data(bytes) if wanted => {
                    view.undrawn.fetch_add(bytes.len(), Ordering::Relaxed);
                    self.send(channel, wire::DATA, &bytes);
                }
                StreamEvent::Data(_) | StreamEvent::Resized { .. } => {}
                StreamEvent::Closed(close) => {
                    lock(&self.streams).remove(&channel);
                    self.send_json(channel, wire::CLOSE, &describe(close));
                }
            }
        }
    }

    fn open(&self, request: &[u8]) -> Result<Attachment> {
        let bad = |why: &str| Error::Invalid(format!("OPEN: {why}"));
        let request: Value = serde_json::from_slice(request).map_err(|e| bad(&e.to_string()))?;
        let address = request["terminal"].as_str().ok_or_else(|| bad("no terminal"))?;
        let created_ms = request["created_ms"].as_u64().ok_or_else(|| bad("no created_ms"))?;
        let cells = |key: &str| {
            let n = request[key].as_u64().and_then(|n| u16::try_from(n).ok()).filter(|n| *n > 0);
            n.ok_or_else(|| bad(&format!("{key} must be 1 to 65535")))
        };
        let options = AttachOptions {
            history: request["history"].as_u64().map_or(0, |n| n.try_into().unwrap_or(u32::MAX)),
            created_ms: Some(created_ms),
            display: Display::from_json(&request["display"]),
            ..AttachOptions::new(cells("cols")?, cells("rows")?)
        };
        let core = self.core()?;
        // Attaching already resizes, so a stranger at this address is told apart first.
        if core.get(address)?.created_ms() != created_ms {
            return Err(Error::Replaced(address.into()));
        }
        core.attach(address, &options)
    }

    fn core(&self) -> Result<Client> {
        let mut core = lock(&self.core);
        if let Some(core) = core.as_ref().filter(|core| core.is_connected()) {
            return Ok(core.clone());
        }
        let fresh = Client::connect(&self.socket, CONNECT)?;
        *core = Some(fresh.clone());
        Ok(fresh)
    }

    /// A frame from the host for a stream that was opened before.
    fn forward(&self, Frame { channel, kind, payload }: Frame) {
        let view = {
            let mut streams = lock(&self.streams);
            match streams.get(&channel) {
                Some(Some(view)) => view.clone(),
                Some(None) if kind == wire::CLOSE => {
                    streams.remove(&channel); // `serve` finds it gone
                    return;
                }
                _ => return,
            }
        };
        match (kind, &payload[..]) {
            (wire::DATA, bytes) => patiently(&view.input, bytes, Input::write),
            (wire::AUTOMATIC_INPUT, bytes) => patiently(&view.input, bytes, Input::write_automatic),
            (wire::RESIZE, &[a, b, c, d]) => {
                let _ = view.input.resize(u16::from_le_bytes([a, b]), u16::from_le_bytes([c, d]));
            }
            (wire::CREDIT, &[a, b, c, d]) => {
                let drawn = u32::from_le_bytes([a, b, c, d]) as usize;
                let before = view.undrawn.load(Ordering::Relaxed); // only this thread takes away
                let drawn = drawn.min(before);
                view.undrawn.fetch_sub(drawn, Ordering::Relaxed);
                view.input.consumed(drawn);
            }
            (wire::FACTS, facts) => {
                if let Ok(facts) = serde_json::from_slice(facts) {
                    let _ = view.input.display(&Display::from_json(&facts));
                }
            }
            (wire::CLOSE, _) => view.input.detach(),
            _ => {}
        }
    }

    fn send_json(&self, channel: u32, kind: u8, payload: &Value) {
        self.send(channel, kind, payload.to_string().as_bytes());
    }

    /// Waits as long as the host does not read; what waits behind it is
    /// bounded by the Core's window for each stream.
    fn send(&self, channel: u32, kind: u8, payload: &[u8]) {
        if lock(&self.out).write_all(&wire::encode(channel, kind, payload)).is_err() {
            std::process::exit(1); // nobody reads any more; the Core sees every stream let go
        }
    }
}

/// `Busy` means the Core itself is not reading, which holds for every stream.
/// Waiting here passes that on to the host.
fn patiently(input: &Input, bytes: &[u8], write: fn(&Input, &[u8]) -> Result<()>) {
    for piece in bytes.chunks(PIECE) {
        while matches!(write(input, piece), Err(Error::Busy)) && input.is_open() && !host_gone() {
            thread::sleep(Duration::from_millis(20));
        }
    }
}

fn host_gone() -> bool {
    let mut stdin = libc::pollfd { fd: 0, events: 0, revents: 0 };
    unsafe { libc::poll(&mut stdin, 1, 0) > 0 && stdin.revents & libc::POLLHUP != 0 }
}

fn describe(close: Close) -> Value {
    match close {
        Close::Detached => json!({"reason": "detached"}),
        Close::ConnectionLost => json!({"reason": "lost", "detail": "connection"}),
        // The Core also ends a stream it can no longer serve; the program is not over then.
        Close::Ended { reason, .. } if matches!(reason.as_str(), "unknown" | "size_control_lost") => {
            json!({"reason": "lost", "detail": reason})
        }
        Close::Ended { reason, exit_code, signal } => {
            json!({"reason": "ended", "detail": reason, "exit_code": exit_code, "signal": signal})
        }
    }
}

fn word(e: &Error) -> &str {
    match e {
        Error::Refused { kind, .. } => kind,
        Error::Unreachable { .. } => "unreachable",
        Error::Disconnected => "disconnected",
        Error::Timeout(_) => "timeout",
        Error::Protocol(_) => "protocol",
        Error::Replaced(_) => "replaced",
        Error::Invalid(_) => "invalid",
        _ => "failed",
    }
}

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(|p| p.into_inner())
}

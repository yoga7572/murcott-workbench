use crate::types::*;
use crate::wire::{self, Frame};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, SyncSender, channel, sync_channel};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread;
use std::time::{Duration, Instant};

const GENERATION: u64 = 1;
const NEEDED: [&str; 7] = [
    "terminal.run", "terminal.list", "terminal.get", "terminal.attach", "terminal.kill", "terminal.rm",
    "events.subscribe",
];
const CALL: Duration = Duration::from_secs(15);
/// Starting and ending programs wait for the program, not only for the Core.
const PROGRAM: Duration = Duration::from_secs(40);
const HELLO_LINE: u64 = 1 << 20;
const MAX_QUEUED: usize = 8 << 20;
const INPUT_FRAME: usize = 64 << 10;

/// One framed connection. Clones share it; it closes when the last clone,
/// attachment and event stream are gone. Calls may come from any thread.
#[derive(Clone)]
pub struct Client(Arc<Link>);

struct Link {
    shared: Arc<Shared>,
    outgoing: Sender<Out>,
    hello: Value,
}

enum Out {
    Frame(Vec<u8>),
    Flushed(SyncSender<()>),
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    queued: AtomicUsize,
}

#[derive(Default)]
struct State {
    closed: bool,
    last_id: u64,
    calls: HashMap<u64, Call>,
    sinks: HashMap<u32, Sink>,
}

struct Call {
    reply: SyncSender<Result<Value>>,
    /// Where the channel this call opens should deliver. The reader connects it
    /// itself, since stream frames may follow the reply at once.
    opens: Option<Sink>,
}

enum Sink {
    Stream(Sender<StreamEvent>),
    Events { to: Sender<Event>, partial: Vec<u8> },
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn fail(&self) {
        let mut st = self.state();
        st.closed = true;
        st.calls.clear(); // dropping the senders wakes the callers
        for (_, sink) in st.sinks.drain() {
            if let Sink::Stream(to) = sink {
                let _ = to.send(StreamEvent::Closed(Close::ConnectionLost));
            }
        }
    }
}

impl Client {
    /// Connects and enters framed mode, within `limit` altogether.
    pub fn connect(socket: &Path, limit: Duration) -> Result<Client> {
        let deadline = Instant::now() + limit;
        let unreachable = |why: String| Error::Unreachable { socket: socket.into(), why };
        let meta = std::fs::metadata(socket).map_err(|e| unreachable(e.to_string()))?;
        // Whoever answers here is handed commands and environment to run.
        if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::getuid() } {
            return Err(unreachable("not a socket owned by this user".into()));
        }
        let stream = UnixStream::connect(socket).map_err(|e| unreachable(e.to_string()))?;
        let mut writer = stream.try_clone().map_err(|e| unreachable(e.to_string()))?;
        writer.set_write_timeout(Some(limit)).map_err(|e| unreachable(e.to_string()))?;
        let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello",
            "params": {"framed": true, "generation": GENERATION}});
        writer.write_all(format!("{hello}\n").as_bytes()).map_err(|e| unreachable(e.to_string()))?;

        let mut reader = BufReader::new(stream);
        let line = read_line(&mut reader, deadline).map_err(|e| {
            unreachable(match e.kind() {
                ErrorKind::WouldBlock | ErrorKind::TimedOut => "it accepted the connection but did not answer".into(),
                _ => e.to_string(),
            })
        })?;
        let hello = answer(serde_json::from_slice(&line).map_err(|e| Error::Protocol(e.to_string()))?)?;
        let has = |m: &str| hello["methods"].as_array().is_some_and(|all| all.iter().any(|x| x == m));
        if hello["generation"] != GENERATION || hello["framed"] != true {
            return Err(Error::Protocol("another protocol generation, or no framed mode".into()));
        }
        if let Some(missing) = NEEDED.iter().find(|m| !has(m)) {
            return Err(Error::Protocol(format!("this Core has no {missing}")));
        }
        reader.get_ref().set_read_timeout(None).map_err(|e| unreachable(e.to_string()))?;

        let shared = Arc::new(Shared::default());
        let (outgoing, queue) = channel();
        let link = Arc::new(Link { shared: shared.clone(), outgoing, hello });
        thread::spawn({
            let shared = shared.clone();
            move || write_loop(writer, queue, &shared)
        });
        thread::spawn({
            let link = Arc::downgrade(&link);
            move || {
                while let Ok(frame) = wire::read_frame(&mut reader) {
                    receive(&shared, &link, frame);
                }
                let _ = reader.get_ref().shutdown(Shutdown::Both);
                shared.fail();
            }
        });
        Ok(Client(link))
    }

    /// The Core's answer to the handshake: version, identity, methods, features.
    pub fn hello(&self) -> &Value {
        &self.0.hello
    }

    pub fn is_connected(&self) -> bool {
        !self.0.shared.state().closed
    }

    /// Waits until everything queued so far is handed to the system. Call it
    /// before exiting the process, which would drop the queue.
    pub fn flush(&self, limit: Duration) -> Result<()> {
        let (done, wait) = sync_channel(1);
        self.0.outgoing.send(Out::Flushed(done)).map_err(|_| Error::Disconnected)?;
        match wait.recv_timeout(limit) {
            Ok(()) => Ok(()),
            Err(RecvTimeoutError::Timeout) => Err(Error::Timeout("a flush")),
            Err(RecvTimeoutError::Disconnected) => Err(Error::Disconnected),
        }
    }

    pub fn run(&self, spec: &RunSpec) -> Result<Terminal> {
        if !spec.cwd.is_absolute() {
            return Err(Error::Invalid("the working directory must be an absolute path".into()));
        }
        if spec.argv.first().is_some_and(|a| !a.contains('/')) {
            return Err(Error::Invalid("the program must be given as a path".into()));
        }
        let mut params = json!({
            "argv": spec.argv, "cwd": spec.cwd, "env": spec.env, "labels": spec.labels,
            "display": spec.display.to_json(), "no_parent": true, "no_notify": true,
        });
        if let Some((cols, rows)) = spec.size {
            params["size"] = json!({"cols": cols, "rows": rows});
        }
        Terminal::from_json(self.call("terminal.run", params, PROGRAM, None)?)
    }

    /// Live terminals carrying all of `labels`; with `finished`, ended ones too.
    pub fn list(&self, labels: &BTreeMap<String, String>, finished: bool) -> Result<Vec<Terminal>> {
        let mut found = self.call("terminal.list", json!({"labels": labels, "all": finished}), CALL, None)?;
        terminals(found["terminals"].take())
    }

    pub fn get(&self, address: &str) -> Result<Terminal> {
        Terminal::from_json(self.call("terminal.get", json!({"terminal": address}), CALL, None)?)
    }

    /// Finds one terminal by address (`t7`), by `key=value` label, or by a bare
    /// word: its name or any label value. Several matches are an error.
    pub fn find(&self, target: &str) -> Result<Terminal> {
        let mut found = if let Some((key, value)) = target.split_once('=') {
            self.list(&BTreeMap::from([(key.into(), value.into())]), false)?
        } else if is_address(target) {
            return self.get(target);
        } else {
            let mut all = self.list(&BTreeMap::new(), false)?;
            all.retain(|t| t.answers_to(target));
            all
        };
        match found.len() {
            0 => Err(Error::NotFound(target.into())),
            1 => Ok(found.remove(0)),
            _ => Err(Error::Ambiguous {
                target: target.into(),
                addresses: found.iter().map(|t| t.address().into()).collect(),
            }),
        }
    }

    /// Ends the program: hangup, then terminate, then kill. The record stays readable.
    pub fn kill(&self, address: &str) -> Result<Terminal> {
        Terminal::from_json(self.call("terminal.kill", json!({"terminal": address}), PROGRAM, None)?)
    }

    /// Forgets a finished terminal.
    pub fn remove(&self, address: &str) -> Result<()> {
        self.call("terminal.rm", json!({"terminal": address}), CALL, None).map(drop)
    }

    pub fn attach(&self, address: &str, options: &AttachOptions) -> Result<Attachment> {
        let (to, events) = channel();
        let mut reply = self.call(
            "terminal.attach",
            json!({
                "terminal": address, "cols": options.cols, "rows": options.rows, "history": options.history,
                "observe": options.observe, "resize_notifications": options.observe,
                "resumed": options.resumed, "display": options.display.to_json(),
            }),
            CALL,
            Some(Sink::Stream(to)),
        )?;
        let channel = channel_of(&reply)?;
        let automatic = reply["automatic_input"] == true
            && self.0.hello["features"].as_array().is_some_and(|f| f.iter().any(|x| x == "automatic_input"));
        let input = Input { client: self.clone(), channel, automatic };
        let output = Output { input: input.clone(), events };
        let terminal = Terminal::from_json(reply["terminal"].take())?;
        if options.created_ms.is_some_and(|ms| ms != terminal.created_ms()) {
            return Err(Error::Replaced(address.into())); // dropping `output` detaches
        }
        Ok(Attachment { terminal, input, output })
    }

    /// Changes from now on, with the terminals as they are now. `terminal`
    /// limits both to one address.
    pub fn events(&self, terminal: Option<&str>) -> Result<(Vec<Terminal>, Events)> {
        let (to, events) = channel();
        let sink = Sink::Events { to, partial: Vec::new() };
        let mut reply = self.call("events.subscribe", json!({"terminal": terminal}), CALL, Some(sink))?;
        let events = Events { client: self.clone(), channel: channel_of(&reply)?, events };
        Ok((terminals(reply["terminals"].take())?, events))
    }

    fn call(&self, method: &'static str, params: Value, limit: Duration, opens: Option<Sink>) -> Result<Value> {
        let (reply, wait) = sync_channel(1);
        let id = {
            let mut st = self.0.shared.state();
            if st.closed {
                return Err(Error::Disconnected);
            }
            st.last_id += 1;
            let id = st.last_id;
            st.calls.insert(id, Call { reply, opens });
            id
        };
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        if let Err(e) = self.0.send(0, wire::DATA, request.to_string().as_bytes()) {
            self.0.shared.state().calls.remove(&id);
            return Err(e);
        }
        // After a timeout the entry stays, so that a late channel is closed again.
        match wait.recv_timeout(limit) {
            Ok(result) => result,
            Err(RecvTimeoutError::Timeout) => Err(Error::Timeout(method)),
            Err(RecvTimeoutError::Disconnected) => Err(Error::Disconnected),
        }
    }
}

impl Link {
    fn send(&self, channel: u32, kind: u8, payload: &[u8]) -> Result<()> {
        let frame = wire::encode(channel, kind, payload);
        let len = frame.len();
        let before = self.shared.queued.fetch_add(len, Ordering::Relaxed);
        if before + len > MAX_QUEUED && !matches!(kind, wire::CREDIT | wire::CLOSE) {
            self.shared.queued.fetch_sub(len, Ordering::Relaxed);
            return Err(Error::Busy);
        }
        self.outgoing.send(Out::Frame(frame)).map_err(|_| Error::Disconnected)
    }

    /// Lets go of a channel; the program in it keeps running.
    fn close(&self, channel: u32) {
        if let Some(sink) = self.shared.state().sinks.remove(&channel) {
            let _ = self.send(channel, wire::CLOSE, b"");
            if let Sink::Stream(to) = sink {
                let _ = to.send(StreamEvent::Closed(Close::Detached));
            }
        }
    }
}

/// Ends when every handle is gone and the queue is written, or on a write error.
fn write_loop(mut to: UnixStream, queue: Receiver<Out>, shared: &Shared) {
    // How long a Core that stopped reading may hold this up is its own affair:
    // the queue is bounded and callers get `Busy`.
    let _ = to.set_write_timeout(None);
    for out in queue {
        match out {
            Out::Frame(frame) => {
                if to.write_all(&frame).is_err() {
                    break;
                }
                shared.queued.fetch_sub(frame.len(), Ordering::Relaxed);
            }
            Out::Flushed(done) => {
                let _ = done.send(());
            }
        }
    }
    let _ = to.shutdown(Shutdown::Both);
}

fn receive(shared: &Shared, link: &Weak<Link>, frame: Frame) {
    let send = |channel, kind, payload: &[u8]| {
        if let Some(link) = link.upgrade() {
            let _ = link.send(channel, kind, payload);
        }
    };
    let mut st = shared.state();
    if frame.channel == 0 {
        let Ok(message) = serde_json::from_slice::<Value>(&frame.payload) else { return };
        let Some(call) = message["id"].as_u64().and_then(|id| st.calls.remove(&id)) else { return };
        let result = answer(message);
        let opened = match (&result, call.opens) {
            (Ok(value), Some(sink)) => channel_of(value).ok().map(|channel| (channel, sink)),
            _ => None,
        };
        let channel = opened.as_ref().map(|(channel, _)| *channel);
        if let Some((channel, sink)) = opened {
            st.sinks.insert(channel, sink);
        }
        if call.reply.send(result).is_err()
            && let Some(channel) = channel
        {
            st.sinks.remove(&channel);
            send(channel, wire::CLOSE, b"");
        }
        return;
    }
    let size = frame.payload.len() as u32;
    match (frame.kind, st.sinks.get_mut(&frame.channel)) {
        (wire::DATA, Some(Sink::Stream(to))) => {
            let _ = to.send(StreamEvent::Data(frame.payload));
        }
        (wire::DATA, Some(Sink::Events { to, partial })) => {
            partial.extend(frame.payload);
            while let Some(end) = partial.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = partial.drain(..=end).collect();
                if let Some(event) = parse_event(&line) {
                    let _ = to.send(event);
                }
            }
            send(frame.channel, wire::CREDIT, &size.to_le_bytes());
        }
        (wire::RESIZE, Some(Sink::Stream(to))) => {
            if let [a, b, c, d] = frame.payload[..] {
                let (cols, rows) = (u16::from_le_bytes([a, b]), u16::from_le_bytes([c, d]));
                let _ = to.send(StreamEvent::Resized { cols, rows });
            }
        }
        (wire::CLOSE, Some(_)) => {
            if let Some(Sink::Stream(to)) = st.sinks.remove(&frame.channel) {
                let why: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
                let _ = to.send(StreamEvent::Closed(Close::Ended {
                    reason: why["reason"].as_str().unwrap_or("unknown").into(),
                    exit_code: why["exit_code"].as_i64(),
                    signal: why["signal"].as_i64(),
                }));
            }
        }
        _ => {}
    }
}

fn parse_event(line: &[u8]) -> Option<Event> {
    let mut message: Value = serde_json::from_slice(line).ok()?;
    let method = message["method"].as_str()?.to_owned();
    let mut params = message["params"].take();
    let seq = params["seq"].as_u64()?;
    match method.as_str() {
        "event" => Some(Event {
            seq,
            kind: params["type"].as_str()?.into(),
            terminal: params["terminal"].as_str().map(Into::into),
            data: params["data"].take(),
        }),
        "missed" => Some(Event { seq, kind: "missed".into(), terminal: None, data: params["terminals"].take() }),
        _ => None,
    }
}

fn answer(mut message: Value) -> Result<Value> {
    if message["error"].is_object() {
        let e = &message["error"];
        return Err(Error::Refused {
            kind: e["data"]["kind"].as_str().unwrap_or("unknown").into(),
            message: e["message"].as_str().unwrap_or_default().into(),
        });
    }
    match message["result"].take() {
        Value::Null => Err(Error::Protocol("a reply without a result".into())),
        result => Ok(result),
    }
}

fn channel_of(reply: &Value) -> Result<u32> {
    reply["channel"]
        .as_u64()
        .and_then(|c| u32::try_from(c).ok())
        .filter(|c| *c != 0)
        .ok_or_else(|| Error::Protocol("no channel in the reply".into()))
}

fn terminals(list: Value) -> Result<Vec<Terminal>> {
    match list {
        Value::Array(all) => all.into_iter().map(Terminal::from_json).collect(),
        _ => Err(Error::Protocol("no list of terminals".into())),
    }
}

/// `t7`, `t1b`, or one on another machine, `box/t7`.
fn is_address(target: &str) -> bool {
    target.contains('/')
        || target.strip_prefix('t').is_some_and(|rest| {
            rest.starts_with(|c: char| c.is_ascii_digit()) && rest.chars().all(|c| c.is_ascii_alphanumeric())
        })
}

fn read_line(from: &mut BufReader<UnixStream>, deadline: Instant) -> std::io::Result<Vec<u8>> {
    let mut line = Vec::new();
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(ErrorKind::TimedOut.into());
        }
        from.get_ref().set_read_timeout(Some(left))?;
        if from.fill_buf()?.is_empty() {
            return Err(std::io::Error::other("it closed the connection"));
        }
        let ready = from.buffer().len() as u64; // never blocks: only what has arrived
        from.by_ref().take(ready).read_until(b'\n', &mut line)?;
        if line.last() == Some(&b'\n') {
            return Ok(line);
        }
        if line.len() as u64 > HELLO_LINE {
            return Err(std::io::Error::other("its answer never ends"));
        }
    }
}

/// A view on one terminal. Input and output may go to different threads.
pub struct Attachment {
    /// The record at the time of attaching.
    pub terminal: Terminal,
    pub input: Input,
    pub output: Output,
}

/// Sends never wait for the Core: frames go to a bounded queue, in call order.
#[derive(Clone)]
pub struct Input {
    client: Client,
    channel: u32,
    automatic: bool,
}

impl Input {
    /// Bytes exactly as typed. Nothing is added, and nothing is waited for.
    pub fn write(&self, bytes: &[u8]) -> Result<()> {
        self.stream(wire::DATA, bytes)
    }

    /// Answers the view's terminal emulator produced itself, such as a cursor
    /// report. They do not count as a person typing.
    pub fn write_automatic(&self, bytes: &[u8]) -> Result<()> {
        self.stream(if self.automatic { wire::AUTOMATIC_INPUT } else { wire::DATA }, bytes)
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        if cols == 0 || rows == 0 {
            return Err(Error::Invalid("a terminal needs at least one column and row".into()));
        }
        self.frame(wire::RESIZE, &wire::grid(cols, rows))
    }

    pub fn focus(&self, focused: bool) -> Result<()> {
        self.frame(wire::FOCUS, &[focused as u8])
    }

    pub fn display(&self, display: &Display) -> Result<()> {
        self.frame(wire::FACTS, display.to_json().to_string().as_bytes())
    }

    /// The view has drawn this many bytes of output, so the Core may send more.
    pub fn consumed(&self, bytes: usize) {
        let _ = self.frame(wire::CREDIT, &(bytes as u32).to_le_bytes());
    }

    /// Lets go of the terminal; the program keeps running.
    pub fn detach(&self) {
        self.client.0.close(self.channel);
    }

    pub fn is_open(&self) -> bool {
        self.client.0.shared.state().sinks.contains_key(&self.channel)
    }

    fn frame(&self, kind: u8, payload: &[u8]) -> Result<()> {
        if !self.is_open() {
            return Err(Error::Closed);
        }
        self.client.0.send(self.channel, kind, payload)
    }

    fn stream(&self, kind: u8, bytes: &[u8]) -> Result<()> {
        // Refuse a paste as a whole rather than send the first part of it.
        if self.client.0.shared.queued.load(Ordering::Relaxed) + bytes.len() > MAX_QUEUED / 2 {
            return Err(Error::Busy);
        }
        bytes.chunks(INPUT_FRAME).try_for_each(|part| self.frame(kind, part))
    }
}

/// What the terminal prints. Dropping it detaches.
pub struct Output {
    input: Input,
    events: Receiver<StreamEvent>,
}

impl Output {
    /// Blocks for the next event; `None` after `Closed`.
    pub fn recv(&self) -> Option<StreamEvent> {
        self.events.recv().ok()
    }

    pub fn recv_timeout(&self, limit: Duration) -> std::result::Result<StreamEvent, RecvTimeoutError> {
        self.events.recv_timeout(limit)
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        self.input.detach();
    }
}

/// Dropping it ends the subscription.
pub struct Events {
    client: Client,
    channel: u32,
    events: Receiver<Event>,
}

impl Events {
    /// Blocks for the next event; `None` once the connection is gone.
    pub fn recv(&self) -> Option<Event> {
        self.events.recv().ok()
    }

    pub fn recv_timeout(&self, limit: Duration) -> std::result::Result<Event, RecvTimeoutError> {
        self.events.recv_timeout(limit)
    }
}

impl Drop for Events {
    fn drop(&mut self) {
        self.client.0.close(self.channel);
    }
}

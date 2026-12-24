//! `murcott-term bridge` as its host sees it: frames over two pipes. The tests
//! marked `ignore` need a Core; see `core.rs`.

use murcott_term::{Client, RunSpec, Terminal};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, sync_channel};
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(60);
const WINDOW: usize = 256 << 10;
const DATA: u8 = 0;
const CREDIT: u8 = 1;
const CLOSE: u8 = 2;
const RESIZE: u8 = 3;
const AUTOMATIC_INPUT: u8 = 6;
const OPEN: u8 = 16;
const OPENED: u8 = 17;
const REFUSED: u8 = 18;

struct Host {
    child: Child,
    to: Option<ChildStdin>,
    from: Receiver<(u32, u8, Vec<u8>)>,
    /// Output seen so far, by channel, and the frame that ended it.
    seen: HashMap<u32, Vec<u8>>,
    over: HashMap<u32, (u8, Value)>,
    opened: HashSet<u32>,
    stingy: bool,
}

impl Host {
    fn start(socket: &Path) -> Host {
        let mut child = Command::new(env!("CARGO_BIN_EXE_murcott-term"))
            .arg("--socket")
            .arg(socket)
            .arg("bridge")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let (to, mut out) = (child.stdin.take(), child.stdout.take().unwrap());
        // A rendezvous: while a test does not ask, nobody reads the pipe.
        let (tx, from): (SyncSender<_>, _) = sync_channel(0);
        std::thread::spawn(move || {
            let mut h = [0u8; 9];
            while out.read_exact(&mut h).is_ok() {
                let mut payload = vec![0; u32::from_le_bytes([h[5], h[6], h[7], h[8]]) as usize];
                out.read_exact(&mut payload).unwrap();
                if tx.send((u32::from_le_bytes([h[0], h[1], h[2], h[3]]), h[4], payload)).is_err() {
                    break;
                }
            }
        });
        Host {
            child,
            to,
            from,
            seen: HashMap::new(),
            over: HashMap::new(),
            opened: HashSet::new(),
            stingy: false,
        }
    }

    fn send(&mut self, channel: u32, kind: u8, payload: &[u8]) {
        let mut frame = channel.to_le_bytes().to_vec();
        frame.push(kind);
        frame.extend((payload.len() as u32).to_le_bytes());
        frame.extend(payload);
        self.to.as_mut().unwrap().write_all(&frame).unwrap();
    }

    fn ask(&mut self, channel: u32, t: &Terminal, created_ms: u64) {
        let request = json!({"terminal": t.address(), "created_ms": created_ms, "cols": 80, "rows": 24, "history": 1000});
        self.send(channel, OPEN, request.to_string().as_bytes());
    }

    fn open(&mut self, channel: u32, t: &Terminal) {
        self.ask(channel, t, t.created_ms());
        self.until("OPENED", |h| h.opened.contains(&channel));
    }

    /// Takes one frame; false when none came within `wait`.
    fn step(&mut self, wait: Duration) -> bool {
        let (channel, kind, payload) = match self.from.recv_timeout(wait) {
            Ok(frame) => frame,
            Err(RecvTimeoutError::Timeout) => return false,
            Err(e) => panic!("the bridge is gone: {e}"),
        };
        assert!(!self.over.contains_key(&channel), "a frame after the end of {channel}");
        match kind {
            DATA => {
                assert!(self.opened.contains(&channel));
                if !self.stingy {
                    self.credit(channel, payload.len());
                }
                self.seen.entry(channel).or_default().extend(payload);
            }
            OPENED => assert!(self.opened.insert(channel)),
            CLOSE | REFUSED => drop(self.over.insert(channel, (kind, serde_json::from_slice(&payload).unwrap()))),
            other => panic!("kind {other}"),
        }
        true
    }

    fn until(&mut self, what: &str, done: impl Fn(&Host) -> bool) {
        let start = Instant::now();
        while !done(self) {
            assert!(self.step(LIMIT.saturating_sub(start.elapsed())), "no {what}; over: {:?}", self.over);
        }
    }

    /// Output of `channel` up to and including `mark`.
    fn read(&mut self, channel: u32, mark: &str) -> String {
        let (start, mut searched) = (Instant::now(), 0);
        let at = loop {
            let seen = self.seen.entry(channel).or_default();
            if let Some(at) = seen[searched..].windows(mark.len()).position(|w| w == mark.as_bytes()) {
                break searched + at + mark.len();
            }
            searched = seen.len().saturating_sub(mark.len());
            assert!(self.step(LIMIT.saturating_sub(start.elapsed())), "no {mark:?}; over: {:?}", self.over);
        };
        let rest = self.seen.get_mut(&channel).unwrap().split_off(at);
        String::from_utf8_lossy(&self.seen.insert(channel, rest).unwrap()).into_owned()
    }

    fn end(&mut self, channel: u32) -> (u8, Value) {
        self.until("end of the stream", |h| h.over.contains_key(&channel));
        self.over[&channel].clone()
    }

    fn type_(&mut self, channel: u32, keys: &str) {
        self.send(channel, DATA, keys.as_bytes());
    }

    fn credit(&mut self, channel: u32, bytes: usize) {
        self.send(channel, CREDIT, &(bytes as u32).to_le_bytes());
    }

    fn count(&self, channel: u32) -> usize {
        self.seen.get(&channel).map_or(0, Vec::len)
    }

    fn exit(&mut self) -> ExitStatus {
        let start = Instant::now();
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            assert!(start.elapsed() < LIMIT, "the bridge does not exit");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn socket() -> PathBuf {
    std::env::var_os("MURCOTT_TERM_SOCKET").expect("MURCOTT_TERM_SOCKET").into()
}

fn connect() -> Client {
    Client::connect(&socket(), LIMIT).unwrap()
}

/// A shell that prints nothing of its own, already open on `channel`.
fn quiet_shell(client: &Client, host: &mut Host, channel: u32) -> Terminal {
    let t = client
        .run(&RunSpec {
            cwd: std::env::temp_dir().canonicalize().unwrap(),
            argv: vec!["/bin/sh".into()],
            size: Some((80, 24)),
            ..RunSpec::default()
        })
        .unwrap();
    host.open(channel, &t);
    // Marks are typed in two halves so that the echo of the command never matches.
    host.type_(channel, "PS1=; PS2=; set +o emacs; set +o vi; stty -echo; printf 'QUI%s' ET\r");
    host.read(channel, "QUIET");
    t
}

/// Without output processing: while that is on, macOS now and then writes the CR
/// of a line end twice, on a bare pty too, and exact bytes prove nothing.
const NUMBERS: &str = "stty -opost; /usr/bin/seq 1 200000; printf 'EN%s' D\r";

fn numbers() -> String {
    (1..=200000).map(|n| format!("{n}\n")).chain(["END".into()]).collect()
}

#[test]
fn without_a_core_the_open_is_refused_and_the_bridge_stays() {
    let mut host = Host::start(Path::new("/nonexistent/core.sock"));
    for (channel, request) in [(1, r#"{"terminal":"t1","created_ms":1,"cols":80,"rows":24}"#), (2, "not json"), (9, r#"{}"#)] {
        host.send(channel, OPEN, request.as_bytes());
        let (kind, why) = host.end(channel);
        println!("{channel}: {why}");
        assert_eq!((kind, &why["kind"]), (REFUSED, &json!(if channel == 1 { "unreachable" } else { "invalid" })));
    }
    host.send(9, OPEN, b"{}"); // used before
    host.send(77, DATA, b"nobody"); // never opened
    host.send(9, 99, b"no such kind");
    assert!(!host.step(Duration::from_millis(300)));
    drop(host.to.take());
    assert!(host.exit().success());
}

#[test]
fn an_impossible_length_ends_the_bridge() {
    let mut host = Host::start(Path::new("/nonexistent/core.sock"));
    host.to.as_mut().unwrap().write_all(&[1, 0, 0, 0, DATA, 255, 255, 255, 255]).unwrap();
    assert!(!host.exit().success());
}

#[test]
#[ignore = "needs a Core"]
fn b1_typing_resizing_and_letting_go_of_two_streams() {
    let client = connect();
    let mut host = Host::start(&socket());
    let (a, b) = (quiet_shell(&client, &mut host, 1), quiet_shell(&client, &mut host, 2));
    host.type_(1, "x=first; printf 'EN%s' D\r");
    host.type_(2, "x=second; printf 'EN%s' D\r");
    assert_eq!((host.read(1, "END"), host.read(2, "END")), ("END".into(), "END".into()));
    host.send(1, RESIZE, &[132, 0, 43, 0]);
    for (channel, size) in [(1, "43 132"), (2, "24 80")] {
        host.type_(channel, "stty size; printf 'EN%s' D\r");
        assert_eq!(host.read(channel, "END"), format!("{size}\r\nEND"));
    }

    host.send(1, CLOSE, b"");
    assert_eq!(host.end(1), (CLOSE, json!({"reason": "detached"})));
    host.type_(2, "printf %s $x; printf 'EN%s' D\r");
    assert_eq!(host.read(2, "END"), "secondEND");
    host.open(3, &a);
    // The first paint still shows the earlier marks.
    host.type_(3, "printf 'x is %s;' $x\r");
    host.read(3, "x is first;");

    host.type_(3, "read y; printf 'got %s;' \"$y\"\r");
    host.send(3, AUTOMATIC_INPUT, b"a reply\r");
    host.read(3, "got a reply;");

    host.type_(3, "exit 7\r");
    assert_eq!(host.end(3), (CLOSE, json!({"reason": "ended", "detail": "exited", "exit_code": 7, "signal": null})));
    client.kill(b.address()).unwrap();
    let (_, why) = host.end(2);
    println!("killed: {why}");
    assert_eq!((&why["reason"], &why["detail"]), (&json!("ended"), &json!("killed")));

    host.ask(4, &a, a.created_ms());
    let (kind, why) = host.end(4);
    println!("open after the end: {why}");
    assert_eq!(kind, REFUSED);
}

#[test]
#[ignore = "needs a Core"]
fn b2_a_stranger_at_the_address_is_refused_and_not_touched() {
    let client = connect();
    let mut host = Host::start(&socket());
    let t = quiet_shell(&client, &mut host, 1);
    host.send(1, RESIZE, &[99, 0, 33, 0]);
    host.type_(1, "stty size; printf 'EN%s' D\r");
    host.read(1, "33 99\r\nEND");
    host.ask(2, &t, t.created_ms() + 1);
    let (kind, why) = host.end(2);
    assert_eq!((kind, &why["kind"]), (REFUSED, &json!("replaced")));
    host.type_(1, "stty size; printf 'EN%s' D\r");
    assert_eq!(host.read(1, "END"), "33 99\r\nEND");
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn b3_letting_go_while_the_core_still_answers() {
    let client = connect();
    let mut host = Host::start(&socket());
    let t = quiet_shell(&client, &mut host, 1);
    for channel in 2..40 {
        host.ask(channel, &t, t.created_ms());
        host.send(channel, CLOSE, b"");
    }
    for channel in 2..40 {
        assert_eq!(host.end(channel), (CLOSE, json!({"reason": "detached"})));
    }
    println!("of 38 let go at once, {} had been opened", host.opened.len() - 1);
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn b4_output_stops_at_the_window_and_only_there() {
    let client = connect();
    let mut host = Host::start(&socket());
    let (a, b) = (quiet_shell(&client, &mut host, 1), quiet_shell(&client, &mut host, 2));
    host.stingy = true;
    let had = host.count(1);
    host.type_(1, NUMBERS);
    while host.step(Duration::from_secs(1)) {}
    let got = host.count(1) - had;
    println!("without CREDIT: {got} of 1288898 bytes");
    assert!((WINDOW - (16 << 10)..=WINDOW).contains(&got));
    host.type_(2, "printf 'oth%s' er\r");
    host.read(2, "other");
    // More than was ever sent opens the window once, not for good.
    host.credit(1, u32::MAX as usize);
    while host.step(Duration::from_secs(1)) {}
    let more = host.count(1) - had - got;
    println!("after CREDIT for 4 GiB: {more} more");
    assert!(more <= WINDOW + (16 << 10));
    host.stingy = false;
    host.credit(1, more);
    let all = host.read(1, "END");
    let want = numbers();
    assert!(all.ends_with(&want), "{} bytes, expected {}", all.len(), want.len());
    for t in [a, b] {
        client.kill(t.address()).unwrap();
    }
}

#[test]
#[ignore = "needs a Core"]
fn b5_a_host_that_does_not_read_is_waited_for_and_still_heard() {
    let client = connect();
    let mut host = Host::start(&socket());
    let t = quiet_shell(&client, &mut host, 1);
    let place = std::env::temp_dir().canonicalize().unwrap().join(format!("b5-{}", std::process::id()));
    host.type_(1, NUMBERS);
    std::thread::sleep(Duration::from_secs(1)); // the pipe is full by now
    host.type_(1, &format!("echo heard > {}\r", place.display()));
    let start = Instant::now();
    while !std::fs::read_to_string(&place).is_ok_and(|s| s == "heard\n") {
        assert!(start.elapsed() < LIMIT, "input did not get through");
        std::thread::sleep(Duration::from_millis(20));
    }
    let want = numbers();
    let got = host.read(1, "END");
    let at = got.bytes().zip(want.bytes()).position(|(a, b)| a != b).unwrap_or(got.len().min(want.len()));
    assert!(got == want, "{} bytes, expected {}; they part at {at}: {:?}", got.len(), want.len(), got.get(at..(at + 80).min(got.len())));
    std::fs::remove_file(&place).unwrap();
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn b6_programs_outlive_the_bridge() {
    let client = connect();
    let mut host = Host::start(&socket());
    let t = quiet_shell(&client, &mut host, 1);
    host.type_(1, "x=kept\r");
    drop(host.to.take()); // typed and let go in one breath
    assert!(host.exit().success());

    let mut host = Host::start(&socket());
    host.open(1, &t);
    host.type_(1, "printf 'now %s;' \"$x\"\r");
    host.read(1, "now kept;");
    host.child.kill().unwrap(); // SIGKILL
    println!("bridge: {}", host.exit());

    let mut host = Host::start(&socket());
    host.open(1, &t);
    host.type_(1, "printf 'then %s;' \"$x\"\r");
    host.read(1, "then kept;");
    assert_eq!(client.get(t.address()).unwrap().pid(), t.pid());
    client.kill(t.address()).unwrap();
}

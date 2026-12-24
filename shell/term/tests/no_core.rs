//! What a caller sees when no healthy Core answers. Needs no Core.

use murcott_term::{Client, Close, AttachOptions, Error, StreamEvent};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

fn socket(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("mt-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(name)
}

fn refused(path: &Path) -> String {
    let start = Instant::now();
    let error = Client::connect(path, Duration::from_millis(500)).err().expect("must not connect");
    assert!(start.elapsed() < Duration::from_secs(10), "took {:?}", start.elapsed());
    assert!(matches!(error, Error::Unreachable { .. }), "{error:?}");
    error.to_string()
}

#[test]
fn absent_dead_or_silent_sockets_are_errors_and_never_hang() {
    println!("absent: {}", refused(&socket("absent")));

    let dead = socket("dead");
    drop(UnixListener::bind(&dead).unwrap());
    println!("dead: {}", refused(&dead));

    let file = socket("file");
    std::fs::write(&file, "").unwrap();
    println!("plain file: {}", refused(&file));

    let silent = socket("silent");
    let _open = UnixListener::bind(&silent).unwrap();
    let why = refused(&silent);
    println!("silent: {why}");
    assert!(why.contains("did not answer"), "{why}");
}

#[test]
fn the_command_says_so_and_exits() {
    let path = socket("nobody");
    let out = Command::new(env!("CARGO_BIN_EXE_murcott-term"))
        .args(["--socket", path.to_str().unwrap(), "attach", "t1"])
        .output()
        .unwrap();
    let said = String::from_utf8(out.stderr).unwrap();
    println!("exit {:?}: {said}", out.status.code());
    assert_eq!(out.status.code(), Some(3));
    assert!(said.contains("no Core at"), "{said}");
}

fn frame(to: &mut UnixStream, channel: u32, kind: u8, payload: &[u8]) {
    let mut f = channel.to_le_bytes().to_vec();
    f.push(kind);
    f.extend((payload.len() as u32).to_le_bytes());
    f.extend(payload);
    to.write_all(&f).unwrap();
}

/// The Core may send stream frames in the same write as the reply that opens
/// the stream, and then go away.
#[test]
fn output_right_behind_the_reply_is_kept_and_a_lost_core_ends_everything() {
    let path = socket("fake");
    let listener = UnixListener::bind(&path).unwrap();
    let core = std::thread::spawn(move || {
        let (mut to, _) = listener.accept().unwrap();
        let mut from = BufReader::new(to.try_clone().unwrap());
        from.read_line(&mut String::new()).unwrap();
        let methods = ["run", "list", "get", "attach", "kill", "rm"].map(|m| format!("\"terminal.{m}\"")).join(",");
        writeln!(
            to,
            r#"{{"jsonrpc":"2.0","id":0,"result":{{"generation":1,"framed":true,"features":[],"methods":["events.subscribe",{methods}]}}}}"#
        )
        .unwrap();
        read_one(&mut from);
        let reply = br#"{"jsonrpc":"2.0","id":1,"result":{"channel":4,"terminal":{"address":"t1","created_ms":5}}}"#;
        frame(&mut to, 0, 0, reply);
        frame(&mut to, 4, 0, b"early");
        read_one(&mut from); // the next request gets no answer
    });
    let client = Client::connect(&path, Duration::from_secs(5)).unwrap();
    let a = client.attach("t1", &AttachOptions::new(80, 24)).unwrap();
    assert_eq!(a.output.recv(), Some(StreamEvent::Data(b"early".to_vec())));
    assert!(matches!(client.get("t1"), Err(Error::Disconnected)));
    assert_eq!(a.output.recv(), Some(StreamEvent::Closed(Close::ConnectionLost)));
    assert_eq!(a.output.recv(), None);
    assert!(matches!(a.input.write(b"x"), Err(Error::Closed)));
    assert!(!client.is_connected());
    core.join().unwrap();
}

/// Reads one frame from the client.
fn read_one(from: &mut impl BufRead) {
    let mut h = [0u8; 9];
    from.read_exact(&mut h).unwrap();
    let len = u32::from_le_bytes([h[5], h[6], h[7], h[8]]) as usize;
    from.read_exact(&mut vec![0; len]).unwrap();
}

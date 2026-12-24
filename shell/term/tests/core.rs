//! Against a real, disposable Core. `check.sh` starts one and runs these;
//! by hand, set MURCOTT_TERM_SOCKET and pass `--ignored`.

use murcott_term::{AttachOptions, Attachment, Client, Close, RunSpec, StreamEvent, Terminal, Utf8Stream};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(60);

fn socket() -> PathBuf {
    std::env::var_os("MURCOTT_TERM_SOCKET").expect("MURCOTT_TERM_SOCKET").into()
}

fn connect() -> Client {
    Client::connect(&socket(), LIMIT).unwrap()
}

/// A folder and label of its own for each test.
struct Place {
    dir: PathBuf,
    label: String,
}

fn place() -> Place {
    static N: AtomicU32 = AtomicU32::new(0);
    let label = format!("test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed));
    let dir = std::env::temp_dir().canonicalize().unwrap().join(&label);
    std::fs::create_dir_all(&dir).unwrap();
    Place { dir, label }
}

fn start(client: &Client, place: &Place, argv: &[&str]) -> Terminal {
    client
        .run(&RunSpec {
            cwd: place.dir.clone(),
            argv: argv.iter().map(|a| a.to_string()).collect(),
            env: BTreeMap::from([("MT_GIVEN".into(), "given value".into())]),
            labels: BTreeMap::from([("murcott_term".into(), place.label.clone())]),
            size: Some((80, 24)),
            ..RunSpec::default()
        })
        .unwrap()
}

struct View {
    a: Attachment,
    seen: Vec<u8>,
}

impl View {
    fn on(client: &Client, terminal: &Terminal) -> View {
        let a = client.attach(terminal.address(), &AttachOptions::new(80, 24)).unwrap();
        View { a, seen: Vec::new() }
    }

    fn step(&mut self, left: Duration) -> Option<Close> {
        match self.a.output.recv_timeout(left) {
            Ok(StreamEvent::Data(bytes)) => {
                self.a.input.consumed(bytes.len());
                self.seen.extend(bytes);
                None
            }
            Ok(StreamEvent::Closed(close)) => Some(close),
            Ok(other) => panic!("{other:?}"),
            Err(e) => panic!("{e}; so far {:?}", tail(&self.seen)),
        }
    }

    /// Everything up to and including `mark`; what follows it stays for later.
    fn until(&mut self, mark: &str) -> Vec<u8> {
        let (start, mut searched) = (Instant::now(), 0);
        loop {
            let found = self.seen[searched..].windows(mark.len()).position(|w| w == mark.as_bytes());
            if let Some(at) = found.map(|at| searched + at) {
                let rest = self.seen.split_off(at + mark.len());
                return std::mem::replace(&mut self.seen, rest);
            }
            searched = self.seen.len().saturating_sub(mark.len());
            if let Some(close) = self.step(LIMIT.saturating_sub(start.elapsed())) {
                panic!("closed ({close:?}) before {mark:?}: {:?}", tail(&self.seen));
            }
        }
    }

    fn closed(&mut self) -> Close {
        let start = Instant::now();
        loop {
            if let Some(close) = self.step(LIMIT.saturating_sub(start.elapsed())) {
                return close;
            }
        }
    }

    fn type_(&self, keys: &str) {
        self.a.input.write(keys.as_bytes()).unwrap();
    }
}

fn tail(bytes: &[u8]) -> String {
    String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(600)..]).into_owned()
}

/// A shell that prints nothing of its own, so that output can be compared byte by byte.
fn quiet_shell(client: &Client, place: &Place) -> (Terminal, View) {
    let t = start(client, place, &["/bin/sh"]);
    let mut v = View::on(client, &t);
    // Marks are typed in two halves so that the echo of the command never matches.
    v.type_("PS1=; PS2=; set +o emacs; set +o vi; stty -echo; printf 'QUI%s' ET\r");
    v.until("QUIET");
    (t, v)
}

fn wait_for<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(found) = check() {
            return found;
        }
        assert!(start.elapsed() < LIMIT, "no {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn alive(pid: u32) -> bool {
    Command::new("/bin/kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status().unwrap().success()
}

#[test]
#[ignore = "needs a Core"]
fn c1_bytes_arrive_exactly() {
    let (client, place) = (connect(), place());
    let (t, mut v) = quiet_shell(&client, &place);
    v.type_("printf 'a\\tb\\n'; printf 'EN%s' D1\r");
    let cooked = v.until("END1");
    println!("terminal defaults (newline becomes CR LF in the pty): {:?}", String::from_utf8_lossy(&cooked));
    assert_eq!(cooked, b"a\tb\r\nEND1");
    v.type_("stty -opost; printf 'a\\tb\\n'; printf 'EN%s' D2\r");
    let raw = v.until("END2");
    println!("output processing off: {:?}", String::from_utf8_lossy(&raw));
    assert_eq!(raw, b"a\tb\nEND2");
    v.type_("printf %s \"$MT_GIVEN|$PWD\"; printf 'EN%s' D3\r");
    let given = String::from_utf8(v.until("END3")).unwrap();
    assert_eq!(given, format!("given value|{}END3", place.dir.display()));
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn c1_a_megabyte_arrives_exactly_through_flow_control() {
    let (client, place) = (connect(), place());
    let (t, mut v) = quiet_shell(&client, &place);
    v.type_("/usr/bin/seq 1 200000; printf 'EN%s' D\r");
    let got = v.until("END");
    let want: String = (1..=200000).map(|n| format!("{n}\r\n")).chain(["END".into()]).collect();
    println!("{} bytes, expected {}", got.len(), want.len());
    assert!(got == want.as_bytes());
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn c2_resize_reaches_the_program() {
    let (client, place) = (connect(), place());
    let (t, mut v) = quiet_shell(&client, &place);
    for (cols, rows) in [(80, 24), (132, 43), (51, 17)] {
        v.a.input.resize(cols, rows).unwrap();
        v.type_("stty size; printf 'EN%s' D\r");
        let got = String::from_utf8(v.until("END")).unwrap();
        println!("resized to {cols}x{rows}, stty size: {:?}", got);
        assert_eq!(got, format!("{rows} {cols}\r\nEND"));
    }
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn c3_reattach_shows_earlier_output_of_the_same_process() {
    let place = place();
    let first = connect();
    let (t, mut v) = quiet_shell(&first, &place);
    v.type_("printf 'pid=%s earlier-%s\\n' $$ output\r");
    let line = String::from_utf8(v.until("earlier-output")).unwrap();
    let pid: u32 = line.split("pid=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
    drop(v);
    drop(first); // the whole connection

    let second = connect();
    for target in [t.address().to_owned(), place.label.clone(), format!("murcott_term={}", place.label)] {
        let found = second.find(&target).unwrap();
        assert_eq!((found.address(), found.created_ms()), (t.address(), t.created_ms()));
        let mut v = View::on(&second, &found);
        let paint = String::from_utf8_lossy(&v.until("earlier-output")).into_owned();
        assert!(paint.contains(&format!("pid={pid} ")), "{paint:?}");
        v.type_("printf 'now=%s;' $$\r");
        v.until(&format!("now={pid};"));
        println!("by {target:?}: first paint has the earlier line; pid {pid} before and after");
    }
    assert_eq!(second.find(&place.label).unwrap().pid(), Some(pid));
    let wrong = AttachOptions { created_ms: Some(1), ..AttachOptions::new(80, 24) };
    assert!(second.attach(t.address(), &wrong).is_err());
    second.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn c4_killing_the_client_leaves_the_program_running() {
    let (client, place) = (connect(), place());
    let t = start(&client, &place, &["/bin/sh", "-c", "while :; do echo tick; echo >> ticks; sleep 0.2; done"]);
    let mut viewer = Command::new(env!("CARGO_BIN_EXE_murcott-term"))
        .arg("--socket")
        .arg(socket())
        .args(["attach", &place.label])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let (mut seen, mut buf) = (Vec::<u8>::new(), [0; 1024]);
    while !seen.windows(4).any(|w| w == b"tick") {
        let n = viewer.stdout.as_mut().unwrap().read(&mut buf).unwrap();
        assert!(n > 0, "the viewer ended by itself");
        seen.extend(&buf[..n]);
    }
    viewer.kill().unwrap(); // SIGKILL
    println!("viewer: {}", viewer.wait().unwrap());

    let after = client.find(&place.label).unwrap();
    let pid = t.pid().unwrap();
    assert!(after.is_live() && after.pid() == Some(pid) && alive(pid));
    let ticks = || std::fs::metadata(place.dir.join("ticks")).map_or(0, |m| m.len());
    let before = ticks();
    let now = wait_for("further ticks", || Some(ticks()).filter(|n| *n > before + 3));
    println!("{} still listed, pid {pid} alive, ticks {before} -> {now}", after.address());
    client.kill(t.address()).unwrap();
    wait_for("end of the program", || (!alive(pid)).then_some(()));
}

#[test]
#[ignore = "needs a Core"]
fn c5_ctrl_c_interrupts() {
    let (client, place) = (connect(), place());
    let (t, mut v) = quiet_shell(&client, &place);
    v.type_("sleep 100\r");
    wait_for("sleep in front", || (client.get(t.address()).unwrap().foreground() == Some("sleep")).then_some(()));
    let start = Instant::now();
    v.a.input.write(&[3]).unwrap();
    v.type_("printf 'code=%s;' $?\r");
    v.until("code=130;");
    println!("sleep 100 ended with 130 after {:?}", start.elapsed());
    assert!(start.elapsed() < Duration::from_secs(90));
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn c6_a_large_paste_arrives_whole_and_in_order() {
    let (client, place) = (connect(), place());
    let paste: String = (0..).map(|n| format!("line {n:04} 貼上 the quick brown fox\r")).take(300).collect();
    assert!(paste.len() > 10_240);
    let (t, mut v) = quiet_shell(&client, &place);
    v.type_("printf 'GO%s' ING; cat > pasted; printf 'EN%s' D\r");
    v.until("GOING");
    v.type_(&paste);
    v.a.input.write(&[4]).unwrap();
    v.until("END");
    let got = std::fs::read_to_string(place.dir.join("pasted")).unwrap();
    println!("pasted {} bytes in one write, {} lines, file has {}", paste.len(), paste.matches('\r').count(), got.len());
    assert!(got == paste.replace('\r', "\n"));

    // The way full-screen programs read: no line buffering in the pty.
    let raw = format!("stty raw; printf 'GO%s' ING; head -c {} > raw; stty -raw; printf 'EN%s' D\r", paste.len());
    v.type_(&raw);
    v.until("GOING");
    v.type_(&paste);
    v.until("END");
    assert!(std::fs::read(place.dir.join("raw")).unwrap() == paste.as_bytes());
    println!("raw mode: same bytes");
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn c7_chinese_survives_echo_and_frame_cuts() {
    let (client, place) = (connect(), place());
    let (t, mut v) = quiet_shell(&client, &place);
    v.type_("stty echo; printf 'GO%s' ING; cat\r");
    v.until("GOING");
    let text = "中文輸入測試，標點「」與 emoji 😀";
    for byte in text.bytes() {
        v.a.input.write(&[byte]).unwrap(); // every character cut on the way in
    }
    v.type_("\r");
    let echoed = String::from_utf8(v.until("😀\r\n")).unwrap();
    println!("echo of byte-by-byte input: {echoed:?}");
    assert_eq!(echoed, format!("{text}\r\n"));
    assert_eq!(String::from_utf8(v.until("😀\r\n")).unwrap(), format!("{text}\r\n"), "cat's own copy");
    v.a.input.write(&[4]).unwrap();

    // Three-byte characters cannot line up with 16 KiB frames; count real cuts.
    std::fs::write(place.dir.join("big"), "漢字".repeat(50_000)).unwrap();
    v.type_("stty -echo; printf 'GO%s' ING; cat big; printf 'EN%s' D\r");
    v.until("GOING");
    let (mut decoder, mut got, mut cuts) = (Utf8Stream::default(), String::new(), 0);
    let mut bytes = std::mem::take(&mut v.seen);
    loop {
        cuts += std::str::from_utf8(&bytes).is_err() as u32;
        got += &decoder.push(&bytes);
        if got.ends_with("END") {
            break;
        }
        assert!(v.step(LIMIT).is_none());
        bytes = std::mem::take(&mut v.seen);
    }
    println!("300000 bytes of Chinese, {cuts} chunks cut inside a character, decoded text identical");
    assert!(got.trim_end_matches("END") == "漢字".repeat(50_000));
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn events_and_the_end_of_a_program() {
    let (client, place) = (connect(), place());
    let (t, mut v) = quiet_shell(&client, &place);
    let (now, events) = client.events(Some(t.address())).unwrap();
    assert_eq!(now.len(), 1);
    v.type_("printf '\\033]0;a 標題\\007'; sleep 1; exit 7\r");
    let mut kinds = Vec::new();
    loop {
        let e = events.recv_timeout(LIMIT).unwrap();
        println!("event {} {} {}", e.seq, e.kind, e.data);
        if e.kind == "title" {
            assert_eq!(e.data["title"], "a 標題");
        }
        let last = e.kind == "finished";
        kinds.push(e.kind);
        if last {
            assert_eq!(e.data["exit_code"], 7);
            break;
        }
    }
    assert!(kinds.iter().any(|k| k == "title"));
    assert_eq!(v.closed(), Close::Ended { reason: "exited".into(), exit_code: Some(7), signal: None });
    assert!(!v.a.input.is_open());
    let record = client.get(t.address()).unwrap();
    assert!(!record.is_live() && record.exit_code() == Some(7));
    client.remove(t.address()).unwrap();
    assert!(client.get(t.address()).is_err());
}

#[test]
#[ignore = "needs a Core"]
fn an_observer_follows_the_grid_and_cannot_type() {
    let (client, place) = (connect(), place());
    let (t, mut v) = quiet_shell(&client, &place);
    let options = AttachOptions { observe: true, ..AttachOptions::new(80, 24) };
    let watcher = client.attach(t.address(), &options).unwrap();
    watcher.input.write(b"printf 'intr%s' uder\r").unwrap();
    v.a.input.resize(101, 31).unwrap();
    let start = Instant::now();
    loop {
        match watcher.output.recv_timeout(LIMIT.saturating_sub(start.elapsed())).unwrap() {
            StreamEvent::Resized { cols: 101, rows: 31 } => break,
            StreamEvent::Data(b) => watcher.input.consumed(b.len()),
            _ => {}
        }
    }
    v.type_("printf 'EN%s' D\r");
    assert!(!String::from_utf8_lossy(&v.until("END")).contains("intruder"));
    client.kill(t.address()).unwrap();
}

#[test]
#[ignore = "needs a Core"]
fn a_key_comes_back_quickly() {
    let (client, place) = (connect(), place());
    let begun = Instant::now();
    let (t, mut v) = quiet_shell(&client, &place);
    println!("Core {} features {}", client.hello()["version"], client.hello()["features"]);
    println!("shell ready after {:?}", begun.elapsed());
    v.type_("stty echo; printf 'GO%s' ING; cat\r");
    v.until("GOING");
    let mut times: Vec<Duration> = (0..200)
        .map(|n| {
            let key = char::from(b'a' + (n % 26) as u8).to_string();
            let start = Instant::now();
            v.type_(&key);
            v.until(&key);
            start.elapsed()
        })
        .collect();
    times.sort();
    println!("echo of one key: median {:?}, 95% {:?}, worst {:?}", times[100], times[190], times[199]);
    let ending = Instant::now();
    client.kill(t.address()).unwrap();
    println!("kill took {:?}", ending.elapsed());
}

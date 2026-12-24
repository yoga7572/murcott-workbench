use murcott_term::{AttachOptions, Client, Close, Error, Input, Output, RunSpec, StreamEvent, Terminal};
use std::collections::BTreeMap;
use std::io::{IsTerminal, Read, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const USAGE: &str = "\
murcott-term [--socket PATH] <command>      (or MURCOTT_TERM_SOCKET)
  run [--cwd DIR] [--label NAME|K=V]... [--env K=V]... [--size COLSxROWS] [-- PATH ARGS...]
  attach <target> [--observe] [--history LINES] [--size COLSxROWS]   ctrl+] detaches
  list [--all]
  events [address]
  kill <target>
  bridge   serves many attachments over standard input and output (BRIDGE.md)
A target is an address (t7), a label (K=V), or a word that is a name or label value.";
const LABEL: &str = "murcott_term";
const DETACH: [&[u8]; 3] = [b"\x1d", b"\x1b[93;5u", b"\x1b[27;5;93~"]; // ctrl+], plain and as the two extended key formats send it
/// Puts back what a full-screen program may have switched on in the outer terminal:
/// held output, alternate screen, key formats, mouse, focus, paste, cursor, colors.
const RESET: &[u8] = b"\x1b[?2026l\x1b[=0;1u\x1b[?1049l\x1b[=0;1u\x1b[>4;0m\x1b[?1l\x1b>\
\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l\x1b[?2031l\x1b[?2048l\
\x1b[?7h\x1b[?25h\x1b[0 q\x1b(B\x1b[0m\r\n";

static STOP: AtomicBool = AtomicBool::new(false);

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(e) => {
            eprintln!("murcott-term: {e}");
            ExitCode::from(match e {
                Error::Unreachable { .. } => 3,
                Error::Invalid(_) => 2,
                _ => 1,
            })
        }
    }
}

fn run() -> Result<ExitCode, Error> {
    let mut args = std::env::args().skip(1).peekable();
    let mut socket = std::env::var_os("MURCOTT_TERM_SOCKET").map(PathBuf::from);
    if args.next_if(|a| a == "--socket").is_some() {
        socket = args.next().map(PathBuf::from);
    }
    let bad = |why: &str| Error::Invalid(format!("{why}\n{USAGE}"));
    let command = args.next().ok_or_else(|| bad("no command"))?;
    let (mut target, mut observe, mut all, mut history, mut size) = (None, false, false, 1000, None);
    let mut spec = RunSpec { cwd: std::env::current_dir().unwrap_or_default(), ..RunSpec::default() };
    while let Some(arg) = args.next() {
        let mut value = || args.next().ok_or_else(|| bad(&format!("{arg} needs a value")));
        match arg.as_str() {
            "--observe" => observe = true,
            "--all" => all = true,
            "--history" => history = value()?.parse().map_err(|_| bad("--history needs a number"))?,
            "--size" => size = Some(parse_size(&value()?).ok_or_else(|| bad("--size needs COLSxROWS"))?),
            "--cwd" => spec.cwd = std::path::absolute(value()?).map_err(|e| bad(&e.to_string()))?,
            "--label" => {
                let label = value()?;
                let (k, v) = label.split_once('=').unwrap_or((LABEL, &label));
                spec.labels.insert(k.into(), v.into());
            }
            "--env" => {
                let pair = value()?;
                let (k, v) = pair.split_once('=').ok_or_else(|| bad("--env needs K=V"))?;
                spec.env.insert(k.into(), v.into());
            }
            "--" => spec.argv = args.by_ref().collect(),
            _ if arg.starts_with('-') || target.is_some() => return Err(bad(&format!("unexpected {arg:?}"))),
            _ => target = Some(arg),
        }
    }
    let socket = socket.ok_or_else(|| bad("no socket given"))?;
    if command == "bridge" {
        return murcott_term::bridge(&socket).map(|_| ExitCode::SUCCESS);
    }
    let client = Client::connect(&socket, Duration::from_secs(10))?;
    let need = || target.as_deref().ok_or_else(|| bad("which terminal?"));
    match command.as_str() {
        "run" => {
            spec.size = size;
            print(&client.run(&spec)?);
        }
        "list" => client.list(&BTreeMap::new(), all)?.iter().for_each(print),
        "kill" => print(&client.kill(client.find(need()?)?.address())?),
        "events" => {
            let (now, events) = client.events(target.as_deref())?;
            now.iter().for_each(print);
            while let Some(e) = events.recv() {
                println!("{} {} {} {}", e.seq, e.kind, e.terminal.unwrap_or_default(), e.data);
            }
            return Err(Error::Disconnected);
        }
        "attach" => return attach(&client, need()?, observe, history, size),
        _ => return Err(bad(&format!("unknown command {command:?}"))),
    }
    Ok(ExitCode::SUCCESS)
}

fn print(t: &Terminal) {
    println!("{}", t.raw());
}

fn parse_size(s: &str) -> Option<(u16, u16)> {
    let (cols, rows) = s.split_once('x')?;
    Some((cols.parse().ok()?, rows.parse().ok()?))
}

fn attach(
    client: &Client,
    target: &str,
    observe: bool,
    history: u32,
    size: Option<(u16, u16)>,
) -> Result<ExitCode, Error> {
    let terminal = client.find(target)?;
    let (cols, rows) = size.or_else(window).unwrap_or((80, 24));
    let options = AttachOptions {
        history,
        observe,
        created_ms: Some(terminal.created_ms()),
        ..AttachOptions::new(cols, rows)
    };
    let a = client.attach(terminal.address(), &options)?;
    for signal in [libc::SIGTERM, libc::SIGHUP, libc::SIGINT] {
        unsafe { libc::signal(signal, stop as *const () as libc::sighandler_t) };
    }
    let raw = RawMode::enter();
    let output = std::thread::spawn({
        let (input, output) = (a.input.clone(), a.output);
        move || show(&input, &output)
    });
    type_into(&a.input, observe, size.is_none(), &output);
    a.input.detach();
    let end = output.join().unwrap_or(Close::Detached);
    let _ = client.flush(Duration::from_secs(2));
    drop(raw);
    let address = terminal.address();
    Ok(match end {
        Close::Detached => {
            eprintln!("[detached; {address} keeps running]");
            ExitCode::SUCCESS
        }
        Close::Ended { reason, exit_code, .. } => {
            eprintln!("[{address} ended: {reason}{}]", exit_code.map(|c| format!(" {c}")).unwrap_or_default());
            ExitCode::SUCCESS
        }
        Close::ConnectionLost => {
            eprintln!("[lost the Core; {address} may still be running]");
            ExitCode::from(3)
        }
    })
}

fn show(input: &Input, output: &Output) -> Close {
    let mut out = std::io::stdout().lock();
    while let Some(event) = output.recv() {
        match event {
            StreamEvent::Data(bytes) => {
                if out.write_all(&bytes).and_then(|_| out.flush()).is_err() {
                    break;
                }
                input.consumed(bytes.len());
            }
            StreamEvent::Resized { .. } => {}
            StreamEvent::Closed(close) => return close,
        }
    }
    Close::Detached
}

/// Keys go through as they come, until the detach key, end of input or the stream's end.
fn type_into(input: &Input, observe: bool, follow_window: bool, output: &std::thread::JoinHandle<Close>) {
    let mut size = window();
    let mut buf = [0u8; 16 << 10];
    while !STOP.load(Ordering::Relaxed) && !output.is_finished() {
        let now = window();
        if follow_window && !observe && now != size {
            size = now;
            if let Some((cols, rows)) = now {
                let _ = input.resize(cols, rows);
            }
        }
        let mut poll = libc::pollfd { fd: 0, events: libc::POLLIN, revents: 0 };
        if unsafe { libc::poll(&mut poll, 1, 100) } <= 0 {
            continue;
        }
        let n = match std::io::stdin().lock().read(&mut buf) {
            Ok(0) => return,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        };
        let typed = &buf[..n];
        let chord = |key: &&[u8]| typed.windows(key.len()).position(|w| w == *key);
        let detach = DETACH.iter().filter_map(chord).min().filter(|_| std::io::stdin().is_terminal());
        let typed = &typed[..detach.unwrap_or(n)];
        if !observe && !typed.is_empty() {
            // The queue is only ever full while the Core is stuck; keep the keys meanwhile.
            while matches!(input.write(typed), Err(Error::Busy)) && !STOP.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        if detach.is_some() {
            return;
        }
    }
}

extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Relaxed);
}

fn window() -> Option<(u16, u16)> {
    let mut w: libc::winsize = unsafe { std::mem::zeroed() };
    let ok = unsafe { libc::ioctl(1, libc::TIOCGWINSZ, &mut w) } == 0;
    (ok && w.ws_col > 0 && w.ws_row > 0).then_some((w.ws_col, w.ws_row))
}

struct RawMode(libc::termios);

impl RawMode {
    fn enter() -> Option<RawMode> {
        let mut saved: libc::termios = unsafe { std::mem::zeroed() };
        if unsafe { libc::tcgetattr(0, &mut saved) } != 0 {
            return None;
        }
        let mut raw = saved;
        unsafe { libc::cfmakeraw(&mut raw) };
        (unsafe { libc::tcsetattr(0, libc::TCSANOW, &raw) } == 0).then_some(RawMode(saved))
    }
}

impl Drop for RawMode {
    fn drop(&mut self) {
        let mut out = std::io::stdout();
        let _ = out.write_all(RESET).and_then(|_| out.flush());
        unsafe { libc::tcsetattr(0, libc::TCSANOW, &self.0) };
    }
}

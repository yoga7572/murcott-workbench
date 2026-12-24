use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fmt;
use std::path::PathBuf;

#[derive(Debug)]
pub enum Error {
    /// Nothing usable answers at this socket.
    Unreachable { socket: PathBuf, why: String },
    /// The connection ended while waiting.
    Disconnected,
    /// No answer in time. The request may still take effect.
    Timeout(&'static str),
    /// The Core said no. `kind` is its stable word, such as `not_found`.
    Refused { kind: String, message: String },
    /// The answer does not follow the protocol this client speaks.
    Protocol(String),
    NotFound(String),
    Ambiguous { target: String, addresses: Vec<String> },
    /// The address now belongs to another terminal than the expected one.
    Replaced(String),
    /// The attachment is over; nothing was sent.
    Closed,
    /// The Core stopped reading and the outgoing queue is full; nothing was sent.
    Busy,
    Invalid(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Unreachable { socket, why } => write!(f, "no Core at {}: {why}", socket.display()),
            Error::Disconnected => write!(f, "the connection to the Core ended"),
            Error::Timeout(what) => write!(f, "the Core did not answer {what} in time"),
            Error::Refused { kind, message } => write!(f, "the Core refused ({kind}): {message}"),
            Error::Protocol(why) => write!(f, "unexpected answer from the Core: {why}"),
            Error::NotFound(target) => write!(f, "no live terminal matches {target:?}"),
            Error::Ambiguous { target, addresses } => {
                write!(f, "{target:?} matches several terminals: {}", addresses.join(", "))
            }
            Error::Replaced(address) => write!(f, "{address} is a different terminal now"),
            Error::Closed => write!(f, "this attachment is over"),
            Error::Busy => write!(f, "the Core is not reading; input was not sent"),
            Error::Invalid(why) => write!(f, "{why}"),
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

/// One terminal as the Core records it. `raw` is the whole record.
#[derive(Debug, Clone)]
pub struct Terminal {
    raw: Value,
}

impl Terminal {
    pub(crate) fn from_json(raw: Value) -> Result<Terminal> {
        if raw["address"].is_string() && raw["created_ms"].is_u64() {
            Ok(Terminal { raw })
        } else {
            Err(Error::Protocol("a terminal record without address or creation time".into()))
        }
    }
    pub fn raw(&self) -> &Value {
        &self.raw
    }
    pub fn address(&self) -> &str {
        self.raw["address"].as_str().unwrap_or_default()
    }
    /// With the address, tells one terminal from any other.
    pub fn created_ms(&self) -> u64 {
        self.raw["created_ms"].as_u64().unwrap_or_default()
    }
    pub fn is_live(&self) -> bool {
        self.raw["state"] == "live"
    }
    pub fn pid(&self) -> Option<u32> {
        self.raw["pid"].as_u64().and_then(|p| p.try_into().ok())
    }
    pub fn exit_code(&self) -> Option<i64> {
        self.raw["exit_code"].as_i64()
    }
    pub fn title(&self) -> &str {
        self.raw["title"].as_str().unwrap_or_default()
    }
    /// What the program itself reported (`idle`, `working`, ...), if it reports at all.
    pub fn status(&self) -> Option<&str> {
        self.raw["status"]["state"].as_str()
    }
    /// The name of the program in front, read by the Core about twice a second.
    pub fn foreground(&self) -> Option<&str> {
        self.raw["foreground"]["name"].as_str()
    }
    pub fn cwd(&self) -> &str {
        self.raw["foreground"]["cwd"].as_str().or(self.raw["cwd"].as_str()).unwrap_or_default()
    }
    pub fn label(&self, key: &str) -> Option<&str> {
        self.raw["labels"][key].as_str()
    }
    pub(crate) fn answers_to(&self, word: &str) -> bool {
        self.raw["name"] == word || self.raw["labels"].as_object().is_some_and(|l| l.values().any(|v| v == word))
    }
}

/// What to start. The program runs as given: no hook, no wrapper, no template.
#[derive(Debug, Clone, Default)]
pub struct RunSpec {
    pub cwd: PathBuf,
    /// Empty: the account's shell. Otherwise `argv[0]` must be a path, because
    /// the Core takes a bare word as the name of one of its templates first.
    pub argv: Vec<String>,
    /// Added to the environment the Core was started with; nothing can be removed.
    pub env: BTreeMap<String, String>,
    pub labels: BTreeMap<String, String>,
    pub size: Option<(u16, u16)>,
    pub display: Display,
}

/// The view's own colors (`#rrggbb`) and cell size, so the Core can answer
/// programs that ask for them.
#[derive(Debug, Clone, Default)]
pub struct Display {
    pub fg: Option<String>,
    pub bg: Option<String>,
    pub cursor: Option<String>,
    pub cell: Option<(u32, u32)>,
}

impl Display {
    /// What is missing or not a color stays unsaid; the Core then keeps what it has.
    pub(crate) fn from_json(from: &Value) -> Display {
        let color = |key: &str| {
            let hex = from[key].as_str()?;
            let digits = hex.strip_prefix('#')?;
            (digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_hexdigit())).then(|| hex.to_owned())
        };
        Display { fg: color("fg"), bg: color("bg"), cursor: color("cursor"), cell: None }
    }

    pub(crate) fn to_json(&self) -> Value {
        let mut out = Map::new();
        for (key, color) in [("fg", &self.fg), ("bg", &self.bg), ("cursor", &self.cursor)] {
            if let Some(color) = color {
                out.insert(key.into(), color.as_str().into());
            }
        }
        if let Some((w, h)) = self.cell {
            out.insert("cell".into(), vec![w, h].into());
        }
        Value::Object(out)
    }
}

#[derive(Debug, Clone)]
pub struct AttachOptions {
    pub cols: u16,
    pub rows: u16,
    /// Scrollback lines to include in the first paint.
    pub history: u32,
    /// Watch only: never types or resizes.
    pub observe: bool,
    /// Back after a dropped connection: keep the current grid until used again.
    pub resumed: bool,
    pub display: Display,
    /// Refuse unless the terminal still has this creation time.
    pub created_ms: Option<u64>,
}

impl AttachOptions {
    pub fn new(cols: u16, rows: u16) -> AttachOptions {
        AttachOptions {
            cols,
            rows,
            history: 1000,
            observe: false,
            resumed: false,
            display: Display::default(),
            created_ms: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum StreamEvent {
    /// First the current screen as terminal output, then live output. Nothing
    /// marks where the first ends, so clear the view before the first bytes.
    /// Report each one with `Input::consumed` or the Core stops at 256 KiB.
    Data(Vec<u8>),
    /// Observers only: another viewer changed the grid; apply before later data.
    Resized { cols: u16, rows: u16 },
    /// Always the last event.
    Closed(Close),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Close {
    /// This side let go; the program keeps running.
    Detached,
    /// The Core ended the stream, normally because the program ended.
    Ended { reason: String, exit_code: Option<i64>, signal: Option<i64> },
    /// The connection broke; the program keeps running if its holder does.
    ConnectionLost,
}

/// `kind` is the Core's event type (`title`, `status`, `finished`, ...), or
/// `missed` with a fresh list of terminals in `data` after falling behind.
#[derive(Debug, Clone)]
pub struct Event {
    pub seq: u64,
    pub kind: String,
    pub terminal: Option<String>,
    pub data: Value,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_colors_are_taken_from_the_host() {
        let given = json!({"fg": "#2e3434", "bg": "#ffffff", "cursor": "red", "cell": [8, 16]});
        assert_eq!(Display::from_json(&given).to_json(), json!({"fg": "#2e3434", "bg": "#ffffff"}));
        assert_eq!(Display::from_json(&json!({"bg": "#fff", "fg": 3})).to_json(), json!({}));
        assert_eq!(Display::from_json(&Value::Null).to_json(), json!({}));
    }
}

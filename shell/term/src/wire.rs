//! Framed mode of the Core's socket: `[channel u32 LE][kind u8][len u32 LE][payload]`.

use std::io::{self, Read};

pub const DATA: u8 = 0;
pub const CREDIT: u8 = 1;
pub const CLOSE: u8 = 2;
pub const RESIZE: u8 = 3;
pub const FOCUS: u8 = 4;
pub const FACTS: u8 = 5;
pub const AUTOMATIC_INPUT: u8 = 6;

const HEADER: usize = 9;
const MAX_PAYLOAD: usize = 16 << 20;

#[derive(Debug, PartialEq)]
pub struct Frame {
    pub channel: u32,
    pub kind: u8,
    pub payload: Vec<u8>,
}

pub fn encode(channel: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER + payload.len());
    out.extend_from_slice(&channel.to_le_bytes());
    out.push(kind);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

pub fn grid(cols: u16, rows: u16) -> [u8; 4] {
    let ([a, b], [c, d]) = (cols.to_le_bytes(), rows.to_le_bytes());
    [a, b, c, d]
}

/// Blocks for one whole frame, however the bytes were split on the way.
pub fn read_frame(from: &mut impl Read) -> io::Result<Frame> {
    let mut h = [0u8; HEADER];
    from.read_exact(&mut h)?;
    let len = u32::from_le_bytes([h[5], h[6], h[7], h[8]]) as usize;
    if len > MAX_PAYLOAD {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "oversized frame"));
    }
    let mut payload = vec![0; len];
    from.read_exact(&mut payload)?;
    Ok(Frame { channel: u32::from_le_bytes([h[0], h[1], h[2], h[3]]), kind: h[4], payload })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct OneByte<'a>(&'a [u8]);
    impl Read for OneByte<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let n = self.0.len().min(buf.len()).min(1);
            buf[..n].copy_from_slice(&self.0[..n]);
            self.0 = &self.0[n..];
            Ok(n)
        }
    }

    #[test]
    fn frames_survive_any_split() {
        let mut bytes = encode(7, DATA, "中".as_bytes());
        bytes.extend(encode(0x01020304, CLOSE, b""));
        let mut from = OneByte(&bytes);
        assert_eq!(read_frame(&mut from).unwrap(), Frame { channel: 7, kind: DATA, payload: "中".into() });
        assert_eq!(read_frame(&mut from).unwrap(), Frame { channel: 0x01020304, kind: CLOSE, payload: vec![] });
        assert!(read_frame(&mut from).is_err());
    }

    #[test]
    fn an_oversized_length_is_refused_before_allocating() {
        let mut bytes = encode(1, DATA, b"");
        bytes[5..9].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(read_frame(&mut &bytes[..]).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }
}

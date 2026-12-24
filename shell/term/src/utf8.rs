//! Terminal output is bytes; a view that takes strings needs characters that
//! were cut between two frames put back together.

#[derive(Default)]
pub struct Utf8Stream {
    carry: Vec<u8>,
}

impl Utf8Stream {
    /// The text that is complete so far. An unfinished character at the end is
    /// kept for the next call; bytes that can never be UTF-8 become U+FFFD.
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.carry.extend_from_slice(bytes);
        let mut text = String::with_capacity(self.carry.len());
        let mut rest = &self.carry[..];
        loop {
            match std::str::from_utf8(rest) {
                Ok(s) => {
                    text.push_str(s);
                    rest = &[];
                    break;
                }
                Err(e) => {
                    let (good, bad) = rest.split_at(e.valid_up_to());
                    text.push_str(std::str::from_utf8(good).unwrap_or_default());
                    match e.error_len() {
                        Some(n) => {
                            text.push('\u{fffd}');
                            rest = &bad[n..];
                        }
                        None => {
                            rest = bad;
                            break;
                        }
                    }
                }
            }
        }
        self.carry = rest.to_vec();
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_split_gives_the_same_text() {
        let text = "a中文字é😀z";
        for cut in 0..=text.len() {
            let mut s = Utf8Stream::default();
            let (a, b) = text.as_bytes().split_at(cut);
            assert_eq!(s.push(a) + &s.push(b), text, "cut at {cut}");
        }
    }

    #[test]
    fn invalid_bytes_do_not_hold_back_what_follows() {
        let mut s = Utf8Stream::default();
        assert_eq!(s.push(b"a\xffb\xe4"), "a\u{fffd}b");
        assert_eq!(s.push(b"x"), "\u{fffd}x");
    }
}

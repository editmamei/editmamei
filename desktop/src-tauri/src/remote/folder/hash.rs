//! What a file is, for the account to know a photo it has already: the SHA-256 of the SHA-256s of its parts, in order.

use sha2::{Digest, Sha256};

/// Connect and its pages count in the same parts.
const PART: usize = 8 * 1024 * 1024;

/// Takes the bytes in pieces of any size.
#[derive(Default)]
pub struct Parts {
    whole: Sha256,
    part: Sha256,
    /// How much of the part there is.
    have: usize,
}

impl Parts {
    pub fn add(&mut self, mut b: &[u8]) {
        while !b.is_empty() {
            let some = b.len().min(PART - self.have);
            self.part.update(&b[..some]);
            self.have += some;
            b = &b[some..];
            if self.have == PART {
                self.end();
            }
        }
    }

    fn end(&mut self) {
        self.whole.update(self.part.finalize_reset());
        self.have = 0;
    }

    pub fn done(mut self) -> String {
        if self.have > 0 {
            self.end();
        }
        let all = self.whole.finalize();
        all.iter().map(|b| format!("{b:02x}")).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hash_is_the_same_however_the_bytes_come() {
        let hex = |b: &[u8]| b.iter().map(|b| format!("{b:02x}")).collect::<String>();
        for n in [0, 1, PART - 1, PART, PART + 1, 2 * PART] {
            let bytes: Vec<u8> = (0..n).map(|i| (i / 251) as u8).collect();
            let mut want = Sha256::new();
            bytes
                .chunks(PART)
                .for_each(|c| want.update(Sha256::digest(c)));
            let want = hex(&want.finalize());
            for piece in [70_001, PART, 3 * PART] {
                let mut parts = Parts::default();
                bytes.chunks(piece).for_each(|c| parts.add(c));
                assert_eq!(parts.done(), want, "{n} by {piece}");
            }
        }
    }
}

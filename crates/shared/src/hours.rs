//! Opening hours at natural sources (`[hours]`): a source made by places that
//! are all closed right now burns weaker. Hours come from the data import
//! (`geo.node_hours`); a source without known hours counts as open.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Hours {
    pub enabled: bool,
    /// Strength of a natural source while its places are closed (0..1 of the
    /// usual one).
    pub closed: f32,
}

impl Default for Hours {
    fn default() -> Self {
        Self {
            enabled: false,
            closed: 0.5,
        }
    }
}

/// Half hours in a week.
pub const SLOTS: u32 = 336;

/// The open half hours of a week, Monday 0:00 local time first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Week([u8; 42]);

impl Week {
    pub fn from_bytes(b: &[u8]) -> Option<Self> {
        Some(Self(b.try_into().ok()?))
    }

    /// 84 hex digits (the lab's graph files).
    pub fn from_hex(s: &str) -> Option<Self> {
        let digits: Option<Vec<u32>> = s.chars().map(|c| c.to_digit(16)).collect();
        let bytes: Vec<u8> = digits?
            .chunks_exact(2)
            .map(|p| (p[0] * 16 + p[1]) as u8)
            .collect();
        Self::from_bytes(&bytes)
    }

    pub fn open(&self, slot: u32) -> bool {
        let s = (slot % SLOTS) as usize;
        self.0[s / 8] >> (s % 8) & 1 == 1
    }

    /// Half hours until it opens (0: open now); `None`: never.
    pub fn opens_in(&self, slot: u32) -> Option<u32> {
        (0..SLOTS).find(|d| self.open(slot + d))
    }
}

impl Hours {
    /// Factor on a natural source's strength in half hour `slot`.
    pub fn factor(&self, week: Option<&Week>, slot: u32) -> f32 {
        match week {
            Some(w) if self.enabled && !w.open(slot) => self.closed.clamp(0.0, 1.0),
            _ => 1.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closed_places_weaken_their_source() {
        // Open Tuesday 12:00-14:00 only (slots 72..76).
        let mut b = [0u8; 42];
        b[9] = 0b1111;
        let w = Week::from_bytes(&b).unwrap();
        assert!(!w.open(71) && w.open(72) && w.open(75) && !w.open(76));
        assert_eq!(w.opens_in(70), Some(2));
        assert_eq!(w.opens_in(76), Some(SLOTS - 4), "next week");
        let on = Hours {
            enabled: true,
            ..Default::default()
        };
        assert_eq!(on.factor(Some(&w), 71), 0.5);
        assert_eq!(on.factor(Some(&w), 72), 1.0);
        assert_eq!(on.factor(None, 71), 1.0, "unknown: open");
        assert_eq!(Hours::default().factor(Some(&w), 71), 1.0, "off");
        let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
        assert_eq!(Week::from_hex(&hex), Some(w));
        assert_eq!(Week::from_hex("zz"), None);
        assert_eq!(Week::from_bytes(&[0; 42]).unwrap().opens_in(5), None);
    }
}

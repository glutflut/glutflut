//! How a permanent source looks on the map: a kit of forms, colours and
//! signs (`[keep] looks`). For show only: no part makes a source stronger or
//! brings points. Parts unlock by level or badge, like the tag lines
//! (`mottos`); the drawings live in the app (`web/src/looks.ts`).
//!
//! A source stores one number: form + colour * 16 + sign * 256, each the
//! part's place in its list (0: the usual one). Lists only ever grow.

pub struct Part {
    pub key: &'static str,
    /// From this level (1-5).
    pub level: u8,
    /// Needs a badge starting with this instead (e.g. `chapter:`).
    pub badge: Option<&'static str>,
}

const fn p(key: &'static str, level: u8) -> Part {
    Part {
        key,
        level,
        badge: None,
    }
}

const fn b(key: &'static str, badge: &'static str) -> Part {
    Part {
        key,
        level: 1,
        badge: Some(badge),
    }
}

/// Drawn per side: flame / crystal, campfire / drop, ...
pub const FORMS: &[Part] = &[
    p("classic", 1),
    p("small", 1),
    p("torch", 2),
    p("spikes", 3),
    p("star", 4),
    p("mountain", 5),
];

/// Within the side's range of colours, so fire stays fire at a glance.
pub const TINTS: &[Part] = &[
    p("classic", 1),
    p("light", 1),
    p("deep", 2),
    p("bright", 3),
    p("rare", 5),
];

pub const SIGNS: &[Part] = &[
    p("none", 1),
    p("star", 1),
    p("heart", 1),
    p("moon", 2),
    p("leaf", 2),
    p("anchor", 3),
    p("key", 3),
    p("fish", 4),
    p("bolt", 4),
    p("crown", 5),
    // Took part in a campaign chapter (whoever won), won one, a full collection.
    b("ribbon", "chapter:"),
    b("cup", "chapter-win:"),
    b("compass", "coll:"),
];

pub fn pack(form: usize, tint: usize, sign: usize) -> Option<u16> {
    (form < FORMS.len() && tint < TINTS.len() && sign < SIGNS.len())
        .then_some((form + tint * 16 + sign * 256) as u16)
}

/// The three parts of a stored number, if it is one.
pub fn parts(look: u16) -> Option<[&'static Part; 3]> {
    let i = look as usize;
    Some([
        FORMS.get(i % 16)?,
        TINTS.get(i / 16 % 16)?,
        SIGNS.get(i / 256)?,
    ])
}

/// May a player at `level` with these badges give a source this look?
pub fn allowed<'a>(look: u16, level: u8, badges: impl Iterator<Item = &'a str> + Clone) -> bool {
    parts(look).is_some_and(|ps| {
        ps.iter().all(|p| match p.badge {
            Some(b) => badges.clone().any(|x| x.starts_with(b)),
            None => level >= p.level,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::iter::empty;

    #[test]
    fn looks_pack_and_unlock_by_level_and_badge() {
        assert!(allowed(0, 1, empty()), "the usual look: always");
        let l = pack(1, 1, 2).unwrap();
        let keys = parts(l).unwrap().map(|p| p.key);
        assert_eq!(keys, ["small", "light", "heart"]);
        assert!(allowed(l, 1, empty()));
        // One locked part locks the look.
        let crown = pack(0, 0, 9).unwrap();
        assert!(!allowed(crown, 4, empty()));
        assert!(allowed(crown, 5, empty()));
        // Taking part is enough for the ribbon, not for the cup.
        let (ribbon, cup) = (pack(0, 0, 10).unwrap(), pack(0, 0, 11).unwrap());
        assert!(!allowed(ribbon, 5, empty()));
        assert!(allowed(ribbon, 1, ["chapter:advent-1"].into_iter()));
        assert!(!allowed(cup, 5, ["chapter:advent-1"].into_iter()));
        assert!(allowed(cup, 1, ["chapter-win:advent-1"].into_iter()));
    }

    #[test]
    fn numbers_outside_the_kit_are_no_look() {
        assert!(pack(FORMS.len(), 0, 0).is_none());
        for l in [FORMS.len(), TINTS.len() * 16, SIGNS.len() * 256, 65_535] {
            assert!(parts(l as u16).is_none());
            assert!(!allowed(l as u16, 5, empty()));
        }
        // Fits the column (smallint) and the packing.
        assert!(FORMS.len() <= 16 && TINTS.len() <= 16 && SIGNS.len() <= 64);
    }
}

//! Permanent sources (Dauerquelle: Glut / Eis,
//! rules `[keep]`). A player turns an own fresh claim into one; it
//! fades to a floor instead of running out, its owner tops it up, and it
//! stays across restarts (`game.keeps`).
//!
//! Privacy: the app gets a random bearer ticket. The source stores only
//! SHA-256("keep:" ticket), the player's slot only SHA-256("slot:" ticket);
//! without the ticket the two can't be linked. Persistence points collect on
//! the source; when it falls they go to a pot (`game.keep_pot`) without place
//! or time, rounded down to tens, until the app redeems the ticket.
//! Campaign starts and ends reset the map: all permanent sources go to the pot.
//! A player has `[keep] per_player` slots (more by level, `per_level`), one
//! per source; the app holds a ticket for each.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use bevy::prelude::*;
use crossbeam_channel::{Receiver, Sender};
use sha2::{Digest, Sha256};

use elements_shared::prelude::*;
use elements_shared::rules::Rules;

use crate::analytics::now_s;
use crate::sim::{ElementSource, GameRules, NodeById, SourceKind};

const SAVE_EVERY_S: f64 = 60.0;
/// How often approvals and reports of images are read.
const IMAGES_EVERY_S: f64 = 60.0;
/// A source gets a new image at most this often.
const IMAGE_GAP_S: f64 = 60.0;
/// More attempts when the stored sources can't be read.
const LOAD_TRIES: u32 = 3;
const POINTS_EVERY_S: f64 = 60.0;
/// Campaign boundaries are read this often.
const RESET_EVERY: Duration = Duration::from_secs(300);
/// Points are paid in steps of this (a value to the point could point back
/// to one source).
pub const POINT_STEP: f32 = 10.0;
/// A player redeems at most this often.
const REDEEM_EVERY_S: f64 = 20.0;
/// Unredeemed points are dropped after this many weeks.
const POT_WEEKS: i64 = 8;

pub type Hash = [u8; 32];
use crate::gateway::keep_images::{self, Pic};

/// What makes a node's `ElementSource` (kind `Keep`) a player's: the ticket
/// hash, wear from enemy claims (`Keep::hit`) and points not paid out yet.
#[derive(Component, Clone, Copy)]
pub struct KeepInfo {
    pub ticket: Hash,
    pub wear: f32,
    pub points: f32,
    /// The find whose emblem it carries (`Source::emblem`), for who takes it.
    pub emblem: i64,
    /// Since which day (`None`: none, or from before this was kept).
    pub emblem_day: Option<i64>,
    /// Linked partner's ticket hash (`[keep] link`).
    pub link: Option<Hash>,
    /// Last boost by a teammate (unix s; memory only).
    pub boosted: f64,
}

/// What collected points pay at `share` (`Keep::paid_share`), and how many of
/// them that uses up: the rest stays on the source.
pub fn pays(points: f32, share: f32) -> (i64, f32) {
    // A hair more: thirds of 30 must make 10.
    let p = payable(points * share + 1e-3);
    (p, (p as f32 / share).min(points))
}

fn hash(prefix: &str, ticket: &str) -> Hash {
    Sha256::digest(format!("{prefix}:{ticket}").as_bytes()).into()
}

/// (source hash, slot hash) of a ticket as the app sends it (32 hex digits).
pub fn hashes(ticket: &str) -> Option<(Hash, Hash)> {
    (ticket.len() == 32 && ticket.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| (hash("keep", ticket), hash("slot", ticket)))
}

/// The mark of a link into another region from the source with this ticket
/// (`[keep] link_keys`): Y binds a link key to it, and can't tell which
/// source it is.
pub fn link_mark(ticket: &str) -> Option<Hash> {
    hashes(ticket).map(|_| hash("mark", ticket))
}

/// A new ticket (128 random bits) and its hashes.
pub fn new_ticket() -> (String, Hash, Hash) {
    let t = format!("{:032x}", rand::random::<u128>());
    let (a, b) = hashes(&t).expect("valid ticket");
    (t, a, b)
}

/// Points as paid: rounded down to `POINT_STEP`.
pub fn payable(points: f32) -> i64 {
    ((points / POINT_STEP).floor() * POINT_STEP).max(0.0) as i64
}

/// A fallen source: points waiting, the week it fell (Monday, days since
/// 1970) and the level of who took it (0: unknown; `None`: nobody did).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Fallen {
    pub points: i64,
    week: i64,
    pub by: Option<u8>,
}

/// An own source as its owner sees it (`kept`): shares of its full strength,
/// and how long it lasts from now at today's pace.
#[derive(serde::Serialize, ts_rs::TS, Clone, Copy, Debug, PartialEq)]
pub struct KeepLook {
    /// Strength now, and what it fades to within `low_in` s (0..1).
    pub now: f32,
    pub low: f32,
    pub low_in: u32,
    /// Below this a claim of the strongest level takes it, in `safe` s
    /// (0: now; absent: never). No `mark`: not told (`[keep] outlook`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mark: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub safe: Option<u32>,
    /// In a ring of the other side: fades faster.
    pub sieged: bool,
}

pub fn look(rules: &Rules, s: &ElementSource, wear: f32, affinity: f32) -> KeepLook {
    let k = &rules.keep;
    let full = k.strength.max(1e-3);
    // Strength in the rule's own scale: without level and aether.
    let scale = (s.mult * s.aether).max(1e-3);
    let speed =
        (rules.source_age(s.faction, 1.0, affinity) * crate::sim::siege_factor(rules, s)).max(1e-3);
    let secs = |age: f32| ((age - s.age).max(0.0) / speed).round() as u32;
    let best = if rules.progression.enabled {
        1.0 + rules.progression.bonus_max
    } else {
        1.0
    };
    // Without `takeover_stronger` any claim takes it.
    let mark = if rules.takeover_stronger {
        rules.claim_strength * rules.takeover_below * best / scale
    } else {
        f32::INFINITY
    };
    let low = k.strength(k.fade_s, wear);
    // The fade is linear: the age at which it gets to `mark`.
    let per_s = (k.strength - k.floor) / k.fade_s.max(1.0);
    let safe = if low >= mark {
        None
    } else if per_s <= 0.0 {
        Some(0)
    } else {
        Some(secs((k.strength - wear - mark) / per_s))
    };
    KeepLook {
        now: (k.strength(s.age, wear) / full).clamp(0.0, 1.0),
        low: (low / full).clamp(0.0, 1.0),
        low_in: secs(k.fade_s),
        mark: k.outlook.then(|| (mark / full).clamp(0.0, 1.0)),
        safe: safe.filter(|_| k.outlook),
        sieged: s.sieged,
    }
}

/// What everyone sees of an emblem: a crest drawn from this number, always the
/// same for a find, without telling which (0: none).
pub fn crest(find: i64) -> u16 {
    if find == 0 {
        return 0;
    }
    let h = Sha256::digest([b"crest:", &find.to_le_bytes()[..]].concat());
    u16::from_le_bytes([h[0], h[1]]).max(1)
}

/// One stored permanent source.
#[derive(Clone)]
struct Row {
    node: i64,
    faction: Faction,
    age: f32,
    built: f32,
    ramp: f32,
    wear: f32,
    mult: f32,
    points: f32,
    ticket: Hash,
    /// Tag line (`mottos`, 0 none).
    motto: u16,
    /// `looks::pack` (0 the usual look).
    look: u16,
    emblem: i64,
    emblem_day: Option<i64>,
    link: Option<Hash>,
}

/// A key to a permanent source for someone else (`game.keep_keys`).
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub struct Key {
    /// The source's ticket hash (zero for a city key).
    pub keep: Hash,
    /// A city key (editor): the junction it opens, for either side.
    pub spot: Option<i64>,
    /// A city key: its batch and the city's label for it.
    pub batch: Option<String>,
    pub label: Option<String>,
    /// `gift`, `bottle`, `ember`, `city`, `link`.
    #[serde(deserialize_with = "crate::remote::de_origin")]
    pub origin: crate::remote::Fixed,
    pub uses: u32,
    /// Unix s.
    pub made: f64,
    pub expires: f64,
    /// A link key (`[keep] link_keys`) in use for a link into another region:
    /// that link's mark (hash of its near end), set at its first claim.
    #[serde(default)]
    pub bound: Option<Hash>,
}

/// A link key bound to a link lasts as long as its source (10 years).
const BOUND_S: f64 = 10.0 * 365.0 * 86_400.0;

fn origin(s: &str) -> &'static str {
    match s {
        "bottle" => "bottle",
        "ember" => "ember",
        "city" => "city",
        "link" => "link",
        _ => "gift",
    }
}

struct Snapshot {
    keeps: Vec<Row>,
    keys: Vec<(Hash, Key)>,
    pot: Vec<(Hash, Fallen)>,
    slots: Vec<(Hash, Hash)>,
    /// Campaign boundary (unix s) the reset was for.
    reset: Option<f64>,
}

enum Msg {
    Save(Snapshot),
    Barrier(Sender<()>),
    /// A source's new image (id, as sent), or none any more.
    Image(Hash, Option<(i64, String)>),
    ImageMoved(Hash, Hash),
    /// Read the images' state again (`pics`).
    Images,
}

#[derive(Resource)]
pub struct Keeps {
    enabled: bool,
    /// Loaded rows, put on the map once the nodes exist.
    pending: Option<Vec<Row>>,
    /// Fallen sources by ticket hash, until the app asks.
    pot: HashMap<Hash, Fallen>,
    /// Player id -> slot hashes (one per permanent source).
    slots: HashMap<Hash, Vec<Hash>>,
    /// Key hash -> key to a source here, for others.
    keys: HashMap<Hash, Key>,
    /// Memory only: last redeem (unix s) and the day of the last release
    /// without a ticket, per player id.
    redeemed: HashMap<Hash, f64>,
    released: HashMap<Hash, i64>,
    /// Memory only: most slots in use on a day (`used`).
    peak: HashMap<Hash, (i64, u32)>,
    last_reset: f64,
    reset_pending: Option<f64>,
    pub dirty: bool,
    save_at: f64,
    points_at: f64,
    tx: Option<crate::writers::LaneTx<Msg>>,
    rx: Option<Receiver<f64>>,
    /// Images by ticket hash: id, approved (`keep_images`), as last read.
    images: HashMap<Hash, (i64, bool)>,
    images_rx: Option<Receiver<Vec<Pic>>>,
    images_read: bool,
    images_at: f64,
    /// Memory only: last image sent per source.
    image_sent: HashMap<Hash, f64>,
    /// Local days of the region (weeks of the pot, releases per day).
    pub clock: crate::clock::Clock,
}

impl Keeps {
    /// Load the region's permanent sources, pot and slots, and start the
    /// writer. Without `[keep]` the stored rows are left alone.
    pub fn new(db: Option<String>, region: String, enabled: bool) -> Self {
        let mut k = Self {
            enabled,
            pending: None,
            pot: HashMap::new(),
            slots: HashMap::new(),
            keys: HashMap::new(),
            redeemed: HashMap::new(),
            released: HashMap::new(),
            peak: HashMap::new(),
            last_reset: 0.0,
            reset_pending: None,
            dirty: false,
            save_at: 0.0,
            points_at: 0.0,
            tx: None,
            rx: None,
            images: HashMap::new(),
            images_rx: None,
            images_read: false,
            images_at: 0.0,
            image_sent: HashMap::new(),
            clock: Default::default(),
        };
        let Some(db) = db.filter(|_| enabled) else {
            return k;
        };
        // A moment without a database mustn't look like "no sources".
        let mut loaded = load(&db, &region);
        for _ in 0..LOAD_TRIES {
            if loaded.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_secs(1));
            loaded = load(&db, &region);
        }
        match loaded {
            Ok((rows, pot, slots, last, keys)) => {
                info!(
                    keeps = rows.len(),
                    pot = pot.len(),
                    slots = slots.len(),
                    keys = keys.len(),
                    "permanent sources loaded"
                );
                k.pending = Some(rows);
                k.pot = pot;
                k.slots = slots;
                k.keys = keys;
                k.last_reset = last;
            }
            Err(e) => {
                // Off until the next load: saving now would delete them all.
                error!(error = %e, "permanent sources: load failed, off; stored ones untouched");
                k.enabled = false;
                return k;
            }
        }
        let (btx, brx) = crossbeam_channel::unbounded();
        let (ptx, prx) = crossbeam_channel::unbounded();
        let key = format!("keeps {region}");
        k.tx = Some(crate::writers::lane(&key, |rx| Writer {
            db,
            region,
            rx,
            boundaries: btx,
            pics: ptx,
            check_at: Instant::now(),
        }));
        k.rx = Some(brx);
        k.images_rx = Some(prx);
        k
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    /// The player's slots in use.
    pub fn slots(&self, player: &Hash) -> &[Hash] {
        self.slots.get(player).map_or(&[], Vec::as_slice)
    }

    /// The city's day at `now` (days since 1970).
    pub fn today(&self, now: f64) -> i64 {
        self.clock.day(now)
    }

    /// Slots in use, for `Keep::paid_share`: the day's most, so that sources
    /// cashed in one after the other don't pay more each time.
    pub fn used(&mut self, player: &Hash) -> u32 {
        let now = self.slots(player).len() as u32;
        let day = self.clock.day(now_s());
        self.peak.retain(|_, p| p.0 == day);
        let p = self.peak.entry(*player).or_insert((day, 0));
        p.1 = p.1.max(now);
        p.1
    }

    pub fn add_slot(&mut self, player: Hash, slot: Hash) {
        self.slots.entry(player).or_default().push(slot);
        self.dirty = true;
    }

    /// Free the slot if it is this ticket's.
    pub fn clear_slot_if(&mut self, player: &Hash, slot: &Hash) {
        if let Some(v) = self.slots.get_mut(player) {
            if let Some(i) = v.iter().position(|s| s == slot) {
                v.swap_remove(i);
                self.dirty = true;
            }
            if v.is_empty() {
                self.slots.remove(player);
            }
        }
    }

    /// Free the slots whose tickets the app doesn't have (lost device),
    /// keeping those in `known`: once a day. Their sources stay until they
    /// fall or expire.
    pub fn release(&mut self, player: Hash, day: i64, known: &[Hash]) -> bool {
        if self.released.get(&player) == Some(&day) {
            return false;
        }
        self.released.insert(player, day);
        if let Some(v) = self.slots.get_mut(&player) {
            let before = v.len();
            v.retain(|s| known.contains(s));
            self.dirty |= v.len() != before;
            if v.is_empty() {
                self.slots.remove(&player);
            }
        }
        true
    }

    /// May this player redeem now?
    pub fn redeem_ok(&mut self, player: Hash, now: f64) -> bool {
        if self
            .redeemed
            .get(&player)
            .is_some_and(|&t| now - t < REDEEM_EVERY_S)
        {
            return false;
        }
        self.redeemed.insert(player, now);
        true
    }

    /// `pending`, `approved` or `none`; not known before the first read.
    pub fn image_state(&self, keep: &Hash) -> Option<&'static str> {
        match self.images.get(keep) {
            Some((_, true)) => Some("approved"),
            Some(_) => Some("pending"),
            None => self.images_read.then_some("none"),
        }
    }

    /// A new image for the source (none: remove it); false: too soon.
    pub fn set_image(&mut self, keep: Hash, image: Option<String>, now: f64) -> bool {
        let Some(tx) = &self.tx else { return false };
        let Some(image) = image else {
            self.images.remove(&keep);
            let _ = tx.send(Msg::Image(keep, None));
            return true;
        };
        self.image_sent.retain(|_, t| now - *t < IMAGE_GAP_S);
        if self.image_sent.contains_key(&keep) {
            return false;
        }
        self.image_sent.insert(keep, now);
        let id = rand::random_range(1..i64::MAX);
        self.images.insert(keep, (id, false));
        let _ = tx.send(Msg::Image(keep, Some((id, image))));
        true
    }

    /// The source moved and has a new ticket: its image goes along.
    pub fn image_moved(&mut self, from: &Hash, to: Hash) {
        if let (Some(i), Some(tx)) = (self.images.remove(from), &self.tx) {
            self.images.insert(to, i);
            let _ = tx.send(Msg::ImageMoved(*from, to));
        }
    }

    /// Points of a fallen source into the pot; `by`: the level of who took it.
    pub fn pot_add(&mut self, ticket: Hash, points: f32, by: Option<u8>) {
        let week = crate::score::week_of(self.clock.day(now_s()));
        let e = self.pot.entry(ticket).or_default();
        e.points += payable(points);
        e.week = week;
        e.by = by;
        self.dirty = true;
    }

    /// Take a fallen source's points.
    pub fn pot_take(&mut self, ticket: &Hash) -> Option<Fallen> {
        let p = self.pot.remove(ticket)?;
        self.dirty = true;
        Some(p)
    }

    /// Loaded sources are on the map (a region just woken has them a frame later).
    pub fn restored(&self) -> bool {
        self.pending.is_none()
    }

    /// The valid key with this hash (uses left, not expired).
    pub fn key(&self, h: &Hash, now: f64) -> Option<&Key> {
        self.keys.get(h).filter(|k| k.uses > 0 && k.expires > now)
    }

    /// A claim went through the key: one use less.
    pub fn use_key(&mut self, h: &Hash) {
        if let Some(k) = self.keys.get_mut(h) {
            k.uses = k.uses.saturating_sub(1);
            self.dirty = true;
        }
    }

    /// A key of `origin` to the source with ticket hash `keep` was made since `t`.
    pub fn made_since(&self, keep: &Hash, origin: &str, t: f64) -> bool {
        self.keys
            .values()
            .any(|k| k.keep == *keep && k.origin == origin && k.made > t)
    }

    pub fn add_key(&mut self, h: Hash, key: Key) {
        self.keys.insert(h, key);
        self.dirty = true;
    }

    /// Unused link keys of the source with ticket hash `keep`.
    pub fn open_link_keys(&self, keep: &Hash, now: f64) -> usize {
        self.keys
            .values()
            .filter(|k| {
                k.origin == "link"
                    && k.keep == *keep
                    && k.bound.is_none()
                    && k.uses > 0
                    && k.expires > now
            })
            .count()
    }

    /// `n` new link keys to the source `keep`, good for `days` unused.
    pub fn mint_link_keys(&mut self, keep: &Hash, n: u32, now: f64, days: f32) -> Vec<String> {
        (0..n)
            .map(|_| {
                let (t, h, _) = new_ticket();
                self.add_key(
                    h,
                    Key {
                        keep: *keep,
                        origin: "link",
                        uses: 1,
                        made: now,
                        expires: now + f64::from(days) * 86_400.0,
                        ..Default::default()
                    },
                );
                t
            })
            .collect()
    }

    /// Use up the unused link key `h` of the source `keep` (a link here);
    /// false if it isn't one. It stays a week for `made_since`.
    pub fn take_link_key(&mut self, h: &Hash, keep: &Hash, now: f64) -> bool {
        match self.keys.get_mut(h) {
            Some(k)
                if k.origin == "link"
                    && k.keep == *keep
                    && k.bound.is_none()
                    && k.uses > 0
                    && k.expires > now =>
            {
                k.uses = 0;
                k.expires = now;
                self.dirty = true;
                true
            }
            _ => false,
        }
    }

    /// A claim from another region through link key `h` (valid, see [`key`]):
    /// an unused one binds to that link (`mark`), a bound one opens only for
    /// its own link. Other keys pass.
    pub fn bind_link_key(&mut self, h: &Hash, mark: Option<&Hash>, now: f64) -> bool {
        let Some(k) = self.keys.get_mut(h) else {
            return false;
        };
        if k.origin != "link" {
            return true;
        }
        let Some(mark) = mark else {
            return false;
        };
        match k.bound {
            Some(b) => b == *mark,
            None => {
                k.bound = Some(*mark);
                k.expires = now + BOUND_S;
                self.dirty = true;
                true
            }
        }
    }

    /// The city withdrew a batch of its keys (editor).
    pub fn drop_batch(&mut self, batch: &str) {
        let n = self.keys.len();
        self.keys.retain(|_, k| k.batch.as_deref() != Some(batch));
        self.dirty |= self.keys.len() != n;
    }

    /// A recovery code moved a player to a new id.
    pub fn rekey(&mut self, old: &Hash, new: Hash) {
        if let Some(s) = self.slots.remove(old) {
            self.slots.insert(new, s);
        }
    }

    pub fn forget(&mut self, id: &Hash) {
        if self.slots.remove(id).is_some() {
            self.dirty = true;
        }
    }

    /// Keys whose source is gone, and expired ones (a week late: one gift
    /// per source and week), go.
    fn prune_keys(
        keys: &mut HashMap<Hash, Key>,
        tickets: &std::collections::HashSet<Hash>,
        now: f64,
    ) {
        keys.retain(|_, k| {
            // A city key opens a junction, not a source.
            (k.spot.is_some() || tickets.contains(&k.keep))
                && k.expires.max(k.made + 7.0 * 86_400.0) > now
        });
    }

    fn save(&mut self, keeps: Vec<Row>, reset: Option<f64>) {
        self.dirty = false;
        let Some(tx) = &self.tx else { return };
        // Sorted by key, not in placing order: rows of `game.keeps` and
        // `game.keep_slots` written side by side mustn't line up.
        let mut keeps = keeps;
        keeps.sort_by_key(|r| r.node);
        // Keys go with their source; used up or expired ones go now (a gift
        // stays a week after expiry: one per source and week).
        let now = now_s();
        let tickets: std::collections::HashSet<Hash> = keeps.iter().map(|r| r.ticket).collect();
        Self::prune_keys(&mut self.keys, &tickets, now);
        let mut keys: Vec<(Hash, Key)> = self.keys.iter().map(|(h, k)| (*h, k.clone())).collect();
        keys.sort_by_key(|k| k.0);
        let old = crate::score::week_of(self.clock.day(now_s())) - 7 * POT_WEEKS;
        self.pot.retain(|_, p| p.week > old);
        let mut pot: Vec<(Hash, Fallen)> = self.pot.iter().map(|(h, p)| (*h, *p)).collect();
        pot.sort_by_key(|p| p.0);
        let mut slots: Vec<(Hash, Hash)> = self
            .slots
            .iter()
            .flat_map(|(a, v)| v.iter().map(|b| (*a, *b)))
            .collect();
        slots.sort();
        let _ = tx.send(Msg::Save(Snapshot {
            keeps,
            keys,
            pot,
            slots,
            reset,
        }));
    }

    /// Write now and wait (shutdown).
    fn save_wait(&mut self, keeps: Vec<Row>) -> bool {
        let reset = self.reset_pending.take();
        self.save(keeps, reset);
        let Some(tx) = &self.tx else { return true };
        let (ack, done) = crossbeam_channel::bounded(1);
        tx.send(Msg::Barrier(ack)).is_ok() && done.recv_timeout(Duration::from_secs(10)).is_ok()
    }
}

/// Put loaded permanent sources on the map (once the nodes exist).
pub fn restore(
    mut commands: Commands,
    mut keeps: ResMut<Keeps>,
    node_by_id: Res<NodeById>,
    rules: Res<GameRules>,
) {
    let Some(rows) = keeps.pending.take() else {
        return;
    };
    let mut lost = 0;
    let mut taken = std::collections::HashSet::new();
    for r in rows {
        // The graph changed under it (no successor, or two moved onto one
        // junction): points to the pot.
        let Some(&e) = node_by_id.get(&r.node).filter(|e| taken.insert(**e)) else {
            keeps.pot_add(r.ticket, r.points, None);
            lost += 1;
            continue;
        };
        commands.entity(e).insert((
            ElementSource {
                faction: r.faction,
                life: Some(f32::INFINITY),
                age: r.age,
                strength: rules.0.keep.strength(r.age, r.wear)
                    * r.mult
                    * elements_shared::rules::Rules::ramp_factor(r.ramp, r.built),
                ramp: r.ramp,
                built: r.built,
                by: None,
                mult: r.mult,
                newcomer: false,
                kind: SourceKind::Keep,
                supply: 1.0,
                motto: r.motto,
                look: r.look,
                emblem: r.emblem,
                // Known once `keep_images` is read (`tick`).
                image: 0,
                sieged: false,
                linked: r.link.is_some(),
                aether: 1.0,
            },
            KeepInfo {
                ticket: r.ticket,
                wear: r.wear,
                points: r.points,
                emblem: r.emblem,
                emblem_day: r.emblem_day,
                link: r.link,
                boosted: 0.0,
            },
        ));
    }
    if lost > 0 {
        warn!(lost, "permanent sources on unknown nodes");
    }
}

/// Fallen and expired sources to the pot, points while standing, campaign
/// resets, and saving.
pub fn tick(
    mut commands: Commands,
    mut keeps: ResMut<Keeps>,
    rules: Res<GameRules>,
    stop: Res<crate::Stop>,
    scores: Option<Res<crate::score::Scores>>,
    mut q: Query<(Entity, &GeoNode, &mut KeepInfo, Option<&mut ElementSource>)>,
    mut done: Local<bool>,
) {
    if !keeps.enabled || keeps.pending.is_some() || *done {
        return;
    }
    let now = now_s();
    // Taken over, given up or expired: the source is no longer a Keep.
    let mut fallen = Vec::new();
    let mut won = Vec::new();
    for (e, _, k, s) in &q {
        if s.is_none_or(|s| s.kind != SourceKind::Keep) {
            // Another claim stands there now: someone took it.
            let by = s
                .filter(|s| s.life.is_some())
                .map(|s| match (s.by, scores.as_deref()) {
                    (Some(slot), Some(sc)) if rules.0.progression.enabled => sc.xp(slot).1,
                    _ => 0,
                });
            keeps.pot_add(k.ticket, k.points, by);
            if by.is_some() && k.emblem != 0 {
                won.push((e, k.emblem));
            }
            commands.entity(e).remove::<KeepInfo>();
            fallen.push(k.ticket);
        }
    }
    // The emblem passes to the claim that took it.
    for (e, emblem) in won {
        if let Ok((.., Some(mut s))) = q.get_mut(e) {
            s.emblem = emblem;
        }
    }
    // Their partners lose the link.
    if !fallen.is_empty() {
        for (_, _, mut k, s) in &mut q {
            if k.link.is_some_and(|l| fallen.contains(&l)) {
                k.link = None;
                if let Some(mut s) = s {
                    s.linked = false;
                }
                keeps.dirty = true;
            }
        }
    }
    // Approved images onto their sources (also when one was just removed).
    if rules.0.keep.images {
        if now >= keeps.images_at {
            keeps.images_at = now + IMAGES_EVERY_S;
            if let Some(tx) = &keeps.tx {
                let _ = tx.send(Msg::Images);
            }
        }
        let read = keeps.images_rx.as_ref().and_then(|r| r.try_iter().last());
        if let Some(v) = read {
            keeps.images_read = true;
            keeps.images = v.into_iter().map(|(h, id, ok)| (h, (id, ok))).collect();
        }
        for (_, _, k, s) in &mut q {
            let want = keeps
                .images
                .get(&k.ticket)
                .filter(|i| i.1)
                .map_or(0, |i| i.0);
            if let Some(mut s) = s.filter(|s| s.kind == SourceKind::Keep && s.image != want) {
                s.image = want;
            }
        }
    }
    if now >= keeps.points_at {
        let first = keeps.points_at == 0.0;
        keeps.points_at = now + POINTS_EVERY_S;
        if !first {
            let per = rules.0.keep.points_per_h * (POINTS_EVERY_S / 3600.0) as f32;
            for (_, _, mut k, s) in &mut q {
                if s.is_some_and(|s| s.kind == SourceKind::Keep) {
                    k.points += per;
                }
            }
        }
    }
    // A campaign started or ended since the last reset: a clean field.
    let boundary = keeps.rx.as_ref().and_then(|rx| rx.try_iter().last());
    let mut gone = std::collections::HashSet::new();
    if let Some(b) = boundary.filter(|&b| b > keeps.last_reset) {
        let mut n = 0;
        for (e, _, k, s) in &q {
            let Some(s) = s.filter(|s| s.kind == SourceKind::Keep) else {
                continue;
            };
            // Strong ones stay (`[keep] survive`).
            let strong = rules.0.keep.survive > 0.0
                && rules.0.keep.strength(s.age, k.wear) >= rules.0.keep.survive;
            if strong {
                continue;
            }
            keeps.pot_add(k.ticket, k.points, None);
            commands
                .entity(e)
                .remove::<KeepInfo>()
                .remove::<ElementSource>();
            gone.insert(k.ticket);
            n += 1;
        }
        for (_, _, mut k, s) in &mut q {
            if k.link.is_some_and(|l| gone.contains(&l)) {
                k.link = None;
                if let Some(mut s) = s {
                    s.linked = false;
                }
            }
        }
        keeps.last_reset = b;
        keeps.reset_pending = Some(b);
        keeps.dirty = true;
        info!(n, "campaign boundary: permanent sources reset");
    }
    // Without those just reset (the commands run later). The strong ones must be
    // in: what a save doesn't list loses its image and keys.
    let rows = |q: &Query<(Entity, &GeoNode, &mut KeepInfo, Option<&mut ElementSource>)>| {
        q.iter()
            .filter(|(_, _, k, _)| !gone.contains(&k.ticket))
            .filter_map(|(_, g, k, s)| {
                let s = s.filter(|s| s.kind == SourceKind::Keep)?;
                Some(Row {
                    node: g.id,
                    faction: s.faction,
                    age: s.age,
                    built: s.built,
                    ramp: s.ramp,
                    wear: k.wear,
                    mult: s.mult,
                    points: k.points,
                    ticket: k.ticket,
                    motto: s.motto,
                    look: s.look,
                    emblem: s.emblem,
                    emblem_day: k.emblem_day,
                    link: k.link,
                })
            })
            .collect::<Vec<_>>()
    };
    use std::sync::atomic::Ordering::Relaxed;
    if crate::gateway::SHUTDOWN.load(Relaxed) || stop.0.load(Relaxed) {
        *done = true;
        let ok = keeps.save_wait(rows(&q));
        info!(written = ok, "permanent sources saved");
        return;
    }
    // Every minute (ages and points move on), at once after a reset.
    if keeps.reset_pending.is_some() || now >= keeps.save_at {
        keeps.save_at = now + SAVE_EVERY_S;
        let reset = keeps.reset_pending.take();
        keeps.save(rows(&q), reset);
    }
}

type Loaded = (
    Vec<Row>,
    HashMap<Hash, Fallen>,
    HashMap<Hash, Vec<Hash>>,
    f64,
    HashMap<Hash, Key>,
);

fn load(db: &str, region: &str) -> Result<Loaded, Box<dyn std::error::Error>> {
    let mut c = crate::db::connect(db)?;
    let h = |v: Vec<u8>| <Hash>::try_from(v).ok();
    let moves = crate::db::node_moves(&mut c, region);
    let moved = |n: i64| moves.get(&n).copied().unwrap_or(n);
    let rows = c
        .query(
            "SELECT node_id, faction, age_s, built_s, ramp_s, wear, mult, points, ticket, motto, link, look, emblem, \
                    (emblem_day - DATE '1970-01-01')::int \
             FROM game.keeps WHERE region = $1",
            &[&region],
        )?
        .into_iter()
        .filter_map(|r| {
            Some(Row {
                node: moved(r.get(0)),
                faction: Faction::parse(r.get(1)).unwrap_or(Faction::Fire),
                age: r.get(2),
                built: r.get(3),
                ramp: r.get(4),
                wear: r.get(5),
                mult: r.get(6),
                points: r.get(7),
                ticket: h(r.get(8))?,
                motto: r
                    .get::<_, Option<&str>>(9)
                    .and_then(elements_shared::mottos::parse)
                    .unwrap_or(0),
                link: r.get::<_, Option<Vec<u8>>>(10).and_then(h),
                look: r.get::<_, i16>(11).max(0) as u16,
                emblem: r.get(12),
                emblem_day: r.get::<_, Option<i32>>(13).map(i64::from),
            })
        })
        .collect();
    let pot = c
        .query(
            "SELECT ticket, points, (week - DATE '1970-01-01')::int, by_level FROM game.keep_pot WHERE region = $1",
            &[&region],
        )?
        .into_iter()
        .filter_map(|r| {
            Some((
                h(r.get(0))?,
                Fallen {
                    points: i64::from(r.get::<_, i32>(1)),
                    week: i64::from(r.get::<_, i32>(2)),
                    by: r.get::<_, Option<i16>>(3).map(|l| l.clamp(0, 100) as u8),
                },
            ))
        })
        .collect();
    let mut slots: HashMap<Hash, Vec<Hash>> = HashMap::new();
    for r in c.query(
        "SELECT id, slot FROM game.keep_slots WHERE region = $1",
        &[&region],
    )? {
        if let (Some(id), Some(s)) = (h(r.get(0)), h(r.get(1))) {
            slots.entry(id).or_default().push(s);
        }
    }
    let last = c
        .query_opt(
            "SELECT extract(epoch FROM at)::float8 FROM game.keep_resets WHERE region = $1",
            &[&region],
        )?
        .map_or(0.0, |r| r.get(0));
    let keys = c
        .query(
            "SELECT key, keep, origin, uses, extract(epoch FROM made)::float8, extract(epoch FROM expires)::float8, \
             spot, batch, label, bound FROM game.keep_keys WHERE region = $1",
            &[&region],
        )?
        .into_iter()
        .filter_map(|r| {
            Some((
                h(r.get(0))?,
                Key {
                    keep: match r.get::<_, Option<Vec<u8>>>(1) {
                        Some(k) => h(k)?,
                        None => Hash::default(),
                    },
                    spot: r.get::<_, Option<i64>>(6).map(moved),
                    batch: r.get(7),
                    label: r.get(8),
                    origin: origin(r.get(2)),
                    uses: r.get::<_, i32>(3).max(0) as u32,
                    made: r.get(4),
                    expires: r.get(5),
                    bound: r.get::<_, Option<Vec<u8>>>(9).and_then(h),
                },
            ))
        })
        .collect();
    Ok((rows, pot, slots, last, keys))
}

/// The latest campaign start or end that has passed (weather days don't count).
fn boundary(c: &mut postgres::Client, region: &str) -> Result<Option<f64>, postgres::Error> {
    Ok(c.query_one(
        "SELECT extract(epoch FROM max(b))::float8 FROM ( \
           SELECT min(starts) AS b FROM game.chapters WHERE region = $1 AND kind IS NULL AND status = 'published' GROUP BY campaign \
           UNION ALL \
           SELECT max(ends) FROM game.chapters WHERE region = $1 AND kind IS NULL AND status = 'published' GROUP BY campaign \
         ) x WHERE b <= now()",
        &[&region],
    )?
    .get(0))
}

/// `purge`: also delete the images of sources that are gone.
fn write(
    c: &mut postgres::Client,
    region: &str,
    s: &Snapshot,
    purge: bool,
) -> Result<(), postgres::Error> {
    let mut t = c.transaction()?;
    t.execute("DELETE FROM game.keeps WHERE region = $1", &[&region])?;
    let k = &s.keeps;
    let nodes: Vec<i64> = k.iter().map(|r| r.node).collect();
    let factions: Vec<&str> = k.iter().map(|r| r.faction.as_str()).collect();
    let col = |f: fn(&Row) -> f32| k.iter().map(f).collect::<Vec<f32>>();
    let tickets: Vec<&[u8]> = k.iter().map(|r| &r.ticket[..]).collect();
    let mottos: Vec<Option<String>> = k
        .iter()
        .map(|r| elements_shared::mottos::key_of(r.motto).map(String::from))
        .collect();
    let emblems: Vec<i64> = k.iter().map(|r| r.emblem).collect();
    let emblem_days: Vec<Option<i32>> = k.iter().map(|r| r.emblem_day.map(|d| d as i32)).collect();
    let looks: Vec<i16> = k.iter().map(|r| r.look as i16).collect();
    let links: Vec<Option<&[u8]>> = k.iter().map(|r| r.link.as_ref().map(|l| &l[..])).collect();
    t.execute(
        "INSERT INTO game.keeps (region, node_id, faction, age_s, built_s, ramp_s, wear, mult, points, ticket, motto, link, look, emblem, emblem_day) \
         SELECT $1, n, f, a, b, r, w, m, p, tk, mo, li, lo, em, DATE '1970-01-01' + ed FROM unnest($2::int8[], $3::text[], $4::real[], $5::real[], \
           $6::real[], $7::real[], $8::real[], $9::real[], $10::bytea[], $11::text[], $12::bytea[], $13::int2[], $14::int8[], $15::int4[]) AS x(n, f, a, b, r, w, m, p, tk, mo, li, lo, em, ed)",
        &[
            &region,
            &nodes,
            &factions,
            &col(|r| r.age),
            &col(|r| r.built),
            &col(|r| r.ramp),
            &col(|r| r.wear),
            &col(|r| r.mult),
            &col(|r| r.points),
            &tickets,
            &mottos,
            &links,
            &looks,
            &emblems,
            &emblem_days,
        ],
    )?;
    if purge {
        keep_images::purge(&mut t, region, &tickets)?;
    }
    t.execute("DELETE FROM game.keep_pot WHERE region = $1", &[&region])?;
    let pt: Vec<&[u8]> = s.pot.iter().map(|p| &p.0[..]).collect();
    let pp: Vec<i32> = s.pot.iter().map(|p| p.1.points as i32).collect();
    let pw: Vec<i32> = s.pot.iter().map(|p| p.1.week as i32).collect();
    let pb: Vec<Option<i16>> = s.pot.iter().map(|p| p.1.by.map(i16::from)).collect();
    t.execute(
        "INSERT INTO game.keep_pot (region, ticket, points, week, by_level) \
         SELECT $1, tk, p, DATE '1970-01-01' + w, b \
         FROM unnest($2::bytea[], $3::int4[], $4::int4[], $5::int2[]) AS x(tk, p, w, b)",
        &[&region, &pt, &pp, &pw, &pb],
    )?;
    t.execute("DELETE FROM game.keep_slots WHERE region = $1", &[&region])?;
    let si: Vec<&[u8]> = s.slots.iter().map(|p| &p.0[..]).collect();
    let ss: Vec<&[u8]> = s.slots.iter().map(|p| &p.1[..]).collect();
    // A new player's row may not be written yet: that slot follows next time.
    t.execute(
        "INSERT INTO game.keep_slots (region, id, slot) \
         SELECT $1, i, s FROM unnest($2::bytea[], $3::bytea[]) AS x(i, s) \
         WHERE EXISTS (SELECT 1 FROM game.players p WHERE p.id = x.i)",
        &[&region, &si, &ss],
    )?;
    t.execute("DELETE FROM game.keep_keys WHERE region = $1", &[&region])?;
    let kk: Vec<&[u8]> = s.keys.iter().map(|k| &k.0[..]).collect();
    let kp: Vec<Option<&[u8]>> = s
        .keys
        .iter()
        .map(|k| k.1.spot.is_none().then_some(&k.1.keep[..]))
        .collect();
    let kn: Vec<Option<i64>> = s.keys.iter().map(|k| k.1.spot).collect();
    let kb: Vec<Option<&str>> = s.keys.iter().map(|k| k.1.batch.as_deref()).collect();
    let kl: Vec<Option<&str>> = s.keys.iter().map(|k| k.1.label.as_deref()).collect();
    let ko: Vec<&str> = s.keys.iter().map(|k| k.1.origin).collect();
    let ku: Vec<i32> = s.keys.iter().map(|k| k.1.uses as i32).collect();
    let km: Vec<f64> = s.keys.iter().map(|k| k.1.made).collect();
    let ke: Vec<f64> = s.keys.iter().map(|k| k.1.expires).collect();
    let kd: Vec<Option<&[u8]>> = s
        .keys
        .iter()
        .map(|k| k.1.bound.as_ref().map(|b| &b[..]))
        .collect();
    t.execute(
        "INSERT INTO game.keep_keys (key, region, keep, origin, uses, made, expires, spot, batch, label, bound) \
         SELECT k, $1, p, o, u, to_timestamp(m), to_timestamp(e), n, b, l, d \
         FROM unnest($2::bytea[], $3::bytea[], $4::text[], $5::int4[], $6::float8[], $7::float8[], \
                     $8::int8[], $9::text[], $10::text[], $11::bytea[]) AS x(k, p, o, u, m, e, n, b, l, d)",
        &[&region, &kk, &kp, &ko, &ku, &km, &ke, &kn, &kb, &kl, &kd],
    )?;
    if let Some(at) = s.reset {
        t.execute(
            "INSERT INTO game.keep_resets (region, at) VALUES ($1, to_timestamp($2)) \
             ON CONFLICT (region) DO UPDATE SET at = EXCLUDED.at",
            &[&region, &at],
        )?;
    }
    t.commit()
}

/// The region's keep writer (a lane on the shared writer threads): saves the
/// newest snapshot, and checks the campaign boundary every `RESET_EVERY`.
struct Writer {
    db: String,
    region: String,
    rx: Receiver<Msg>,
    boundaries: Sender<f64>,
    pics: Sender<Vec<Pic>>,
    check_at: Instant,
}

impl crate::writers::Lane for Writer {
    fn run(&mut self, pg: &mut crate::writers::Db) -> bool {
        let db = Some(self.db.as_str());
        if Instant::now() >= self.check_at {
            self.check_at = Instant::now() + RESET_EVERY;
            if let Some(c) = pg.get(db) {
                match boundary(c, &self.region) {
                    Ok(Some(b)) => {
                        if self.boundaries.send(b).is_err() {
                            return false;
                        }
                    }
                    Ok(None) => {}
                    Err(e) => pg.failed(db, "keeps: campaign boundary", &crate::db::detail(&e)),
                }
            }
        }
        // Only the newest snapshot matters; barriers after it is written.
        let mut save: Option<Snapshot> = None;
        let mut acks = Vec::new();
        let mut images = Vec::new();
        let mut read = false;
        let open = loop {
            match self.rx.try_recv() {
                Ok(Msg::Save(n)) => {
                    let reset = save.as_ref().and_then(|s| s.reset).or(n.reset);
                    save = Some(Snapshot { reset, ..n });
                }
                Ok(Msg::Barrier(a)) => acks.push(a),
                Ok(Msg::Images) => read = true,
                Ok(m) => images.push(m),
                Err(crossbeam_channel::TryRecvError::Empty) => break true,
                Err(crossbeam_channel::TryRecvError::Disconnected) => break false,
            }
        };
        // Images first; then no clearing up with this save, which may be older
        // than the source of an image.
        let purge = images.is_empty();
        for m in images {
            let Some(c) = pg.get(db) else { continue };
            let r = &self.region;
            let res = match &m {
                Msg::Image(h, Some((id, data))) => match keep_images::process(data) {
                    Some(jpeg) => keep_images::store(c, r, h, *id, &jpeg),
                    None => keep_images::remove(c, r, h),
                },
                Msg::Image(h, None) => keep_images::remove(c, r, h),
                Msg::ImageMoved(from, to) => keep_images::rename(c, r, from, to),
                _ => Ok(()),
            };
            if let Err(e) = res {
                pg.failed(db, "keep images", &crate::db::detail(&e));
            }
        }
        if let Some(s) = save {
            if let Some(c) = pg.get(db) {
                if let Err(e) = write(c, &self.region, &s, purge) {
                    pg.failed(db, "keeps write", &crate::db::detail(&e));
                }
            }
        }
        if read {
            if let Some(c) = pg.get(db) {
                match keep_images::list(c, &self.region) {
                    Ok(v) => {
                        let _ = self.pics.send(v);
                    }
                    Err(e) => pg.failed(db, "keep images", &crate::db::detail(&e)),
                }
            }
        }
        for a in acks {
            let _ = a.send(());
        }
        open
    }

    fn due(&self) -> Option<Instant> {
        Some(self.check_at)
    }
}

#[cfg(test)]
mod tests {
    use bevy::ecs::system::RunSystemOnce;

    use super::*;
    use crate::sim::expire_sources;
    use crate::testkit::*;

    #[test]
    fn link_keys_are_used_once_and_bind_to_one_link() {
        let mut k = Keeps::new(None, "test".into(), true);
        let (_, a, _) = new_ticket();
        let (_, other, _) = new_ticket();
        let now = 1_000_000.0;
        let keys = k.mint_link_keys(&a, 2, now, 7.0);
        assert_eq!(keys.len(), 2);
        assert_eq!(k.open_link_keys(&a, now), 2);
        let h0 = hashes(&keys[0]).unwrap().0;
        let h1 = hashes(&keys[1]).unwrap().0;
        // A link here: only for its own source, once.
        assert!(!k.take_link_key(&h0, &other, now), "key of another source");
        assert!(k.take_link_key(&h0, &a, now));
        assert!(!k.take_link_key(&h0, &a, now), "used up");
        assert_eq!(k.open_link_keys(&a, now), 1);
        // A used key still counts as made today (one new key a day).
        assert!(k.made_since(&a, "link", now - 86_400.0));
        // A link into another region: bound at the first claim, then only that link.
        let m1 = link_mark(&keys[1]).unwrap();
        let m2 = [7u8; 32];
        assert!(!k.bind_link_key(&h1, None, now), "no mark");
        assert!(k.bind_link_key(&h1, Some(&m1), now));
        assert!(k.bind_link_key(&h1, Some(&m1), now + 10.0));
        assert!(!k.bind_link_key(&h1, Some(&m2), now + 20.0), "another link");
        assert_eq!(k.open_link_keys(&a, now), 0, "bound keys are not unused");
        assert!(
            !k.take_link_key(&h1, &a, now),
            "a bound key can't link here"
        );
        // Unused keys expire.
        let late = k.mint_link_keys(&a, 1, now, 7.0);
        assert_eq!(k.open_link_keys(&a, now + 8.0 * 86_400.0), 0);
        let hl = hashes(&late[0]).unwrap().0;
        assert!(!k.take_link_key(&hl, &a, now + 8.0 * 86_400.0));
    }

    #[test]
    fn gift_keys_count_down_and_expire() {
        let mut k = Keeps::new(None, "test".into(), true);
        let (_, kh, _) = new_ticket();
        let (_, src, _) = new_ticket();
        let now = 1_000_000.0;
        k.add_key(
            kh,
            Key {
                keep: src,
                origin: "gift",
                uses: 2,
                made: now,
                expires: now + 100.0,
                ..Default::default()
            },
        );
        assert!(k.made_since(&src, "gift", now - 1.0));
        assert!(!k.made_since(&src, "bottle", now - 1.0));
        assert_eq!(k.key(&kh, now).map(|x| x.keep), Some(src));
        k.use_key(&kh);
        assert!(k.key(&kh, now).is_some());
        k.use_key(&kh);
        assert!(k.key(&kh, now).is_none(), "used up");
        k.use_key(&kh);
        assert_eq!(k.keys[&kh].uses, 0);
        k.keys.get_mut(&kh).unwrap().uses = 1;
        assert!(k.key(&kh, now + 101.0).is_none(), "expired");
    }

    #[test]
    fn city_keys_outlive_the_sources_check() {
        let mut k = Keeps::new(None, "test".into(), true);
        let now = 1_000_000.0;
        let key = |spot: Option<i64>, keep: Hash| Key {
            keep,
            spot,
            origin: if spot.is_some() { "city" } else { "gift" },
            uses: 3,
            made: now,
            expires: now + 86_400.0,
            ..Default::default()
        };
        let (_, city, _) = new_ticket();
        let (_, gone, _) = new_ticket();
        let (_, src, _) = new_ticket();
        k.add_key(city, key(Some(7), Hash::default()));
        k.add_key(gone, key(None, new_ticket().1));
        Keeps::prune_keys(&mut k.keys, &[src].into_iter().collect(), now);
        assert!(k.keys.contains_key(&city), "no source behind a city key");
        assert!(!k.keys.contains_key(&gone), "its source is gone");
        Keeps::prune_keys(&mut k.keys, &Default::default(), now + 9.0 * 86_400.0);
        assert!(k.keys.is_empty(), "expired");
    }

    fn rules() -> Rules {
        let mut r = Rules::default();
        r.keep.enabled = true;
        r.keep.expire_s = 10_000.0;
        r
    }

    /// A line of 3 nodes, natural fire at 1 and water at 3, with a water
    /// permanent source at node 2 as `restore` puts it.
    fn with_keep(r: &Rules) -> (World, Entity) {
        let (n, e) = line(3, 100.0, &[(1, "fire_source"), (3, "water_source")]);
        let mut w = world(r.clone(), n, e);
        let mut k = Keeps::new(None, "test".into(), true);
        k.pending = Some(vec![row(2, 0.0)]);
        w.insert_resource(k);
        w.insert_resource(crate::Stop(Default::default()));
        w.run_system_once(restore).unwrap();
        let e = ent(&w, 2);
        (w, e)
    }

    fn row(node: i64, points: f32) -> Row {
        Row {
            node,
            faction: Faction::Water,
            age: 0.0,
            built: 0.0,
            ramp: 0.0,
            wear: 0.0,
            mult: 1.0,
            points,
            ticket: [node as u8; 32],
            motto: 0,
            look: 0,
            emblem: 0,
            emblem_day: None,
            link: None,
        }
    }

    struct Forward(Receiver<Msg>, Sender<Msg>);

    impl crate::writers::Lane for Forward {
        fn run(&mut self, _: &mut crate::writers::Db) -> bool {
            loop {
                match self.0.try_recv() {
                    Ok(m) => drop(self.1.send(m)),
                    Err(crossbeam_channel::TryRecvError::Empty) => return true,
                    Err(crossbeam_channel::TryRecvError::Disconnected) => return false,
                }
            }
        }
    }

    /// The save at a campaign boundary lists the strong sources (without that
    /// their images and link keys were deleted), and not the reset ones.
    #[test]
    fn strong_sources_keep_image_and_keys_at_a_boundary() {
        let mut r = rules();
        r.keep.survive = 0.6;
        let (n, e) = line(3, 100.0, &[]);
        let mut w = world(r, n, e);
        let mut k = Keeps::new(None, "test".into(), true);
        let mut weak = row(3, 0.0);
        weak.age = 9_000_000.0;
        weak.wear = 1.0;
        k.pending = Some(vec![row(2, 0.0), weak]);
        let now = now_s();
        k.mint_link_keys(&[2; 32], 1, now, 7.0);
        let (sink, saved) = crossbeam_channel::unbounded();
        let (btx, brx) = crossbeam_channel::unbounded();
        k.tx = Some(crate::writers::lane("test-boundary", |rx| {
            Forward(rx, sink)
        }));
        k.rx = Some(brx);
        btx.send(now).unwrap();
        w.insert_resource(k);
        w.insert_resource(crate::Stop(Default::default()));
        w.run_system_once(restore).unwrap();
        w.run_system_once(tick).unwrap();
        let s = loop {
            if let Msg::Save(s) = saved.recv_timeout(Duration::from_secs(5)).unwrap() {
                break s;
            }
        };
        assert!(s.reset.is_some());
        assert_eq!(s.keeps.iter().map(|r| r.node).collect::<Vec<_>>(), [2]);
        assert_eq!(s.keys.len(), 1);
    }

    #[test]
    fn many_sources_share_the_income_of_two() {
        let k = elements_shared::rules::Rules::default().keep;
        assert_eq!(k.paid_share(6), 1.0, "off");
        let k = elements_shared::hinterland::Keep { paid: 2, ..k };
        assert_eq!((k.paid_share(0), k.paid_share(2)), (1.0, 1.0));
        assert_eq!(k.paid_share(4), 0.5);
        // Full, in steps of ten, the rest stays.
        assert_eq!(pays(34.0, 1.0), (30, 30.0));
        let (p, spent) = pays(34.0, k.paid_share(6));
        assert_eq!(p, 10);
        assert!((spent - 30.0).abs() < 0.01);
        assert_eq!(pays(15.0, 0.5), (0, 0.0));
        // Cashing in a fallen one doesn't raise the share of the next.
        let mut keeps = Keeps::new(None, "r".into(), true);
        let me = [1; 32];
        for i in 0..6 {
            keeps.add_slot(me, [i; 32]);
        }
        assert_eq!(keeps.used(&me), 6);
        keeps.clear_slot_if(&me, &[0; 32]);
        assert_eq!(keeps.used(&me), 6);
    }

    fn strength(w: &World, e: Entity) -> Option<f32> {
        w.get::<ElementSource>(e).map(|s| s.strength)
    }

    #[test]
    fn keep_fades_to_its_floor_and_wears() {
        let r = rules(); // 0.8 -> 0.2 over 3600 s
        let (mut w, e) = with_keep(&r);
        assert_eq!(strength(&w, e), Some(0.8));
        let s = *w.get::<ElementSource>(e).unwrap();
        assert_eq!((s.kind, s.faction), (SourceKind::Keep, Faction::Water));
        let id = w.register_system(expire_sources);
        let near = |a: Option<f32>, b: f32| (a.unwrap() - b).abs() < 1e-3;
        advance(&mut w, 1800.0);
        w.run_system(id).unwrap();
        assert!(near(strength(&w, e), 0.5));
        for _ in 0..3 {
            advance(&mut w, 1800.0);
            w.run_system(id).unwrap();
            assert!(near(strength(&w, e), 0.2));
        }
        w.get_mut::<KeepInfo>(e).unwrap().wear = 0.15;
        advance(&mut w, 1.0);
        w.run_system(id).unwrap();
        assert!(near(strength(&w, e), 0.05));
        // worn below the floor: 0, but still standing
        w.get_mut::<KeepInfo>(e).unwrap().wear = 0.5;
        advance(&mut w, 1.0);
        w.run_system(id).unwrap();
        assert_eq!(strength(&w, e), Some(0.0));
        // a top-up restores it
        w.get_mut::<KeepInfo>(e).unwrap().wear = 0.0;
        w.get_mut::<ElementSource>(e).unwrap().top_up(1.0);
        advance(&mut w, 1.0);
        w.run_system(id).unwrap();
        assert!(near(strength(&w, e), 0.8));
    }

    #[test]
    fn keep_expires_without_a_top_up_and_pays_into_the_pot() {
        let r = rules();
        let (mut w, e) = with_keep(&r);
        let exp = w.register_system(expire_sources);
        let kt = w.register_system(tick);
        w.run_system(kt).unwrap();
        // points while standing: 10 per hour, a minute's worth per round
        w.resource_mut::<Keeps>().points_at = 1.0;
        w.run_system(kt).unwrap();
        let p = w.get::<KeepInfo>(e).unwrap().points;
        assert!((p - 10.0 / 60.0).abs() < 1e-5);
        w.get_mut::<KeepInfo>(e).unwrap().points = 25.0;
        advance(&mut w, 9_999.0);
        w.run_system(exp).unwrap();
        assert!(strength(&w, e).is_some());
        advance(&mut w, 1.0);
        w.run_system(exp).unwrap();
        assert!(w.get::<ElementSource>(e).is_none());
        w.run_system(kt).unwrap();
        assert!(w.get::<KeepInfo>(e).is_none());
        let mut k = w.resource_mut::<Keeps>();
        let f = k.pot_take(&[2; 32]).unwrap();
        assert_eq!((f.points, f.by), (20, None), "nobody took it");
        assert_eq!(k.pot_take(&[2; 32]), None);
    }

    #[test]
    fn taken_over_keep_goes_to_the_pot() {
        let r = rules();
        let (mut w, e) = with_keep(&r);
        let claim = ElementSource::claim(
            &r,
            Faction::Fire,
            SourceKind::Claim,
            100.0,
            None,
            1.0,
            false,
            0.0,
        );
        w.get_mut::<KeepInfo>(e).unwrap().points = 14.0;
        w.entity_mut(e).insert(claim);
        w.run_system_once(tick).unwrap();
        assert!(w.get::<KeepInfo>(e).is_none());
        assert_eq!(w.get::<ElementSource>(e).unwrap().faction, Faction::Fire);
        let f = w.resource_mut::<Keeps>().pot_take(&[2; 32]).unwrap();
        assert_eq!((f.points, f.by), (10, Some(0)), "taken, level unknown");
    }

    #[test]
    fn an_emblem_passes_to_the_claim_that_takes_the_source() {
        let r = rules();
        let (mut w, e) = with_keep(&r);
        w.get_mut::<KeepInfo>(e).unwrap().emblem = 77;
        let t = w.register_system(tick);
        w.run_system(t).unwrap();
        // Fire takes it.
        let claim = ElementSource::claim(
            &r,
            Faction::Fire,
            SourceKind::Claim,
            540.0,
            Some(1),
            1.0,
            false,
            0.0,
        );
        w.entity_mut(e).insert(claim);
        w.run_system(t).unwrap();
        assert_eq!(w.get::<ElementSource>(e).unwrap().emblem, 77);
        assert!(w.get::<KeepInfo>(e).is_none());
        assert_eq!(crest(77), crest(77));
        assert_ne!(crest(77), crest(78));
        assert_eq!(crest(0), 0);
    }

    #[test]
    fn restore_on_a_lost_node_pays_into_the_pot() {
        let r = rules();
        let (mut w, _) = with_keep(&r);
        let mut worn = row(2, 0.0);
        worn.wear = 0.3;
        worn.age = 3600.0;
        w.resource_mut::<Keeps>().pending = Some(vec![worn, row(77, 33.0)]);
        w.run_system_once(restore).unwrap();
        // faded and worn: 0.2 - 0.3 -> 0
        assert_eq!(strength(&w, ent(&w, 2)), Some(0.0));
        assert_eq!(w.get::<KeepInfo>(ent(&w, 2)).unwrap().wear, 0.3);
        let f = w.resource_mut::<Keeps>().pot_take(&[77; 32]).unwrap();
        assert_eq!((f.points, f.by), (30, None));
    }

    #[test]
    fn look_tells_when_it_can_be_taken() {
        // 0.8 -> 0.2 in 3600 s; taken below 0.8 * 0.5 = 0.4, i.e. after 2400 s.
        let mut r = rules();
        (r.claim_strength, r.takeover_below) = (0.8, 0.5);
        r.takeover_stronger = true;
        r.progression.enabled = false;
        let (mut w, e) = with_keep(&r);
        let l = look(&r, w.get::<ElementSource>(e).unwrap(), 0.0, 0.0);
        assert_eq!((l.now, l.low_in, l.safe), (1.0, 3600, Some(2400)));
        assert!((l.mark.unwrap() - 0.5).abs() < 1e-5 && (l.low - 0.25).abs() < 1e-5);
        // It agrees with the rule a claim is checked by.
        let exp = w.register_system(expire_sources);
        let holds = |w: &World| {
            let s = w.get::<ElementSource>(e).unwrap();
            s.holds(&r, s.strength, r.claim_strength)
        };
        advance(&mut w, 2390.0);
        w.run_system(exp).unwrap();
        assert!(holds(&w));
        assert_eq!(look(&r, w.get(e).unwrap(), 0.0, 0.0).safe, Some(10));
        advance(&mut w, 20.0);
        w.run_system(exp).unwrap();
        assert!(!holds(&w));
        assert_eq!(look(&r, w.get(e).unwrap(), 0.0, 0.0).safe, Some(0));
        // A high floor is never taken; the strongest level takes it sooner.
        let mut high = r.clone();
        high.keep.floor = 0.5;
        assert_eq!(look(&high, w.get(e).unwrap(), 0.0, 0.0).safe, None);
        r.progression.enabled = true;
        r.progression.bonus_max = 0.15;
        let mut s = *w.get::<ElementSource>(e).unwrap();
        s.age = 0.0;
        assert_eq!(look(&r, &s, 0.0, 0.0).safe, Some(2040));
        s.sieged = true;
        r.siege.keep_factor = 4.0;
        assert_eq!(look(&r, &s, 0.0, 0.0).safe, Some(510));
        // `ELEMENTS_STEER_OFF`: only the strength, nothing to hurry back for.
        crate::actions::no_steering(&mut r);
        let l = look(&r, &s, 0.0, 0.0);
        assert_eq!((l.now, l.mark, l.safe), (1.0, None, None));
    }

    #[test]
    fn failed_load_leaves_the_stored_ones_alone() {
        let db = "postgres://nobody@127.0.0.1:1/none?connect_timeout=1";
        let k = Keeps::new(Some(db.into()), "test".into(), true);
        assert!(!k.enabled(), "off");
        assert!(k.tx.is_none(), "nothing is written");
    }

    #[test]
    fn tickets_hash_apart_and_pay_in_steps() {
        let (t, a, b) = new_ticket();
        assert_eq!(hashes(&t), Some((a, b)));
        assert_ne!(a, b);
        assert!(hashes("xyz").is_none());
        assert_eq!(payable(39.9), 30);
        assert_eq!(payable(-1.0), 0);
    }

    #[test]
    fn release_once_a_day() {
        let mut k = Keeps::new(None, "test".into(), true);
        let p = [1u8; 32];
        k.add_slot(p, [2u8; 32]);
        k.add_slot(p, [3u8; 32]);
        // The app still has the ticket of slot 3: only slot 2 goes.
        assert!(k.release(p, 10, &[[3u8; 32]]));
        assert_eq!(k.slots(&p), &[[3u8; 32]]);
        assert!(!k.release(p, 10, &[]));
        assert!(k.release(p, 11, &[]));
        assert!(k.slots(&p).is_empty());
    }
}

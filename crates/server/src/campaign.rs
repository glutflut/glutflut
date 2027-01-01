//! Campaigns: chapters on
//! weekends (`game.chapters`), each a race between the sides towards a goal.
//! Only totals per side are stored (`game.chapter_progress`); taking part is
//! a badge (`chapter:<key>`), winning one more (`chapter-win:<key>`).
//! A worker thread reads the chapters every few minutes and writes progress,
//! so the tick never waits for the database.

use std::time::{Duration, Instant};

use bevy::prelude::*;
use crossbeam_channel::{Receiver, Sender};
use serde::Serialize;

use elements_shared::prelude::*;
use elements_shared::weather::WeatherDay;

const RELOAD: Duration = Duration::from_secs(300);
/// Weather: a failed forecast is tried again after this long.
const WEATHER_RETRY: Duration = Duration::from_secs(1800);
const SAVE_EVERY_S: f64 = 30.0;
/// A chapter's end found later than this (a restart over it): no snapshot,
/// the state has moved on. Room for a region just woken to settle first
/// (`sim::Settle`, at most 2 minutes).
pub(crate) const SNAPSHOT_LATE_S: f64 = 300.0;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Debug, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
#[ts(rename = "ChapterGoal")]
pub enum Goal {
    Claims,
    Fronts,
    Finds,
    Points,
    /// Hold area (ha) with players' sources on the border; progress is the
    /// most a side held at once.
    Area,
    /// Hold the chapter's junctions (`nodes`): progress is how many a side
    /// holds now; who holds more at the end wins.
    Hold,
    /// "Wie ist es hier?" cards answered by the side.
    Moods,
    /// The longest thread a side had (m, what counts of it; `[thread]`).
    Thread,
    /// Minutes in which the side's longest thread had `thread_m` or more.
    Threadtime,
}

impl Goal {
    pub(crate) fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "claims" => Self::Claims,
            "fronts" => Self::Fronts,
            "finds" => Self::Finds,
            "points" => Self::Points,
            "area" => Self::Area,
            "hold" => Self::Hold,
            "moods" => Self::Moods,
            "thread" => Self::Thread,
            "threadtime" => Self::Threadtime,
            _ => return None,
        })
    }
}

#[derive(Clone, Serialize, ts_rs::TS)]
pub struct Chapter {
    pub key: String,
    pub campaign: String,
    /// `{lang: {title, text}}`
    #[ts(type = "Record<string, { title: string; text: string }>")]
    pub names: serde_json::Value,
    #[serde(skip)]
    pub starts: f64,
    #[serde(skip)]
    pub ends: f64,
    pub goal: Goal,
    /// Targets of fire and water (the same in a campaign).
    pub target: i64,
    pub target_water: i64,
    /// Threadtime: a thread of at least this (m).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub thread_m: Option<i32>,
    /// `weather:<kind>` for a weather day (the app names it), else a campaign.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<String>,
    /// Hold: the junctions (geo.nodes ids) and where they are ([lon, lat]).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, type = "number[]")]
    pub nodes: Vec<i64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, type = "Array<[number, number]>")]
    pub at: Vec<[f64; 2]>,
    /// The story: `{lang: {intro, fire, water, tie}}` (all optional); the
    /// intro when it starts, the ending for the outcome when it ends.
    #[serde(skip_serializing_if = "serde_json::Value::is_null")]
    #[ts(
        optional,
        type = "Record<string, { intro?: string; fire?: string; water?: string; tie?: string }>"
    )]
    pub story: serde_json::Value,
}

/// A news flash of the region (`game.notices`) or of the operator for many
/// (`game.broadcasts`), shown while it runs.
#[derive(Clone, PartialEq, Serialize, Debug, ts_rs::TS)]
pub struct Notice {
    pub id: i64,
    /// `{lang: {title, text}}`
    #[ts(type = "Record<string, { title: string; text: string }>")]
    pub names: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub url: Option<String>,
}

/// A question of the city (`game.questions`), asked while it runs.
#[derive(Clone, PartialEq, Serialize, Debug, ts_rs::TS)]
pub struct Question {
    pub id: i64,
    /// `{lang: question}`
    #[ts(type = "Record<string, string>")]
    pub names: serde_json::Value,
    /// `[{lang: answer}]`, 2 to 4.
    #[ts(type = "Record<string, string>[]")]
    pub answers: serde_json::Value,
    /// Only near here (lon, lat), within `radius_m`; absent: anywhere.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub at: Option<[f64; 2]>,
    pub radius_m: i32,
}

/// First side to its target wins; if neither got there, after the end the
/// one closer to its target (cross-multiplied); a tie has no winner.
pub(crate) fn decide(
    progress: [i64; 2],
    reached: [Option<f64>; 2],
    targets: [i64; 2],
    ended: bool,
) -> Option<Faction> {
    let side = |i: usize| {
        if i == 0 {
            Faction::Fire
        } else {
            Faction::Water
        }
    };
    match reached {
        // Both at the same moment (threads are looked at together): as if neither had.
        [Some(a), Some(b)] if a != b => Some(side(usize::from(b < a))),
        [Some(_), None] => Some(Faction::Fire),
        [None, Some(_)] => Some(Faction::Water),
        [None, None] | [Some(_), Some(_)] if ended => {
            let f = progress[0] * targets[1].max(1);
            let w = progress[1] * targets[0].max(1);
            (f != w).then(|| side(usize::from(w > f)))
        }
        _ => None,
    }
}

impl Chapter {
    fn target_of(&self, i: usize) -> i64 {
        if i == 0 {
            self.target
        } else {
            self.target_water
        }
    }

    /// Campaign chapters give badges; weather days (daily) don't.
    pub fn badges(&self) -> bool {
        self.kind.is_none()
    }
}

/// The campaign of many regions (`network.rs`) with this region's race.
#[derive(Clone)]
pub struct Net {
    pub id: i64,
    pub chapter: Chapter,
    pub progress: [i64; 2],
    pub reached: [Option<f64>; 2],
}

impl Net {
    pub fn winner(&self, now: f64) -> Option<Faction> {
        let c = &self.chapter;
        let t = [c.target, c.target_water];
        decide(self.progress, self.reached, t, now >= c.ends)
    }
}

/// What the worker read; our own count is never older.
fn take_net(net: &mut Option<Net>, changed: &mut bool, mut new: Option<Net>) {
    if let (Some(a), Some(b)) = (&net, &mut new) {
        if a.id == b.id {
            for i in 0..2 {
                b.progress[i] = b.progress[i].max(a.progress[i]);
                b.reached[i] = a.reached[i].or(b.reached[i]);
            }
        }
    }
    *changed |= net.is_some() || new.is_some();
    *net = new;
}

/// A side's longest thread (`m` of it count) goes into a thread goal's race;
/// `secs`: time not yet a full minute. Did the race change, did it count?
fn spin(
    (ch, progress, reached): (&Chapter, &mut [i64; 2], &mut [Option<f64>; 2]),
    secs: &mut f64,
    i: usize,
    m: f32,
    dt: f64,
    now: f64,
) -> (bool, bool) {
    if now < ch.starts || now >= ch.ends || m <= 0.0 {
        return (false, false);
    }
    let value = match ch.goal {
        Goal::Thread => progress[i].max(m as i64),
        Goal::Threadtime if ch.thread_m.is_some_and(|x| m >= x as f32) => {
            *secs += dt;
            let min = (*secs / 60.0).floor();
            *secs -= min * 60.0;
            progress[i] + min as i64
        }
        _ => return (false, false),
    };
    let changed = value > progress[i];
    progress[i] = value;
    if value >= ch.target_of(i) && reached[i].is_none() {
        reached[i] = Some(now);
    }
    (changed, true)
}

/// An approved phrase of a running campaign (`game.campaign_mottos`).
#[derive(Clone, Debug)]
pub struct CityMotto {
    pub num: u16,
    /// None: both sides.
    pub side: Option<Faction>,
    /// `{lang: text}`
    pub names: serde_json::Value,
}

/// What the worker read.
struct Loaded {
    chapter: Option<Chapter>,
    net: Option<Net>,
    progress: [i64; 2],
    reached: [Option<f64>; 2],
    /// Finished chapters of this region and their winners.
    past: Vec<(String, Faction)>,
    /// Today's weather (stored once a day).
    weather: Option<WeatherDay>,
    /// The latest campaign start or end that has passed (unix s).
    boundary: Option<f64>,
    /// The latest campaign start that has passed (unix s).
    start: Option<f64>,
    mottos: Vec<CityMotto>,
    periods: Vec<(f64, f64)>,
    /// Campaigns of the region: slug, first start, last end.
    campaigns: Vec<(String, f64, f64)>,
    /// Notices running now.
    notices: Vec<Notice>,
    questions: Vec<Question>,
}

struct Save {
    key: String,
    progress: [i64; 2],
    reached: [Option<f64>; 2],
    /// Hold: the value is replaced, not raised.
    hold: bool,
}

/// Junction ids per side (owned, or contested: front).
#[derive(Default, Debug, PartialEq)]
pub struct Sides {
    pub fire: Vec<i64>,
    pub water: Vec<i64>,
    pub front: Vec<i64>,
}

/// The region when a campaign chapter ended (`game.chapter_snapshots`).
#[derive(Debug, PartialEq)]
struct Snapshot {
    key: String,
    taken_at: f64,
    winner: Option<Faction>,
    progress: [i64; 2],
    sides: Sides,
    /// Hold: `[{node, side}]` in the chapter's order.
    hold: Option<serde_json::Value>,
}

/// To the campaign worker.
enum Out {
    Save(Save),
    Net(Box<Net>),
    Snapshot(Box<Snapshot>),
}

#[derive(Resource)]
pub struct Campaign {
    /// The current or next chapter.
    pub chapter: Option<Chapter>,
    pub progress: [i64; 2],
    /// Unix seconds when a side reached the target.
    pub reached: [Option<f64>; 2],
    pub past: Vec<(String, Faction)>,
    /// Today's weather, if known (the weather rule and the app's display).
    pub weather: Option<WeatherDay>,
    /// The latest campaign start or end that has passed (unix s): levels
    /// start again there (`Scores::campaign_reset`), as permanent sources do.
    pub boundary: Option<f64>,
    /// The latest campaign start that has passed (unix s): the levels start
    /// again there (`Scores::campaign_reset`), not at an end.
    pub start: Option<f64>,
    /// Approved phrases of the running campaign(s).
    pub mottos: Vec<CityMotto>,
    /// Campaigns of the region, first start to last end (unix s): streak
    /// weeks outside them pause.
    pub periods: Vec<(f64, f64)>,
    /// The same with the campaign's slug (finds bound to a campaign).
    pub campaigns: Vec<(String, f64, f64)>,
    /// News flashes running now.
    pub notices: Vec<Notice>,
    /// The notices changed: send them to the apps.
    pub notices_changed: bool,
    /// The city's questions running now.
    pub questions: Vec<Question>,
    pub questions_changed: bool,
    /// The campaign of many regions, beside the chapter.
    pub net: Option<Net>,
    pub net_changed: bool,
    net_dirty: bool,
    net_finished: Option<i64>,
    /// Seconds of a thread goal not yet a minute: the chapter's, the other's.
    thread_s: [[f64; 2]; 2],
    /// The chapter whose end was handled (winner badges).
    finished: Option<String>,
    /// The chapter whose end snapshot was sent.
    snapped: Option<String>,
    dirty: bool,
    /// Something to send to the apps.
    pub changed: bool,
    save_at: f64,
    tx: Option<crate::writers::LaneTx<Out>>,
    rx: Option<Receiver<Loaded>>,
}

impl Campaign {
    pub fn spawn(
        db: Option<String>,
        region: String,
        rule: elements_shared::weather::Weather,
    ) -> Self {
        let mut c = Self {
            chapter: None,
            progress: [0; 2],
            reached: [None; 2],
            past: Vec::new(),
            weather: None,
            boundary: None,
            start: None,
            mottos: Vec::new(),
            periods: Vec::new(),
            campaigns: Vec::new(),
            notices: Vec::new(),
            notices_changed: false,
            questions: Vec::new(),
            questions_changed: false,
            net: None,
            net_changed: false,
            net_dirty: false,
            net_finished: None,
            thread_s: [[0.0; 2]; 2],
            finished: None,
            snapped: None,
            dirty: false,
            changed: false,
            save_at: 0.0,
            tx: None,
            rx: None,
        };
        let Some(db) = db else { return c };
        let (load_tx, load_rx) = crossbeam_channel::unbounded();
        let key = format!("campaign {region}");
        c.tx = Some(crate::writers::lane(&key, |saves| Worker {
            db,
            region,
            saves,
            out: load_tx,
            rule,
            fetched_at: None,
            reload_at: Instant::now(),
        }));
        c.rx = Some(load_rx);
        c
    }

    /// The chapter running at `now`.
    pub fn active(&self, now: f64) -> Option<&Chapter> {
        self.chapter
            .as_ref()
            .filter(|c| c.starts <= now && now < c.ends)
    }

    /// Slugs of the campaigns running at `now` (first start to last end).
    pub fn running(&self, now: f64) -> Vec<String> {
        self.campaigns
            .iter()
            .filter(|(_, s, e)| *s <= now && now < *e)
            .map(|(c, _, _)| c.clone())
            .collect()
    }

    /// Is `ch` the first chapter of its campaign? Levels start again there
    /// (`Scores::campaign_reset`), so the apps say so.
    pub fn resets(&self, ch: &Chapter) -> bool {
        ch.kind.is_none()
            && self
                .campaigns
                .iter()
                .any(|(c, s, _)| *c == ch.campaign && (s - ch.starts).abs() < 1.0)
    }

    /// Count `n` for `faction` if the running chapter's goal is `goal`.
    /// Returns the chapter key when it counted and gives badges.
    pub fn add(&mut self, faction: Faction, goal: Goal, n: i64, now: f64) -> Option<String> {
        let ch = self.active(now).filter(|c| c.goal == goal && n > 0)?;
        let i = faction.index();
        let (key, target) = (ch.badges().then(|| ch.key.clone()), ch.target_of(i));
        self.progress[i] += n;
        if self.progress[i] >= target && self.reached[i].is_none() {
            self.reached[i] = Some(now);
        }
        self.dirty = true;
        self.changed = true;
        key
    }

    /// The same for the campaign of many regions; both may count a claim.
    pub fn net_add(&mut self, faction: Faction, goal: Goal, n: i64, now: f64) -> Option<String> {
        let net = self.net.as_mut().filter(|x| {
            let c = &x.chapter;
            c.goal == goal && n > 0 && c.starts <= now && now < c.ends
        })?;
        let i = faction.index();
        net.progress[i] += n;
        if net.progress[i] >= net.chapter.target_of(i) && net.reached[i].is_none() {
            net.reached[i] = Some(now);
        }
        (self.net_dirty, self.net_changed) = (true, true);
        Some(net.chapter.key.clone())
    }

    /// It just ended (once): its key and winner.
    pub fn net_end(&mut self, now: f64) -> Option<(String, Option<Faction>)> {
        let net = self.net.as_ref()?;
        if now < net.chapter.ends || self.net_finished == Some(net.id) {
            return None;
        }
        let (id, key, w) = (net.id, net.chapter.key.clone(), net.winner(now));
        self.net_finished = Some(id);
        if let Some(w) = w {
            self.past.push((key.clone(), w));
        }
        self.net_changed = true;
        self.save(now, true);
        Some((key, w))
    }

    /// A side's longest thread now, `dt` s after the last look: into both
    /// slots. Returns the keys where it counted (participation badges).
    pub fn threads(&mut self, faction: Faction, m: f32, dt: f64, now: f64) -> Vec<String> {
        let i = faction.index();
        let mut keys = Vec::new();
        if let Some(ch) = &self.chapter {
            let race = (ch, &mut self.progress, &mut self.reached);
            let (changed, counts) = spin(race, &mut self.thread_s[0][i], i, m, dt, now);
            self.dirty |= changed;
            self.changed |= changed;
            keys.extend((counts && ch.badges()).then(|| ch.key.clone()));
        }
        if let Some(n) = &mut self.net {
            let race = (&n.chapter, &mut n.progress, &mut n.reached);
            let (changed, counts) = spin(race, &mut self.thread_s[1][i], i, m, dt, now);
            self.net_dirty |= changed;
            self.net_changed |= changed;
            keys.extend(counts.then(|| n.chapter.key.clone()));
        }
        keys
    }

    /// Area held now (ha, players' blocks only): the side's best counts.
    /// Returns the chapter key when it counted (participation badges).
    pub fn hold(&mut self, faction: Faction, ha: f64, now: f64) -> Option<String> {
        let ch = self
            .active(now)
            .filter(|c| c.goal == Goal::Area && ha > 0.0)?;
        let i = faction.index();
        let (key, target) = (ch.badges().then(|| ch.key.clone()), ch.target_of(i));
        let ha = ha.floor() as i64;
        if ha > self.progress[i] {
            self.progress[i] = ha;
            self.dirty = true;
            self.changed = true;
        }
        if self.progress[i] >= target && self.reached[i].is_none() {
            self.reached[i] = Some(now);
            self.dirty = true;
            self.changed = true;
        }
        key
    }

    /// Hold: how many of the chapter's junctions each side holds now.
    pub fn held(&mut self, n: [i64; 2], now: f64) {
        let on = self.active(now).is_some_and(|c| c.goal == Goal::Hold);
        if on && n != self.progress {
            self.progress = n;
            self.dirty = true;
            self.changed = true;
        }
    }

    /// The running hold chapter's junctions.
    pub fn hold_nodes(&self, now: f64) -> Option<&[i64]> {
        self.active(now)
            .filter(|c| c.goal == Goal::Hold)
            .map(|c| c.nodes.as_slice())
    }

    /// A claim on one of the hold chapter's junctions: its key (badge).
    pub fn hold_claim(&self, node: i64, now: f64) -> Option<String> {
        self.active(now)
            .filter(|c| c.goal == Goal::Hold && c.badges() && c.nodes.contains(&node))
            .map(|c| c.key.clone())
    }

    /// First side to the target; after the end, else the one closer to its target.
    pub fn winner(&self, now: f64) -> Option<Faction> {
        let ch = self.chapter.as_ref()?;
        decide(
            self.progress,
            self.reached,
            [ch.target, ch.target_water],
            now >= ch.ends,
        )
    }

    /// Take what the worker read (our own progress is never older).
    pub fn poll(&mut self) {
        let Some(rx) = &self.rx else { return };
        while let Ok(l) = rx.try_recv() {
            let same = matches!((&self.chapter, &l.chapter), (Some(a), Some(b)) if a.key == b.key);
            // Hold counts what is held now: ours is the live one.
            let hold = l.chapter.as_ref().is_some_and(|c| c.goal == Goal::Hold);
            if same {
                for i in 0..2 {
                    if !hold {
                        self.progress[i] = self.progress[i].max(l.progress[i]);
                    }
                    self.reached[i] = self.reached[i].or(l.reached[i]);
                }
            } else {
                self.progress = l.progress;
                self.reached = l.reached;
            }
            self.chapter = l.chapter;
            take_net(&mut self.net, &mut self.net_changed, l.net);
            self.past = l.past;
            self.weather = l.weather.or(self.weather);
            self.boundary = l.boundary.or(self.boundary);
            self.start = l.start.or(self.start);
            self.mottos = l.mottos;
            self.periods = l.periods;
            self.campaigns = l.campaigns;
            if self.notices != l.notices {
                self.notices = l.notices;
                self.notices_changed = true;
            }
            if self.questions != l.questions {
                self.questions = l.questions;
                self.questions_changed = true;
            }
            self.changed = true;
        }
    }

    pub fn save(&mut self, now: f64, force: bool) {
        if !(self.dirty || self.net_dirty) || (!force && now < self.save_at) {
            return;
        }
        self.save_at = now + SAVE_EVERY_S;
        if std::mem::take(&mut self.net_dirty) {
            if let (Some(tx), Some(n)) = (&self.tx, &self.net) {
                let _ = tx.send(Out::Net(Box::new(n.clone())));
            }
        }
        if !std::mem::take(&mut self.dirty) {
            return;
        }
        if let (Some(tx), Some(ch)) = (&self.tx, &self.chapter) {
            let _ = tx.send(Out::Save(Save {
                key: ch.key.clone(),
                progress: self.progress,
                reached: self.reached,
                hold: ch.goal == Goal::Hold,
            }));
        }
    }

    /// The chapter just ended (once): its key and winner (for badges: only
    /// campaign chapters).
    pub fn take_end(&mut self, now: f64) -> Option<(String, Option<Faction>)> {
        let ch = self.chapter.as_ref()?;
        if now < ch.ends || self.finished.as_deref() == Some(ch.key.as_str()) {
            return None;
        }
        let (key, badges) = (ch.key.clone(), ch.badges());
        self.finished = Some(key.clone());
        let w = self.winner(now).filter(|_| badges);
        if let Some(w) = w {
            self.past.push((key.clone(), w));
        }
        self.save(now, true);
        self.changed = true;
        Some((key, w))
    }

    /// A campaign chapter that ended moments ago wants its snapshot (once;
    /// the caller then collects the sides).
    pub fn snapshot_due(&self, now: f64) -> bool {
        self.chapter.as_ref().is_some_and(|c| {
            c.badges()
                && now >= c.ends
                && now - c.ends < SNAPSHOT_LATE_S
                && self.snapped.as_deref() != Some(c.key.as_str())
        })
    }

    fn snap(
        &self,
        now: f64,
        sides: Sides,
        owner: impl Fn(i64) -> Option<Faction>,
    ) -> Option<Snapshot> {
        let ch = self.chapter.as_ref()?;
        let hold = (ch.goal == Goal::Hold).then(|| {
            ch.nodes
                .iter()
                .map(|&n| serde_json::json!({ "node": n, "side": owner(n).map(Faction::as_str) }))
                .collect()
        });
        Some(Snapshot {
            key: ch.key.clone(),
            taken_at: now,
            winner: self.winner(now),
            progress: self.progress,
            sides,
            hold,
        })
    }

    /// Store the region as it is at the chapter's end (once, see `snapshot_due`).
    pub fn snapshot(&mut self, now: f64, sides: Sides, owner: impl Fn(i64) -> Option<Faction>) {
        let Some(s) = self.snap(now, sides, owner) else {
            return;
        };
        self.snapped = Some(s.key.clone());
        if let Some(tx) = &self.tx {
            let _ = tx.send(Out::Snapshot(Box::new(s)));
        }
    }
}

/// The region's campaign worker (a lane on the shared writer threads): loads
/// chapters and the weather day every `RELOAD`, saves progress.
struct Worker {
    db: String,
    region: String,
    saves: Receiver<Out>,
    out: Sender<Loaded>,
    rule: elements_shared::weather::Weather,
    fetched_at: Option<Instant>,
    reload_at: Instant,
}

impl crate::writers::Lane for Worker {
    fn run(&mut self, pg: &mut crate::writers::Db) -> bool {
        let db = Some(self.db.as_str());
        if Instant::now() >= self.reload_at {
            self.reload_at = Instant::now() + RELOAD;
            let mut weather = None;
            if let Some(c) = pg.get(db).filter(|_| self.rule.days) {
                match weather_day(c, &self.region, &self.rule, &mut self.fetched_at) {
                    Ok(w) => weather = w,
                    Err(e) => warn!(error = %e, region = %self.region, "weather day"),
                }
            }
            if let Some(c) = pg.get(db) {
                match load(c, &self.region, self.rule.days) {
                    Ok(mut l) => {
                        l.weather = weather;
                        if self.out.send(l).is_err() {
                            return false;
                        }
                    }
                    Err(e) => pg.failed(db, "campaign load", &crate::db::detail(&e)),
                }
            }
        }
        loop {
            match self.saves.try_recv() {
                Ok(Out::Save(s)) => {
                    if let Some(c) = pg.get(db) {
                        if let Err(e) = save(c, &self.region, &s) {
                            pg.failed(db, "campaign save", &crate::db::detail(&e));
                        }
                    }
                }
                Ok(Out::Net(n)) => {
                    if let Some(c) = pg.get(db) {
                        if let Err(e) = crate::gateway::network::save(c, &self.region, &n) {
                            pg.failed(db, "network campaign save", &crate::db::detail(&e));
                        }
                    }
                }
                Ok(Out::Snapshot(s)) => {
                    if let Some(c) = pg.get(db) {
                        if let Err(e) = save_snapshot(c, &self.region, &s) {
                            pg.failed(db, "chapter snapshot", &crate::db::detail(&e));
                        }
                    }
                }
                Err(crossbeam_channel::TryRecvError::Empty) => return true,
                Err(crossbeam_channel::TryRecvError::Disconnected) => return false,
            }
        }
    }

    fn due(&self) -> Option<Instant> {
        Some(self.reload_at)
    }
}

/// Today's weather: stored once a day from the first forecast
/// (`game.weather_days`), so a restart doesn't change the day. Then today's
/// weather day (every day, 9 to 22 h local: past the Christmas market's
/// 21:30 closing), unless a chapter runs then.
fn weather_day(
    c: &mut postgres::Client,
    region: &str,
    rule: &elements_shared::weather::Weather,
    fetched_at: &mut Option<Instant>,
) -> Result<Option<WeatherDay>, Box<dyn std::error::Error>> {
    let stored = |c: &mut postgres::Client| {
        c.query_opt(
            "SELECT w.tmax::float8, w.tmin::float8, w.precip_mm::float8, w.sun_h::float8, w.usual_tmax::float8 \
             FROM game.weather_days w JOIN geo.regions r ON r.slug = w.region \
             WHERE w.region = $1 AND w.day = (now() AT TIME ZONE r.timezone)::date",
            &[&region],
        )
        .map(|r| {
            r.map(|r| crate::weather::Day {
                tmax: r.get(0),
                tmin: r.get(1),
                precip_mm: r.get(2),
                sun_h: r.get(3),
                usual_tmax: r.get(4),
            })
        })
    };
    let day = match stored(c)? {
        Some(d) => d,
        None => {
            if fetched_at.is_some_and(|t| t.elapsed() < WEATHER_RETRY) {
                return Ok(None);
            }
            *fetched_at = Some(Instant::now());
            let Some(r) = c.query_opt(
                "SELECT ST_Y(centroid_geom), ST_X(centroid_geom) FROM geo.regions WHERE slug = $1",
                &[&region],
            )?
            else {
                return Ok(None);
            };
            let d = crate::weather::fetch(r.get(0), r.get(1))?;
            c.execute(
                "INSERT INTO game.weather_days (region, day, tmax, tmin, precip_mm, sun_h, usual_tmax) \
                 SELECT $1, (now() AT TIME ZONE r.timezone)::date, \
                        $2::float8, $3::float8, $4::float8, $5::float8, $6::float8 \
                 FROM geo.regions r WHERE r.slug = $1 ON CONFLICT DO NOTHING",
                &[&region, &d.tmax, &d.tmin, &d.precip_mm, &d.sun_h, &d.usual_tmax],
            )?;
            info!(?d, "weather: today");
            // Another server may have stored it first: that one counts.
            stored(c)?.unwrap_or(d)
        }
    };
    let plan = if crate::hotspot::steer_off(region) {
        crate::weather::plan_without_finds(&day)
    } else {
        crate::weather::plan(&day)
    };
    // Fire's share of the last two weeks (claims or points), if enough.
    let (col, min) = match plan.goal {
        "claims" => ("claims", 100i64),
        "points" => ("points", 2000),
        _ => ("", 0),
    };
    let share = if col.is_empty() {
        None
    } else {
        let r = c.query_one(
            &format!(
                "SELECT coalesce(sum({col}) FILTER (WHERE faction = 'fire'), 0)::int8, coalesce(sum({col}), 0)::int8 \
                 FROM game.faction_day WHERE region = $1 AND day >= current_date - 14 AND day < current_date"
            ),
            &[&region],
        )?;
        let (fire, all): (i64, i64) = (r.get(0), r.get(1));
        (all >= min).then_some(fire as f64 / all as f64)
    };
    let helps = WeatherDay::from(day).helps(rule).filter(|_| rule.enabled);
    let (fire, water) = crate::weather::targets(plan.total, share, helps, rule.race);
    c.execute(
        "INSERT INTO game.chapters (region, key, campaign, names, starts, ends, goal, target, target_water, kind) \
         SELECT $1, 'wx-' || d, 'weather', '{}', (d + time '09:00') AT TIME ZONE r.timezone, \
                (d + time '22:00') AT TIME ZONE r.timezone, $2, $3, $4, $5 \
         FROM geo.regions r, LATERAL (SELECT (now() AT TIME ZONE r.timezone)::date AS d) x \
         WHERE r.slug = $1 \
           AND NOT EXISTS (SELECT 1 FROM game.chapters ch WHERE ch.region = $1 \
                AND ch.status = 'published' AND ch.starts < (d + time '22:00') AT TIME ZONE r.timezone \
                AND ch.ends > (d + time '09:00') AT TIME ZONE r.timezone) \
         ON CONFLICT (region, key) DO NOTHING",
        &[&region, &plan.goal, &fire, &water, &plan.kind],
    )?;
    Ok(Some(day.into()))
}

/// `days`: weather days too (not in halls, also not one already stored).
fn load(c: &mut postgres::Client, region: &str, days: bool) -> Result<Loaded, postgres::Error> {
    let chapter = c
        .query_opt(
            "SELECT key, campaign, names::text, extract(epoch FROM starts)::float8, \
             extract(epoch FROM ends)::float8, goal, target, coalesce(target_water, target), kind, \
             coalesce(nodes, '{}'), story::text, (to_jsonb(ch)->>'thread_m')::int \
             FROM game.chapters ch WHERE region = $1 AND status = 'published' AND ends > now() \
             AND ($2 OR kind IS NULL) ORDER BY starts LIMIT 1",
            &[&region, &days],
        )?
        .and_then(|r| {
            Some(Chapter {
                key: r.get(0),
                campaign: r.get(1),
                names: serde_json::from_str(r.get(2)).unwrap_or_default(),
                starts: r.get(3),
                ends: r.get(4),
                goal: Goal::parse(r.get(5))?,
                target: i64::from(r.get::<_, i32>(6)),
                target_water: i64::from(r.get::<_, i32>(7)),
                thread_m: r.get(11),
                kind: r.get(8),
                nodes: r.get(9),
                at: Vec::new(),
                story: r
                    .get::<_, Option<&str>>(10)
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or(serde_json::Value::Null),
            })
        });
    // Hold: where the junctions are (unknown ones are dropped); the target is
    // all of them.
    let mut chapter = chapter;
    if let Some(ch) = chapter.as_mut().filter(|c| c.goal == Goal::Hold) {
        let found: std::collections::HashMap<i64, [f64; 2]> = c
            .query(
                "SELECT id, lon, lat FROM geo.nodes WHERE id = ANY($1)",
                &[&ch.nodes],
            )?
            .into_iter()
            .map(|r| (r.get(0), [r.get(1), r.get(2)]))
            .collect();
        ch.nodes.retain(|n| found.contains_key(n));
        ch.at = ch.nodes.iter().map(|n| found[n]).collect();
        ch.target = (ch.nodes.len() as i64).max(1);
        ch.target_water = ch.target;
    }
    let (mut progress, mut reached) = ([0i64; 2], [None; 2]);
    if let Some(ch) = &chapter {
        for r in c.query(
            "SELECT faction, value, extract(epoch FROM reached_at)::float8 \
             FROM game.chapter_progress WHERE region = $1 AND key = $2",
            &[&region, &ch.key],
        )? {
            let i = Faction::parse(r.get(0)).unwrap_or(Faction::Fire).index();
            progress[i] = r.get(1);
            reached[i] = r.get(2);
        }
    }
    // Winners of finished chapters, as `Campaign::winner` decides.
    let mut ended: std::collections::BTreeMap<String, ([i64; 2], [Option<f64>; 2], [i64; 2])> =
        Default::default();
    for r in c.query(
        "SELECT ch.key, p.faction, p.value, extract(epoch FROM p.reached_at)::float8, \
           CASE ch.goal WHEN 'hold' THEN greatest(1, cardinality(ch.nodes)) ELSE ch.target END, \
           CASE ch.goal WHEN 'hold' THEN greatest(1, cardinality(ch.nodes)) ELSE coalesce(ch.target_water, ch.target) END \
         FROM game.chapters ch JOIN game.chapter_progress p ON p.region = ch.region AND p.key = ch.key \
         WHERE ch.region = $1 AND ch.status = 'published' AND ch.ends <= now() AND ch.kind IS NULL",
        &[&region],
    )? {
        let e = ended.entry(r.get(0)).or_default();
        let i = Faction::parse(r.get(1)).unwrap_or(Faction::Fire).index();
        e.0[i] = r.get(2);
        e.1[i] = r.get(3);
        e.2 = [i64::from(r.get::<_, i32>(4)), i64::from(r.get::<_, i32>(5))];
    }
    let mut past: Vec<(String, Faction)> = ended
        .into_iter()
        .filter_map(|(k, (p, r, t))| Some((k, decide(p, r, t, true)?)))
        .collect();
    let (net, over) = crate::gateway::network::load(c, region)?;
    past.extend(over);
    // Weather days don't count; the same boundary as keep.rs.
    let boundary = c
        .query_one(
            "SELECT extract(epoch FROM max(b))::float8 FROM ( \
               SELECT min(starts) AS b FROM game.chapters WHERE region = $1 AND kind IS NULL AND status = 'published' GROUP BY campaign \
               UNION ALL \
               SELECT max(ends) FROM game.chapters WHERE region = $1 AND kind IS NULL AND status = 'published' GROUP BY campaign \
             ) x WHERE b <= now()",
            &[&region],
        )?
        .get(0);
    let start = c
        .query_one(
            "SELECT extract(epoch FROM max(b))::float8 FROM ( \
               SELECT min(starts) AS b FROM game.chapters WHERE region = $1 AND kind IS NULL AND status = 'published' GROUP BY campaign \
             ) x WHERE b <= now()",
            &[&region],
        )?
        .get(0);
    // Phrases of campaigns running now (first start to last end).
    let mottos = c
        .query(
            "SELECT m.num, m.side, m.names::text FROM game.campaign_mottos m \
             WHERE m.region = $1 AND m.status = 'approved' AND m.campaign IN ( \
               SELECT campaign FROM game.chapters WHERE region = $1 AND kind IS NULL AND status = 'published' \
               GROUP BY campaign HAVING min(starts) <= now() AND max(ends) > now()) \
             ORDER BY m.num",
            &[&region],
        )?
        .into_iter()
        .map(|r| CityMotto {
            num: r.get::<_, i16>(0) as u16,
            side: Faction::parse(r.get(1)),
            names: serde_json::from_str(r.get(2)).unwrap_or_default(),
        })
        .collect();
    let campaigns: Vec<(String, f64, f64)> = c
        .query(
            "SELECT campaign, extract(epoch FROM min(starts))::float8, extract(epoch FROM max(ends))::float8 \
             FROM game.chapters WHERE region = $1 AND kind IS NULL AND status = 'published' \
             GROUP BY campaign ORDER BY campaign",
            &[&region],
        )?
        .into_iter()
        .map(|r| (r.get(0), r.get(1), r.get(2)))
        .collect();
    let periods = campaigns.iter().map(|(_, s, e)| (*s, *e)).collect();
    // The city's own and the operator's, newest first.
    let mut notices = crate::gateway::broadcasts::running(c, region)?;
    notices.extend(
        c.query(
            "SELECT id, names::text, url, extract(epoch FROM starts)::float8 FROM game.notices \
             WHERE region = $1 AND starts <= now() AND ends > now()",
            &[&region],
        )?
        .into_iter()
        .map(|r| {
            let n = Notice {
                id: r.get(0),
                names: serde_json::from_str(r.get(1)).unwrap_or_default(),
                url: r.get(2),
            };
            (r.get(3), n)
        }),
    );
    notices.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.id.cmp(&a.1.id)));
    let notices = notices.into_iter().map(|(_, n)| n).collect();
    let questions = c
        .query(
            "SELECT q.id, q.names::text, q.answers::text, s.lon, s.lat, q.radius_m FROM game.questions q \
             LEFT JOIN geo.hotspot_sites s ON s.id = q.site \
             WHERE q.region = $1 AND q.starts <= now() AND q.ends > now() ORDER BY q.starts DESC, q.id DESC",
            &[&region],
        )?
        .into_iter()
        .map(|r| Question {
            id: r.get(0),
            names: serde_json::from_str(r.get(1)).unwrap_or_default(),
            answers: serde_json::from_str(r.get(2)).unwrap_or_default(),
            at: r
                .get::<_, Option<f64>>(3)
                .zip(r.get::<_, Option<f64>>(4))
                .map(|(lon, lat)| [lon, lat]),
            radius_m: r.get(5),
        })
        .collect();
    Ok(Loaded {
        chapter,
        net,
        progress,
        reached,
        past,
        weather: None,
        boundary,
        start,
        mottos,
        periods,
        campaigns,
        notices,
        questions,
    })
}

fn save(c: &mut postgres::Client, region: &str, s: &Save) -> Result<(), postgres::Error> {
    for i in 0..2 {
        c.execute(
            "INSERT INTO game.chapter_progress (region, key, faction, value, reached_at) \
             VALUES ($1, $2, $3, $4, to_timestamp($5)) \
             ON CONFLICT (region, key, faction) DO UPDATE SET \
             value = CASE WHEN $6 THEN EXCLUDED.value ELSE GREATEST(game.chapter_progress.value, EXCLUDED.value) END, \
             reached_at = COALESCE(game.chapter_progress.reached_at, EXCLUDED.reached_at)",
            &[
                &region,
                &s.key,
                &Faction::ALL[i].as_str(),
                &s.progress[i],
                &s.reached[i],
                &s.hold,
            ],
        )?;
    }
    Ok(())
}

fn save_snapshot(
    c: &mut postgres::Client,
    region: &str,
    s: &Snapshot,
) -> Result<(), postgres::Error> {
    c.execute(
        "INSERT INTO game.chapter_snapshots \
         (region, key, taken_at, winner, fire_value, water_value, fire, water, front, hold) \
         VALUES ($1, $2, to_timestamp($3), $4, $5, $6, $7, $8, $9, $10::text::jsonb) \
         ON CONFLICT (region, key) DO NOTHING",
        &[
            &region,
            &s.key,
            &s.taken_at,
            &s.winner.map(Faction::as_str),
            &s.progress[0],
            &s.progress[1],
            &s.sides.fire,
            &s.sides.water,
            &s.sides.front,
            &s.hold.as_ref().map(|h| h.to_string()),
        ],
    )?;
    info!(region, key = %s.key, "chapter snapshot");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_chapter_of_a_campaign_resets_levels() {
        let mut c = with_chapter(Goal::Claims, 10);
        let ch = c.chapter.clone().unwrap();
        assert!(!c.resets(&ch), "unknown campaign: no");
        c.campaigns = vec![("c".into(), 100.0, 900.0)];
        assert!(c.resets(&ch), "starts with the campaign");
        c.campaigns = vec![("c".into(), 50.0, 900.0)];
        assert!(!c.resets(&ch), "a later chapter");
        c.campaigns = vec![("c".into(), 100.0, 900.0)];
        let wx = Chapter {
            kind: Some("weather:rain".into()),
            ..ch
        };
        assert!(!c.resets(&wx), "weather days never");
    }

    fn with_chapter(goal: Goal, target: i64) -> Campaign {
        let mut c = Campaign::spawn(None, "test".into(), Default::default());
        c.chapter = Some(Chapter {
            key: "k".into(),
            campaign: "c".into(),
            names: serde_json::Value::Null,
            starts: 100.0,
            ends: 200.0,
            goal,
            target,
            target_water: target,
            thread_m: None,
            kind: None,
            nodes: Vec::new(),
            at: Vec::new(),
            story: serde_json::Value::Null,
        });
        c
    }

    #[test]
    fn race_first_to_the_target_wins() {
        let mut c = with_chapter(Goal::Claims, 3);
        assert!(
            c.add(Faction::Fire, Goal::Claims, 1, 50.0).is_none(),
            "not started"
        );
        assert!(
            c.add(Faction::Fire, Goal::Finds, 1, 120.0).is_none(),
            "other goal"
        );
        c.add(Faction::Water, Goal::Claims, 3, 130.0);
        c.add(Faction::Fire, Goal::Claims, 5, 140.0);
        assert_eq!(
            c.winner(150.0),
            Some(Faction::Water),
            "water reached it first"
        );
        assert_eq!(c.take_end(210.0), Some(("k".into(), Some(Faction::Water))));
        assert_eq!(c.take_end(220.0), None, "once");
    }

    #[test]
    fn threads_as_goals() {
        let f = Faction::Water;
        let mut c = with_chapter(Goal::Thread, 500);
        assert!(c.threads(f, 300.0, 10.0, 50.0).is_empty(), "not started");
        assert_eq!(c.threads(f, 420.7, 10.0, 110.0), ["k"]);
        c.threads(f, 200.0, 10.0, 120.0);
        assert_eq!((c.progress[1], c.reached[1]), (420, None), "the longest");
        c.threads(f, 500.0, 10.0, 130.0);
        assert_eq!(c.winner(131.0), Some(f));
        // Minutes with a long enough one; a gap only pauses.
        let mut c = with_chapter(Goal::Threadtime, 2);
        c.chapter.as_mut().unwrap().thread_m = Some(400);
        c.chapter.as_mut().unwrap().ends = 1000.0;
        for k in 0..9 {
            assert_eq!(c.threads(f, 400.0, 10.0, 110.0 + 10.0 * k as f64), ["k"]);
        }
        assert!(c.threads(f, 399.0, 10.0, 200.0).is_empty(), "too short");
        assert_eq!((c.progress[1], c.reached[1]), (1, None));
        for k in 0..3 {
            c.threads(f, 900.0, 10.0, 210.0 + 10.0 * k as f64);
        }
        assert_eq!((c.progress[1], c.reached[1]), (2, Some(230.0)));
        // Both at the same look: open until the end, then who has more.
        assert_eq!(decide([2, 2], [Some(9.0); 2], [2, 2], false), None);
        assert_eq!(decide([2, 2], [Some(9.0); 2], [2, 2], true), None);
        assert_eq!(decide([2, 5], [Some(9.0); 2], [2, 2], true), Some(f));
    }

    /// The campaign of many regions beside the chapter: a claim counts for
    /// both, each ends by itself.
    #[test]
    fn two_slots_count_side_by_side() {
        let mut c = with_chapter(Goal::Claims, 3);
        let net = |progress| Net {
            id: 7,
            chapter: Chapter {
                key: "net-7".into(),
                starts: 150.0,
                ends: 300.0,
                target: 2,
                target_water: 2,
                ..with_chapter(Goal::Claims, 2).chapter.unwrap()
            },
            progress,
            reached: [None; 2],
        };
        take_net(&mut c.net, &mut c.net_changed, Some(net([0, 0])));
        let f = Faction::Fire;
        assert_eq!(c.net_add(f, Goal::Claims, 1, 140.0), None, "not started");
        assert_eq!(c.net_add(f, Goal::Points, 1, 160.0), None, "other goal");
        for now in [160.0, 170.0] {
            assert_eq!(c.add(f, Goal::Claims, 1, now).as_deref(), Some("k"));
            assert_eq!(c.net_add(f, Goal::Claims, 1, now).as_deref(), Some("net-7"));
        }
        assert_eq!(c.net.as_ref().unwrap().winner(180.0), Some(f));
        assert_eq!(c.winner(180.0), None);
        // A load with older numbers changes nothing; the chapter's end neither.
        take_net(&mut c.net, &mut c.net_changed, Some(net([1, 1])));
        assert_eq!(c.take_end(210.0), Some(("k".into(), Some(f))));
        assert_eq!(c.net.as_ref().unwrap().progress, [2, 1]);
        assert_eq!(c.net_end(210.0), None);
        assert_eq!(c.net_end(300.0), Some(("net-7".into(), Some(f))));
        assert_eq!(c.net_end(301.0), None, "once");
        // Left out by the editors: gone.
        c.net_changed = false;
        take_net(&mut c.net, &mut c.net_changed, None);
        assert!(c.net.is_none() && c.net_changed);
    }

    #[test]
    fn weather_day_own_targets_and_no_badges() {
        let mut c = with_chapter(Goal::Claims, 3);
        if let Some(ch) = c.chapter.as_mut() {
            ch.target_water = 5;
            ch.kind = Some("weather:rain".into());
        }
        assert_eq!(
            c.add(Faction::Water, Goal::Claims, 4, 120.0),
            None,
            "counts, no badge"
        );
        c.add(Faction::Fire, Goal::Claims, 3, 130.0);
        assert_eq!(
            c.winner(140.0),
            Some(Faction::Fire),
            "fire's 3 beat water's 4 of 5"
        );
        assert_eq!(
            c.take_end(210.0),
            Some(("k".into(), None)),
            "no winner badges"
        );
    }

    #[test]
    fn nobody_at_the_target_more_wins_at_the_end() {
        let mut c = with_chapter(Goal::Points, 1000);
        c.add(Faction::Fire, Goal::Points, 40, 120.0);
        c.add(Faction::Water, Goal::Points, 30, 120.0);
        assert_eq!(c.winner(150.0), None, "still running");
        assert_eq!(c.winner(200.0), Some(Faction::Fire));
    }

    #[test]
    fn hold_counts_now_and_more_wins_at_the_end() {
        let mut c = with_chapter(Goal::Hold, 3);
        if let Some(ch) = c.chapter.as_mut() {
            ch.nodes = vec![11, 12, 13];
        }
        assert_eq!(c.hold_nodes(50.0), None, "not started");
        assert_eq!(c.hold_nodes(120.0), Some(&[11, 12, 13][..]));
        assert_eq!(c.hold_claim(12, 120.0), Some("k".into()));
        assert_eq!(c.hold_claim(14, 120.0), None, "not one of them");
        c.held([3, 0], 120.0);
        assert_eq!(c.winner(150.0), None, "all three is no early win");
        c.held([1, 2], 190.0);
        c.held([3, 0], 210.0);
        assert_eq!(c.progress, [1, 2], "after the end nothing changes");
        assert_eq!(c.take_end(210.0), Some(("k".into(), Some(Faction::Water))));
    }

    #[test]
    fn snapshot_once_after_the_end() {
        let mut c = with_chapter(Goal::Hold, 3);
        c.chapter.as_mut().unwrap().nodes = vec![11, 12, 13];
        c.held([1, 2], 190.0);
        assert!(!c.snapshot_due(190.0), "still running");
        assert!(c.take_end(210.0).is_some());
        assert!(c.snapshot_due(210.0));
        assert!(c.snapshot_due(300.0), "a woken region settles first");
        assert!(
            !c.snapshot_due(200.0 + SNAPSHOT_LATE_S),
            "too late after a restart"
        );
        let owner = |n: i64| match n {
            11 => Some(Faction::Fire),
            12 | 13 => Some(Faction::Water),
            _ => None,
        };
        let sides = Sides {
            fire: vec![11],
            water: vec![12, 13],
            front: vec![],
        };
        let s = c.snap(210.0, sides, owner).unwrap();
        assert_eq!(s.winner, Some(Faction::Water));
        assert_eq!(s.progress, [1, 2]);
        assert_eq!(
            s.hold.unwrap()[0],
            serde_json::json!({ "node": 11, "side": "fire" })
        );
        c.snapshot(220.0, Sides::default(), |_| None);
        assert!(!c.snapshot_due(230.0), "once");
        let mut wx = with_chapter(Goal::Claims, 3);
        wx.chapter.as_mut().unwrap().kind = Some("weather:rain".into());
        assert!(!wx.snapshot_due(210.0), "weather days: none");
    }

    #[test]
    fn hold_tie_has_no_winner() {
        let mut c = with_chapter(Goal::Hold, 3);
        c.held([1, 1], 120.0);
        assert_eq!(c.take_end(210.0), Some(("k".into(), None)));
        assert_eq!(
            decide([0, 0], [None, None], [3, 3], true),
            None,
            "nobody held any"
        );
    }

    #[test]
    fn at_the_end_relative_to_the_target() {
        let mut c = with_chapter(Goal::Claims, 30);
        if let Some(ch) = c.chapter.as_mut() {
            ch.target_water = 50;
        }
        c.add(Faction::Fire, Goal::Claims, 20, 120.0);
        c.add(Faction::Water, Goal::Claims, 30, 120.0);
        assert_eq!(
            c.winner(200.0),
            Some(Faction::Fire),
            "20 of 30 beats 30 of 50"
        );
    }
}

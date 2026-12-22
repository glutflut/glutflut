//! Privacy-preserving aggregation. Positions are snapped to street segments and
//! counted in 15-minute windows in memory; only windows with >= k distinct
//! persons are written. Pseudonyms (hash of session token + daily salt) exist in
//! memory only. A writer thread owns the DB connection.
//!
//! Only established players count for real (non-synthetic) data: those who
//! played before (on an earlier day) or for [`establish_s`] today. Windows are
//! written that much later, so a newcomer's first minutes still count once they
//! qualify; drive-by sessions and throwaway tokens drop out.
//!
//! What stays below k in its day goes on to the local week of its place,
//! counted by a weekly pseudonym that is stored per place as its own hash
//! ([`WEEK_S`]). These week buckets and the open day are saved every
//! [`SAVE_S`], with every result written and at a stop (one row per region in
//! `analytics.pending_week`, replaced each time) and read at the next start,
//! so neither a deploy nor a crash loses them.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, Hasher};
use std::time::{SystemTime, UNIX_EPOCH};

use bevy::prelude::*;
use crossbeam_channel::{Receiver, Sender};
use serde::{Deserialize, Serialize};

/// Live-Lage: minimum persons per zone (`ELEMENTS_LIVE_K`; unset: off, nothing
/// is counted or written). Never below [`k_min`].
pub fn live_k() -> Option<usize> {
    std::env::var("ELEMENTS_LIVE_K")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .map(|k: usize| k.max(k_min()))
}

/// Live-Lage: a zone counts this close to its centre at most, whatever its radius.
const LIVE_R_M: f32 = 200.0;

/// Persons as shown and stored: to the nearest five.
fn live_rounded(n: usize) -> i32 {
    ((n + 2) / 5 * 5) as i32
}

/// Aggregation window in seconds (`ELEMENTS_WINDOW_S`, default 900; lower only for tests).
pub fn window_s() -> i64 {
    static W: std::sync::OnceLock<i64> = std::sync::OnceLock::new();
    *W.get_or_init(|| {
        std::env::var("ELEMENTS_WINDOW_S")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(900)
    })
}
/// A new player's first claim within this many seconds of joining counts as
/// "quick" (the first five minutes; `analytics.daily.quick`).
pub const QUICK_S: f64 = 300.0;

/// Playing time after which a new player counts (`ELEMENTS_ESTABLISH_S`,
/// default 600; 0 = everyone at once).
pub fn establish_s() -> f64 {
    static E: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
    *E.get_or_init(|| {
        std::env::var("ELEMENTS_ESTABLISH_S")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(600.0)
    })
}

/// Max snapping distance to a street segment.
const SNAP_M: f32 = 30.0;
/// Gaps longer than this don't count as dwell.
const MAX_GAP_S: f64 = 10.0;
/// A position belongs to the nearest flow zone within this distance: a
/// measurement for the city, kept when `[progression] zone_r_m` is tuned.
pub const ZONE_R_M: f32 = 400.0;
/// A zone change counts as a route only if the person was seen within this
/// many seconds before (app closed in A, opened hours later in B: no route).
pub const FLOW_GAP_S: f64 = 1800.0;

pub fn now_s() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

/// Minimum distinct persons per written window (`ELEMENTS_K`, default 5).
pub fn k_min() -> usize {
    std::env::var("ELEMENTS_K")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(5)
}

/// One aggregate to persist.
#[derive(Clone)]
pub enum Row {
    /// Live-Lage: a closed window, persons per zone at or above [`live_k`].
    Live {
        window: i64,
        synthetic: bool,
        zones: Vec<(String, i32)>,
    },
    Dwell {
        edge: i64,
        window: i64,
        /// Length: one window, or an hour or day of pooled leftovers.
        span: i32,
        synthetic: bool,
        persons: i32,
        dwell_s: i32,
        hotspot_dwell_s: i32,
    },
    /// Ratings of a zone in an hour, or a day or week of leftovers:
    /// persons who rated, and ratings per category (a person once an hour).
    Rating {
        place: String,
        start: i64,
        span: i32,
        synthetic: bool,
        persons: i32,
        counts: Vec<(&'static str, i32)>,
    },
    /// Daily counter of the city's questions, to add.
    Mood {
        day: i64,
        category: &'static str,
        synthetic: bool,
        add: i32,
    },
    /// Distinct persons on a segment in an hour, >= k.
    DwellPersons {
        edge: i64,
        hour: i64,
        synthetic: bool,
        persons: i32,
    },
    Intervention {
        node: i64,
        starts: f64,
        ends: f64,
        source: &'static str,
    },
    Visit {
        site: i64,
        slot: f64,
        synthetic: bool,
        active: bool,
        nearby: i32,
        reached: i32,
        reached_nearby: i32,
    },
    /// Per crowded zone and hotspot slot (hotspot.rs).
    Crowd {
        zone: String,
        slot: f64,
        synthetic: bool,
        exposed: bool,
        inside: i32,
        left: i32,
        nearby: i32,
        entered: i32,
    },
    Flow {
        from: String,
        to: String,
        hour: i64,
        synthetic: bool,
        persons: i32,
    },
    Daily {
        day: i64,
        synthetic: bool,
        players: i32,
        /// Left without counting (played too briefly).
        newcomers: i32,
        /// Flagged by the plausibility check (shadow ban).
        flagged: i32,
        /// New identities that joined today.
        joined: i32,
        /// Of those, claimed within [`QUICK_S`] of joining.
        quick: i32,
    },
    /// Players per day by self-reported profile.
    DailyProfile {
        day: i64,
        synthetic: bool,
        age: &'static str,
        local: &'static str,
        players: i32,
    },
    Suppressed {
        window: i64,
        synthetic: bool,
        kept: i32,
        dropped: i32,
        /// Distinct persons on the streets of the region in the window, if >= k.
        persons: Option<i32>,
    },
    /// The open day and week buckets (JSON of [`SavedWeek`]), read at the next
    /// start; empty: nothing open, the saved row goes.
    SaveWeeks(String),
    /// Dwell per H3 cell and hour (coarser than edges, so more passes k).
    HexDwell {
        res: u8,
        cell: u64,
        hour: i64,
        /// 3600, 86400 for a day or [`WEEK_S`] for a week of pooled leftovers.
        span: i32,
        synthetic: bool,
        persons: i32,
        dwell_s: i32,
        hotspot_dwell_s: i32,
    },
    HexSuppressed {
        res: u8,
        hour: i64,
        synthetic: bool,
        kept: i32,
        dropped: i32,
    },
    /// Persons between two zones on a local day (day number), pooled from hours below k.
    FlowDay {
        from: String,
        to: String,
        day: i64,
        synthetic: bool,
        persons: i32,
    },
    /// Distinct persons at a focus place in an hour (or a day of leftovers).
    PlaceVisit {
        zone: String,
        start: i64,
        span: i32,
        synthetic: bool,
        persons: i32,
        dwell_s: i32,
    },
    /// Held area per side over an hour (`area::AreaLog`): mean, mean with a
    /// player on the border, peak.
    AreaHour {
        hour: i64,
        minutes: i16,
        ha: [f32; 2],
        player_ha: [f32; 2],
        max: [f32; 2],
    },
    /// Minutes each block was held by (fire, water) on a UTC day, to add.
    BlockMinutes {
        day: i64,
        blocks: Vec<(i32, i32, i32)>,
    },
}

/// H3 resolutions aggregated per hour; edge ~460 m, ~170 m, ~65 m, ~25 m.
/// The finest level is for the dashboard only, never exported.
pub const HEX_RES: [u8; 4] = [8, 9, 10, 11];

/// The finest level (~25 m, a doorway) is only counted by the local day: no
/// hour of it is ever stored or published.
pub const fn hex_daily(res: u8) -> bool {
    res >= 11
}

enum Msg {
    Rows(Vec<Row>),
    /// Reply once everything before it is written.
    Barrier(Sender<()>),
}

/// To the region's analytics writer (a lane of `writers`), or a plain
/// channel (demo collector, tests).
#[derive(Resource, Clone)]
pub struct AnalyticsTx(Out);

#[derive(Clone)]
enum Out {
    Lane(crate::writers::LaneTx<Msg>),
    Chan(Sender<Msg>),
}

impl Out {
    fn send(&self, m: Msg) -> bool {
        match self {
            Out::Lane(t) => t.send(m).is_ok(),
            Out::Chan(t) => t.send(m).is_ok(),
        }
    }
}

impl AnalyticsTx {
    pub fn send(&self, rows: Vec<Row>) {
        if !rows.is_empty() {
            self.0.send(Msg::Rows(rows));
        }
    }

    /// Block until pending rows are written (or the timeout passes).
    pub fn barrier(&self, timeout: std::time::Duration) -> bool {
        let (ack, done) = crossbeam_channel::bounded(1);
        self.0.send(Msg::Barrier(ack)) && done.recv_timeout(timeout).is_ok()
    }
}

/// One site and slot of the hotspot experiment (see `hotspot.rs`).
#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct VisitCount {
    pub site: i64,
    pub slot: f64,
    pub active: bool,
    pub nearby: i32,
    pub reached: i32,
    pub reached_nearby: i32,
}

pub struct CrowdCount {
    pub zone: String,
    pub slot: f64,
    pub exposed: bool,
    pub inside: i32,
    pub left: i32,
    pub nearby: i32,
    pub entered: i32,
}

#[derive(Default)]
pub struct Collected {
    pub visits: Vec<VisitCount>,
    pub crowd: Vec<CrowdCount>,
}

/// Instead of the writer: keep every row in memory, write nothing (minimum
/// size series, `elements-server demo --weeks`).
pub fn spawn_row_collector() -> (AnalyticsTx, std::sync::Arc<std::sync::Mutex<Vec<Row>>>) {
    let (tx, rx) = crossbeam_channel::unbounded::<Msg>();
    let out = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let keep = out.clone();
    std::thread::Builder::new()
        .name("row-collector".into())
        .spawn(move || {
            for msg in rx {
                match msg {
                    Msg::Rows(rows) => keep.lock().unwrap().extend(rows),
                    Msg::Barrier(ack) => {
                        let _ = ack.send(());
                    }
                }
            }
        })
        .expect("row collector thread");
    (AnalyticsTx(Out::Chan(tx)), out)
}

/// Instead of the writer: keep only the experiment rows in memory, write
/// nothing (simulation series, `elements-server demo --visits`).
/// Tests: rows go nowhere.
#[cfg(test)]
pub fn test_tx() -> AnalyticsTx {
    AnalyticsTx(Out::Chan(crossbeam_channel::unbounded().0))
}

/// A sender and a function returning the rows sent so far (tests).
#[cfg(test)]
pub fn test_capture() -> (AnalyticsTx, impl Fn() -> Vec<Row>) {
    let (tx, rx) = crossbeam_channel::unbounded();
    let rows = move || {
        rx.try_iter()
            .flat_map(|m| match m {
                Msg::Rows(r) => r,
                Msg::Barrier(_) => vec![],
            })
            .collect()
    };
    (AnalyticsTx(Out::Chan(tx)), rows)
}

pub fn spawn_visit_collector() -> (AnalyticsTx, std::sync::Arc<std::sync::Mutex<Collected>>) {
    let (tx, rx) = crossbeam_channel::unbounded::<Msg>();
    let out = std::sync::Arc::new(std::sync::Mutex::new(Collected::default()));
    let keep = out.clone();
    std::thread::Builder::new()
        .name("visit-collector".into())
        .spawn(move || {
            for msg in rx {
                match msg {
                    Msg::Rows(rows) => {
                        let mut v = keep.lock().unwrap();
                        for r in rows {
                            match r {
                                Row::Visit {
                                    site,
                                    slot,
                                    active,
                                    nearby,
                                    reached,
                                    reached_nearby,
                                    ..
                                } => v.visits.push(VisitCount {
                                    site,
                                    slot,
                                    active,
                                    nearby,
                                    reached,
                                    reached_nearby,
                                }),
                                Row::Crowd {
                                    zone,
                                    slot,
                                    exposed,
                                    inside,
                                    left,
                                    nearby,
                                    entered,
                                    ..
                                } => v.crowd.push(CrowdCount {
                                    zone,
                                    slot,
                                    exposed,
                                    inside,
                                    left,
                                    nearby,
                                    entered,
                                }),
                                _ => {}
                            }
                        }
                    }
                    Msg::Barrier(ack) => {
                        let _ = ack.send(());
                    }
                }
            }
        })
        .expect("collector thread");
    (AnalyticsTx(Out::Chan(tx)), out)
}

/// The region's writer (a lane on the shared writer threads). Without a DB,
/// rows are dropped.
pub fn spawn_writer(db: Option<String>, region: String) -> AnalyticsTx {
    let key = format!("analytics {region}");
    AnalyticsTx(Out::Lane(crate::writers::lane(&key, |rx| Writer {
        db,
        region,
        rx,
        held: None,
    })))
}

struct Writer {
    db: Option<String>,
    region: String,
    rx: Receiver<Msg>,
    /// Rows the database could not take (connection lost), and when to try
    /// again. What comes after them waits in `rx`, so the order stays.
    held: Option<(Vec<Row>, std::time::Instant)>,
}

/// Wait before rows are tried again.
const RETRY: std::time::Duration = std::time::Duration::from_secs(5);

/// The connection or the database failed, not the statement: worth another
/// try with the same rows (they went in one transaction).
fn transient(e: &postgres::Error) -> bool {
    use std::error::Error;
    match e.code() {
        Some(c) => ["08", "40", "53", "57P"]
            .iter()
            .any(|p| c.code().starts_with(p)),
        None => e.is_closed() || e.source().is_some_and(|s| s.is::<std::io::Error>()),
    }
}

impl crate::writers::Lane for Writer {
    fn run(&mut self, pg: &mut crate::writers::Db) -> bool {
        loop {
            let rows = match self.held.take() {
                Some((rows, at)) if at > std::time::Instant::now() => {
                    self.held = Some((rows, at));
                    return true;
                }
                Some((rows, _)) => rows,
                None => match self.rx.try_recv() {
                    Ok(Msg::Rows(rows)) => rows,
                    Ok(Msg::Barrier(ack)) => {
                        let _ = ack.send(());
                        continue;
                    }
                    Err(crossbeam_channel::TryRecvError::Empty) => return true,
                    Err(crossbeam_channel::TryRecvError::Disconnected) => return false,
                },
            };
            let db = self.db.as_deref();
            if db.is_none() {
                continue;
            }
            let Some(c) = pg.get(db) else {
                self.hold(rows);
                return true;
            };
            let n = rows.len();
            let t = std::time::Instant::now();
            if let Err(e) = write_rows(c, &self.region, rows.clone()) {
                pg.failed(db, "analytics write", &crate::db::detail(&e));
                if transient(&e) {
                    self.hold(rows);
                    return true;
                }
            } else {
                debug!(
                    rows = n,
                    ms = t.elapsed().as_millis() as u64,
                    region = %self.region,
                    "analytics written"
                );
            }
        }
    }

    fn due(&self) -> Option<std::time::Instant> {
        self.held.as_ref().map(|h| h.1)
    }
}

impl Writer {
    fn hold(&mut self, rows: Vec<Row>) {
        warn!(rows = rows.len(), region = %self.region, "analytics held, trying again");
        self.held = Some((rows, std::time::Instant::now() + RETRY));
    }
}

/// One statement per row type (arrays + `unnest`): a few round trips to the
/// database instead of one per row.
fn write_rows(
    c: &mut postgres::Client,
    region: &str,
    rows: Vec<Row>,
) -> Result<(), postgres::Error> {
    let (mut d_edge, mut d_win, mut d_syn, mut d_per, mut d_dw, mut d_hot, mut d_span) =
        (vec![], vec![], vec![], vec![], vec![], vec![], vec![]);
    let (mut r_place, mut r_at, mut r_span, mut r_syn, mut r_per, mut r_cat, mut r_n) =
        (vec![], vec![], vec![], vec![], vec![], vec![], vec![]);
    let (mut m_day, mut m_cat, mut m_syn, mut m_add) = (vec![], vec![], vec![], vec![]);
    let (mut n_edge, mut n_hour, mut n_syn, mut n_per) = (vec![], vec![], vec![], vec![]);
    let (mut v_site, mut v_slot, mut v_syn, mut v_act, mut v_near, mut v_reach, mut v_rn) =
        (vec![], vec![], vec![], vec![], vec![], vec![], vec![]);
    let mut interventions = vec![];
    let (mut f_from, mut f_to, mut f_hour, mut f_syn, mut f_per) =
        (vec![], vec![], vec![], vec![], vec![]);
    let mut small = vec![];
    let (mut h_res, mut h_cell, mut h_hour, mut h_syn, mut h_per, mut h_dw, mut h_hot, mut h_span) = (
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
        vec![],
    );
    let mut hex_sup = vec![];
    let mut live = vec![];
    for r in rows {
        match r {
            Row::Live {
                window,
                synthetic,
                zones,
            } => live.push((window, synthetic, zones)),
            Row::Dwell {
                edge,
                window,
                span,
                synthetic,
                persons,
                dwell_s,
                hotspot_dwell_s,
            } => {
                d_span.push(span);
                d_edge.push(edge);
                d_win.push(window as f64);
                d_syn.push(synthetic);
                d_per.push(persons);
                d_dw.push(dwell_s);
                d_hot.push(hotspot_dwell_s);
            }
            Row::Rating {
                place,
                start,
                span,
                synthetic,
                persons,
                counts,
            } => {
                for (category, n) in counts {
                    r_place.push(place.clone());
                    r_at.push(start as f64);
                    r_span.push(span);
                    r_syn.push(synthetic);
                    r_per.push(persons);
                    r_cat.push(category);
                    r_n.push(n);
                }
            }
            Row::Mood {
                day,
                category,
                synthetic,
                add,
            } => {
                m_day.push(day as f64);
                m_cat.push(category);
                m_syn.push(synthetic);
                m_add.push(add);
            }
            Row::DwellPersons {
                edge,
                hour,
                synthetic,
                persons,
            } => {
                n_edge.push(edge);
                n_hour.push(hour as f64);
                n_syn.push(synthetic);
                n_per.push(persons);
            }
            Row::Visit {
                site,
                slot,
                synthetic,
                active,
                nearby,
                reached,
                reached_nearby,
            } => {
                v_site.push(site);
                v_slot.push(slot);
                v_syn.push(synthetic);
                v_act.push(active);
                v_near.push(nearby);
                v_reach.push(reached);
                v_rn.push(reached_nearby);
            }
            Row::Intervention {
                node,
                starts,
                ends,
                source,
            } => interventions.push((node, starts, ends, source)),
            Row::Flow {
                from,
                to,
                hour,
                synthetic,
                persons,
            } => {
                f_from.push(from);
                f_to.push(to);
                f_hour.push(hour as f64);
                f_syn.push(synthetic);
                f_per.push(persons);
            }
            r @ (Row::Daily { .. }
            | Row::DailyProfile { .. }
            | Row::Suppressed { .. }
            | Row::AreaHour { .. }
            | Row::BlockMinutes { .. }
            | Row::PlaceVisit { .. }
            | Row::Crowd { .. }
            | Row::FlowDay { .. }
            | Row::SaveWeeks(_)) => small.push(r),
            Row::HexDwell {
                res,
                cell,
                hour,
                span,
                synthetic,
                persons,
                dwell_s,
                hotspot_dwell_s,
            } => {
                h_span.push(span);
                h_res.push(res as i16);
                h_cell.push(cell as i64);
                h_hour.push(hour as f64);
                h_syn.push(synthetic);
                h_per.push(persons);
                h_dw.push(dwell_s);
                h_hot.push(hotspot_dwell_s);
            }
            Row::HexSuppressed {
                res,
                hour,
                synthetic,
                kept,
                dropped,
            } => hex_sup.push((res as i16, hour as f64, synthetic, kept, dropped)),
        }
    }
    let mut tx = c.transaction()?;
    if !d_edge.is_empty() {
        tx.execute(
            "INSERT INTO analytics.dwell (region, edge_id, window_start, synthetic, persons, dwell_s, hotspot_dwell_s, span_s) \
             SELECT $1, e, to_timestamp(w), s, p, d, h, sp \
             FROM unnest($2::bigint[], $3::float8[], $4::bool[], $5::int[], $6::int[], $7::int[], $8::int[]) AS t(e, w, s, p, d, h, sp) \
             ON CONFLICT (region, edge_id, window_start, synthetic, span_s) \
             DO UPDATE SET persons = EXCLUDED.persons, dwell_s = EXCLUDED.dwell_s, \
                           hotspot_dwell_s = EXCLUDED.hotspot_dwell_s",
            &[&region, &d_edge, &d_win, &d_syn, &d_per, &d_dw, &d_hot, &d_span],
        )?;
    }
    if !r_place.is_empty() {
        tx.execute(
            "INSERT INTO analytics.rating (region, place, start, span_s, synthetic, persons, category, count) \
             SELECT $1, p, to_timestamp(t), sp, s, pe, c, n \
             FROM unnest($2::text[], $3::float8[], $4::int[], $5::bool[], $6::int[], $7::text[], $8::int[]) \
                  AS x(p, t, sp, s, pe, c, n) \
             ON CONFLICT (region, place, start, span_s, synthetic, category) \
             DO UPDATE SET count = EXCLUDED.count, persons = EXCLUDED.persons",
            &[&region, &r_place, &r_at, &r_span, &r_syn, &r_per, &r_cat, &r_n],
        )?;
    }
    if !m_day.is_empty() {
        tx.execute(
            "INSERT INTO analytics.mood_day AS m (region, day, cell, category, synthetic, count) \
             SELECT $1, (to_timestamp(d) AT TIME ZONE 'UTC')::date, 0, c, s, sum(a)::int \
             FROM unnest($2::float8[], $3::text[], $4::bool[], $5::int[]) AS t(d, c, s, a) \
             GROUP BY 2, 4, 5 \
             ON CONFLICT (region, day, cell, category, synthetic) DO UPDATE SET count = m.count + EXCLUDED.count",
            &[&region, &m_day, &m_cat, &m_syn, &m_add],
        )?;
    }
    if !n_edge.is_empty() {
        tx.execute(
            "INSERT INTO analytics.dwell_persons (region, edge_id, hour_start, synthetic, persons) \
             SELECT $1, e, to_timestamp(h), s, p \
             FROM unnest($2::bigint[], $3::float8[], $4::bool[], $5::int[]) AS t(e, h, s, p) \
             ON CONFLICT (region, edge_id, hour_start, synthetic) \
             DO UPDATE SET persons = GREATEST(analytics.dwell_persons.persons, EXCLUDED.persons)",
            &[&region, &n_edge, &n_hour, &n_syn, &n_per],
        )?;
    }
    if !v_site.is_empty() {
        tx.execute(
            "INSERT INTO analytics.site_visits \
               (region, site_node, slot_start, synthetic, active, nearby, reached, reached_nearby) \
             SELECT $1, n, to_timestamp(t), s, a, ne, r, rn \
             FROM unnest($2::bigint[], $3::float8[], $4::bool[], $5::bool[], $6::int[], $7::int[], $8::int[]) \
               AS x(n, t, s, a, ne, r, rn) \
             ON CONFLICT (region, site_node, slot_start, synthetic) \
             DO UPDATE SET active = EXCLUDED.active, nearby = EXCLUDED.nearby, reached = EXCLUDED.reached, \
                           reached_nearby = EXCLUDED.reached_nearby",
            &[&region, &v_site, &v_slot, &v_syn, &v_act, &v_near, &v_reach, &v_rn],
        )?;
    }
    if !f_from.is_empty() {
        tx.execute(
            "INSERT INTO analytics.flow (region, from_zone, to_zone, hour_start, synthetic, persons) \
             SELECT $1, f, t, to_timestamp(h), s, p \
             FROM unnest($2::text[], $3::text[], $4::float8[], $5::bool[], $6::int[]) AS x(f, t, h, s, p) \
             ON CONFLICT (region, from_zone, to_zone, hour_start, synthetic) \
             DO UPDATE SET persons = GREATEST(analytics.flow.persons, EXCLUDED.persons)",
            &[&region, &f_from, &f_to, &f_hour, &f_syn, &f_per],
        )?;
    }
    for r in small {
        match r {
            Row::Daily { day, synthetic, players, newcomers, flagged, joined, quick } => tx.execute(
                "INSERT INTO analytics.daily (region, day, synthetic, players, newcomers, flagged, joined, quick) \
                 VALUES ($1, DATE '1970-01-01' + $2::int, $3, $4, $5, $6, $7, $8) \
                 ON CONFLICT (region, day, synthetic) \
                 DO UPDATE SET players = GREATEST(analytics.daily.players, EXCLUDED.players), \
                 newcomers = GREATEST(analytics.daily.newcomers, EXCLUDED.newcomers), \
                 flagged = GREATEST(analytics.daily.flagged, EXCLUDED.flagged), \
                 joined = GREATEST(analytics.daily.joined, EXCLUDED.joined), \
                 quick = GREATEST(analytics.daily.quick, EXCLUDED.quick)",
                &[&region, &(day as i32), &synthetic, &players, &newcomers, &flagged, &joined, &quick],
            )?,
            Row::DailyProfile { day, synthetic, age, local, players } => tx.execute(
                "INSERT INTO analytics.daily_profile (region, day, synthetic, age, local, players) \
                 VALUES ($1, DATE '1970-01-01' + $2::int, $3, $4, $5, $6) \
                 ON CONFLICT (region, day, synthetic, age, local) \
                 DO UPDATE SET players = GREATEST(analytics.daily_profile.players, EXCLUDED.players)",
                &[&region, &(day as i32), &synthetic, &age, &local, &players],
            )?,
            Row::Suppressed { window, synthetic, kept, dropped, persons } => tx.execute(
                "INSERT INTO analytics.suppressed (region, window_start, synthetic, kept, dropped, persons) \
                 VALUES ($1, to_timestamp($2), $3, $4, $5, $6) \
                 ON CONFLICT (region, window_start, synthetic) \
                 DO UPDATE SET kept = EXCLUDED.kept, dropped = EXCLUDED.dropped, persons = EXCLUDED.persons",
                &[&region, &(window as f64), &synthetic, &kept, &dropped, &persons],
            )?,
            // A second part of the same hour (restart): weighted means, peaks.
            Row::AreaHour { hour, minutes, ha, player_ha, max } => tx.execute(
                "INSERT INTO analytics.area_hour AS a (region, hour_start, minutes, fire_ha, water_ha, \
                   fire_player_ha, water_player_ha, fire_max_ha, water_max_ha) \
                 VALUES ($1, to_timestamp($2), $3, $4, $5, $6, $7, $8, $9) \
                 ON CONFLICT (region, hour_start) DO UPDATE SET \
                   minutes = least(60, a.minutes + EXCLUDED.minutes), \
                   fire_ha = (a.fire_ha * a.minutes + EXCLUDED.fire_ha * EXCLUDED.minutes) / (a.minutes + EXCLUDED.minutes), \
                   water_ha = (a.water_ha * a.minutes + EXCLUDED.water_ha * EXCLUDED.minutes) / (a.minutes + EXCLUDED.minutes), \
                   fire_player_ha = (a.fire_player_ha * a.minutes + EXCLUDED.fire_player_ha * EXCLUDED.minutes) / (a.minutes + EXCLUDED.minutes), \
                   water_player_ha = (a.water_player_ha * a.minutes + EXCLUDED.water_player_ha * EXCLUDED.minutes) / (a.minutes + EXCLUDED.minutes), \
                   fire_max_ha = greatest(a.fire_max_ha, EXCLUDED.fire_max_ha), \
                   water_max_ha = greatest(a.water_max_ha, EXCLUDED.water_max_ha)",
                &[&region, &(hour as f64), &minutes, &ha[0], &ha[1], &player_ha[0], &player_ha[1], &max[0], &max[1]],
            )?,
            Row::FlowDay { from, to, day, synthetic, persons } => tx.execute(
                "INSERT INTO analytics.flow_day (region, from_zone, to_zone, day, synthetic, persons) \
                 VALUES ($1, $2, $3, DATE '1970-01-01' + $4::int, $5, $6) \
                 ON CONFLICT (region, from_zone, to_zone, day, synthetic) DO UPDATE SET persons = EXCLUDED.persons",
                &[&region, &from, &to, &(day as i32), &synthetic, &persons],
            )?,
            Row::SaveWeeks(state) if state.is_empty() => tx.execute(
                "DELETE FROM analytics.pending_week WHERE region = $1",
                &[&region],
            )?,
            Row::SaveWeeks(state) => tx.execute(
                "INSERT INTO analytics.pending_week (region, saved_at, state) VALUES ($1, now(), $2::text::jsonb) \
                 ON CONFLICT (region) DO UPDATE SET saved_at = now(), state = EXCLUDED.state",
                &[&region, &state],
            )?,
            Row::PlaceVisit { zone, start, span, synthetic, persons, dwell_s } => tx.execute(
                "INSERT INTO analytics.place_visits (region, zone_id, start, span_s, synthetic, persons, dwell_s) \
                 VALUES ($1, $2, to_timestamp($3), $4, $5, $6, $7) \
                 ON CONFLICT (region, zone_id, start, span_s, synthetic) \
                 DO UPDATE SET persons = EXCLUDED.persons, dwell_s = EXCLUDED.dwell_s",
                &[&region, &zone, &(start as f64), &span, &synthetic, &persons, &dwell_s],
            )?,
            Row::Crowd { zone, slot, synthetic, exposed, inside, left, nearby, entered } => tx.execute(
                "INSERT INTO analytics.crowd_visits \
                   (region, zone_id, slot_start, synthetic, exposed, inside, left_zone, nearby, entered) \
                 VALUES ($1, $2, to_timestamp($3), $4, $5, $6, $7, $8, $9) \
                 ON CONFLICT (region, zone_id, slot_start, synthetic) \
                 DO UPDATE SET exposed = EXCLUDED.exposed, inside = EXCLUDED.inside, \
                   left_zone = EXCLUDED.left_zone, nearby = EXCLUDED.nearby, entered = EXCLUDED.entered",
                &[&region, &zone, &slot, &synthetic, &exposed, &inside, &left, &nearby, &entered],
            )?,
            Row::BlockMinutes { day, blocks } => {
                let ids: Vec<i32> = blocks.iter().map(|b| b.0).collect();
                let f: Vec<i32> = blocks.iter().map(|b| b.1).collect();
                let w: Vec<i32> = blocks.iter().map(|b| b.2).collect();
                tx.execute(
                    "INSERT INTO analytics.block_day AS b (region, day, block_id, fire_min, water_min) \
                     SELECT $1, DATE '1970-01-01' + $2::int, i, f, w \
                     FROM unnest($3::int[], $4::int[], $5::int[]) AS x(i, f, w) \
                     ON CONFLICT (region, day, block_id) DO UPDATE SET \
                       fire_min = b.fire_min + EXCLUDED.fire_min, water_min = b.water_min + EXCLUDED.water_min",
                    &[&region, &(day as i32), &ids, &f, &w],
                )?
            }
            _ => 0,
        };
    }
    if !h_cell.is_empty() {
        tx.execute(
            "INSERT INTO analytics.hex_dwell (region, res, cell, hour_start, synthetic, persons, dwell_s, hotspot_dwell_s, span_s) \
             SELECT $1, r, c, to_timestamp(h), s, p, d, x, sp \
             FROM unnest($2::int2[], $3::int8[], $4::float8[], $5::bool[], $6::int[], $7::int[], $8::int[], $9::int[]) \
                  AS t(r, c, h, s, p, d, x, sp) \
             ON CONFLICT (region, res, cell, hour_start, synthetic, span_s) \
             DO UPDATE SET persons = EXCLUDED.persons, dwell_s = EXCLUDED.dwell_s, \
                           hotspot_dwell_s = EXCLUDED.hotspot_dwell_s",
            &[&region, &h_res, &h_cell, &h_hour, &h_syn, &h_per, &h_dw, &h_hot, &h_span],
        )?;
    }
    for (res, hour, synthetic, kept, dropped) in hex_sup {
        tx.execute(
            "INSERT INTO analytics.hex_suppressed (region, res, hour_start, synthetic, kept, dropped) \
             VALUES ($1, $2, to_timestamp($3), $4, $5, $6) \
             ON CONFLICT (region, res, hour_start, synthetic) \
             DO UPDATE SET kept = EXCLUDED.kept, dropped = EXCLUDED.dropped",
            &[&region, &res, &hour, &synthetic, &kept, &dropped],
        )?;
    }
    for (node, starts, ends, source) in interventions {
        tx.execute(
            "INSERT INTO analytics.interventions (region, node_id, starts_at, ends_at, source) \
             VALUES ($1, $2, to_timestamp($3), to_timestamp($4), $5)",
            &[&region, &node, &starts, &ends, &source],
        )?;
    }
    tx.commit()?;
    // Apart: a missing table (migration not run yet) must not cost the rest.
    for (window, synthetic, zones) in live {
        let zones: serde_json::Map<String, serde_json::Value> =
            zones.into_iter().map(|(z, n)| (z, n.into())).collect();
        if let Err(e) = c.execute(
            "INSERT INTO analytics.live_zones (region, synthetic, window_start, span_s, zones) \
             VALUES ($1, $2, to_timestamp($3), $4, $5::text::jsonb) \
             ON CONFLICT (region, synthetic) DO UPDATE SET window_start = EXCLUDED.window_start, \
             span_s = EXCLUDED.span_s, zones = EXCLUDED.zones \
             WHERE analytics.live_zones.window_start <= EXCLUDED.window_start",
            &[
                &region,
                &synthetic,
                &(window as f64),
                &(window_s() as i32),
                &serde_json::Value::Object(zones).to_string(),
            ],
        ) {
            warn!(error = %e, region, "live zones not written");
        }
    }
    Ok(())
}

/// Grid index over street segments in local ENU meters (x east, z south).
/// Compact: the points of all lines in one
/// array, a segment is a point and the next; cells sorted with their segments
/// in one flat list (`u32`), searched in the same order as a map of lists.
pub struct Snapper {
    cell: f32,
    pts: Vec<Vec2>,
    /// Per point: the edge (index into `edges`) of the segment starting there,
    /// `NO_SEG` at a line's last point.
    seg: Vec<u32>,
    edges: Vec<i64>,
    cells: Vec<(i32, i32)>,
    /// Segments of `cells[c]` at `idx[start[c]..start[c + 1]]`.
    start: Vec<u32>,
    idx: Vec<u32>,
}

const NO_SEG: u32 = u32::MAX;

impl Snapper {
    pub fn new(lines: &[(i64, Vec<Vec2>)]) -> Self {
        let mut s = Snapper {
            cell: SNAP_M,
            pts: Vec::new(),
            seg: Vec::new(),
            edges: Vec::new(),
            cells: Vec::new(),
            start: Vec::new(),
            idx: Vec::new(),
        };
        let mut hits: Vec<((i32, i32), u32)> = Vec::new();
        for (edge, pts) in lines {
            if pts.len() < 2 {
                continue;
            }
            let e = s.edges.len() as u32;
            s.edges.push(*edge);
            for w in pts.windows(2) {
                let k = s.pts.len() as u32;
                s.pts.push(w[0]);
                s.seg.push(e);
                let (lo, hi) = (w[0].min(w[1]), w[0].max(w[1]));
                for gx in s.key(lo).0..=s.key(hi).0 {
                    for gz in s.key(lo).1..=s.key(hi).1 {
                        hits.push(((gx, gz), k));
                    }
                }
            }
            s.pts.push(pts[pts.len() - 1]);
            s.seg.push(NO_SEG);
        }
        hits.sort_unstable();
        for (c, k) in hits {
            if s.cells.last() != Some(&c) {
                s.cells.push(c);
                s.start.push(s.idx.len() as u32);
            }
            s.idx.push(k);
        }
        s.start.push(s.idx.len() as u32);
        s.pts.shrink_to_fit();
        s.seg.shrink_to_fit();
        s
    }

    fn key(&self, p: Vec2) -> (i32, i32) {
        (
            (p.x / self.cell).floor() as i32,
            (p.y / self.cell).floor() as i32,
        )
    }

    fn in_cell(&self, c: (i32, i32)) -> &[u32] {
        match self.cells.binary_search(&c) {
            Ok(i) => &self.idx[self.start[i] as usize..self.start[i + 1] as usize],
            Err(_) => &[],
        }
    }

    /// Nearest edge within `SNAP_M`.
    pub fn snap(&self, p: Vec2) -> Option<i64> {
        self.nearest(p).map(|(e, _)| e)
    }

    /// Distance to the nearest street axis, if one is within `SNAP_M`.
    pub fn distance(&self, p: Vec2) -> Option<f32> {
        self.nearest(p).map(|(_, d)| d)
    }

    fn nearest(&self, p: Vec2) -> Option<(i64, f32)> {
        let (kx, kz) = self.key(p);
        let mut best: Option<(i64, f32)> = None;
        for dx in -1..=1 {
            for dz in -1..=1 {
                for &k in self.in_cell((kx + dx, kz + dz)) {
                    let k = k as usize;
                    let (a, b) = (self.pts[k], self.pts[k + 1]);
                    let ab = b - a;
                    let t = ((p - a).dot(ab) / ab.length_squared().max(1e-6)).clamp(0.0, 1.0);
                    let d = p.distance(a + ab * t);
                    if d <= SNAP_M && best.is_none_or(|(_, bd)| d < bd) {
                        best = Some((self.edges[self.seg[k] as usize], d));
                    }
                }
            }
        }
        best
    }
}

/// Age bands a player may pick (optional).
pub const AGE_BANDS: [&str; 3] = ["u30", "30_59", "60p"];

/// Optional self-reported profile. Lives in the browser; the server keeps it in
/// memory and only counts players per day by it.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct Profile {
    pub age: Option<&'static str>,
    pub local: Option<bool>,
}

impl Profile {
    /// Unknown age bands count as no answer.
    pub fn parse(age: Option<&str>, local: Option<bool>) -> Self {
        Profile {
            age: age.and_then(|a| AGE_BANDS.iter().find(|b| **b == a).copied()),
            local,
        }
    }

    /// Keys as stored in `analytics.daily_profile`.
    fn keys(&self) -> (&'static str, &'static str) {
        let local = match self.local {
            Some(true) => "yes",
            Some(false) => "no",
            None => "na",
        };
        (self.age.unwrap_or("na"), local)
    }
}

/// Per-player analytics identity (memory only).
#[derive(Component, Clone, Copy)]
pub struct Tracked {
    pub pseudo: u64,
    pub synthetic: bool,
    /// False: the player objected; nothing of them reaches the aggregates.
    pub counted: bool,
    pub last_rate: f64,
    pub profile: Profile,
}

/// Person -> (dwell, part of it near an active hotspot), kept per person so
/// those who never count can be left out when written.
#[derive(Default)]
struct Bucket {
    persons: HashMap<u64, (f64, f64)>,
}

impl Bucket {
    fn add(&mut self, pseudo: u64, dt: f64, hot: bool) {
        let d = self.persons.entry(pseudo).or_default();
        d.0 += dt;
        if hot {
            d.1 += dt;
        }
    }

    /// Add the persons who count to `into` (pooling leftovers).
    fn pool(&self, into: &mut Bucket, counts: impl Fn(u64) -> bool) {
        for (&p, &(d, h)) in self.persons.iter().filter(|(p, _)| counts(**p)) {
            let e = into.persons.entry(p).or_default();
            e.0 += d;
            e.1 += h;
        }
    }

    /// One person makes up more than half of the time: the sum would be about
    /// them. (A lone person only gets here with k = 1, a test setting.)
    fn dominated(&self, counts: impl Fn(u64) -> bool) -> bool {
        let (n, max, sum) = self
            .persons
            .iter()
            .filter(|(p, _)| counts(**p))
            .fold((0, 0.0f64, 0.0), |(n, m, s), (_, e)| {
                (n + 1, m.max(e.0), s + e.0)
            });
        n > 1 && max > 0.5 * sum
    }

    /// Persons, dwell and hotspot dwell of those who count.
    fn sum(&self, counts: impl Fn(u64) -> bool) -> (usize, f64, f64) {
        self.persons
            .iter()
            .filter(|(p, _)| counts(**p))
            .fold((0, 0.0, 0.0), |(n, d, h), (_, (pd, ph))| {
                (n + 1, d + pd, h + ph)
            })
    }
}

/// Who counts: playing time today per pseudonym (memory only, like the
/// pseudonyms themselves).
pub struct Standing {
    /// Pseudonym -> (last fix, seconds played, counts).
    players: HashMap<u64, (f64, f64, bool)>,
    /// Seconds to play before counting ([`establish_s`]).
    need: f64,
}

impl Default for Standing {
    fn default() -> Self {
        Self {
            players: HashMap::new(),
            need: establish_s().max(0.0),
        }
    }
}

impl Standing {
    /// A fix at `now`: adds the time since the last one (gaps excluded).
    fn fix(&mut self, pseudo: u64, now: f64) {
        let e = self.players.entry(pseudo).or_insert((now, 0.0, false));
        let dt = now - e.0;
        if dt > 0.0 && dt <= MAX_GAP_S * 3.0 {
            e.1 += dt;
        }
        e.0 = now;
        e.2 |= e.1 >= self.need;
    }

    /// Counts at once (played on an earlier day).
    pub fn establish(&mut self, pseudo: u64, now: f64) {
        self.players.entry(pseudo).or_insert((now, 0.0, true)).2 = true;
    }

    pub fn counts(&self, pseudo: u64) -> bool {
        self.need <= 0.0 || self.players.get(&pseudo).is_some_and(|e| e.2)
    }

    /// Not counting and gone for longer than the grace time.
    fn left_early(&self, pseudo: u64, now: f64) -> bool {
        !self.counts(pseudo)
            && self
                .players
                .get(&pseudo)
                .is_none_or(|e| now - e.0 > self.need)
    }
}

/// Span of a week of pooled leftovers (rows start local Monday 00:00).
pub const WEEK_S: i32 = 7 * 86_400;

/// A saved state is dropped after this long (a region asleep for weeks).
const SAVED_MAX_AGE_S: f64 = 14.0 * 86_400.0;

/// The open buckets are saved at least this often while something changes: a
/// crash costs no more than this.
const SAVE_S: f64 = 300.0;

/// A place pooled over the week.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
enum Spot {
    Edge(i64),
    Hex(u8, u64),
    Place(String),
    /// Ratings of a zone.
    Rate(String),
    /// The whole region: who played that day (saved days only).
    Players,
}

impl Spot {
    fn tag(&self) -> String {
        match self {
            Spot::Edge(e) => format!("e{e}"),
            Spot::Hex(r, c) => format!("h{r}:{c}"),
            Spot::Place(z) => format!("p{z}"),
            // One hash per area, whatever the place in it: persons count once there.
            Spot::Rate(z) => match area_part(z) {
                Some((cell, _)) => format!("a{cell:x}"),
                None => format!("r{z}"),
            },
            Spot::Players => "n".into(),
        }
    }
}

/// One saved week or day bucket: persons only as per-place hashes.
#[derive(Serialize, Deserialize)]
struct SavedWeek {
    spot: Spot,
    start: i64,
    synthetic: bool,
    persons: Vec<(u64, f64, f64)>,
    /// [`Spot::Rate`]: person -> categories chosen (bits).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    rated: Vec<(u64, u16)>,
    /// (person, category, hours beyond the first). Apart from `rated`, so a
    /// version without it can still read the rest.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    again: Vec<(u64, u8, u16)>,
    /// A day still open at the stop; `start` is its midnight.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    day: bool,
    /// [`Spot::Players`]: joined and quick so far that day.
    #[serde(default)]
    starts: (i32, i32),
}

/// Players of a day from before a restart.
#[derive(Default)]
struct Earlier {
    /// By [`spot_hash`] of [`Spot::Players`].
    players: HashSet<u64>,
    joined: i32,
    quick: i32,
}

/// Ratings by (zone, day start, synthetic).
type RateDays = HashMap<(String, i64, bool), Raters>;

/// Day pseudonym -> hash of the weekly one at a place (one without a weekly
/// pseudonym: its own value, hashed the same way).
fn hashed(week_of: &HashMap<u64, (u64, i64)>, p: u64, spot: &Spot) -> u64 {
    hashed_tag(week_of, p, &spot.tag())
}

/// [`hashed`] with the place's [`Spot::tag`].
fn hashed_tag(week_of: &HashMap<u64, (u64, i64)>, p: u64, tag: &str) -> u64 {
    let weekly = week_of.get(&p).map_or(p, |e| e.0);
    h8(&[&weekly.to_le_bytes(), tag.as_bytes()])
}

/// First 8 bytes of SHA-256 over length-prefixed parts: the same in every
/// build, so a week's pseudonyms survive a deploy.
fn h8(parts: &[&[u8]]) -> u64 {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    for p in parts {
        h.update((p.len() as u64).to_le_bytes());
        h.update(p);
    }
    let d = h.finalize();
    let mut b = [0u8; 8];
    b.copy_from_slice(&d[..8]);
    u64::from_le_bytes(b)
}

/// Secret behind the weekly salt (`ELEMENTS_NOISE_KEY`, as for the noise):
/// without it a saved hash can't be tied to a session token.
fn week_secret() -> &'static [u8] {
    static K: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    K.get_or_init(|| std::env::var("ELEMENTS_NOISE_KEY").unwrap_or_default())
        .as_bytes()
}

/// Weekly pseudonym of a token; `monday` = local day number of the week's Monday.
fn week_pseudonym(token: &str, monday: i64) -> u64 {
    h8(&[
        b"week",
        week_secret(),
        &monday.to_le_bytes(),
        token.as_bytes(),
    ])
}

/// A weekly pseudonym as stored in one place's bucket: unlinkable across places.
fn spot_hash(weekly: u64, spot: &Spot) -> u64 {
    h8(&[&weekly.to_le_bytes(), spot.tag().as_bytes()])
}

/// Local day number of the Monday of `day` (day 0, 1970-01-01, was a Thursday).
fn monday(day: i64) -> i64 {
    day - (day + 3).rem_euclid(7)
}

/// Ratings of a zone are kept from this many different persons on.
pub const MIN_RATERS: usize = 3;

/// Ratings that don't reach [`MIN_RATERS`] at their place in a week, and those
/// near no place, count together for the H3 cell of this size around them
/// (about 2.5 km across), in the same week and from the same number on.
pub const AREA_RES: h3o::Resolution = h3o::Resolution::Seven;
/// `analytics.rating.place` of such an area: this and the cell in hex.
pub const AREA: &str = "area:";

/// Name of a rating's bucket inside an area: `@<cell>|<place>`, the place
/// empty near none. Zone ids never start with `@`.
fn in_area(cell: u64, place: &str) -> String {
    format!("@{cell:x}|{place}")
}

/// Cell of a stored area (`analytics.rating.place`).
pub fn area_cell(place: &str) -> Option<h3o::CellIndex> {
    let cell = u64::from_str_radix(place.strip_prefix(AREA)?, 16).ok()?;
    h3o::CellIndex::try_from(cell).ok()
}

/// Cell and place of [`in_area`].
fn area_part(name: &str) -> Option<(u64, &str)> {
    let (cell, place) = name.strip_prefix('@')?.split_once('|')?;
    Some((u64::from_str_radix(cell, 16).ok()?, place))
}

/// Who rated a place in a span: person -> in how many hours they chose each
/// of [`crate::web::CATEGORIES`] (in an hour: 0 or 1).
type Raters = HashMap<u64, Picks>;
type Picks = [u16; crate::web::CATEGORIES.len()];

/// Pool: hours add up.
fn add_picks(into: &mut Picks, from: &Picks) {
    for (a, b) in into.iter_mut().zip(from) {
        *a = a.saturating_add(*b);
    }
}

fn rating_row(place: &str, start: i64, span: i32, synthetic: bool, r: &Raters) -> Row {
    Row::Rating {
        place: place.to_string(),
        start,
        span,
        synthetic,
        persons: r.len() as i32,
        counts: crate::web::CATEGORIES
            .iter()
            .enumerate()
            .map(|(i, c)| (*c, r.values().map(|m| i32::from(m[i])).sum()))
            .filter(|(_, n)| *n > 0)
            .collect(),
    }
}

/// A category made at run time (an answer to a city question, `q<id>.<n>`),
/// kept once for good: at most a few per question.
pub fn intern(s: &str) -> &'static str {
    static SEEN: std::sync::Mutex<Vec<&'static str>> = std::sync::Mutex::new(Vec::new());
    let mut seen = SEEN.lock().unwrap();
    if let Some(&x) = seen.iter().find(|x| **x == s) {
        return x;
    }
    let x: &'static str = Box::leak(s.to_string().into_boxed_str());
    seen.push(x);
    x
}

/// H3 cell of about 170 m around a junction: a different place for the
/// challenges ("rate in n places"), nothing is counted per cell.
pub fn mood_cell(lat: f64, lon: f64) -> u64 {
    h3o::LatLng::new(lat, lon).map_or(0, |ll| u64::from(ll.to_cell(h3o::Resolution::Nine)))
}

#[derive(Resource)]
pub struct Aggregator {
    k: usize,
    snap: Snapper,
    salt: (i64, u64),
    last_seen: HashMap<u64, (f64, Option<i64>)>,
    dwell: HashMap<(i64, i64, bool), Bucket>,
    /// Persons per segment and hour, for the exports.
    street_hours: HashMap<(i64, i64, bool), HashSet<u64>>,
    /// Ratings per (zone, start, span, synthetic): hours, then the day.
    rates: HashMap<(String, i64, i32, bool), Raters>,
    /// Their day leftovers: (zone, week start, synthetic) -> persons by
    /// [`spot_hash`]. Saved over a stop like `weeks`.
    rate_weeks: HashMap<(String, i64, bool), Raters>,
    /// The same for closed days and those open at a stop.
    rate_days: HashMap<(String, i64, bool), Raters>,
    /// Beside the two above, by [`in_area`] and day: what counts for the area
    /// if the place gets no row of its own (which takes it out here).
    rate_areas: HashMap<(String, i64, bool), Raters>,
    /// Answers to the city's questions: (UTC day, category, synthetic) -> count to add.
    moods: HashMap<(i64, &'static str, bool), i32>,
    /// (UTC day, pseudonym, question id) already counted in `#q<id>`.
    answered: HashSet<(i64, u64, i64)>,
    /// Zones (id, ENU centre, own radius or `ZONE_R_M`).
    zones: Vec<(String, Vec2, Option<f32>)>,
    /// Last zone per pseudonym.
    zone_of: HashMap<u64, usize>,
    /// Live-Lage: (window, synthetic) -> zone id -> persons; everyone counts at once.
    live: HashMap<(i64, bool), HashMap<String, HashSet<u64>>>,
    /// First whole window of this process: an earlier one would undercount.
    live_from: i64,
    live_k: Option<usize>,
    /// (from, to, hour, synthetic) -> persons.
    flows: HashMap<(usize, usize, i64, bool), HashSet<u64>>,
    /// Leftovers of hours below k: (from, to, day, synthetic) -> persons.
    flow_rest: HashMap<(usize, usize, i64, bool), HashSet<u64>>,
    /// (day, synthetic) -> person -> latest profile keys.
    daily: HashMap<(i64, bool), HashMap<u64, (&'static str, &'static str)>>,
    /// Region origin for H3 (ENU -> lat/lon); `None` disables hexes.
    hex_origin: Option<(f64, f64)>,
    /// (res, cell, hour, synthetic) -> persons, dwell.
    hexes: HashMap<(u8, u64, i64, bool), Bucket>,
    /// Last fix time and cells per pseudonym, for hex dwell.
    last_hex: HashMap<u64, (f64, [u64; HEX_RES.len()])>,
    /// Focus places (id, centre, radius) for visitors per hour.
    focus: Vec<(String, Vec2, f32)>,
    /// (zone id, hour, synthetic) -> persons, dwell inside.
    places: HashMap<(String, i64, bool), Bucket>,
    /// Last fix time and focus places (indices) per pseudonym.
    last_place: HashMap<u64, (f64, Vec<usize>)>,
    /// Leftovers below k, pooled coarser in time (memory only, like all
    /// buckets): (edge, start, span, synthetic), (res, cell, day, synthetic),
    /// (zone id, day, synthetic).
    dwell_rest: HashMap<(i64, i64, i64, bool), Bucket>,
    hex_rest: HashMap<(u8, u64, i64, bool), Bucket>,
    place_rest: HashMap<(String, i64, bool), Bucket>,
    /// Day leftovers below k: (place, week start, synthetic) -> persons by
    /// [`spot_hash`]. Saved over a stop.
    weeks: HashMap<(Spot, i64, bool), Bucket>,
    /// The same per day: filled when the day closes, or at a stop and saved,
    /// so a restart does not split the day.
    days: HashMap<(Spot, i64, bool), Bucket>,
    /// Day -> its players before the last restart.
    earlier: HashMap<i64, Earlier>,
    /// Daily pseudonym -> (weekly pseudonym, local day it was made).
    week_of: HashMap<u64, (u64, i64)>,
    pub standing: Standing,
    /// Day -> pseudonyms flagged by the plausibility check.
    flagged: HashMap<i64, HashSet<u64>>,
    /// Day -> new identity -> (joined at, first claim at): time to the first
    /// claim, written as two counts per day (memory only).
    starts: HashMap<i64, HashMap<u64, (f64, Option<f64>)>>,
    /// Save the open buckets: on once the last saved state is read back, else
    /// the first save would replace it.
    saving: bool,
    /// Something changed since the last save.
    unsaved: bool,
    next_save: f64,
    tx: AnalyticsTx,
    /// Local days of the region (`clock.rs`): pooling, people per day, the daily salt.
    pub clock: crate::clock::Clock,
}

impl Aggregator {
    pub fn new(snap: Snapper, zones: Vec<(String, Vec2, Option<f32>)>, tx: AnalyticsTx) -> Self {
        Self {
            clock: Default::default(),
            k: k_min(),
            snap,
            salt: (0, 0),
            last_seen: HashMap::new(),
            dwell: HashMap::new(),
            street_hours: HashMap::new(),
            rates: HashMap::new(),
            rate_weeks: HashMap::new(),
            rate_days: HashMap::new(),
            rate_areas: HashMap::new(),
            moods: HashMap::new(),
            answered: HashSet::new(),
            zones,
            zone_of: HashMap::new(),
            live: HashMap::new(),
            live_from: ((now_s() as i64).div_euclid(window_s()) + 1) * window_s(),
            live_k: live_k(),
            flows: HashMap::new(),
            flow_rest: HashMap::new(),
            daily: HashMap::new(),
            hex_origin: None,
            hexes: HashMap::new(),
            last_hex: HashMap::new(),
            focus: Vec::new(),
            places: HashMap::new(),
            last_place: HashMap::new(),
            dwell_rest: HashMap::new(),
            hex_rest: HashMap::new(),
            place_rest: HashMap::new(),
            weeks: HashMap::new(),
            days: HashMap::new(),
            earlier: HashMap::new(),
            week_of: HashMap::new(),
            standing: Standing::default(),
            flagged: HashMap::new(),
            starts: HashMap::new(),
            saving: false,
            unsaved: false,
            next_save: 0.0,
            tx,
        }
    }

    /// Also aggregate into H3 cells ([`HEX_RES`]) per hour.
    pub fn with_hexes(mut self, origin_lat: f64, origin_lon: f64) -> Self {
        self.hex_origin = Some((origin_lat, origin_lon));
        self
    }

    fn observe_hexes(&mut self, t: &Tracked, pos: Vec3, now: f64, hot: bool) {
        let Some((lat0, lon0)) = self.hex_origin else {
            return;
        };
        let (lat, lon) = elements_shared::geo::unproject_enu(pos, lat0, lon0);
        let Ok(ll) = h3o::LatLng::new(lat, lon) else {
            return;
        };
        let cells = HEX_RES
            .map(|r| h3o::Resolution::try_from(r).map_or(0, |res| u64::from(ll.to_cell(res))));
        let hour = (now as i64).div_euclid(3600) * 3600;
        let day = self.day0(now);
        let prev = self.last_hex.insert(t.pseudo, (now, cells));
        for (i, &cell) in cells.iter().enumerate() {
            let b = self
                .hexes
                .entry((
                    HEX_RES[i],
                    cell,
                    if hex_daily(HEX_RES[i]) { day } else { hour },
                    t.synthetic,
                ))
                .or_default();
            let mut dt = 0.0;
            if let Some((last, pc)) = prev {
                if pc[i] == cell && now - last <= MAX_GAP_S {
                    dt = now - last;
                }
            }
            b.add(t.pseudo, dt, hot);
        }
    }

    /// A rating here would count for a zone.
    pub fn near_zone(&self, p: Vec2) -> bool {
        self.zone(p).is_some()
    }

    fn zone(&self, p: Vec2) -> Option<usize> {
        self.zones
            .iter()
            .enumerate()
            .map(|(i, (_, c, r))| (i, c.distance(p), r.unwrap_or(ZONE_R_M)))
            .filter(|&(_, d, r)| d <= r)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(i, _, _)| i)
    }

    /// New zones (editor): pending flows and last zones follow their ids;
    /// those of removed zones are dropped.
    pub fn set_zones(&mut self, zones: Vec<(String, Vec2, Option<f32>)>) {
        let to_new: Vec<Option<usize>> = self
            .zones
            .iter()
            .map(|(id, _, _)| zones.iter().position(|z| &z.0 == id))
            .collect();
        let map = |i: usize| to_new.get(i).copied().flatten();
        self.zone_of = std::mem::take(&mut self.zone_of)
            .into_iter()
            .filter_map(|(p, z)| Some((p, map(z)?)))
            .collect();
        self.flows = std::mem::take(&mut self.flows)
            .into_iter()
            .filter_map(|((a, b, h, s), v)| Some(((map(a)?, map(b)?, h, s), v)))
            .collect();
        self.flow_rest = std::mem::take(&mut self.flow_rest)
            .into_iter()
            .filter_map(|((a, b, d, s), v)| Some(((map(a)?, map(b)?, d, s), v)))
            .collect();
        self.zones = zones;
    }

    /// Focus places (editor): visitors per hour from now on.
    pub fn set_focus(&mut self, focus: Vec<(String, Vec2, f32)>) {
        self.focus = focus;
        self.last_place.clear();
    }

    fn observe_places(&mut self, t: &Tracked, p: Vec2, now: f64) {
        if self.focus.is_empty() {
            return;
        }
        let inside: Vec<usize> = (0..self.focus.len())
            .filter(|&i| self.focus[i].1.distance(p) <= self.focus[i].2)
            .collect();
        let hour = (now as i64).div_euclid(3600) * 3600;
        let prev = self.last_place.insert(t.pseudo, (now, inside.clone()));
        for i in inside {
            let dt = prev
                .as_ref()
                .filter(|(last, ids)| now - last <= MAX_GAP_S && ids.contains(&i))
                .map_or(0.0, |(last, _)| now - last);
            self.places
                .entry((self.focus[i].0.clone(), hour, t.synthetic))
                .or_default()
                .add(t.pseudo, dt, false);
        }
    }

    /// Hash of token and a salt that changes every local day.
    pub fn pseudonym(&mut self, token: &str, now: f64) -> u64 {
        let day = self.clock.day(now);
        if self.salt.0 != day {
            self.salt = (
                day,
                std::collections::hash_map::RandomState::new()
                    .build_hasher()
                    .finish(),
            );
        }
        let mut h = std::collections::hash_map::DefaultHasher::new();
        h.write_u64(self.salt.1);
        h.write(token.as_bytes());
        let p = h.finish();
        self.week_of
            .insert(p, (week_pseudonym(token, monday(day)), day));
        p
    }

    /// Number of day and week buckets.
    fn pooled(&self) -> [usize; 5] {
        [
            self.days.len(),
            self.weeks.len(),
            self.rate_days.len(),
            self.rate_weeks.len(),
            self.rate_areas.len(),
        ]
    }

    /// What is still open in finer buckets (windows, hours), as it would join
    /// its day now: persons who count, by their hash at the place.
    fn open_days(&self) -> (HashMap<(Spot, i64, bool), Bucket>, RateDays) {
        let mut days: HashMap<(Spot, i64, bool), Bucket> = HashMap::new();
        let mut add = |spot: Spot, at: i64, synthetic: bool, b: &Bucket| {
            let mut counting = (b.persons.iter())
                .filter(|(&p, _)| synthetic || self.standing.counts(p))
                .peekable();
            if counting.peek().is_none() {
                return;
            }
            let tag = spot.tag();
            let into = days
                .entry((spot, self.day0(at as f64), synthetic))
                .or_default();
            for (&p, &(d, h)) in counting {
                let e = into
                    .persons
                    .entry(hashed_tag(&self.week_of, p, &tag))
                    .or_default();
                e.0 += d;
                e.1 += h;
            }
        };
        for (&(edge, at, synthetic), b) in &self.dwell {
            add(Spot::Edge(edge), at, synthetic, b);
        }
        for (&(edge, at, _, synthetic), b) in &self.dwell_rest {
            add(Spot::Edge(edge), at, synthetic, b);
        }
        for (&(res, cell, at, synthetic), b) in self.hexes.iter().chain(&self.hex_rest) {
            add(Spot::Hex(res, cell), at, synthetic, b);
        }
        for ((zone, at, synthetic), b) in self.places.iter().chain(&self.place_rest) {
            add(Spot::Place(zone.clone()), *at, *synthetic, b);
        }
        let mut rates = RateDays::new();
        for ((place, at, _, synthetic), r) in &self.rates {
            let at = self.day0(*at as f64);
            for name in [self.own_bucket(place), self.area_bucket(place)]
                .into_iter()
                .flatten()
            {
                let spot = Spot::Rate(name.clone());
                let day = rates.entry((name, at, *synthetic)).or_default();
                for (&p, &m) in r {
                    add_picks(day.entry(hashed(&self.week_of, p, &spot)).or_default(), &m);
                }
            }
        }
        (days, rates)
    }

    /// Everything open (JSON), `None` if there is nothing. A place and day may
    /// come twice (closed and open part); [`Self::restore_weeks`] adds them up.
    pub fn save_weeks(&self) -> Option<String> {
        let (open, open_rates) = self.open_days();
        let places = [(&self.weeks, false), (&self.days, true), (&open, true)];
        let rates = [
            (&self.rate_weeks, false),
            (&self.rate_days, true),
            (&self.rate_areas, true),
            (&open_rates, true),
        ];
        let mut saved: Vec<SavedWeek> = Vec::new();
        for (map, day) in places {
            for ((spot, start, synthetic), b) in map {
                saved.push(SavedWeek {
                    spot: spot.clone(),
                    start: *start,
                    synthetic: *synthetic,
                    persons: b.persons.iter().map(|(&p, &(d, h))| (p, d, h)).collect(),
                    rated: Vec::new(),
                    again: Vec::new(),
                    day,
                    starts: (0, 0),
                });
            }
        }
        for (map, day) in rates {
            for ((place, start, synthetic), r) in map {
                saved.push(SavedWeek {
                    spot: Spot::Rate(place.clone()),
                    start: *start,
                    synthetic: *synthetic,
                    persons: Vec::new(),
                    rated: r
                        .iter()
                        .map(|(&p, m)| {
                            let bits = (0..m.len()).filter(|&i| m[i] > 0);
                            (p, bits.fold(0, |b, i| b | 1 << i))
                        })
                        .collect(),
                    again: r
                        .iter()
                        .flat_map(|(&p, m)| {
                            (0..m.len())
                                .filter(|&i| m[i] > 1)
                                .map(move |i| (p, i as u8, m[i] - 1))
                        })
                        .collect(),
                    day,
                    starts: (0, 0),
                });
            }
        }
        saved.retain(|w| !w.persons.is_empty() || !w.rated.is_empty());
        // Who played today, with those from before an earlier restart.
        let days: HashSet<i64> = self
            .daily
            .keys()
            .filter(|(_, synthetic)| !synthetic)
            .map(|(day, _)| *day)
            .chain(self.earlier.keys().copied())
            .collect();
        for day in days {
            let mut players = self.players_now(day);
            let mut starts = self.starts_now(day);
            if let Some(e) = self.earlier.get(&day) {
                players.extend(&e.players);
                starts = (starts.0 + e.joined, starts.1 + e.quick);
            }
            if players.is_empty() && starts == (0, 0) {
                continue;
            }
            saved.push(SavedWeek {
                spot: Spot::Players,
                start: day,
                synthetic: false,
                persons: players.into_iter().map(|p| (p, 0.0, 0.0)).collect(),
                rated: Vec::new(),
                again: Vec::new(),
                day: true,
                starts,
            });
        }
        (!saved.is_empty()).then(|| serde_json::to_string(&saved).unwrap_or_default())
    }

    /// Real players of `day` who count, seen by this process, as hashes.
    fn players_now(&self, day: i64) -> HashSet<u64> {
        self.daily
            .get(&(day, false))
            .into_iter()
            .flat_map(HashMap::keys)
            .filter(|&&p| self.standing.counts(p))
            .map(|&p| hashed(&self.week_of, p, &Spot::Players))
            .collect()
    }

    /// Joined and quick of `day`, as far as this process saw them.
    fn starts_now(&self, day: i64) -> (i32, i32) {
        self.starts.get(&day).map_or((0, 0), |s| {
            let quick = s
                .values()
                .filter(|(at, first)| first.is_some_and(|f| f - at <= QUICK_S))
                .count();
            (s.len() as i32, quick as i32)
        })
    }

    /// Take saved week and day buckets back (merged into what is there).
    pub fn restore_weeks(&mut self, json: &str) -> usize {
        let saved: Vec<SavedWeek> = match serde_json::from_str(json) {
            Ok(s) => s,
            Err(e) => {
                warn!(error = %e, "saved week buckets unreadable, dropped");
                return 0;
            }
        };
        let n = saved.len();
        for w in saved {
            if w.spot == Spot::Players {
                let e = self.earlier.entry(w.start).or_default();
                e.players.extend(w.persons.iter().map(|p| p.0));
                e.joined += w.starts.0;
                e.quick += w.starts.1;
                continue;
            }
            if let Spot::Rate(place) = w.spot {
                let into = if area_part(&place).is_some() {
                    &mut self.rate_areas
                } else if w.day {
                    &mut self.rate_days
                } else {
                    &mut self.rate_weeks
                };
                let r = into.entry((place, w.start, w.synthetic)).or_default();
                for (p, bits) in w.rated {
                    let m: Picks = std::array::from_fn(|i| bits >> i & 1);
                    add_picks(r.entry(p).or_default(), &m);
                }
                for (p, i, n) in w.again {
                    if let Some(c) = r.entry(p).or_default().get_mut(i as usize) {
                        *c = c.saturating_add(n);
                    }
                }
                continue;
            }
            let into = if w.day {
                &mut self.days
            } else {
                &mut self.weeks
            };
            let b = into.entry((w.spot, w.start, w.synthetic)).or_default();
            for (p, d, h) in w.persons {
                let e = b.persons.entry(p).or_default();
                e.0 += d;
                e.1 += h;
            }
        }
        n
    }

    /// Record a position fix (ENU meters); `hot` = near an active hotspot.
    /// Distance to the nearest street axis (plausibility check).
    pub fn street_distance(&self, pos: Vec3) -> Option<f32> {
        self.snap.distance(Vec2::new(pos.x, pos.z))
    }

    pub fn observe(&mut self, t: &Tracked, pos: Vec3, now: f64, hot: bool) {
        let p2 = Vec2::new(pos.x, pos.z);
        self.unsaved = true;
        if !t.synthetic {
            self.standing.fix(t.pseudo, now);
        }
        let day = self.day0(now);
        self.daily
            .entry((day, t.synthetic))
            .or_default()
            .insert(t.pseudo, t.profile.keys());
        let zone = self.zone(p2);
        // Seen recently (any fix, in a zone or not): a zone change is a walk.
        let recent = self
            .last_seen
            .get(&t.pseudo)
            .is_some_and(|&(last, _)| now - last <= FLOW_GAP_S);
        let window = (now as i64).div_euclid(window_s()) * window_s();
        if self.live_k.is_some() && window >= self.live_from {
            let w = self.live.entry((window, t.synthetic)).or_default();
            let near = zone.filter(|&z| {
                let (_, c, r) = &self.zones[z];
                c.distance(p2) <= r.unwrap_or(ZONE_R_M).min(LIVE_R_M)
            });
            if let Some(z) = near {
                let id = &self.zones[z].0;
                match w.get_mut(id) {
                    Some(p) => {
                        p.insert(t.pseudo);
                    }
                    None => {
                        w.insert(id.clone(), HashSet::from([t.pseudo]));
                    }
                }
            }
        }
        if let Some(z) = zone {
            let prev = self
                .zone_of
                .insert(t.pseudo, z)
                .filter(|&p| p != z && recent);
            if let Some(prev) = prev {
                let hour = (now as i64).div_euclid(3600) * 3600;
                self.flows
                    .entry((prev, z, hour, t.synthetic))
                    .or_default()
                    .insert(t.pseudo);
            }
        }
        self.observe_hexes(t, pos, now, hot);
        self.observe_places(t, p2, now);
        let edge = self.snap.snap(p2);
        let prev = self.last_seen.insert(t.pseudo, (now, edge));
        let Some(edge) = edge else { return };
        let window = (now as i64).div_euclid(window_s()) * window_s();
        self.street_hours
            .entry((edge, window.div_euclid(3600) * 3600, t.synthetic))
            .or_default()
            .insert(t.pseudo);
        let b = self.dwell.entry((edge, window, t.synthetic)).or_default();
        let mut dt = 0.0;
        if let Some((last, Some(prev_edge))) = prev {
            if prev_edge == edge && now - last <= MAX_GAP_S {
                dt = now - last;
            }
        }
        b.add(t.pseudo, dt, hot);
    }

    /// One answer of a rating card at the junction `at` (ENU): for the nearest
    /// zone around it (as for flows).
    pub fn rate(
        &mut self,
        at: Vec2,
        category: &'static str,
        pseudo: u64,
        synthetic: bool,
        now: f64,
    ) {
        let day = (now as i64).div_euclid(86_400) * 86_400;
        // An answer to a city question: its persons too, once a day each.
        if let Some(id) = category
            .strip_prefix('q')
            .and_then(|q| q.split_once('.'))
            .and_then(|(id, _)| id.parse::<i64>().ok())
        {
            *self.moods.entry((day, category, synthetic)).or_default() += 1;
            if self.answered.insert((day, pseudo, id)) {
                let persons = intern(&format!("#q{id}"));
                *self.moods.entry((day, persons, synthetic)).or_default() += 1;
            }
            return;
        }
        // One place only, also where places overlap: else one minus the other
        // would give the rest.
        let place = match self.zone(at) {
            Some(i) => Some(self.zones[i].0.clone()),
            None => self.area_at(at).map(|cell| in_area(cell, "")),
        };
        let bit = crate::web::CATEGORIES.iter().position(|c| *c == category);
        self.unsaved = true;
        if let (Some(id), Some(bit)) = (place, bit) {
            let hour = (now as i64).div_euclid(3600) * 3600;
            self.rates
                .entry((id, hour, 3600, synthetic))
                .or_default()
                .entry(pseudo)
                .or_default()[bit] = 1;
        }
    }

    /// H3 cell ([`AREA_RES`]) at a point (ENU).
    fn area_at(&self, p: Vec2) -> Option<u64> {
        let (lat0, lon0) = self.hex_origin?;
        let (lat, lon) = elements_shared::geo::unproject_enu(Vec3::new(p.x, 0.0, p.y), lat0, lon0);
        let ll = h3o::LatLng::new(lat, lon).ok()?;
        Some(u64::from(ll.to_cell(AREA_RES)))
    }

    /// The place's own bucket of leftovers; none for ratings near no place.
    fn own_bucket(&self, place: &str) -> Option<String> {
        area_part(place).is_none().then(|| place.to_string())
    }

    /// The bucket of a place's (or of placeless) ratings in their area.
    fn area_bucket(&self, place: &str) -> Option<String> {
        if area_part(place).is_some() {
            return Some(place.to_string());
        }
        let z = self.zones.iter().find(|z| z.0 == place)?;
        Some(in_area(self.area_at(z.1)?, place))
    }

    /// Start (unix s) of the local day of `now`.
    fn day0(&self, now: f64) -> i64 {
        self.clock.day_start(self.clock.day(now)) as i64
    }

    /// A real player flagged by the plausibility check today (counted per day).
    pub fn flagged(&mut self, pseudo: u64, now: f64) {
        let day = self.day0(now);
        self.flagged.entry(day).or_default().insert(pseudo);
        self.daily.entry((day, false)).or_default();
    }

    /// A new identity (first `hello` ever) joined as a player.
    pub fn joined(&mut self, pseudo: u64, now: f64) {
        let day = self.day0(now);
        self.unsaved = true;
        self.starts
            .entry(day)
            .or_default()
            .entry(pseudo)
            .or_insert((now, None));
        self.daily.entry((day, false)).or_default();
    }

    /// A claim went through: the first one of a new identity is noted.
    pub fn claimed(&mut self, pseudo: u64, now: f64) {
        for s in self.starts.values_mut() {
            if let Some(e) = s.get_mut(&pseudo) {
                e.1.get_or_insert(now);
                self.unsaved = true;
            }
        }
    }

    /// Take a person out of everything not written yet (they objected).
    pub fn withdraw(&mut self, pseudo: u64) {
        self.forget(pseudo);
        // Out of the saved state too, with the next flush.
        (self.unsaved, self.next_save) = (true, 0.0);
        if let Some(&(w, _)) = self.week_of.get(&pseudo) {
            for ((spot, _, _), b) in self.weeks.iter_mut().chain(&mut self.days) {
                b.persons.remove(&spot_hash(w, spot));
            }
            for ((place, _, _), r) in (self.rate_weeks.iter_mut())
                .chain(&mut self.rate_days)
                .chain(&mut self.rate_areas)
            {
                r.remove(&spot_hash(w, &Spot::Rate(place.clone())));
            }
            for e in self.earlier.values_mut() {
                e.players.remove(&spot_hash(w, &Spot::Players));
            }
        }
        for s in self.starts.values_mut() {
            s.remove(&pseudo);
        }
        for b in self
            .dwell
            .values_mut()
            .chain(self.hexes.values_mut())
            .chain(self.places.values_mut())
            .chain(self.dwell_rest.values_mut())
            .chain(self.hex_rest.values_mut())
            .chain(self.place_rest.values_mut())
        {
            b.persons.remove(&pseudo);
        }
        for r in self.rates.values_mut() {
            r.remove(&pseudo);
        }
        for p in self
            .flows
            .values_mut()
            .chain(self.flow_rest.values_mut())
            .chain(self.street_hours.values_mut())
        {
            p.remove(&pseudo);
        }
        for p in self.live.values_mut().flat_map(HashMap::values_mut) {
            p.remove(&pseudo);
        }
        for p in self.daily.values_mut() {
            p.remove(&pseudo);
        }
        self.standing.players.remove(&pseudo);
    }

    pub fn forget(&mut self, pseudo: u64) {
        self.last_seen.remove(&pseudo);
        self.zone_of.remove(&pseudo);
        self.last_hex.remove(&pseudo);
        self.last_place.remove(&pseudo);
    }

    /// Write closed windows with >= k counting persons (drop the rest) and
    /// pending ratings. A window is closed once it ended at least the grace
    /// time ago ([`establish_s`]); `all` (shutdown) closes the rest too: what
    /// has not ended is never written as a part (the other part would overwrite
    /// it), it waits in its day, saved over the stop.
    pub fn flush(&mut self, now: f64, all: bool) {
        let grace = self.standing.need;
        let closed = |end: i64| all || end as f64 + grace <= now;
        // Local days (23 or 25 hours around a clock change).
        let clock = self.clock.clone();
        let day0 = |t: i64| clock.day_start(clock.day(t as f64)) as i64;
        let day_end = |d: i64| clock.day_start(clock.day(d as f64) + 1) as i64;
        let standing = &self.standing;
        let counts = |synthetic: bool, p: u64| synthetic || standing.counts(p);
        let mut rows = Vec::new();
        let pooled = self.pooled();
        let (mut kept, mut dropped) = (0, 0);
        let k = self.k;
        // Days over, or open at a stop: to `days`.
        let mut to_days: Vec<(Spot, i64, bool, Bucket)> = Vec::new();
        // No grace, and an open window never goes out (shutdown): the last
        // whole one stays on the screen.
        let live_k = self.live_k.unwrap_or(usize::MAX);
        self.live.retain(|&(window, synthetic), zones| {
            if ((window + window_s()) as f64) > now {
                return true;
            }
            rows.push(Row::Live {
                window,
                synthetic,
                zones: zones
                    .iter()
                    .filter(|(_, p)| p.len() >= live_k)
                    .map(|(z, p)| (z.clone(), live_rounded(p.len())))
                    .collect(),
            });
            false
        });
        let mut per_window: HashMap<(i64, bool), (i32, i32, HashSet<u64>)> = HashMap::new();
        let dwell_rest = &mut self.dwell_rest;
        self.dwell.retain(|&(edge, window, synthetic), b| {
            if !closed(window + window_s()) {
                return true;
            }
            let w = per_window.entry((window, synthetic)).or_default();
            w.2.extend(b.persons.keys().filter(|&&p| counts(synthetic, p)));
            let (n, dwell_s, hot_s) = b.sum(|p| counts(synthetic, p));
            let over = (window + window_s()) as f64 <= now;
            if over && n >= k && !b.dominated(|p| counts(synthetic, p)) {
                w.0 += 1;
                kept += 1;
                rows.push(Row::Dwell {
                    edge,
                    window,
                    span: window_s() as i32,
                    synthetic,
                    persons: n as i32,
                    dwell_s: dwell_s.round() as i32,
                    hotspot_dwell_s: hot_s.round() as i32,
                });
            } else {
                w.1 += 1;
                dropped += 1;
                // Into the segment's leftovers of this hour.
                let hour = window.div_euclid(3600) * 3600;
                b.pool(
                    dwell_rest.entry((edge, hour, 3600, synthetic)).or_default(),
                    |p| counts(synthetic, p),
                );
            }
            false
        });
        // Leftovers: an hour that reaches k is written, else it joins the day.
        let mut to_day = Vec::new();
        self.dwell_rest
            .retain(|&(edge, start, span, synthetic), b| {
                if span != 3600 || !closed(start + 3600) {
                    return true;
                }
                let (n, dwell_s, hot_s) = b.sum(|p| counts(synthetic, p));
                let over = (start + 3600) as f64 <= now;
                if over && n >= k && !b.dominated(|p| counts(synthetic, p)) {
                    rows.push(Row::Dwell {
                        edge,
                        window: start,
                        span: 3600,
                        synthetic,
                        persons: n as i32,
                        dwell_s: dwell_s.round() as i32,
                        hotspot_dwell_s: hot_s.round() as i32,
                    });
                } else if n > 0 {
                    to_day.push(((edge, day0(start), 86_400, synthetic), std::mem::take(b)));
                }
                false
            });
        for (key, b) in to_day {
            b.pool(self.dwell_rest.entry(key).or_default(), |_| true);
        }
        self.dwell_rest
            .retain(|&(edge, start, span, synthetic), b| {
                if span != 86_400 || !closed(day_end(start)) {
                    return true;
                }
                to_days.push((Spot::Edge(edge), start, synthetic, std::mem::take(b)));
                false
            });
        for ((window, synthetic), (kept, dropped, persons)) in per_window {
            rows.push(Row::Suppressed {
                window,
                synthetic,
                kept,
                dropped,
                persons: (persons.len() >= k).then_some(persons.len() as i32),
            });
        }
        // Flows: closed hours, >= k persons; the rest pooled per day.
        let zones = &self.zones;
        let flow_rest = &mut self.flow_rest;
        self.flows.retain(|&(from, to, hour, synthetic), persons| {
            if !closed(hour + 3600) {
                return true;
            }
            let n = persons.iter().filter(|&&p| counts(synthetic, p)).count();
            if n >= k {
                rows.push(Row::Flow {
                    from: zones[from].0.clone(),
                    to: zones[to].0.clone(),
                    hour,
                    synthetic,
                    persons: n as i32,
                });
            } else {
                let day = day0(hour);
                flow_rest
                    .entry((from, to, day, synthetic))
                    .or_default()
                    .extend(persons.iter().filter(|&&p| counts(synthetic, p)));
            }
            false
        });
        self.flow_rest
            .retain(|&(from, to, day, synthetic), persons| {
                if !closed(day_end(day)) {
                    return true;
                }
                if persons.len() >= k {
                    rows.push(Row::FlowDay {
                        from: zones[from].0.clone(),
                        to: zones[to].0.clone(),
                        day: clock.day(day as f64),
                        synthetic,
                        persons: persons.len() as i32,
                    });
                }
                false
            });
        // Hexes: closed hours (finest level: days), >= k persons; kept/dropped per resolution.
        let mut hex_sup: HashMap<(u8, i64, bool), (i32, i32)> = HashMap::new();
        let hex_rest = &mut self.hex_rest;
        self.hexes.retain(|&(res, cell, hour, synthetic), b| {
            let daily = hex_daily(res);
            let end = if daily { day_end(hour) } else { hour + 3600 };
            if !closed(end) {
                return true;
            }
            if daily && b.persons.keys().any(|&p| counts(synthetic, p)) {
                to_days.push((Spot::Hex(res, cell), hour, synthetic, std::mem::take(b)));
                return false;
            }
            if daily && end as f64 > now {
                return false;
            }
            let s = hex_sup.entry((res, hour, synthetic)).or_default();
            let (n, dwell_s, hot_s) = b.sum(|p| counts(synthetic, p));
            if !daily && end as f64 <= now && n >= k {
                s.0 += 1;
                rows.push(Row::HexDwell {
                    res,
                    cell,
                    hour,
                    span: 3600,
                    synthetic,
                    persons: n as i32,
                    dwell_s: dwell_s.round() as i32,
                    hotspot_dwell_s: hot_s.round() as i32,
                });
            } else {
                s.1 += 1;
                if daily {
                    return false;
                }
                let day = day0(hour);
                b.pool(
                    hex_rest.entry((res, cell, day, synthetic)).or_default(),
                    |p| counts(synthetic, p),
                );
            }
            false
        });
        self.hex_rest.retain(|&(res, cell, day, synthetic), b| {
            if !closed(day_end(day)) {
                return true;
            }
            to_days.push((Spot::Hex(res, cell), day, synthetic, std::mem::take(b)));
            false
        });
        // Focus places: visitors per hour, leftovers per day.
        let place_rest = &mut self.place_rest;
        self.places.retain(|(zone, hour, synthetic), b| {
            if !closed(hour + 3600) {
                return true;
            }
            let (n, dwell_s, _) = b.sum(|p| counts(*synthetic, p));
            if (hour + 3600) as f64 <= now && n >= k {
                rows.push(Row::PlaceVisit {
                    zone: zone.clone(),
                    start: *hour,
                    span: 3600,
                    synthetic: *synthetic,
                    persons: n as i32,
                    dwell_s: dwell_s.round() as i32,
                });
            } else {
                let day = day0(*hour);
                b.pool(
                    place_rest
                        .entry((zone.clone(), day, *synthetic))
                        .or_default(),
                    |p| counts(*synthetic, p),
                );
            }
            false
        });
        self.place_rest.retain(|(zone, day, synthetic), b| {
            if !closed(day_end(*day)) {
                return true;
            }
            let spot = Spot::Place(zone.clone());
            to_days.push((spot, *day, *synthetic, std::mem::take(b)));
            false
        });
        // A row of a whole day or week; ratings have their own.
        let spot_row = |spot: &Spot, start: i64, span: i32, synthetic: bool, b: &Bucket| {
            let (n, dwell_s, hot_s) = b.sum(|_| true);
            let one = matches!(spot, Spot::Edge(_)) && b.dominated(|_| true);
            if n < k || one {
                return None;
            }
            let persons = n as i32;
            let (dwell_s, hotspot_dwell_s) = (dwell_s.round() as i32, hot_s.round() as i32);
            Some(match spot {
                Spot::Edge(edge) => Row::Dwell {
                    edge: *edge,
                    window: start,
                    span,
                    synthetic,
                    persons,
                    dwell_s,
                    hotspot_dwell_s,
                },
                Spot::Hex(res, cell) => Row::HexDwell {
                    res: *res,
                    cell: *cell,
                    hour: start,
                    span,
                    synthetic,
                    persons,
                    dwell_s,
                    hotspot_dwell_s,
                },
                Spot::Place(zone) => Row::PlaceVisit {
                    zone: zone.clone(),
                    start,
                    span,
                    synthetic,
                    persons,
                    dwell_s,
                },
                Spot::Rate(_) | Spot::Players => return None,
            })
        };
        // Each person by the hash of their weekly pseudonym and the place: the
        // same before and after a restart, and on every day of the week.
        let (days, weeks, week_of) = (&mut self.days, &mut self.weeks, &self.week_of);
        for (spot, day, synthetic, b) in to_days {
            for (&p, &(d, h)) in b.persons.iter().filter(|(p, _)| counts(synthetic, **p)) {
                let e = days
                    .entry((spot.clone(), day, synthetic))
                    .or_default()
                    .persons
                    .entry(hashed(week_of, p, &spot))
                    .or_default();
                e.0 += d;
                e.1 += h;
            }
        }
        // Closed days: >= k persons, else into the week. An open one (only
        // there after a stop) stays.
        days.retain(|(spot, day, synthetic), b| {
            let end = day_end(*day);
            if end as f64 > now || !closed(end) {
                return true;
            }
            let row = spot_row(spot, *day, 86_400, *synthetic, b);
            if let Spot::Hex(res, _) = spot {
                if hex_daily(*res) {
                    let s = hex_sup.entry((*res, *day, *synthetic)).or_default();
                    if row.is_some() {
                        s.0 += 1;
                    } else {
                        s.1 += 1;
                    }
                }
            }
            if let Some(row) = row {
                rows.push(row);
                return false;
            }
            let start = clock.day_start(monday(clock.day(*day as f64))) as i64;
            b.pool(
                weeks.entry((spot.clone(), start, *synthetic)).or_default(),
                |_| true,
            );
            false
        });
        // Closed weeks (by the clock, also at a stop: an open week is saved).
        self.weeks.retain(|(spot, start, synthetic), b| {
            let end = clock.day_start(clock.day(*start as f64) + 7);
            if end + grace > now {
                return true;
            }
            rows.extend(spot_row(spot, *start, WEEK_S, *synthetic, b));
            false
        });
        self.street_hours.retain(|&(edge, hour, synthetic), p| {
            if !closed(hour + 3600) {
                return true;
            }
            let n = p.iter().filter(|&&p| counts(synthetic, p)).count();
            if n >= k {
                rows.push(Row::DwellPersons {
                    edge,
                    hour,
                    synthetic,
                    persons: n as i32,
                });
            }
            false
        });
        // Ratings: an hour from three persons on, else the day, else the week.
        // By the clock alone: at a stop what is open waits in the day.
        for span in [3600, 86_400] {
            let mut on: Vec<(String, i64, bool, Raters)> = Vec::new();
            self.rates.retain(|(place, start, sp, synthetic), r| {
                let end = if span == 3600 {
                    start + 3600
                } else {
                    day_end(*start)
                };
                let over = end as f64 <= now;
                if *sp != span || !(over || all) {
                    return true;
                }
                let named = area_part(place).is_none();
                if over && span == 3600 && named && r.len() >= MIN_RATERS {
                    rows.push(rating_row(place, *start, span, *synthetic, r));
                } else {
                    on.push((place.clone(), *start, *synthetic, std::mem::take(r)));
                }
                false
            });
            for (place, at, synthetic, r) in on {
                if span == 3600 {
                    let day = self
                        .rates
                        .entry((place, day0(at), 86_400, synthetic))
                        .or_default();
                    for (p, m) in r {
                        add_picks(day.entry(p).or_default(), &m);
                    }
                    continue;
                }
                if let Some(name) = self.area_bucket(&place) {
                    let spot = Spot::Rate(name.clone());
                    let day = self.rate_areas.entry((name, at, synthetic)).or_default();
                    for (&p, m) in &r {
                        add_picks(day.entry(hashed(&self.week_of, p, &spot)).or_default(), m);
                    }
                }
                let Some(place) = self.own_bucket(&place) else {
                    continue;
                };
                let spot = Spot::Rate(place.clone());
                let day = self.rate_days.entry((place, at, synthetic)).or_default();
                for (p, m) in r {
                    add_picks(day.entry(hashed(&self.week_of, p, &spot)).or_default(), &m);
                }
            }
        }
        // Places with a row of their own: (place, from, to, synthetic).
        let mut own: Vec<(String, i64, i64, bool)> = Vec::new();
        let rate_weeks = &mut self.rate_weeks;
        self.rate_days.retain(|(place, day, synthetic), r| {
            if day_end(*day) as f64 > now {
                return true;
            }
            if r.len() >= MIN_RATERS {
                rows.push(rating_row(place, *day, 86_400, *synthetic, r));
                own.push((place.clone(), *day, *day, *synthetic));
                return false;
            }
            let start = clock.day_start(monday(clock.day(*day as f64))) as i64;
            let week = rate_weeks
                .entry((place.clone(), start, *synthetic))
                .or_default();
            for (&p, m) in r.iter() {
                add_picks(week.entry(p).or_default(), m);
            }
            false
        });
        let week_end = |start: i64| clock.day_start(clock.day(start as f64) + 7);
        self.rate_weeks.retain(|(place, start, synthetic), r| {
            if week_end(*start) > now {
                return true;
            }
            if r.len() >= MIN_RATERS {
                rows.push(rating_row(place, *start, WEEK_S, *synthetic, r));
                own.push((
                    place.clone(),
                    *start,
                    week_end(*start) as i64 - 1,
                    *synthetic,
                ));
            }
            false
        });
        // What is left of a closed week, together for its area.
        let mut areas: HashMap<(u64, i64, bool), Raters> = HashMap::new();
        self.rate_areas.retain(|(name, day, synthetic), r| {
            let Some((cell, place)) = area_part(name) else {
                return false;
            };
            if own
                .iter()
                .any(|(p, from, to, s)| p == place && s == synthetic && (*from..=*to).contains(day))
            {
                return false;
            }
            let start = clock.day_start(monday(clock.day(*day as f64))) as i64;
            if week_end(start) > now {
                return true;
            }
            let area = areas.entry((cell, start, *synthetic)).or_default();
            for (&p, m) in r.iter() {
                add_picks(area.entry(p).or_default(), m);
            }
            false
        });
        for ((cell, start, synthetic), r) in areas {
            if r.len() >= MIN_RATERS {
                let place = format!("{AREA}{cell:x}");
                rows.push(rating_row(&place, start, WEEK_S, synthetic, &r));
            }
        }
        let today = clock.day(now);
        self.week_of.retain(|_, (_, d)| *d >= today - 2);
        self.last_place.retain(|_, (t, _)| now - *t < 3600.0);
        for ((res, hour, synthetic), (kept, dropped)) in hex_sup {
            rows.push(Row::HexSuppressed {
                res,
                hour,
                synthetic,
                kept,
                dropped,
            });
        }
        self.last_hex.retain(|_, (t, _)| now - *t < 3600.0);
        // Players per day, in total and by profile: counts only; old days dropped.
        // Newcomers: left without counting.
        let today = day0(now as i64);
        for (&(day, synthetic), persons) in &self.daily {
            let newcomers = if synthetic {
                0
            } else {
                persons
                    .keys()
                    .filter(|&&p| all && !standing.counts(p) || standing.left_early(p, now))
                    .count()
            };
            let mut by: HashMap<(&'static str, &'static str), i32> = HashMap::new();
            let mut players = 0;
            for (&p, keys) in persons {
                if counts(synthetic, p) {
                    players += 1;
                    *by.entry(*keys).or_default() += 1;
                }
            }
            let flagged = if synthetic {
                0
            } else {
                self.flagged.get(&day).map_or(0, HashSet::len) as i32
            };
            let (mut joined, mut quick) = (0, 0);
            if !synthetic {
                (joined, quick) = self.starts_now(day);
                // With those from before a restart, each once.
                if let Some(e) = self.earlier.get(&day) {
                    joined += e.joined;
                    quick += e.quick;
                    let now = self.players_now(day);
                    players = e.players.union(&now).count() as i32;
                }
            }
            rows.push(Row::Daily {
                day: clock.day(day as f64),
                synthetic,
                players,
                newcomers: newcomers as i32,
                flagged,
                joined,
                quick,
            });
            for ((age, local), players) in by {
                rows.push(Row::DailyProfile {
                    day: clock.day(day as f64),
                    synthetic,
                    age,
                    local,
                    players,
                });
            }
        }
        self.daily.retain(|&(day, _), _| day >= today);
        self.flagged.retain(|&day, _| day >= today);
        let utc_day = (now as i64).div_euclid(86_400) * 86_400;
        self.answered.retain(|&(day, ..)| day >= utc_day);
        self.starts.retain(|&day, _| day >= today);
        self.earlier.retain(|&day, _| day >= today);
        for ((day, category, synthetic), add) in self.moods.drain() {
            rows.push(Row::Mood {
                day,
                category,
                synthetic,
                add,
            });
        }
        self.last_seen.retain(|_, (t, _)| now - *t < 3600.0);
        // Standing lasts the day (pseudonyms change daily anyway).
        self.standing.players.retain(|_, e| now - e.0 < 86_400.0);
        if kept + dropped > 0 {
            info!(kept, dropped_below_k = dropped, "analytics flush");
        }
        // A result written takes its persons out of the open buckets: both in
        // one transaction, so a crash neither loses nor doubles them.
        let written = rows.iter().any(|r| {
            matches!(
                r,
                Row::Dwell { .. }
                    | Row::HexDwell { .. }
                    | Row::PlaceVisit { .. }
                    | Row::Rating { .. }
            )
        });
        // A day or week closed: what it dropped goes from the saved state too.
        self.unsaved |= self.pooled() != pooled;
        if self.saving && (all || written || self.unsaved && now >= self.next_save) {
            let state = self.save_weeks().unwrap_or_default();
            if all {
                info!(bytes = state.len(), "week buckets saved");
            } else {
                debug!(bytes = state.len(), "week buckets saved");
            }
            rows.push(Row::SaveWeeks(state));
            (self.unsaved, self.next_save) = (false, now + SAVE_S);
        }
        if !rows.is_empty() {
            self.tx.send(rows);
        }
    }
}

/// Every 30 s: flush closed windows.
pub fn flush_system(mut agg: ResMut<Aggregator>, mut next: Local<f64>) {
    let now = now_s();
    if now >= *next {
        *next = now + 30.0;
        agg.flush(now, false);
    }
}

/// The state saved last, on its way from the database; `None` inside: there is
/// none. The resource is `None` without a database and once it arrived.
#[derive(Resource, Default)]
pub struct SavedWeeks(Option<(Receiver<Option<String>>, std::sync::Arc<()>)>);

/// Read the region's saved state on a thread of its own, until it works: it
/// stays in the database until the first save replaces it. States older than
/// [`SAVED_MAX_AGE_S`] go, of any region.
pub fn take_weeks(db: Option<&str>, region: &str) -> SavedWeeks {
    let Some(db) = db.map(str::to_string) else {
        return SavedWeeks(None);
    };
    let region = region.to_string();
    let (tx, rx) = crossbeam_channel::bounded(1);
    let alive = std::sync::Arc::new(());
    let waiting = alive.clone();
    let read = move || loop {
        let got = crate::db::connect(&db).and_then(|mut c| {
            c.execute(
                "DELETE FROM analytics.pending_week \
                 WHERE saved_at < now() - make_interval(secs => $1)",
                &[&SAVED_MAX_AGE_S],
            )?;
            Ok(c.query_opt(
                "SELECT state::text FROM analytics.pending_week WHERE region = $1",
                &[&region],
            )?)
        });
        match got {
            Ok(r) => {
                let _ = tx.send(r.map(|r| r.get(0)));
                return;
            }
            Err(e) => error!(error = %e, region, "week buckets: load failed, trying again"),
        }
        for _ in 0..10 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            // The region is gone.
            if std::sync::Arc::strong_count(&alive) == 1 {
                return;
            }
        }
    };
    std::thread::Builder::new()
        .name("week-buckets".into())
        .spawn(read)
        .expect("week buckets thread");
    SavedWeeks(Some((rx, waiting)))
}

/// Put the saved state into the aggregator once it is here; from then on the
/// open buckets are saved.
pub fn restore_weeks(mut saved: ResMut<SavedWeeks>, mut agg: ResMut<Aggregator>) {
    let Some(Ok(state)) = saved.0.as_ref().map(|s| s.0.try_recv()) else {
        return;
    };
    saved.0 = None;
    if let Some(state) = state {
        let n = agg.restore_weeks(&state);
        info!(buckets = n, "week buckets restored");
    }
    agg.saving = true;
}

/// On SIGTERM or unload: write open windows and the running hotspot slot, then exit.
pub fn shutdown_system(
    agg: Option<ResMut<Aggregator>>,
    hotspots: Option<ResMut<crate::hotspot::Hotspots>>,
    scores: Option<ResMut<crate::score::Scores>>,
    tx: Res<AnalyticsTx>,
    stop: Res<crate::Stop>,
    mut exit: MessageWriter<AppExit>,
    mut done: Local<bool>,
) {
    use std::sync::atomic::Ordering::Relaxed;
    if *done || !(crate::gateway::SHUTDOWN.load(Relaxed) || stop.0.load(Relaxed)) {
        return;
    }
    *done = true;
    if let Some(mut hs) = hotspots {
        match agg.as_deref() {
            Some(a) => hs.finish(&|p| a.standing.counts(p)),
            None => hs.finish(&|_| true),
        }
    }
    if let Some(mut agg) = agg {
        // Saves what stayed below k, and the open day, for the next start.
        agg.flush(now_s(), true);
    }
    if let Some(mut s) = scores {
        let ok = s.flush_wait(std::time::Duration::from_secs(10));
        info!(written = ok, "scores flushed");
    }
    let ok = tx.barrier(std::time::Duration::from_secs(20));
    info!(written = ok, "analytics flushed, exiting");
    exit.write(AppExit::Success);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agg(k: usize) -> (Aggregator, Receiver<Msg>) {
        let (tx, rx) = crossbeam_channel::unbounded();
        let snap = Snapper::new(&[(7, vec![Vec2::new(0.0, 0.0), Vec2::new(100.0, 0.0)])]);
        let mut a = Aggregator::new(snap, Vec::new(), AnalyticsTx(Out::Chan(tx)));
        a.k = k;
        a.standing.need = 0.0; // everyone counts at once
        a.live_from = 0;
        (a, rx)
    }

    fn live_rows(rx: &Receiver<Msg>) -> Vec<(i64, Vec<(String, i32)>)> {
        rx.try_iter()
            .flat_map(|m| match m {
                Msg::Rows(r) => r,
                Msg::Barrier(_) => vec![],
            })
            .filter_map(|r| match r {
                Row::Live { window, zones, .. } => Some((window, zones)),
                _ => None,
            })
            .collect()
    }

    /// One zone around the test street; `n` new players in it from `t0`.
    fn live_agg(n: u64, t0: f64) -> (Aggregator, Receiver<Msg>) {
        let (mut a, rx) = agg(1);
        a.zones = vec![("markt".into(), Vec2::new(20.0, 5.0), None)];
        a.live_k = Some(2);
        a.standing.need = 600.0;
        for p in 0..n {
            a.observe(&tracked(p), Vec3::new(20.0, 0.0, 5.0), t0, false);
        }
        (a, rx)
    }

    #[test]
    fn live_counts_new_players_when_the_window_closes() {
        let w = window_s() as f64;
        let (mut a, rx) = live_agg(3, 100.0);
        a.flush(w - 1.0, false);
        assert!(live_rows(&rx).is_empty());
        a.flush(w, false);
        assert_eq!(live_rows(&rx), vec![(0, vec![("markt".to_string(), 5)])]);
        a.flush(w + 1.0, false);
        assert!(live_rows(&rx).is_empty(), "written once");
    }

    #[test]
    fn live_hides_zones_below_k_but_still_reports_the_window() {
        let (mut a, rx) = live_agg(1, 100.0);
        a.flush(window_s() as f64, false);
        assert_eq!(live_rows(&rx), vec![(0, vec![])]);
    }

    #[test]
    fn live_never_writes_an_open_or_partial_window() {
        let w = window_s() as f64;
        let (mut a, rx) = live_agg(3, 100.0);
        a.flush(w - 1.0, true);
        assert!(live_rows(&rx).is_empty(), "open at shutdown");
        let (mut a, rx) = agg(1);
        a.zones = vec![("markt".into(), Vec2::new(20.0, 5.0), None)];
        a.live_k = Some(1);
        a.live_from = window_s();
        a.observe(&tracked(1), Vec3::new(20.0, 0.0, 5.0), 100.0, false);
        a.flush(w, false);
        assert!(live_rows(&rx).is_empty(), "started during this window");
    }

    #[test]
    fn live_is_off_without_a_minimum() {
        let (mut a, rx) = live_agg(3, 100.0);
        a.live_k = None;
        a.live.clear();
        a.observe(&tracked(1), Vec3::new(20.0, 0.0, 5.0), 100.0, false);
        a.flush(window_s() as f64, false);
        assert!(live_rows(&rx).is_empty());
    }

    #[test]
    fn live_rounds_to_fives_and_keeps_zones_small() {
        assert_eq!([10, 12, 13, 17, 18].map(live_rounded), [10, 10, 15, 15, 20]);
        let (mut a, rx) = live_agg(0, 100.0);
        a.zones[0].2 = Some(400.0);
        a.observe(&tracked(1), Vec3::new(320.0, 0.0, 5.0), 100.0, false);
        a.observe(&tracked(2), Vec3::new(320.0, 0.0, 5.0), 100.0, false);
        a.flush(window_s() as f64, false);
        assert_eq!(live_rows(&rx), vec![(0, vec![])], "300 m out: not counted");
    }

    #[test]
    fn live_drops_who_objected() {
        let (mut a, rx) = live_agg(2, 100.0);
        a.withdraw(1);
        a.flush(window_s() as f64, false);
        assert_eq!(live_rows(&rx), vec![(0, vec![])]);
    }

    /// Fixes every 5 s on edge 7 for `secs` seconds from `t0`.
    fn walk(a: &mut Aggregator, p: u64, t0: f64, secs: u32) {
        for s in (0..=secs).step_by(5) {
            a.observe(&tracked(p), Vec3::new(20.0, 0.0, 5.0), t0 + s as f64, false);
        }
    }

    fn daily_rows(rx: &Receiver<Msg>) -> Vec<(i32, i32)> {
        rx.try_iter()
            .flat_map(|m| match m {
                Msg::Rows(r) => r,
                Msg::Barrier(_) => vec![],
            })
            .filter_map(|r| match r {
                Row::Daily {
                    players, newcomers, ..
                } => Some((players, newcomers)),
                _ => None,
            })
            .collect()
    }

    fn start_rows(rx: &Receiver<Msg>) -> Vec<(i32, i32)> {
        rx.try_iter()
            .flat_map(|m| match m {
                Msg::Rows(r) => r,
                Msg::Barrier(_) => vec![],
            })
            .filter_map(|r| match r {
                Row::Daily { joined, quick, .. } => Some((joined, quick)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn first_claim_within_five_minutes_is_quick() {
        let (mut a, rx) = agg(3);
        let t0 = 900_000.0;
        // Three new identities: one claims after 2 min, one after 8, one never.
        for p in 0..3 {
            a.joined(p, t0);
            walk(&mut a, p, t0, 60);
        }
        a.claimed(0, t0 + 120.0);
        a.claimed(0, t0 + 130.0); // later claims change nothing
        a.claimed(1, t0 + 480.0);
        a.claimed(9, t0 + 10.0); // not new: ignored
        a.flush(t0 + 2000.0, true);
        assert_eq!(start_rows(&rx).last(), Some(&(3, 1)), "joined 3, quick 1");
        // Withdrawn: out of the counts.
        a.joined(5, t0);
        a.claimed(5, t0 + 10.0);
        a.withdraw(5);
        a.flush(t0 + 3000.0, true);
        assert_eq!(start_rows(&rx).last(), Some(&(3, 1)));
    }

    #[test]
    fn withdrawn_person_leaves_open_windows() {
        let (mut a, rx) = agg(3);
        let t0 = 900_000.0;
        for p in 0..3 {
            walk(&mut a, p, t0, 60);
        }
        a.withdraw(2);
        a.flush(t0 + 2000.0, true);
        assert!(dwell_rows(&rx).is_empty(), "2 left < k = 3");
    }

    #[test]
    fn newcomers_count_once_they_played_long_enough() {
        let (mut a, rx) = agg(3);
        a.standing.need = 600.0;
        let t0 = 900_000.0; // start of a window
                            // 3 stay 12 minutes, 2 leave after 2; one returning player at once.
        for p in 0..3 {
            walk(&mut a, p, t0, 720);
        }
        for p in 10..12 {
            walk(&mut a, p, t0, 120);
        }
        a.standing.establish(20, t0);
        walk(&mut a, 20, t0, 60);
        // First window closed at t0 + 900, written only after the grace time.
        a.flush(t0 + 900.0 + 100.0, false);
        assert!(dwell_rows(&rx).is_empty(), "held during the grace time");
        a.flush(t0 + 900.0 + 600.0, false);
        let rows = dwell_rows(&rx);
        assert_eq!(rows.len(), 1);
        let (_, persons, dwell_s) = rows[0];
        assert_eq!(
            persons, 4,
            "3 who stayed (counted back to their start) + 1 returning"
        );
        assert_eq!(dwell_s, 3 * 720 + 60, "newcomers' dwell left out");
        a.flush(t0 + 2000.0, true);
        let daily = daily_rows(&rx);
        assert_eq!(daily.last(), Some(&(4, 2)), "players 4, newcomers 2");
    }

    fn tracked(pseudo: u64) -> Tracked {
        Tracked {
            pseudo,
            synthetic: false,
            counted: true,
            last_rate: 0.0,
            profile: Profile::default(),
        }
    }

    fn dwell_rows(rx: &Receiver<Msg>) -> Vec<(i64, i32, i32)> {
        rx.try_iter()
            .flat_map(|m| match m {
                Msg::Rows(r) => r,
                Msg::Barrier(_) => vec![],
            })
            .filter_map(|r| match r {
                Row::Dwell {
                    edge,
                    persons,
                    dwell_s,
                    ..
                } => Some((edge, persons, dwell_s)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn snaps_within_30_m_only() {
        let (a, _) = agg(1);
        assert_eq!(a.snap.snap(Vec2::new(50.0, 10.0)), Some(7));
        assert_eq!(a.snap.snap(Vec2::new(50.0, 40.0)), None);
    }

    #[test]
    fn drops_windows_below_k_and_counts_dwell() {
        let (mut a, rx) = agg(3);
        let t0 = 1_000_000.0; // inside one window
        for p in 0..3 {
            for s in 0..5 {
                a.observe(&tracked(p), Vec3::new(20.0, 0.0, 5.0), t0 + s as f64, false);
            }
        }
        a.flush(t0 + 2000.0, true);
        assert_eq!(dwell_rows(&rx), vec![(7, 3, 12)]); // 3 persons x 4 s

        let (mut a, rx) = agg(3);
        for p in 0..2 {
            a.observe(&tracked(p), Vec3::new(20.0, 0.0, 5.0), t0, false);
        }
        a.flush(t0 + 2000.0, true);
        assert!(dwell_rows(&rx).is_empty(), "2 < k must be dropped");
    }

    /// Dwell rows as (persons, span).
    fn spans(rx: &Receiver<Msg>) -> Vec<(i32, i32)> {
        all_rows(rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::Dwell { persons, span, .. } => Some((persons, span)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn leftovers_pool_into_the_hour_then_the_day() {
        let (mut a, rx) = agg(3);
        let h = 3600.0 * 24.0 * 20_000.0; // a UTC midnight
                                          // Three people in three different windows of one hour: each window
                                          // is below k, the hour is not.
        for (p, w) in [(1, 0.0), (2, 900.0), (3, 1800.0)] {
            walk(&mut a, p, h + w + 10.0, 30);
        }
        a.flush(h + 3600.0 + 1.0, false);
        assert_eq!(spans(&rx), vec![(3, 3600)], "pooled hour");
        // Three people in three different hours: only the day reaches k.
        for (p, hr) in [(4, 2.0), (5, 5.0), (6, 9.0)] {
            walk(&mut a, p, h + hr * 3600.0 + 10.0, 30);
        }
        a.flush(h + 12.0 * 3600.0, false);
        assert!(spans(&rx).is_empty(), "day still open");
        a.flush(h + 86_400.0 + 1.0, false);
        assert_eq!(spans(&rx), vec![(3, 86_400)], "pooled day");
        // Two in a day: dropped for good.
        for (p, hr) in [(7, 2.0), (8, 5.0)] {
            walk(&mut a, p, h + 86_400.0 + hr * 3600.0 + 10.0, 30);
        }
        a.flush(h + 2.0 * 86_400.0 + 1.0, false);
        assert!(spans(&rx).is_empty());
        assert!(a.dwell_rest.is_empty(), "nothing left in memory");
    }

    #[test]
    fn written_window_is_not_pooled_again() {
        let (mut a, rx) = agg(3);
        let h = 3600.0 * 24.0 * 20_000.0;
        for p in 1..=3 {
            walk(&mut a, p, h + 10.0, 30);
        }
        walk(&mut a, 4, h + 910.0, 30);
        a.flush(h + 86_400.0 + 1.0, false);
        // The first window is written; person 4 alone stays below k everywhere.
        assert_eq!(spans(&rx), vec![(3, 900)]);
    }

    #[test]
    fn flows_below_k_pool_into_the_day() {
        let (tx, rx) = crossbeam_channel::unbounded();
        let zones = vec![
            ("a".to_string(), Vec2::new(0.0, 0.0), Some(50.0)),
            ("b".to_string(), Vec2::new(500.0, 0.0), Some(50.0)),
        ];
        let mut agg = Aggregator::new(Snapper::new(&[]), zones, AnalyticsTx(Out::Chan(tx)));
        agg.k = 3;
        agg.standing.need = 0.0;
        let h = 3600.0 * 24.0 * 20_000.0;
        // One person a->b in each of three hours: no hour reaches k, the day does.
        for p in 1..=3u64 {
            let t = h + p as f64 * 3600.0;
            agg.observe(&tracked(p), Vec3::new(0.0, 0.0, 0.0), t, false);
            agg.observe(&tracked(p), Vec3::new(500.0, 0.0, 0.0), t + 60.0, false);
        }
        agg.flush(h + 86_400.0 + 1.0, false);
        let rows = all_rows(&rx);
        assert!(!rows.iter().any(|r| matches!(r, Row::Flow { .. })));
        let day: Vec<(String, String, i32)> = rows
            .into_iter()
            .filter_map(|r| match r {
                Row::FlowDay {
                    from, to, persons, ..
                } => Some((from, to, persons)),
                _ => None,
            })
            .collect();
        assert_eq!(day, vec![("a".into(), "b".into(), 3)]);
        assert!(agg.flow_rest.is_empty());
    }

    #[test]
    fn flows_skip_a_gap_in_sight() {
        let (tx, rx) = crossbeam_channel::unbounded();
        let zones = vec![
            ("a".to_string(), Vec2::new(0.0, 0.0), Some(50.0)),
            ("b".to_string(), Vec2::new(500.0, 0.0), Some(50.0)),
        ];
        let mut agg = Aggregator::new(Snapper::new(&[]), zones, AnalyticsTx(Out::Chan(tx)));
        agg.k = 1;
        agg.standing.need = 0.0;
        let h = 3600.0 * 24.0 * 20_000.0;
        // Person 1 walks a->b in 10 min; person 2 closes the app in a, opens it in b 2 h later.
        agg.observe(&tracked(1), Vec3::new(0.0, 0.0, 0.0), h, false);
        agg.observe(&tracked(1), Vec3::new(500.0, 0.0, 0.0), h + 600.0, false);
        agg.observe(&tracked(2), Vec3::new(0.0, 0.0, 0.0), h, false);
        agg.observe(&tracked(2), Vec3::new(500.0, 0.0, 0.0), h + 7200.0, false);
        // Person 2 then walks back b->a within minutes: that counts.
        agg.observe(&tracked(2), Vec3::new(0.0, 0.0, 0.0), h + 7500.0, false);
        agg.flush(h + 86_400.0 + 1.0, false);
        let mut flows: Vec<(String, String, i32)> = all_rows(&rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::Flow {
                    from, to, persons, ..
                } => Some((from, to, persons)),
                _ => None,
            })
            .collect();
        flows.sort();
        assert_eq!(
            flows,
            vec![("a".into(), "b".into(), 1), ("b".into(), "a".into(), 1)]
        );
    }

    #[test]
    fn days_pool_in_local_time() {
        let (tx, rx) = crossbeam_channel::unbounded();
        let zones = vec![
            ("a".to_string(), Vec2::new(0.0, 0.0), Some(50.0)),
            ("b".to_string(), Vec2::new(500.0, 0.0), Some(50.0)),
        ];
        let mut agg = Aggregator::new(Snapper::new(&[]), zones, AnalyticsTx(Out::Chan(tx)));
        agg.k = 3;
        agg.standing.need = 0.0;
        agg.clock = crate::clock::Clock::new(Some("America/Bogota")); // UTC-5, no DST
        let h = 3600.0 * 24.0 * 20_000.0; // a UTC midnight = 19:00 the day before in Bogotá

        // Trips at 21:00, 22:00 and 23:00 Bogotá time (02-04 UTC, the next UTC day).
        for p in 1..=3u64 {
            let t = h + (p as f64 + 1.0) * 3600.0;
            agg.observe(&tracked(p), Vec3::new(0.0, 0.0, 0.0), t, false);
            agg.observe(&tracked(p), Vec3::new(500.0, 0.0, 0.0), t + 60.0, false);
        }
        agg.flush(h + 4.5 * 3600.0, false);
        let early = all_rows(&rx);
        assert!(
            !early.iter().any(|r| matches!(r, Row::FlowDay { .. })),
            "23:30 local: day still open"
        );
        agg.flush(h + 6.0 * 3600.0, false);
        let day: Vec<(i64, i32)> = all_rows(&rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::FlowDay { day, persons, .. } => Some((day, persons)),
                _ => None,
            })
            .collect();
        assert_eq!(day, vec![(19_999, 3)], "the local day before the UTC date");
    }

    #[test]
    fn focus_place_counts_visitors_per_hour() {
        let (mut a, rx) = agg(3);
        a.set_focus(vec![("markt".into(), Vec2::new(20.0, 5.0), 50.0)]);
        let h = 3600.0 * 24.0 * 20_000.0;
        for p in 1..=3 {
            walk(&mut a, p, h + 100.0 * p as f64, 20);
        }
        // Two more in a later hour: below k, pooled into the day with nobody else.
        for p in 4..=5 {
            walk(&mut a, p, h + 7200.0 + 10.0, 20);
        }
        a.flush(h + 86_400.0 + 1.0, false);
        let visits: Vec<(String, i32, i32, i32)> = all_rows(&rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::PlaceVisit {
                    zone,
                    span,
                    persons,
                    dwell_s,
                    ..
                } => Some((zone, span, persons, dwell_s)),
                _ => None,
            })
            .collect();
        assert_eq!(visits, vec![("markt".into(), 3600, 3, 60)]);
    }

    #[test]
    fn hexes_keep_cells_at_k_per_resolution() {
        let (a, rx) = agg(3);
        let mut a = a.with_hexes(47.6603, 9.1764);
        let t0 = 1_000_000.0 * 3600.0; // start of an hour
                                       // 3 persons at the same spot (-> one cell per resolution), 1 far away.
        for p in 0..3 {
            for s in 0..5 {
                a.observe(&tracked(p), Vec3::new(20.0, 0.0, 5.0), t0 + s as f64, false);
            }
        }
        a.observe(&tracked(9), Vec3::new(3000.0, 0.0, 3000.0), t0, false);
        a.flush(t0 + 7200.0, false);
        let mut rows: Vec<Row> = all_rows(&rx);
        assert!(
            !rows.iter().any(|r| matches!(
                r,
                Row::HexDwell { res: 11, .. } | Row::HexSuppressed { res: 11, .. }
            )),
            "no hour of the finest level"
        );
        a.flush(t0 + 2.0 * 86_400.0, false);
        rows.extend(all_rows(&rx));
        assert!(rows.iter().all(|r| !matches!(r, Row::HexDwell { res, span, .. } if hex_daily(*res) != (*span == 86_400))));
        let kept: Vec<(u8, i32, i32)> = rows
            .iter()
            .filter_map(|r| match r {
                Row::HexDwell {
                    res,
                    persons,
                    dwell_s,
                    ..
                } => Some((*res, *persons, *dwell_s)),
                _ => None,
            })
            .collect();
        assert_eq!(kept.len(), HEX_RES.len());
        assert!(kept.iter().all(|&(_, p, d)| p == 3 && d == 12));
        let dropped: i32 = rows
            .iter()
            .filter_map(|r| match r {
                Row::HexSuppressed { dropped, .. } => Some(*dropped),
                _ => None,
            })
            .sum();
        assert_eq!(dropped, HEX_RES.len() as i32, "the lone player's cells");
    }

    fn ratings(rx: &Receiver<Msg>) -> Vec<(String, i32, i32, Vec<(&'static str, i32)>)> {
        all_rows(rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::Rating {
                    place,
                    span,
                    persons,
                    counts,
                    ..
                } => Some((place, span, persons, counts)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn ratings_need_three_persons_at_a_zone() {
        let (mut a, rx) = agg(3);
        a.set_zones(vec![
            ("wide".into(), Vec2::new(0.0, 0.0), None),
            ("near".into(), Vec2::new(100.0, 0.0), Some(50.0)),
        ]);
        let (t, at) = (MON + 36_000.0, Vec2::new(90.0, 0.0));
        // One person, three categories, again and again: not three persons.
        for s in 0..5 {
            for c in ["voll", "laut", "kalt"] {
                a.rate(at, c, 1, true, t + s as f64);
            }
        }
        a.rate(Vec2::new(900.0, 0.0), "voll", 5, true, t);
        a.flush(t + 3600.0, false);
        assert!(ratings(&rx).is_empty());
        // Two more in a later hour: three in the day, at the nearer place.
        a.rate(at, "voll", 2, true, t + 7200.0);
        a.rate(at, "leer", 3, true, t + 7200.0);
        a.flush(MON + 86_400.0, false);
        let want = vec![("voll", 2), ("leer", 1), ("laut", 1), ("kalt", 1)];
        assert_eq!(ratings(&rx), vec![("near".into(), 86_400, 3, want)]);
    }

    #[test]
    fn ratings_wait_in_the_week_over_a_stop() {
        let (mut a, rx) = agg(3);
        a.set_zones(vec![("z".into(), Vec2::ZERO, Some(50.0))]);
        for (i, who) in ["a", "b"].iter().enumerate() {
            let p = a.pseudonym(who, MON + 36_000.0);
            a.rate(Vec2::ZERO, "voll", p, true, MON + 36_000.0 + i as f64);
        }
        a.flush(MON + 36_100.0, true);
        assert!(ratings(&rx).is_empty());
        let state = a.save_weeks().expect("saved");
        let (mut b, rx) = agg(3);
        b.restore_weeks(&state);
        // "a" again the next day is no third person; "c" is.
        for who in ["a", "c"] {
            let p = b.pseudonym(who, MON + 100_000.0);
            b.set_zones(vec![("z".into(), Vec2::ZERO, Some(50.0))]);
            b.rate(Vec2::ZERO, "voll", p, true, MON + 100_000.0);
        }
        b.flush(MON + 7.0 * 86_400.0, false);
        assert_eq!(
            ratings(&rx),
            vec![("z".into(), WEEK_S, 3, vec![("voll", 4)])],
            "a on two days"
        );
    }

    /// The same answer in another hour counts again, pooled or not and over a
    /// restart; within the hour it does not.
    #[test]
    fn ratings_of_other_hours_add_up() {
        let run = |stop: Option<f64>| {
            let (mut a, mut rx) = agg(3);
            for (who, at) in [
                ("a", 36_000.0),
                ("a", 36_060.0),
                ("a", 40_000.0),
                ("b", 40_000.0),
                ("a", 58_000.0),
                ("c", 58_000.0),
            ] {
                if stop.is_some_and(|s| s < at) && a.rate_days.is_empty() {
                    a.flush(MON + stop.unwrap(), true);
                    let state = a.save_weeks().expect("saved");
                    (a, rx) = agg(3);
                    a.restore_weeks(&state);
                }
                a.set_zones(vec![("z".into(), Vec2::ZERO, Some(50.0))]);
                let p = a.pseudonym(who, MON + at);
                a.rate(Vec2::ZERO, "voll", p, true, MON + at);
            }
            a.flush(MON + 86_401.0, false);
            ratings(&rx)
        };
        let want = vec![("z".into(), 86_400, 3, vec![("voll", 5)])];
        assert_eq!(run(None), want);
        assert_eq!(run(Some(50_000.0)), want);
    }

    /// Three people at three places of one area: no place has enough, the area
    /// has; over a stop, and one of them twice is still one.
    #[test]
    fn too_few_at_each_place_count_for_the_area() {
        let zones = || {
            vec![
                ("x".into(), Vec2::ZERO, Some(50.0)),
                ("y".into(), Vec2::new(200.0, 0.0), Some(50.0)),
            ]
        };
        let new = || {
            let (mut a, rx) = agg(3);
            a = a.with_hexes(47.66, 9.17);
            a.set_zones(zones());
            (a, rx)
        };
        let rate = |a: &mut Aggregator, who: &str, x: f32, c, at: f64| {
            let p = a.pseudonym(who, MON + at);
            a.rate(Vec2::new(x, 0.0), c, p, true, MON + at);
        };
        let run = |third: &str| {
            let (mut a, rx) = new();
            rate(&mut a, "a", 0.0, "voll", 36_000.0);
            rate(&mut a, "b", 200.0, "laut", 36_000.0);
            a.flush(MON + 36_100.0, true);
            assert!(ratings(&rx).is_empty());
            let state = a.save_weeks().expect("saved");
            let (mut b, rx) = new();
            b.restore_weeks(&state);
            // Near no place, the next day.
            rate(&mut b, third, 120.0, "voll", 130_000.0);
            b.flush(MON + 7.0 * 86_400.0, false);
            assert!(b.save_weeks().is_none(), "nothing left behind");
            ratings(&rx)
        };
        assert!(run("a").is_empty(), "two persons are not three");
        let got = run("c");
        assert_eq!(got.len(), 1);
        assert!(got[0].0.starts_with(AREA), "{}", got[0].0);
        assert_eq!(
            (got[0].1, got[0].2, &got[0].3),
            (WEEK_S, 3, &vec![("voll", 2), ("laut", 1)])
        );
    }

    /// Nobody counts twice: a place with its own row stays out of the area.
    #[test]
    fn a_place_with_enough_is_not_in_its_area() {
        let (mut a, rx) = agg(3);
        a = a.with_hexes(47.66, 9.17);
        a.set_zones(vec![
            ("x".into(), Vec2::ZERO, Some(50.0)),
            ("y".into(), Vec2::new(200.0, 0.0), Some(50.0)),
        ]);
        // Three at x on one day, three at x over the week, two at y.
        for (day, who, x) in [
            (0.0, "a", 0.0),
            (0.1, "b", 0.0),
            (0.2, "c", 0.0),
            (1.0, "a", 0.0),
            (2.0, "b", 0.0),
            (3.0, "c", 0.0),
            (3.0, "a", 200.0),
            (4.0, "d", 200.0),
        ] {
            let at = MON + day * 86_400.0 + 36_000.0;
            let p = a.pseudonym(who, at);
            a.rate(Vec2::new(x, 0.0), "voll", p, true, at);
            a.flush(at + 60.0, false);
        }
        a.flush(MON + 7.0 * 86_400.0, false);
        let mut got = ratings(&rx);
        got.sort_by_key(|r| r.1);
        assert_eq!(
            got,
            vec![
                ("x".into(), 86_400, 3, vec![("voll", 3)]),
                ("x".into(), WEEK_S, 3, vec![("voll", 3)]),
            ],
            "y has two persons: no area either"
        );
    }

    /// Saved by the version that counted each person once.
    #[test]
    fn saved_ratings_of_the_version_before_still_load() {
        let (mut a, _rx) = agg(3);
        let old =
            r#"[{"spot":{"Rate":"z"},"start":1,"synthetic":false,"persons":[],"rated":[[5,3]]}]"#;
        assert_eq!(a.restore_weeks(old), 1);
        let m = a.rate_weeks.values().next().unwrap()[&5];
        assert_eq!((m[0], m[1], m[2]), (1, 1, 0));
    }

    #[test]
    fn one_person_never_makes_up_most_of_a_street_value() {
        let b = |d: &[f64]| Bucket {
            persons: d
                .iter()
                .enumerate()
                .map(|(i, &x)| (i as u64, (x, 0.0)))
                .collect(),
        };
        assert!(b(&[840.0, 10.0, 10.0, 10.0, 10.0]).dominated(|_| true));
        assert!(!b(&[100.0, 90.0, 80.0, 10.0, 10.0]).dominated(|_| true));
        assert!(!b(&[0.0, 0.0, 0.0]).dominated(|_| true));
        // The one who stays is left out of the count: no one dominates.
        assert!(!b(&[840.0, 10.0, 10.0, 10.0]).dominated(|p| p != 0));
    }

    #[test]
    fn finest_hexes_of_a_stopped_day_wait_in_the_day() {
        let (a, rx) = agg(3);
        let mut a = a.with_hexes(47.6603, 9.1764);
        for p in 0..3 {
            a.observe(
                &tracked(p),
                Vec3::new(20.0, 0.0, 5.0),
                MON + 36_000.0,
                false,
            );
        }
        a.flush(MON + 36_100.0, true);
        assert!(!all_rows(&rx)
            .iter()
            .any(|r| matches!(r, Row::HexDwell { res: 11, .. })));
        assert!(a.days.keys().any(|(s, _, _)| matches!(s, Spot::Hex(11, _))));
    }

    #[test]
    fn flows_count_zone_changes_above_k() {
        let (tx, rx) = crossbeam_channel::unbounded();
        let snap = Snapper::new(&[]);
        let zones = vec![
            ("a".into(), Vec2::new(0.0, 0.0), None),
            ("b".into(), Vec2::new(1000.0, 0.0), None),
        ];
        let mut agg = Aggregator::new(snap, zones, AnalyticsTx(Out::Chan(tx)));
        agg.k = 2;
        agg.standing.need = 0.0;
        let t0 = 3600.0 * 1000.0;
        for p in 0..3 {
            agg.observe(&tracked(p), Vec3::new(10.0, 0.0, 0.0), t0, false);
            agg.observe(&tracked(p), Vec3::new(990.0, 0.0, 0.0), t0 + 60.0, false);
        }
        agg.observe(&tracked(9), Vec3::new(990.0, 0.0, 0.0), t0, false);
        agg.observe(&tracked(9), Vec3::new(10.0, 0.0, 0.0), t0 + 60.0, false); // b->a: 1 < k
        agg.flush(t0 + 7200.0, false);
        let flows: Vec<(String, String, i32)> = rx
            .try_iter()
            .flat_map(|m| match m {
                Msg::Rows(r) => r,
                Msg::Barrier(_) => vec![],
            })
            .filter_map(|r| match r {
                Row::Flow {
                    from, to, persons, ..
                } => Some((from, to, persons)),
                _ => None,
            })
            .collect();
        assert_eq!(flows, vec![("a".into(), "b".into(), 3)]);
    }

    #[test]
    fn flows_follow_zone_ids_when_zones_change() {
        let (tx, rx) = crossbeam_channel::unbounded();
        let zones = vec![
            ("a".into(), Vec2::new(0.0, 0.0), None),
            ("b".into(), Vec2::new(1000.0, 0.0), None),
            ("c".into(), Vec2::new(0.0, 1000.0), None),
        ];
        let mut agg = Aggregator::new(Snapper::new(&[]), zones, AnalyticsTx(Out::Chan(tx)));
        agg.k = 2;
        agg.standing.need = 0.0;
        let t0 = 3600.0 * 1000.0;
        for p in 0..3 {
            agg.observe(&tracked(p), Vec3::new(10.0, 0.0, 0.0), t0, false);
            agg.observe(&tracked(p), Vec3::new(990.0, 0.0, 0.0), t0 + 60.0, false);
            agg.observe(&tracked(p), Vec3::new(0.0, 0.0, 990.0), t0 + 120.0, false);
        }
        // The editor: a new zone first, "a" gets a radius, "c" goes.
        agg.set_zones(vec![
            ("new".into(), Vec2::new(5000.0, 0.0), Some(100.0)),
            ("b".into(), Vec2::new(1000.0, 0.0), None),
            ("a".into(), Vec2::new(0.0, 0.0), Some(50.0)),
        ]);
        agg.flush(t0 + 7200.0, false);
        let flows: Vec<(String, String)> = all_rows(&rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::Flow { from, to, .. } => Some((from, to)),
                _ => None,
            })
            .collect();
        assert_eq!(flows, vec![("a".into(), "b".into())], "b->c dropped with c");
        // Own radius: 60 m from "a" is outside its 50 m.
        assert_eq!(agg.zone(Vec2::new(60.0, 0.0)), None);
        assert_eq!(agg.zone(Vec2::new(40.0, 0.0)), Some(2));
    }

    /// Monday 00:00 UTC (day 19_996) and the week's dwell rows on edge 7.
    const MON: f64 = 19_996.0 * 86_400.0;

    fn week_rows(rx: &Receiver<Msg>) -> Vec<(i64, i32)> {
        all_rows(rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::Dwell {
                    span: WEEK_S,
                    window,
                    persons,
                    ..
                } => Some((window, persons)),
                _ => None,
            })
            .collect()
    }

    /// `tokens` walk on edge 7 at `t` (a few seconds each), new day pseudonyms.
    fn walk_tokens(a: &mut Aggregator, tokens: &[&str], t: f64) {
        for tok in tokens {
            let p = a.pseudonym(tok, t);
            for s in 0..3 {
                a.observe(&tracked(p), Vec3::new(50.0, 0.0, 0.0), t + s as f64, false);
            }
        }
    }

    #[test]
    fn weeks_count_people_not_person_days() {
        assert_eq!(monday(19_996), 19_996);
        assert_eq!(monday(20_002), 19_996);
        let (mut a, rx) = agg(5);
        let day = 86_400.0;
        walk_tokens(&mut a, &["a", "b", "c"], MON + 36_000.0);
        a.flush(MON + day + 1.0, false);
        walk_tokens(&mut a, &["a", "b", "c"], MON + day + 36_000.0);
        a.flush(MON + 2.0 * day + 1.0, false);
        // Same three people on two days: three, below k.
        assert_eq!(a.weeks.values().map(|b| b.persons.len()).max(), Some(3));
        walk_tokens(&mut a, &["d", "e"], MON + 2.0 * day + 36_000.0);
        a.flush(MON + 3.0 * day + 1.0, false);
        assert!(week_rows(&rx).is_empty(), "nothing before the week ends");
        a.flush(MON + 7.0 * day + 1.0, false);
        assert_eq!(week_rows(&rx), vec![(MON as i64, 5)]);
        assert!(a.weeks.is_empty());
    }

    #[test]
    fn weeks_survive_a_stop() {
        let (mut a, _rx) = agg(5);
        walk_tokens(&mut a, &["a", "b", "c"], MON + 36_000.0);
        a.flush(MON + 86_401.0, false);
        a.flush(MON + 90_000.0, true);
        let state = a.save_weeks().expect("saved");
        let (mut b, rx) = agg(5);
        assert_eq!(b.restore_weeks(&state), 1);
        walk_tokens(&mut b, &["a", "d", "e"], MON + 100_000.0);
        b.flush(MON + 7.0 * 86_400.0 + 1.0, false);
        assert_eq!(week_rows(&rx), vec![(MON as i64, 5)], "a counts once");
    }

    /// A stop at `t` and the next process.
    fn restart(a: &mut Aggregator, k: usize, t: f64) -> (Aggregator, Receiver<Msg>) {
        a.flush(t, true);
        let state = a.save_weeks().expect("saved");
        let (b, rx) = agg(k);
        let mut b = b.with_hexes(47.6603, 9.1764);
        b.set_focus(vec![("markt".into(), Vec2::new(50.0, 0.0), 50.0)]);
        b.restore_weeks(&state);
        (b, rx)
    }

    /// Day rows as (kind, persons, dwell), sorted.
    fn day_rows(rows: &[Row]) -> Vec<(String, i32, i32)> {
        let mut v: Vec<_> = rows
            .iter()
            .filter_map(|r| match r {
                Row::Dwell {
                    span: 86_400,
                    persons,
                    dwell_s,
                    ..
                } => Some(("street".into(), *persons, *dwell_s)),
                Row::HexDwell {
                    span: 86_400,
                    res,
                    persons,
                    dwell_s,
                    ..
                } => Some((format!("hex{res}"), *persons, *dwell_s)),
                Row::PlaceVisit {
                    span: 86_400,
                    persons,
                    dwell_s,
                    ..
                } => Some(("place".into(), *persons, *dwell_s)),
                _ => None,
            })
            .collect();
        v.sort();
        v
    }

    #[test]
    fn a_day_with_restarts_equals_one_without() {
        let run = |stops: &[f64]| {
            let (a, mut rx) = agg(5);
            let mut a = a.with_hexes(47.6603, 9.1764);
            a.set_focus(vec![("markt".into(), Vec2::new(50.0, 0.0), 50.0)]);
            let mut rows = Vec::new();
            let mut stops = stops.iter().peekable();
            for (who, at) in [
                (&["a", "b", "c"][..], 36_000.0),
                (&["a", "d"][..], 50_000.0),
                (&["b", "e"][..], 60_000.0),
            ] {
                if stops.peek().is_some_and(|s| **s < at) {
                    let t = MON + stops.next().unwrap();
                    let (b, rx2) = restart(&mut a, 5, t);
                    rows.extend(all_rows(&rx));
                    (a, rx) = (b, rx2);
                }
                walk_tokens(&mut a, who, MON + at);
            }
            a.flush(MON + 86_399.0, false);
            rows.extend(all_rows(&rx));
            assert!(day_rows(&rows).is_empty(), "day still open");
            let players = rows.iter().rev().find_map(|r| match r {
                Row::Daily { players, .. } => Some(*players),
                _ => None,
            });
            a.flush(MON + 86_401.0, false);
            rows.extend(all_rows(&rx));
            assert!(a.weeks.is_empty() && a.days.is_empty(), "nothing left over");
            (day_rows(&rows), players)
        };
        let whole = run(&[]);
        // Street, focus place and every hexagon size: 5 people, 7 visits of 2 s.
        assert_eq!(whole.0.len(), 2 + HEX_RES.len());
        assert!(whole.0.iter().all(|r| (r.1, r.2) == (5, 14)));
        assert_eq!(whole.1, Some(5));
        // Right after the first visit (window and hour open), and twice.
        assert_eq!(run(&[36_005.0]), whole);
        assert_eq!(run(&[43_200.0, 55_000.0]), whole);
    }

    /// The states saved so far, the last one first out.
    fn last_saved(rx: &Receiver<Msg>) -> Option<String> {
        let mut saved = all_rows(rx).into_iter().filter_map(|r| match r {
            Row::SaveWeeks(s) => Some(s),
            _ => None,
        });
        saved.next_back()
    }

    /// A crash: nothing is flushed, the next process has the last save only.
    #[test]
    fn a_crash_keeps_what_was_saved() {
        let hexes = |a: Aggregator| {
            let mut a = a.with_hexes(47.6603, 9.1764);
            a.set_focus(vec![("markt".into(), Vec2::new(50.0, 0.0), 50.0)]);
            a.saving = true;
            a
        };
        let (a, rx) = agg(5);
        let mut a = hexes(a);
        walk_tokens(&mut a, &["a", "b", "c"], MON + 36_000.0);
        a.flush(MON + 36_010.0, false);
        let first = last_saved(&rx).expect("saved with the window still open");
        // Not again before its time, nor without news.
        walk_tokens(&mut a, &["a"], MON + 36_020.0);
        a.flush(MON + 36_040.0, false);
        assert!(last_saved(&rx).is_none());
        a.flush(MON + 36_311.0, false);
        assert!(last_saved(&rx).is_some());
        a.flush(MON + 36_700.0, false);
        assert!(last_saved(&rx).is_none());

        let (b, rx) = agg(5);
        let mut b = hexes(b);
        b.restore_weeks(&first);
        walk_tokens(&mut b, &["a", "d", "e"], MON + 50_000.0);
        b.flush(MON + 86_401.0, false);
        let rows = day_rows(&all_rows(&rx));
        assert_eq!(rows.len(), 2 + HEX_RES.len());
        assert!(rows.iter().all(|r| (r.1, r.2) == (5, 12)), "{rows:?}");
    }

    /// A result and the state without its persons go together: a crash right
    /// after can't count them twice.
    #[test]
    fn a_written_window_leaves_the_saved_state_with_it() {
        let (mut a, rx) = agg(5);
        a.saving = true;
        walk_tokens(&mut a, &["a", "b", "c", "d", "e"], MON + 36_000.0);
        a.flush(MON + 36_010.0, false);
        assert!(last_saved(&rx).unwrap().contains("Edge"));
        a.flush(MON + 36_901.0, false);
        let Ok(Msg::Rows(rows)) = rx.try_recv() else {
            panic!("rows")
        };
        assert!(rows.iter().any(|r| matches!(r, Row::Dwell { .. })));
        let state = rows.iter().find_map(|r| match r {
            Row::SaveWeeks(s) => Some(s),
            _ => None,
        });
        assert!(!state.expect("same message").contains("Edge"));
    }

    /// Until the old state is read back, nothing may replace it.
    #[test]
    fn nothing_is_saved_before_the_restore() {
        let (mut a, rx) = agg(5);
        walk_tokens(&mut a, &["a"], MON + 36_000.0);
        a.flush(MON + 36_010.0, false);
        a.flush(MON + 36_020.0, true);
        assert!(last_saved(&rx).is_none());
    }

    #[test]
    fn objection_and_a_closed_week_clear_the_saved_state() {
        let (mut a, rx) = agg(5);
        a.saving = true;
        walk_tokens(&mut a, &["a"], MON + 36_000.0);
        a.flush(MON + 36_010.0, false);
        assert!(last_saved(&rx).unwrap().contains("Edge"));
        let p = a.pseudonym("a", MON + 36_011.0);
        a.withdraw(p);
        a.flush(MON + 36_020.0, false);
        assert_eq!(last_saved(&rx).as_deref(), Some(""), "gone at once");
        walk_tokens(&mut a, &["b"], MON + 36_400.0);
        a.flush(MON + 36_410.0, false);
        assert!(last_saved(&rx).unwrap().contains("Edge"));
        a.flush(MON + 86_401.0, false);
        a.flush(MON + 7.0 * 86_400.0 + 1.0, false);
        assert_eq!(last_saved(&rx).as_deref(), Some(""), "week over");
    }

    /// Against a throwaway Postgres: `ELEMENTS_TEST_DB=postgres://… cargo test
    /// -- --ignored saved_state_in_a_database`.
    #[test]
    #[ignore = "needs ELEMENTS_TEST_DB"]
    fn saved_state_in_a_database() {
        let url = std::env::var("ELEMENTS_TEST_DB").expect("ELEMENTS_TEST_DB");
        let mut c = crate::db::connect(&url).unwrap();
        c.batch_execute(
            "DROP SCHEMA IF EXISTS analytics CASCADE; CREATE SCHEMA analytics; \
             CREATE TABLE analytics.pending_week (region text PRIMARY KEY, \
               saved_at timestamptz NOT NULL, state jsonb NOT NULL); \
             INSERT INTO analytics.pending_week VALUES ('old', now() - interval '15 days', '[]')",
        )
        .unwrap();
        let wait = std::time::Duration::from_secs(60);
        let read = |region: &str| {
            let s = take_weeks(Some(&url), region);
            s.0.unwrap().0.recv_timeout(wait).unwrap()
        };
        assert_eq!(read("old"), None, "too old");
        let tx = spawn_writer(Some(url.clone()), "r".into());
        tx.send(vec![Row::SaveWeeks("[1]".into())]);
        assert!(tx.barrier(wait));
        assert_eq!(read("r").as_deref(), Some("[1]"));
        assert_eq!(read("r").as_deref(), Some("[1]"), "stays until replaced");
        // The connection dies under the writer: the rows are tried again.
        c.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity \
             WHERE pid <> pg_backend_pid() AND datname = current_database()",
            &[],
        )
        .unwrap();
        tx.send(vec![Row::SaveWeeks("[2]".into())]);
        assert!(tx.barrier(wait));
        assert_eq!(read("r").as_deref(), Some("[2]"));
        tx.send(vec![Row::SaveWeeks(String::new())]);
        assert!(tx.barrier(wait));
        assert_eq!(read("r"), None);
    }

    /// Cost of one save on a full day: `cargo test --release -- --ignored
    /// --nocapture save_cost`.
    #[test]
    #[ignore = "timing"]
    fn save_cost() {
        let (a, _rx) = agg(5);
        let mut a = a.with_hexes(47.6603, 9.1764);
        for i in 0..300 {
            let p = a.pseudonym(&format!("t{i}"), MON + 36_000.0);
            a.standing.establish(p, MON + 36_000.0);
            for s in 0..400 {
                let pos = Vec3::new(s as f32 * 20.0, 0.0, (i % 40) as f32 * 30.0);
                a.observe(&tracked(p), pos, MON + 36_000.0 + s as f64 * 10.0, false);
            }
        }
        let t = std::time::Instant::now();
        let state = a.save_weeks().unwrap();
        println!("{} bytes in {:?}", state.len(), t.elapsed());
    }

    #[test]
    fn a_stop_over_midnight_still_closes_the_day() {
        let (a, _rx) = agg(5);
        let mut a = a.with_hexes(47.6603, 9.1764);
        walk_tokens(&mut a, &["a", "b", "c", "d", "e"], MON + 80_000.0);
        let (mut b, rx) = restart(&mut a, 5, MON + 80_010.0);
        b.flush(MON + 90_000.0, false);
        let rows = day_rows(&all_rows(&rx));
        assert_eq!(rows.len(), 1 + HEX_RES.len(), "street and hexagons");
        assert!(b.days.is_empty());
    }

    #[test]
    fn saved_day_honours_objection_and_holds_no_day_pseudonym() {
        let (mut a, _rx) = agg(5);
        walk_tokens(&mut a, &["a", "b"], MON + 36_000.0);
        let day: Vec<u64> = a.week_of.keys().copied().collect();
        let (mut b, _rx) = restart(&mut a, 5, MON + 36_005.0);
        let people = |b: &Aggregator| b.days.values().map(|b| b.persons.len()).sum::<usize>();
        assert_eq!(people(&b), 2);
        let mut stored = b.days.values().flat_map(|b| b.persons.keys());
        assert!(stored.all(|p| !day.contains(p)));
        let p = b.pseudonym("a", MON + 50_000.0);
        b.withdraw(p);
        assert_eq!(people(&b), 1);
        assert_eq!(b.earlier[&(MON as i64)].players.len(), 1);
    }

    #[test]
    fn joined_adds_up_over_a_restart() {
        let (mut a, _rx) = agg(5);
        a.joined(1, MON + 100.0);
        a.claimed(1, MON + 160.0);
        let (mut b, rx) = restart(&mut a, 5, MON + 200.0);
        b.joined(2, MON + 300.0);
        b.flush(MON + 400.0, false);
        assert_eq!(start_rows(&rx).last(), Some(&(2, 1)));
    }

    #[test]
    fn state_saved_by_the_version_before_still_loads() {
        let (mut b, _rx) = agg(5);
        let old = r#"[{"spot":{"Edge":7},"start":1,"synthetic":false,"persons":[[5,2.0,0.0]]}]"#;
        assert_eq!(b.restore_weeks(old), 1);
        assert_eq!((b.weeks.len(), b.days.len()), (1, 0));
    }

    #[test]
    fn weeks_unlink_places_and_honour_objection() {
        let w = week_pseudonym("a", 19_996);
        assert_ne!(spot_hash(w, &Spot::Edge(1)), spot_hash(w, &Spot::Edge(2)));
        assert_ne!(
            w,
            week_pseudonym("a", 20_003),
            "a new week, a new pseudonym"
        );
        let (mut a, _rx) = agg(5);
        walk_tokens(&mut a, &["a", "b"], MON + 36_000.0);
        a.flush(MON + 86_401.0, false);
        let p = a.pseudonym("a", MON + 86_500.0);
        a.withdraw(p);
        assert_eq!(a.weeks.values().map(|b| b.persons.len()).sum::<usize>(), 1);
    }

    fn all_rows(rx: &Receiver<Msg>) -> Vec<Row> {
        rx.try_iter()
            .flat_map(|m| match m {
                Msg::Rows(r) => r,
                Msg::Barrier(_) => vec![],
            })
            .collect()
    }

    #[test]
    fn hotspot_dwell_is_part_of_dwell() {
        let (mut a, rx) = agg(1);
        let t0 = 1_000_000.0;
        for s in 0..5 {
            a.observe(
                &tracked(1),
                Vec3::new(20.0, 0.0, 5.0),
                t0 + s as f64,
                s >= 3,
            );
        }
        a.flush(t0 + 2000.0, true);
        let hot: Vec<(i32, i32)> = all_rows(&rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::Dwell {
                    dwell_s,
                    hotspot_dwell_s,
                    ..
                } => Some((dwell_s, hotspot_dwell_s)),
                _ => None,
            })
            .collect();
        assert_eq!(hot, vec![(4, 2)]);
    }

    #[test]
    fn daily_profile_counts_latest_answer_once() {
        let (mut a, rx) = agg(1);
        let t0 = 1_000_000.0;
        let mut p = tracked(1);
        a.observe(&p, Vec3::ZERO, t0, false);
        p.profile = Profile::parse(Some("60p"), Some(true));
        a.observe(&p, Vec3::ZERO, t0 + 1.0, false);
        let mut q = tracked(2);
        q.profile = Profile::parse(Some("bogus"), Some(false));
        a.observe(&q, Vec3::ZERO, t0, false);
        a.flush(t0 + 10.0, true);
        let mut got: Vec<(&str, &str, i32)> = all_rows(&rx)
            .into_iter()
            .filter_map(|r| match r {
                Row::DailyProfile {
                    age,
                    local,
                    players,
                    ..
                } => Some((age, local, players)),
                _ => None,
            })
            .collect();
        got.sort();
        assert_eq!(got, vec![("60p", "yes", 1), ("na", "no", 1)]);
    }

    #[test]
    fn open_window_is_never_written_as_a_part() {
        let (mut a, rx) = agg(1);
        let now = now_s();
        a.observe(&tracked(1), Vec3::new(20.0, 0.0, 0.0), now, false);
        a.flush(now, false);
        assert!(dwell_rows(&rx).is_empty());
        a.flush(now, true);
        assert!(dwell_rows(&rx).is_empty(), "no half window at a stop");
        assert!(a.days.keys().any(|(s, ..)| *s == Spot::Edge(7)));
    }

    /// The index before the compact one (2026-10-07), as the reference.
    struct MapSnapper {
        grid: HashMap<(i32, i32), Vec<usize>>,
        segs: Vec<(i64, Vec2, Vec2)>,
    }

    impl MapSnapper {
        fn new(lines: &[(i64, Vec<Vec2>)]) -> Self {
            let key = |p: Vec2| ((p.x / SNAP_M).floor() as i32, (p.y / SNAP_M).floor() as i32);
            let mut s = MapSnapper {
                grid: HashMap::new(),
                segs: Vec::new(),
            };
            for (edge, pts) in lines {
                for w in pts.windows(2) {
                    let idx = s.segs.len();
                    s.segs.push((*edge, w[0], w[1]));
                    let (lo, hi) = (w[0].min(w[1]), w[0].max(w[1]));
                    for gx in key(lo).0..=key(hi).0 {
                        for gz in key(lo).1..=key(hi).1 {
                            s.grid.entry((gx, gz)).or_default().push(idx);
                        }
                    }
                }
            }
            s
        }

        fn nearest(&self, p: Vec2) -> Option<(i64, f32)> {
            let (kx, kz) = ((p.x / SNAP_M).floor() as i32, (p.y / SNAP_M).floor() as i32);
            let mut best: Option<(i64, f32)> = None;
            for dx in -1..=1 {
                for dz in -1..=1 {
                    for &i in self.grid.get(&(kx + dx, kz + dz)).into_iter().flatten() {
                        let (edge, a, b) = self.segs[i];
                        let ab = b - a;
                        let t = ((p - a).dot(ab) / ab.length_squared().max(1e-6)).clamp(0.0, 1.0);
                        let d = p.distance(a + ab * t);
                        if d <= SNAP_M && best.is_none_or(|(_, bd)| d < bd) {
                            best = Some((edge, d));
                        }
                    }
                }
            }
            best
        }
    }

    /// Same edge and distance as the map of lists, bit for bit, on random
    /// street networks (lines crossing cells, shared points, ties).
    #[test]
    fn compact_snapper_equals_map() {
        use rand::{Rng, SeedableRng};
        let mut r = rand::rngs::StdRng::seed_from_u64(3);
        for _ in 0..10 {
            let lines: Vec<(i64, Vec<Vec2>)> = (0..300)
                .map(|e| {
                    let mut p =
                        Vec2::new(r.random_range(-800.0..800.0), r.random_range(-800.0..800.0));
                    // Some on a coarse lattice: equal distances, ties.
                    if e % 4 == 0 {
                        p = (p / 50.0).round() * 50.0;
                    }
                    let pts = (0..r.random_range(1..8))
                        .map(|_| {
                            p +=
                                Vec2::new(r.random_range(-90.0..90.0), r.random_range(-90.0..90.0));
                            p
                        })
                        .collect();
                    (1000 + e, pts)
                })
                .collect();
            let (old, new) = (MapSnapper::new(&lines), Snapper::new(&lines));
            for _ in 0..5000 {
                let p = Vec2::new(r.random_range(-900.0..900.0), r.random_range(-900.0..900.0));
                let (a, b) = (old.nearest(p), new.nearest(p));
                assert_eq!(
                    a.map(|(e, d)| (e, d.to_bits())),
                    b.map(|(e, d)| (e, d.to_bits())),
                    "{p:?}"
                );
            }
        }
    }
}

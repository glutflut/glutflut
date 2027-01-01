//! Threads (`[thread]`, `elements_shared::thread`): every 10 s each side's
//! sources that follow each other along the streets, how much slower they age
//! (`sim::expire_sources`), and points when a side's longest thread beats its
//! longest of the day (region time), shared by the players of its sources and
//! measured by the side's usual longest (mean of its last days,
//! `game.thread_day`). With `cap_m` only so much of one player's stretch counts
//! for all that. The app draws them (`ServerMsg::Threads`).

use std::collections::{HashMap, HashSet};

use bevy::prelude::*;
use elements_shared::elements::ElementState;
use elements_shared::prelude::{Faction, GeoEdge, GeoNode};
use elements_shared::source::Kind as SourceKind;
use elements_shared::thread::Found;

use crate::sim::{ElemIdx, ElementSim, ElementSource, GameRules};

const EVERY_S: f64 = 10.0;
/// Days behind a side's usual longest, and how many it needs at least.
pub const USUAL_DAYS: i64 = 14;
const USUAL_MIN: usize = 3;

/// What the app gets of a thread (`ServerMsg::Threads`).
#[derive(serde::Serialize, Clone, Debug, PartialEq, ts_rs::TS)]
#[ts(rename = "ThreadView")]
pub struct View {
    #[ts(as = "crate::protocol::Faction")]
    pub side: &'static str,
    pub m: u32,
    /// Metres of it that count (`cap_m`).
    pub counts: u32,
    /// Its sources in order.
    #[ts(type = "number[]")]
    pub nodes: Vec<i64>,
    /// Along the streets, `[lon, lat]`.
    pub line: Vec<[f64; 2]>,
}

/// Street lines by their two junctions, `[lon, lat]` from the first to the second.
#[derive(Resource, Default)]
pub struct Lines(HashMap<(i64, i64), Vec<[f64; 2]>>);

impl Lines {
    pub fn new(edges: &[GeoEdge], lines: &[(i64, Vec<(f64, f64)>)]) -> Self {
        let by: HashMap<i64, &Vec<(f64, f64)>> = lines.iter().map(|(id, l)| (*id, l)).collect();
        let round = |v: f64| (v * 1e6).round() / 1e6;
        let mut out: HashMap<(i64, i64), (f64, Vec<[f64; 2]>)> = HashMap::new();
        for e in edges {
            let Some(l) = by.get(&e.id) else { continue };
            // Two streets between the same junctions: the shorter one, as in `Streets`.
            let at = (e.source, e.target);
            let other = out.get(&at).or(out.get(&(at.1, at.0)));
            if other.is_some_and(|x| x.0 <= e.length_m) {
                continue;
            }
            out.remove(&(at.1, at.0));
            let l = l.iter().map(|&(lat, lon)| [round(lon), round(lat)]);
            out.insert(at, (e.length_m, l.collect()));
        }
        Self(out.into_iter().map(|(k, v)| (k, v.1)).collect())
    }

    /// The line over these junctions; `at`: where one is, for a missing street.
    fn over(&self, ids: &[(i64, [f64; 2])]) -> Vec<[f64; 2]> {
        let mut out: Vec<[f64; 2]> = ids.first().map(|x| x.1).into_iter().collect();
        for w in ids.windows(2) {
            let ((a, _), (b, at)) = (w[0], w[1]);
            if let Some(l) = self.0.get(&(a, b)) {
                out.extend(l.iter().skip(1));
            } else if let Some(l) = self.0.get(&(b, a)) {
                out.extend(l.iter().rev().skip(1));
            } else {
                out.push(at);
            }
        }
        out.dedup();
        out
    }
}

#[derive(Resource, Default)]
pub struct Threads {
    next: f64,
    /// Ageing factor per dense node index (empty: 1 everywhere).
    slow: Vec<f32>,
    /// Per side (fire, water), the longest first.
    pub found: [Vec<Found>; 2],
    /// Longest of the day per side (m), and that day (local day number).
    /// `None` until the first look after a start: what stands then was paid
    /// before, or nobody spun it today.
    best: Option<(i64, [f32; 2])>,
    /// Longest per side of earlier days, by local day number.
    past: Vec<(i64, [f32; 2])>,
    pub views: Vec<View>,
    /// Counts up when `views` changed.
    pub version: u32,
}

impl Threads {
    /// With the days saved before (`live.rs`), today's among them.
    pub fn with_days(past: Vec<(i64, [f32; 2])>) -> Self {
        Self {
            past,
            ..Self::default()
        }
    }

    /// A side's usual longest thread before `day` (m).
    fn usual(&self, k: usize, day: i64, start: f32) -> f32 {
        let m: Vec<f32> = (self.past.iter())
            .filter(|(d, _)| (day - USUAL_DAYS..day).contains(d))
            .map(|(_, b)| b[k])
            .filter(|&m| m > 0.0)
            .collect();
        if m.len() < USUAL_MIN {
            return start;
        }
        m.iter().sum::<f32>() / m.len() as f32
    }

    pub fn slow_at(&self, i: usize) -> f32 {
        self.slow.get(i).copied().unwrap_or(1.0)
    }
}

pub fn tick(
    rules: Res<GameRules>,
    sim: Res<ElementSim>,
    sources: Query<(&ElemIdx, &ElementSource)>,
    nodes: Query<(&ElemIdx, &GeoNode)>,
    lines: Option<Res<Lines>>,
    live: Option<Res<crate::live::Live>>,
    mut scores: ResMut<crate::score::Scores>,
    mut th: ResMut<Threads>,
) {
    let r = &rules.0.thread;
    let now = crate::analytics::now_s();
    if !r.enabled || now < r.from || now < th.next || !sim.settled() {
        return;
    }
    let Some(streets) = sim.streets() else { return };
    th.next = now + EVERY_S;
    // Players' sources: natural ones don't age, sparks are nobody's.
    let mine: Vec<(usize, Faction, Option<u32>)> = sources
        .iter()
        .filter(|(_, s)| s.life.is_some() && s.kind != SourceKind::Spark)
        .map(|(i, s)| (i.0, s.faction, s.by))
        .collect();
    let state = sim.state();
    let day = scores.clock.day(now);
    // After a start: today's as saved; without one nothing is paid for what stands.
    if th.best.is_none() {
        th.best = th.past.iter().find(|x| x.0 == day).copied();
    }
    let first = th.best.is_none();
    let mut best = match th.best {
        Some((d, b)) if d == day => b,
        old => {
            // A new day: yesterday's joins the days behind the usual one.
            th.past
                .retain(|x| x.0 >= day - USUAL_DAYS && Some(x.0) != old.map(|o| o.0));
            th.past.extend(old);
            [0.0; 2]
        }
    };
    let before = best;
    let mut changed = false;
    th.slow.clear();
    th.slow.resize(state.len(), 1.0);
    for f in Faction::ALL {
        let k = f.index();
        let at: Vec<usize> = mine.iter().filter(|x| x.1 == f).map(|x| x.0).collect();
        let mut found = r.find(streets, &at, |i| {
            let (fire, water) = state[i];
            ElementState { fire, water }.owner() == Some(f)
        });
        let by: HashMap<usize, u32> = mine
            .iter()
            .filter_map(|&(i, _, by)| Some((i, by?)))
            .collect();
        r.count(&mut found, |i| by.get(&i).copied());
        for x in &found {
            for &i in &x.nodes {
                th.slow[i] = r.speed(x.counts);
            }
        }
        let most = (found.iter()).max_by(|a, b| a.counts.total_cmp(&b.counts));
        if let Some(x) = most.filter(|x| x.counts > best[k]) {
            let by: Vec<u32> = mine
                .iter()
                .filter(|(i, ..)| x.nodes.contains(i))
                .filter_map(|m| m.2)
                .collect();
            if !first {
                let usual = th.usual(k, day, r.usual_m[k]);
                let (all, n) = (r.points(x.counts, best[k], usual), by.len() as f32);
                let mut each: HashMap<u32, f32> = HashMap::new();
                for slot in by {
                    *each.entry(slot).or_default() += 1.0;
                }
                for (slot, sources) in each {
                    scores.earn(slot, all * sources / n);
                }
            }
            best[k] = x.counts;
        }
        changed |= th.found[k] != found;
        th.found[k] = found;
    }
    th.best = Some((day, best));
    if let Some(live) = live.filter(|_| best != before) {
        live.thread_day(day, best);
    }
    if !changed {
        return;
    }
    // The junctions of each thread with the streets between its sources.
    let mut ways: Vec<(Faction, [u32; 2], Vec<usize>, Vec<usize>)> = Vec::new();
    for f in Faction::ALL {
        let of: HashSet<usize> = mine.iter().filter(|x| x.1 == f).map(|x| x.0).collect();
        for x in &th.found[f.index()] {
            let mut way = vec![x.nodes[0]];
            for w in x.nodes.windows(2) {
                let pass = |i: usize| {
                    let (fire, water) = state[i];
                    let own = ElementState { fire, water }.owner() == Some(f);
                    own && (i == w[0] || !of.contains(&i))
                };
                match streets.way(w[0], w[1], pass, r.gap_m) {
                    Some(p) => way.extend(&p[1..]),
                    None => way.push(w[1]),
                }
            }
            ways.push((
                f,
                [x.m, x.counts].map(|m| m.round() as u32),
                x.nodes.clone(),
                way,
            ));
        }
    }
    let need: HashSet<usize> = ways.iter().flat_map(|w| w.3.iter().copied()).collect();
    let at: HashMap<usize, (i64, [f64; 2])> = (nodes.iter())
        .filter(|(i, _)| need.contains(&i.0))
        .map(|(i, g)| (i.0, (g.id, [g.lon, g.lat])))
        .collect();
    let none = Lines::default();
    let lines = lines.as_deref().unwrap_or(&none);
    let views = ways.into_iter().map(|(f, [m, counts], nodes, way)| View {
        side: f.as_str(),
        m,
        counts,
        nodes: nodes.iter().filter_map(|i| Some(at.get(i)?.0)).collect(),
        line: lines.over(
            &way.iter()
                .filter_map(|i| at.get(i).copied())
                .collect::<Vec<_>>(),
        ),
    });
    th.views = views.collect();
    th.version = th.version.wrapping_add(1);
}

/// Chapters with a thread as their goal (`campaign.rs`): each side's longest
/// one now; who has a source in it takes part.
pub fn goals(
    rules: Res<GameRules>,
    th: Res<Threads>,
    sources: Query<(&ElemIdx, &ElementSource)>,
    mut campaign: ResMut<crate::campaign::Campaign>,
    mut scores: ResMut<crate::score::Scores>,
    mut last: Local<f64>,
) {
    let now = crate::analytics::now_s();
    if !rules.0.thread.enabled || now - *last < EVERY_S {
        return;
    }
    // After a start or a hitch no more than a few looks.
    let dt = (now - *last).min(3.0 * EVERY_S);
    *last = now;
    for f in Faction::ALL {
        let all = th.found[f.index()].iter();
        let Some(x) = all.max_by(|a, b| a.counts.total_cmp(&b.counts)) else {
            continue;
        };
        for key in campaign.threads(f, x.counts, dt, now) {
            let by: HashSet<u32> = (sources.iter())
                .filter(|(i, s)| s.faction == f && x.nodes.contains(&i.0))
                .filter_map(|(_, s)| s.by)
                .collect();
            for slot in by {
                scores.grant(slot, &format!("chapter:{key}"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::score::Scores;
    use crate::testkit::{advance, ent, line, player, steps, world};
    use bevy::ecs::system::RunSystemOnce;

    fn look(w: &mut World) -> (Vec<f32>, i64) {
        w.resource_mut::<Threads>().next = 0.0;
        w.run_system_once(tick).unwrap();
        let m = w.resource::<Threads>().found[1]
            .iter()
            .map(|x| x.m)
            .collect();
        let s = w.resource::<Scores>();
        (m, s.get(0).map_or(0, |r| r.today))
    }

    #[test]
    fn a_thread_ages_slower_and_pays_only_new_metres() {
        let mut r = elements_shared::rules::Rules::default();
        r.thread.enabled = true;
        r.thread.full_m = 500.0;
        r.thread.points = 60.0;
        r.thread.usual_m = [600.0; 2];
        let (nodes, edges) = line(9, 100.0, &[]);
        let mut w = world(r.clone(), nodes, edges);
        let mut scores = Scores::new(None, "t".into(), Default::default(), Default::default());
        let slot = player(&mut scores, "p", Faction::Water);
        assert_eq!(slot, 0);
        w.insert_resource(scores);
        w.init_resource::<Threads>();
        let put = |w: &mut World, id: i64, f: Faction| {
            let c = ElementSource::claim(
                &r,
                f,
                SourceKind::Claim,
                6000.0,
                Some(slot),
                1.0,
                false,
                0.0,
            );
            let e = ent(w, id);
            w.entity_mut(e).insert(c);
        };
        for id in 1..=6 {
            put(&mut w, id, Faction::Water);
        }
        steps(&mut w, 40);
        // What stands at the first look after a start pays nothing.
        assert_eq!(look(&mut w), (vec![500.0], 0));
        for id in 7..=9 {
            put(&mut w, id, Faction::Water);
        }
        steps(&mut w, 40);
        assert_eq!(look(&mut w), (vec![800.0], 30), "300 m more");
        assert_eq!(look(&mut w).1, 30, "the same again: nothing");
        // Its sources age at 0.6 of the usual speed.
        advance(&mut w, 100.0);
        w.run_system_once(crate::sim::expire_sources).unwrap();
        let age = w.get::<ElementSource>(ent(&w, 1)).unwrap().age;
        assert!((age - 60.0).abs() < 0.5, "{age}");
        // The other side takes a link: two shorter ones, no points.
        put(&mut w, 5, Faction::Fire);
        steps(&mut w, 40);
        let (m, points) = look(&mut w);
        assert_eq!((m, points), (vec![300.0, 300.0], 30));
        // Not before its start.
        w.resource_mut::<Threads>().found = Default::default();
        w.resource_mut::<GameRules>().0.thread.from = f64::MAX;
        assert!(look(&mut w).0.is_empty());
        w.resource_mut::<GameRules>().0.thread.from = 0.0;
        assert_eq!(look(&mut w).0, [300.0, 300.0]);
        // Off: nothing at all.
        w.resource_mut::<GameRules>().0.thread.enabled = false;
        w.resource_mut::<Threads>().found = Default::default();
        assert!(look(&mut w).0.is_empty());
    }

    /// One player's stretch counts up to the cap; a second one adds to it.
    #[test]
    fn alone_it_stops_at_the_cap() {
        let mut r = elements_shared::rules::Rules::default();
        r.thread.enabled = true;
        r.thread.points = 60.0;
        r.thread.usual_m = [600.0; 2];
        r.thread.cap_m = 400.0;
        let (nodes, edges) = line(9, 100.0, &[]);
        let mut w = world(r.clone(), nodes, edges);
        let mut scores = Scores::new(None, "t".into(), Default::default(), Default::default());
        let a = player(&mut scores, "a", Faction::Water);
        let b = player(&mut scores, "b", Faction::Water);
        w.insert_resource(scores);
        w.init_resource::<Threads>();
        let put = |w: &mut World, id: i64, by: u32| {
            let (f, k) = (Faction::Water, SourceKind::Claim);
            let c = ElementSource::claim(&r, f, k, 6000.0, Some(by), 1.0, false, 0.0);
            let e = ent(w, id);
            w.entity_mut(e).insert(c);
        };
        (1..=5).for_each(|id| put(&mut w, id, a));
        steps(&mut w, 40);
        assert_eq!(look(&mut w), (vec![400.0], 0));
        (6..=7).for_each(|id| put(&mut w, id, a));
        steps(&mut w, 40);
        assert_eq!(
            look(&mut w),
            (vec![600.0], 0),
            "longer, but it pays nothing"
        );
        let v = &w.resource::<Threads>().views[0];
        assert_eq!((v.m, v.counts), (600, 400));
        let slow = w.resource::<Threads>().slow_at(0);
        assert!((slow - r.thread.speed(400.0)).abs() < 1e-6);
        // b adds 200 m of road: 150 m around their sources, a's stay capped.
        (8..=9).for_each(|id| put(&mut w, id, b));
        steps(&mut w, 40);
        assert_eq!(look(&mut w).0, [800.0]);
        assert_eq!(w.resource::<Threads>().views[0].counts, 550);
        let s = w.resource::<Scores>();
        let got = [a, b].map(|p| s.get(p).unwrap().today);
        assert!(got[0] > got[1] && got[1] > 0, "{got:?}");
    }

    /// The usual longest: the rule's until three days are known, never today.
    #[test]
    fn usual_is_the_mean_of_the_last_days() {
        let two = vec![(100, [300.0, 90.0]), (99, [500.0, 0.0])];
        let t = Threads::with_days(two.clone());
        assert_eq!(t.usual(0, 101, 700.0), 700.0);
        let more = [
            two,
            vec![(98, [400.0, 90.0]), (101, [9000.0, 9.0]), (80, [9.0, 9.0])],
        ];
        let t = Threads::with_days(more.concat());
        assert_eq!(t.usual(0, 101, 700.0), 400.0);
        assert_eq!(
            t.usual(1, 101, 700.0),
            700.0,
            "a day without a thread doesn't count"
        );
    }

    /// Lines follow the streets, whichever way they were drawn.
    #[test]
    fn lines_follow_the_streets() {
        let (_, mut edges) = line(3, 100.0, &[]);
        edges.truncate(2);
        let (a, b, c) = (edges[0].source, edges[0].target, edges[1].target);
        let l = |pts: &[(f64, f64)]| pts.to_vec();
        let lines = Lines::new(
            &edges,
            &[
                (edges[0].id, l(&[(1.0, 1.0), (1.5, 1.2), (2.0, 2.0)])),
                (edges[1].id, l(&[(2.0, 2.0), (3.0, 3.0)])),
            ],
        );
        let over = lines.over(&[(c, [3.0, 3.0]), (b, [2.0, 2.0]), (a, [1.0, 1.0])]);
        assert_eq!(over, [[3.0, 3.0], [2.0, 2.0], [1.2, 1.5], [1.0, 1.0]]);
        assert_eq!(
            lines.over(&[(a, [1.0, 1.0]), (77, [5.0, 5.0])]),
            [[1.0, 1.0], [5.0, 5.0]]
        );
    }
}

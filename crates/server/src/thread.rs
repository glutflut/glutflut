//! Threads (`[thread]`, `elements_shared::thread`): every 10 s each side's
//! sources that follow each other along the streets, how much slower they age
//! (`sim::expire_sources`), and points when a side's longest thread beats its
//! longest of the day (region time), shared by the players of its sources.

use std::collections::HashMap;

use bevy::prelude::*;
use elements_shared::elements::ElementState;
use elements_shared::prelude::Faction;
use elements_shared::source::Kind as SourceKind;
use elements_shared::thread::Found;

use crate::sim::{ElemIdx, ElementSim, ElementSource, GameRules};

const EVERY_S: f64 = 10.0;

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
}

impl Threads {
    pub fn slow_at(&self, i: usize) -> f32 {
        self.slow.get(i).copied().unwrap_or(1.0)
    }
}

pub fn tick(
    rules: Res<GameRules>,
    sim: Res<ElementSim>,
    sources: Query<(&ElemIdx, &ElementSource)>,
    mut scores: ResMut<crate::score::Scores>,
    mut th: ResMut<Threads>,
) {
    let r = &rules.0.thread;
    let now = crate::analytics::now_s();
    if !r.enabled || now < th.next || !sim.settled() {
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
    let first = th.best.is_none();
    let mut best = match th.best {
        Some((d, b)) if d == day => b,
        _ => [0.0; 2],
    };
    th.slow.clear();
    th.slow.resize(state.len(), 1.0);
    for f in Faction::ALL {
        let k = f.index();
        let at: Vec<usize> = mine.iter().filter(|x| x.1 == f).map(|x| x.0).collect();
        let found = r.find(streets, &at, |i| {
            let (fire, water) = state[i];
            ElementState { fire, water }.owner() == Some(f)
        });
        for x in &found {
            for &i in &x.nodes {
                th.slow[i] = r.speed(x.m);
            }
        }
        if let Some(x) = found.first().filter(|x| x.m > best[k]) {
            let by: Vec<u32> = mine
                .iter()
                .filter(|(i, ..)| x.nodes.contains(i))
                .filter_map(|m| m.2)
                .collect();
            if !first {
                let (all, n) = (r.points(x.m, best[k]), by.len() as f32);
                let mut each: HashMap<u32, f32> = HashMap::new();
                for slot in by {
                    *each.entry(slot).or_default() += 1.0;
                }
                for (slot, sources) in each {
                    scores.earn(slot, all * sources / n);
                }
            }
            best[k] = x.m;
        }
        th.found[k] = found;
    }
    th.best = Some((day, best));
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
        r.thread.points_per_100m = 10.0;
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
        // Off: nothing at all.
        w.resource_mut::<GameRules>().0.thread.enabled = false;
        w.resource_mut::<Threads>().found = Default::default();
        assert!(look(&mut w).0.is_empty());
    }
}

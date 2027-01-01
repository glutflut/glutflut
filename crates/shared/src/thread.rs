//! Threads (`[thread]`): a side's sources that follow each other along the
//! streets, at most `gap_m` apart with own ground between. A thread is the
//! longest way through such sources that is nowhere a detour (the longest
//! shortest path), so a chain across town counts and a heap in one square
//! doesn't. While it holds, its sources age slower, the longer the slower; a
//! link taken by the other side leaves two shorter ones. With `cap_m`, one
//! player's stretch counts only up to that: longer takes several.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

use serde::{Deserialize, Serialize};

use crate::hinterland::Streets;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Thread {
    pub enabled: bool,
    /// Nothing before this moment (unix s, 0 = at once).
    pub from: f64,
    /// Farthest street distance between two sources of a thread (m).
    pub gap_m: f32,
    /// Fewer sources are no thread.
    pub min_sources: u32,
    /// Ageing factor of the sources of a thread of `full_m` or more; from 1
    /// at 0 m evenly down to it.
    pub age_factor: f32,
    pub full_m: f32,
    /// Points of a day in which a side's longest thread gets as long as its
    /// usual one, longer ones in proportion; each new metre pays once, shared
    /// by the players of its sources (0 = none).
    pub points: f32,
    /// Usual longest thread of a day (m), fire and water: measured per side,
    /// as hills and old towns favour one. Until the region has days of its own.
    pub usual_m: [f32; 2],
    /// Metres of a thread that count from one player, for ageing and points
    /// (0 = all). It is drawn in full.
    pub cap_m: f32,
}

impl Default for Thread {
    fn default() -> Self {
        Self {
            enabled: false,
            from: 0.0,
            gap_m: 150.0,
            min_sources: 4,
            age_factor: 0.6,
            full_m: 1000.0,
            points: 200.0,
            usual_m: [1000.0, 600.0],
            cap_m: 0.0,
        }
    }
}

/// One thread: its sources in order (dense node indices), its length (m), the
/// distances between them and how much of it counts (`Thread::count`).
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub nodes: Vec<usize>,
    pub m: f32,
    pub legs: Vec<f32>,
    pub counts: f32,
}

impl Found {
    /// Metres per player: half the way to the source before and after each of
    /// theirs. Sources of nobody known (`by` = `None`) are left out.
    pub fn hands(&self, by: impl Fn(usize) -> Option<u32>) -> HashMap<u32, f32> {
        let mut out = HashMap::new();
        for (w, m) in self.nodes.windows(2).zip(&self.legs) {
            for p in w.iter().filter_map(|&i| by(i)) {
                *out.entry(p).or_default() += m / 2.0;
            }
        }
        out
    }
}

#[derive(PartialEq)]
struct Item(f32, usize);

impl Eq for Item {}

impl Ord for Item {
    fn cmp(&self, o: &Self) -> Ordering {
        o.0.total_cmp(&self.0).then(o.1.cmp(&self.1))
    }
}

impl PartialOrd for Item {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

impl Thread {
    /// Ageing factor in a thread of `m` metres.
    pub fn speed(&self, m: f32) -> f32 {
        1.0 - (1.0 - self.age_factor) * (m / self.full_m.max(1.0)).clamp(0.0, 1.0)
    }

    /// Sets what counts of each thread: at most `cap_m` per player, all of it
    /// around sources of nobody known (permanent ones). `by`: whose a source is.
    pub fn count(&self, found: &mut [Found], by: impl Fn(usize) -> Option<u32>) {
        for x in found {
            let over = |m: &f32| (m - self.cap_m).max(0.0);
            x.counts = if self.cap_m > 0.0 {
                x.m - x.hands(&by).values().map(over).sum::<f32>()
            } else {
                x.m
            };
        }
    }

    /// Points for a longest thread of `m` when the day's longest was `best`
    /// and the side's usual one is `usual`.
    pub fn points(&self, m: f32, best: f32, usual: f32) -> f32 {
        (m - best).max(0.0) / usual.max(100.0) * self.points
    }

    /// A side's threads, the longest first; no source is in two. `sources`:
    /// its sources (dense indices), `own`: ground of that side.
    pub fn find(
        &self,
        streets: &Streets,
        sources: &[usize],
        own: impl Fn(usize) -> bool,
    ) -> Vec<Found> {
        let mut at: Vec<usize> = sources.iter().copied().filter(|&i| own(i)).collect();
        at.sort_unstable();
        at.dedup();
        let k_of: HashMap<usize, usize> = at.iter().enumerate().map(|(k, &i)| (i, k)).collect();
        // Next sources along the streets, not past another one.
        let links: Vec<Vec<(usize, f32)>> = at
            .iter()
            .map(|&i| {
                streets
                    .near(
                        i,
                        |j| own(j) && (j == i || !k_of.contains_key(&j)),
                        self.gap_m,
                    )
                    .into_iter()
                    .filter(|x| x.0 != i)
                    .filter_map(|(j, d)| Some((*k_of.get(&j)?, d)))
                    .collect()
            })
            .collect();
        let mut free = vec![true; at.len()];
        let mut out = Vec::new();
        let mut todo: Vec<usize> = (0..at.len()).rev().collect();
        while let Some(s) = todo.pop() {
            if !free[s] {
                continue;
            }
            // From anywhere to the farthest, from there to the farthest.
            let (a, _, all) = farthest(&links, &free, s);
            let (b, back, _) = farthest(&links, &free, a);
            let (mut nodes, mut k) = (vec![b], b);
            while let Some(&(p, _)) = back.get(&k).filter(|x| x.0 != k) {
                nodes.push(p);
                k = p;
            }
            if nodes.len() < self.min_sources.max(2) as usize {
                // Nothing longer in this piece.
                all.into_iter().for_each(|k| free[k] = false);
                continue;
            }
            nodes.iter().for_each(|&k| free[k] = false);
            let legs = (nodes.windows(2))
                .map(|w| back[&w[0]].1 - back[&w[1]].1)
                .collect();
            // What hung on it may be threads of their own.
            todo.extend(all.into_iter().filter(|&k| free[k]));
            out.push(Found {
                m: back[&b].1,
                legs,
                counts: back[&b].1,
                nodes: nodes.into_iter().map(|k| at[k]).collect(),
            });
        }
        out.sort_by(|a, b| b.m.total_cmp(&a.m).then(a.nodes.cmp(&b.nodes)));
        out
    }
}

/// The farthest free source from `s`; per source reached the one before it and
/// the distance; and all reached.
fn farthest(
    links: &[Vec<(usize, f32)>],
    free: &[bool],
    s: usize,
) -> (usize, HashMap<usize, (usize, f32)>, Vec<usize>) {
    let mut back = HashMap::from([(s, (s, 0.0f32))]);
    let mut heap = BinaryHeap::from([Item(0.0, s)]);
    while let Some(Item(d, k)) = heap.pop() {
        if d > back[&k].1 {
            continue;
        }
        for &(j, len) in &links[k] {
            if free[j] && back.get(&j).is_none_or(|x| d + len < x.1) {
                back.insert(j, (k, d + len));
                heap.push(Item(d + len, j));
            }
        }
    }
    let mut all: Vec<usize> = back.keys().copied().collect();
    all.sort_unstable();
    let far = all
        .iter()
        .copied()
        .reduce(|a, b| if back[&b].1 > back[&a].1 { b } else { a })
        .unwrap_or(s);
    (far, back, all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::field::EdgeCosts;

    fn streets(n: usize, edges: &[(usize, usize)]) -> Streets {
        let e: Vec<EdgeCosts> = edges
            .iter()
            .map(|&(a, b)| EdgeCosts {
                a,
                b,
                fire_fwd: 1.0,
                fire_rev: 1.0,
                water_fwd: 1.0,
                water_rev: 1.0,
                len: 100.0,
                dh: 0.0,
            })
            .collect();
        Streets::new(n, &e)
    }

    fn line(n: usize) -> Streets {
        streets(n, &(1..n).map(|i| (i - 1, i)).collect::<Vec<_>>())
    }

    #[test]
    fn a_taken_link_leaves_two() {
        let (t, s) = (Thread::default(), line(12));
        let all: Vec<usize> = (0..12).collect();
        let one = t.find(&s, &all, |_| true);
        assert_eq!((one.len(), one[0].m, one[0].nodes.len()), (1, 1100.0, 12));
        // Node 7 goes to the other side.
        let two = t.find(&s, &all, |i| i != 7);
        let m: Vec<f32> = two.iter().map(|x| x.m).collect();
        assert_eq!(m, [600.0, 300.0]);
    }

    #[test]
    fn gaps_and_enemy_ground_end_it() {
        let (t, s) = (Thread::default(), line(12));
        // Every other junction: 200 m apart, too far; with a longer gap one thread.
        let odd: Vec<usize> = (0..12).step_by(2).collect();
        assert!(t.find(&s, &odd, |_| true).is_empty());
        let wide = Thread {
            gap_m: 200.0,
            ..t.clone()
        };
        assert_eq!(wide.find(&s, &odd, |_| true)[0].m, 1000.0);
        // The same, but the ground between 4 and 6 is not ours.
        let three = Thread {
            min_sources: 3,
            ..wide.clone()
        };
        let m: Vec<f32> = three
            .find(&s, &odd, |i| i != 5)
            .iter()
            .map(|x| x.m)
            .collect();
        assert_eq!(m, [400.0, 400.0]);
        // Three are no thread.
        assert!(t.find(&s, &[0, 1, 2], |_| true).is_empty());
    }

    #[test]
    fn a_heap_is_no_long_thread() {
        // A 4 x 4 grid: the longest shortest way is 6 streets, not 15.
        let mut e = Vec::new();
        for y in 0..4 {
            for x in 0..4 {
                let i = y * 4 + x;
                if x < 3 {
                    e.push((i, i + 1));
                }
                if y < 3 {
                    e.push((i, i + 4));
                }
            }
        }
        let f = Thread::default().find(&streets(16, &e), &(0..16).collect::<Vec<_>>(), |_| true);
        assert_eq!(f[0].m, 600.0);
        // No source in two threads.
        let mut seen: Vec<usize> = f.iter().flat_map(|x| x.nodes.clone()).collect();
        let n = seen.len();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen.len(), n);
    }

    #[test]
    fn a_branch_can_be_its_own() {
        // A line of 10 with a branch of 4 at its middle.
        let mut e: Vec<(usize, usize)> = (1..10).map(|i| (i - 1, i)).collect();
        e.extend([(5, 10), (10, 11), (11, 12), (12, 13)]);
        let f = Thread::default().find(&streets(14, &e), &(0..14).collect::<Vec<_>>(), |_| true);
        // 0..5 and the branch is as long as 0..9; the rest hangs on.
        assert_eq!(f[0].m, 900.0);
        assert_eq!(f.iter().map(|x| x.nodes.len()).sum::<usize>(), 14);
    }

    #[test]
    fn one_player_counts_up_to_the_cap() {
        let (mut t, s) = (Thread::default(), line(12));
        let all: Vec<usize> = (0..12).collect();
        let mut f = t.find(&s, &all, |_| true);
        assert_eq!(f[0].legs, [100.0; 11]);
        t.count(&mut f, |_| Some(1));
        assert_eq!(f[0].counts, 1100.0, "no cap");
        t.cap_m = 500.0;
        t.count(&mut f, |_| Some(1));
        assert_eq!((f[0].m, f[0].counts), (1100.0, 500.0), "alone");
        // One source of a friend at the end adds its own stretch, no more.
        t.count(&mut f, |i| Some(u32::from(i == 0)));
        assert_eq!(f[0].counts, 550.0);
        t.count(&mut f, |i| Some(u32::from(i < 6)));
        assert_eq!(f[0].counts, 1000.0, "half each");
        t.count(&mut f, |i| Some(i as u32 % 3));
        assert_eq!(f[0].counts, 1100.0, "three");
        // Permanent sources are nobody's: around them all counts.
        t.count(&mut f, |i| (i > 3).then_some(1));
        assert_eq!(f[0].counts, 850.0);
    }

    #[test]
    fn longer_is_slower_and_only_records_pay() {
        let t = Thread::default();
        assert_eq!(t.speed(0.0), 1.0);
        assert!((t.speed(500.0) - 0.8).abs() < 1e-6);
        assert!((t.speed(5000.0) - 0.6).abs() < 1e-6);
        assert_eq!(t.points(800.0, 500.0, 600.0), 100.0);
        assert_eq!(t.points(400.0, 500.0, 600.0), 0.0);
    }
}

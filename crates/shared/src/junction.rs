//! Which points of the street graph can be claimed (`[junction]`). The import
//! makes a point wherever a way ends, so many are no junctions: dead ends, and
//! spots in the middle of a street where only a tag changes. With
//! `min_streets` those stay in the graph (the elements flow through) but
//! can't be claimed, except far from anything else that can.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::geo::{GeoEdge, GeoNode};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Junction {
    /// Only points where at least this many streets meet can be claimed (0 = all).
    pub min_streets: u32,
    /// Others too where nothing claimable is this close (m); dead ends first,
    /// and at this distance from each other.
    pub alone_m: f32,
}

impl Default for Junction {
    fn default() -> Self {
        Self {
            min_streets: 0,
            alone_m: 50.0,
        }
    }
}

impl Junction {
    /// Per point: closed to claims? `pos` in metres, `streets` that meet
    /// there, `natural`: a natural source, always open. Ties go by index.
    pub fn closed(&self, pos: &[(f32, f32)], streets: &[u32], natural: &[bool]) -> Vec<bool> {
        let n = pos.len();
        if self.min_streets == 0 {
            return vec![false; n];
        }
        let r = self.alone_m.max(1.0);
        let cell = |p: (f32, f32)| ((p.0 / r).floor() as i32, (p.1 / r).floor() as i32);
        let mut open: HashMap<(i32, i32), Vec<(f32, f32)>> = HashMap::new();
        let mut closed = vec![true; n];
        let mut rest = Vec::new();
        for i in 0..n {
            if streets[i] >= self.min_streets || natural[i] {
                closed[i] = false;
                open.entry(cell(pos[i])).or_default().push(pos[i]);
            } else {
                rest.push(i);
            }
        }
        rest.sort_by_key(|&i| (streets[i] != 1, i));
        for i in rest {
            let (p, (x, y)) = (pos[i], cell(pos[i]));
            let near = (x - 1..=x + 1)
                .flat_map(|x| (y - 1..=y + 1).map(move |y| (x, y)))
                .filter_map(|c| open.get(&c))
                .flatten()
                .any(|q| (q.0 - p.0).hypot(q.1 - p.1) <= r);
            if !near {
                closed[i] = false;
                open.entry((x, y)).or_default().push(p);
            }
        }
        closed
    }

    /// The closed ones of a region's graph, by id.
    pub fn closed_ids<'a>(
        &self,
        nodes: impl Iterator<Item = &'a GeoNode>,
        edges: impl Iterator<Item = &'a GeoEdge>,
    ) -> HashSet<i64> {
        if self.min_streets == 0 {
            return HashSet::new();
        }
        let mut ns: Vec<&GeoNode> = nodes.collect();
        ns.sort_by_key(|n| n.id);
        let idx: HashMap<i64, usize> = ns.iter().enumerate().map(|(i, n)| (n.id, i)).collect();
        let mut streets = vec![0u32; ns.len()];
        for e in edges {
            if let (Some(&a), Some(&b)) = (idx.get(&e.source), idx.get(&e.target)) {
                streets[a] += 1;
                streets[b] += 1;
            }
        }
        let (la, lo) = ns.first().map_or((0.0, 0.0), |n| (n.lat, n.lon));
        let k = la.to_radians().cos();
        let pos: Vec<(f32, f32)> = ns
            .iter()
            .map(|n| {
                (
                    ((n.lon - lo) * 111_320.0 * k) as f32,
                    ((n.lat - la) * 110_540.0) as f32,
                )
            })
            .collect();
        let natural: Vec<bool> = ns
            .iter()
            .map(|n| crate::source::marked(&n.node_type).is_some())
            .collect();
        self.closed(&pos, &streets, &natural)
            .into_iter()
            .zip(ns)
            .filter(|(c, _)| *c)
            .map(|(_, n)| n.id)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule() -> Junction {
        Junction {
            min_streets: 3,
            alone_m: 50.0,
        }
    }

    #[test]
    fn off_closes_nothing() {
        let c = Junction::default().closed(&[(0.0, 0.0), (1.0, 0.0)], &[1, 2], &[false; 2]);
        assert_eq!(c, [false, false]);
    }

    #[test]
    fn near_a_junction_closed_alone_open() {
        // A crossing, a tag change 20 m on, a dead end 200 m away.
        let pos = [(0.0, 0.0), (20.0, 0.0), (200.0, 0.0)];
        assert_eq!(
            rule().closed(&pos, &[3, 2, 1], &[false; 3]),
            [false, true, false]
        );
        // A natural source stays open and covers its surroundings.
        assert_eq!(
            rule().closed(&pos, &[1, 2, 1], &[true, false, false]),
            [false, true, false]
        );
    }

    #[test]
    fn a_long_path_keeps_points_apart_from_its_end() {
        // Every 20 m along a path, the dead end last: it goes first.
        let pos: Vec<(f32, f32)> = (0..8).map(|i| (i as f32 * 20.0 - 70.0, 0.0)).collect();
        let c = rule().closed(&pos, &[2, 2, 2, 2, 2, 2, 2, 1], &[false; 8]);
        assert!(!c[7]);
        let open: Vec<f32> = (0..8).filter(|&i| !c[i]).map(|i| pos[i].0).collect();
        assert!(open.windows(2).all(|w| w[1] - w[0] > 50.0), "{open:?}");
        // Nobody is farther than `alone_m` from an open one.
        assert!(pos
            .iter()
            .all(|p| open.iter().any(|o| (o - p.0).abs() <= 50.0)));
    }
}

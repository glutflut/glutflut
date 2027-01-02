// Mini-game "channel": a puzzle from the real streets and heights around a
// junction. Every junction has a gate to one of its streets; water runs from
// the top along the gates, only ever downhill (fire climbs from the bottom),
// past the drops to the goal. Made on the device from the loaded tiles.
import type { Faction } from "./net";

export interface Graph {
  nodePos: ReadonlyMap<number, [number, number]>;
  nodeElev: ReadonlyMap<number, number>;
  edgeById: ReadonlyMap<number, { source: number; target: number }>;
  /** Flat [lon, lat, ..] from source to target. */
  edgeLine: ReadonlyMap<number, number[]>;
  edgesOf: ReadonlyMap<number, ReadonlySet<number>>;
}

type P = [number, number];
/** A street out of a junction: where to, and its line from here (metres). */
export type Way = { to: number; line: P[] };
export interface Spot {
  p: P;
  /** Height in metres. */
  h: number;
  /** Clockwise. */
  ways: Way[];
  /** The way its gate points to. */
  gate: number;
}
export interface Puzzle {
  side: Faction;
  spots: Spot[];
  start: number;
  goal: number;
  drops: number[];
  /** Fewest taps that solve it. */
  par: number;
  /** Half the width of the piece of city, in metres. */
  r: number;
}
export interface Flow {
  /** Junctions reached, in order. */
  path: number[];
  /** It stops at the last one: its gate points the wrong way. */
  stuck: boolean;
  /** Drops passed. */
  got: number;
  won: boolean;
}

/** Heights are shown, and compared, in steps of 0.1 m: what reads the same is
 *  level, and nothing flows. */
const LEVEL_M = 0.05;
/** Sizes tried (half width, m), small first. */
const SIZES = [110, 150, 200, 270, 360];
/** Junctions closer than this share of the half width are drawn as one. */
const GAP = 0.19;
const MAX_SPOTS = 22;
/** Streets from start to goal. */
const MIN_LEN = 4;
const MAX_LEN = 8;

/** Small seeded random numbers, 0..1 (mulberry32). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Does it run from height `a` to `b`? */
export const runs = (side: Faction, a: number, b: number) => (side === "water" ? a - b : b - a) >= LEVEL_M;

/** The streets within `r` of `at`, tidied: short ones merged, dead ends and
 *  bends taken out, so every junction is one worth a gate. */
function streets(g: Graph, at: P, r: number): { p: P; h: number; ways: Way[] }[] {
  const ky = 111_320, kx = ky * Math.cos((at[1] * Math.PI) / 180);
  const xy = (lon: number, lat: number): P => [(lon - at[0]) * kx, (at[1] - lat) * ky];
  const near = new Map<number, P>();
  for (const [id, [lon, lat]] of g.nodePos) {
    const p = xy(lon, lat);
    if (Math.abs(p[0]) <= r && Math.abs(p[1]) <= r) near.set(id, p);
  }
  const edges: { a: number; b: number; line: P[] }[] = [];
  const seen = new Set<number>();
  for (const id of near.keys())
    for (const e of g.edgesOf.get(id) ?? []) {
      const ed = g.edgeById.get(e), flat = g.edgeLine.get(e);
      if (seen.has(e) || !ed || !flat || !near.has(ed.source) || !near.has(ed.target) || ed.source === ed.target) continue;
      seen.add(e);
      const line: P[] = [];
      for (let i = 0; i + 1 < flat.length; i += 2) line.push(xy(flat[i], flat[i + 1]));
      edges.push({ a: ed.source, b: ed.target, line });
    }
  // Merge along short streets.
  const up = new Map<number, number>();
  const root = (n: number): number => {
    let x = n;
    while (up.has(x)) x = up.get(x)!;
    return x;
  };
  const gap = GAP * r;
  const centre = new Map<number, { p: P; h: number; n: number }>();
  for (const [id, p] of near) centre.set(id, { p, h: g.nodeElev.get(id) ?? 0, n: 1 });
  for (const e of [...edges].sort((x, y) => dist(near.get(x.a)!, near.get(x.b)!) - dist(near.get(y.a)!, near.get(y.b)!))) {
    const a = root(e.a), b = root(e.b);
    if (a === b) continue;
    const A = centre.get(a)!, B = centre.get(b)!;
    if (dist(A.p, B.p) >= gap) continue;
    const n = A.n + B.n;
    const mix = (x: number, y: number) => (x * A.n + y * B.n) / n;
    centre.set(a, { p: [mix(A.p[0], B.p[0]), mix(A.p[1], B.p[1])], h: mix(A.h, B.h), n });
    centre.delete(b);
    up.set(b, a);
  }
  // One street between two junctions: the shortest.
  const len = (l: P[]) => l.reduce((s, p, i) => (i ? s + dist(p, l[i - 1]) : 0), 0);
  const links = new Map<number, Map<number, P[]>>();
  for (const id of centre.keys()) links.set(id, new Map());
  const join = (a: number, b: number, line: P[]) => {
    const old = links.get(a)!.get(b);
    if (a === b || (old && len(old) <= len(line))) return;
    links.get(a)!.set(b, line);
    links.get(b)!.set(a, [...line].reverse());
  };
  for (const e of edges) {
    const a = root(e.a), b = root(e.b);
    if (a !== b) join(a, b, [centre.get(a)!.p, ...e.line.slice(1, -1), centre.get(b)!.p]);
  }
  const drop = (n: number) => {
    for (const m of links.get(n)!.keys()) links.get(m)!.delete(n);
    links.delete(n);
  };
  const tidy = () => {
    for (let again = true; again; ) {
      again = false;
      for (const [n, l] of links) {
        if (l.size > 2) continue;
        if (l.size === 2) {
          const [[a, la], [b, lb]] = [...l];
          drop(n);
          join(a, b, [...la].reverse().concat(lb.slice(1)));
        } else drop(n);
        again = true;
      }
    }
  };
  tidy();
  // Still too close (not joined by a short street): the one with fewer streets goes.
  for (let again = true; again; ) {
    again = false;
    const ids = [...links.keys()];
    search: for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++)
        if (dist(centre.get(ids[i])!.p, centre.get(ids[j])!.p) < gap) {
          drop(links.get(ids[i])!.size < links.get(ids[j])!.size ? ids[i] : ids[j]);
          tidy();
          again = true;
          break search;
        }
  }
  // The connected part nearest to the middle, at most MAX_SPOTS.
  const first = [...links.keys()].sort((a, b) => dist(centre.get(a)!.p, [0, 0]) - dist(centre.get(b)!.p, [0, 0]))[0];
  if (first === undefined) return [];
  const keep = [first];
  for (let i = 0; i < keep.length; i++) for (const m of links.get(keep[i])!.keys()) if (!keep.includes(m)) keep.push(m);
  while (keep.length > MAX_SPOTS) {
    keep.sort((a, b) => dist(centre.get(a)!.p, [0, 0]) - dist(centre.get(b)!.p, [0, 0]));
    drop(keep.pop()!);
    tidy();
    for (let i = keep.length - 1; i >= 0; i--) if (!links.has(keep[i])) keep.splice(i, 1);
  }
  const angle = (l: P[]) => Math.atan2(l[1][1] - l[0][1], l[1][0] - l[0][0]);
  return keep.map((n) => ({
    p: centre.get(n)!.p,
    h: Math.round(centre.get(n)!.h * 10) / 10,
    ways: [...links.get(n)!]
      .filter(([m]) => keep.includes(m))
      .map(([m, line]) => ({ to: keep.indexOf(m), line }))
      .sort((a, b) => angle(a.line) - angle(b.line)),
  }));
}

/** Every way it can run from each start, `MIN_LEN` to `MAX_LEN` streets long. */
function routes(side: Faction, spots: { h: number; ways: Way[] }[]): number[][] {
  const all: number[][] = [];
  const go = (path: number[]) => {
    if (all.length > 20_000) return;
    if (path.length > MIN_LEN) all.push([...path]);
    if (path.length > MAX_LEN) return;
    const n = path[path.length - 1];
    for (const w of spots[n].ways)
      if (runs(side, spots[n].h, spots[w.to].h)) {
        path.push(w.to);
        go(path);
        path.pop();
      }
  };
  spots.forEach((_, i) => go([i]));
  return all;
}

/** Every way from `start` to `goal`, short or long. */
function between(side: Faction, spots: { h: number; ways: Way[] }[], start: number, goal: number): number[][] {
  const all: number[][] = [];
  const go = (path: number[]) => {
    const n = path[path.length - 1];
    if (n === goal) return void all.push([...path]);
    for (const w of spots[n].ways)
      if (runs(side, spots[n].h, spots[w.to].h)) {
        path.push(w.to);
        go(path);
        path.pop();
      }
  };
  go([start]);
  return all;
}

/** A puzzle around `at` ([lon, lat]), or null where there is none (too few
 *  streets, all level, heights unknown). The same for the same `seed`. */
export function makePuzzle(g: Graph, at: P, side: Faction, seed: number): Puzzle | null {
  const rnd = random(seed);
  for (const r of SIZES) {
    const spots = streets(g, at, r);
    if (spots.length < 7) continue;
    const all = routes(side, spots);
    if (!all.length) continue;
    // Wrong turns that look right: other ways on from the junctions passed.
    const wrong = (p: number[]) => p.slice(0, -1).reduce((s, n, i) => s + spots[n].ways.filter((w) => w.to !== p[i + 1] && runs(side, spots[n].h, spots[w.to].h)).length, 0);
    const score = (p: number[]) => Math.min(p.length - 1, 6) * 3 + Math.min(wrong(p), 6) - (p.length - 1 > 7 ? 2 : 0);
    const scored = all.map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s);
    // Short, or without wrong turns, it's only tapping along: a larger piece then.
    if ((wrong(scored[0].p) < 2 || scored[0].p.length <= 5) && r !== SIZES[SIZES.length - 1]) continue;
    const best = scored.filter((x) => x.s >= scored[0].s - 2);
    const route = best[Math.floor(rnd() * best.length)].p;
    const start = route[0], goal = route[route.length - 1];
    // The two drops that leave the fewest ways through.
    const through = between(side, spots, start, goal);
    const inner = route.slice(1, -1);
    let drops: number[] = [], least = Infinity;
    for (let i = 0; i < inner.length; i++)
      for (let j = i + 1; j < inner.length; j++) {
        const n = through.filter((p) => p.includes(inner[i]) && p.includes(inner[j])).length + rnd() * 0.5;
        if (n < least) [least, drops] = [n, [inner[i], inner[j]]];
      }
    const full = spots.map((s) => ({ ...s, gate: Math.floor(rnd() * s.ways.length) }));
    // None on the way is right from the start.
    route.slice(0, -1).forEach((n, i) => {
      const right = full[n].ways.findIndex((w) => w.to === route[i + 1]);
      if (full[n].gate === right) full[n].gate = (right + 1) % full[n].ways.length;
    });
    const taps = (p: number[]) =>
      p.slice(0, -1).reduce((s, n, i) => {
        const k = full[n].ways.length, right = full[n].ways.findIndex((w) => w.to === p[i + 1]);
        return s + ((right - full[n].gate + k) % k);
      }, 0);
    const par = Math.min(...through.filter((p) => drops.every((d) => p.includes(d))).map(taps));
    return { side, spots: full, start, goal, drops, par, r };
  }
  return null;
}

/** Where it runs with the gates as they are. */
export function flow(z: Puzzle): Flow {
  const path = [z.start];
  let stuck = false;
  for (;;) {
    const n = path[path.length - 1];
    if (n === z.goal) break;
    const s = z.spots[n];
    const to = s.ways[s.gate].to;
    if (!runs(z.side, s.h, z.spots[to].h)) {
      stuck = true;
      break;
    }
    path.push(to);
  }
  const got = z.drops.filter((d) => path.includes(d)).length;
  return { path, stuck, got, won: !stuck && got === z.drops.length };
}

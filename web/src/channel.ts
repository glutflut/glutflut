// Mini-game "channel" (fire: "fuse"), on trial: `?mini` switches it on for
// this device, `?mini=0` off. From the card of a junction nearby: turn the
// gates of the real streets around it until water runs downhill (fire
// uphill) over both drops to the goal. Only while standing; no points, and
// nothing is sent or stored.
import { flow, makePuzzle, type Graph, type Puzzle } from "./channel-puzzle";
import { distM } from "./geo";
import { t } from "./i18n";
import type { Faction } from "./net";
import { $, params, toast } from "./page";
import type { Sound } from "./sound";
import { KEYS, load, save } from "./store";

/** Walking on closes it. */
const STAND_M = 40;
/** A tap turns the nearest gate within this many px. */
const TAP_PX = 44;
/** Time the flow takes for one street. */
const STREET_MS = 140;

export function miniOn(): boolean {
  const q = params.get("mini");
  if (q !== null) save(KEYS.mini, q === "0" ? null : "1");
  return load(KEYS.mini) === "1";
}

const NS = "http://www.w3.org/2000/svg";
function el(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}
const points = (l: [number, number][]) => l.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");

/** The first `m` metres of a line. */
function head(line: [number, number][], m: number): [number, number][] {
  const out = [line[0]];
  for (let i = 1, left = m; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d >= left) return [...out, [a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d]];
    out.push(b);
    left -= d;
  }
  return out;
}

const len = (l: [number, number][]) => l.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0), 0);

/** Where each height goes: the freest place around its junction, away from
 *  streets, other junctions and labels (`k`: units per drawn step). */
function labels(z: Puzzle, k: number, big: (i: number) => boolean): [number, number][] {
  const marks: [number, number][] = [];
  for (const s of z.spots) for (const w of s.ways) for (let m = 0, l = len(w.line); m < l / 2; m += 5 * k) marks.push(head(w.line, m).pop()!);
  const placed: [number, number][] = [];
  z.spots.forEach((s, i) => {
    let best: [number, number] = s.p, free = -Infinity;
    for (let a = 0; a < 16; a++) {
      const w = (a * Math.PI) / 8, d = (big(i) ? 16 : 13) * k;
      // Labels are wider than high: farther out to the sides.
      const q: [number, number] = [s.p[0] + Math.cos(w) * d * 1.15, s.p[1] + Math.sin(w) * d];
      const off = (o: [number, number], r: number) => Math.hypot((o[0] - q[0]) / 1.6, o[1] - q[1]) / k - r;
      const room = Math.min(
        ...z.spots.map((o, j) => (j === i ? Infinity : off(o.p, big(j) ? 10 : 6) * 1.2)),
        ...placed.map((o) => off(o, 5)),
        ...marks.map((o) => off(o, 0)),
        12,
      );
      if (room > free + 0.01) [free, best] = [room, q];
    }
    placed.push(best);
  });
  return placed;
}

export function setupChannel(g: Graph, side: () => Faction | null, me: () => [number, number] | null, sound: Sound) {
  const on = miniOn();
  const box = $("channel");
  const pic = $("channel-pic") as unknown as SVGSVGElement;
  let z: Puzzle | null = null;
  let at: [number, number] = [0, 0];
  let from: [number, number] | null = null;
  let seed = 0;
  let taps = 0;
  let won = false;
  /** Junctions the flow had reached: only what is new runs. */
  let before: number[] = [];
  /** Units per drawn step, and the places of the heights. */
  let k = 1;
  let where: [number, number][] = [];
  let timer = 0;
  let watch = 0;

  const low = () => Math.min(...z!.spots.map((s) => s.h));
  const metres = (h: number) => (h - low()).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  function draw() {
    if (!z) return;
    const f = flow(z);
    const body: SVGElement[] = [], spots: SVGElement[] = [], texts: SVGElement[] = [];
    const drawn = new Set<string>();
    z.spots.forEach((s, i) => {
      for (const w of s.ways) {
        const key = [i, w.to].sort((a, b) => a - b).join("-");
        if (drawn.has(key)) continue;
        drawn.add(key);
        body.push(el("polyline", { points: points(w.line), class: "street", "stroke-width": 5 * k }));
      }
    });
    // The flow: what was there stands, the rest runs in.
    const same = f.path.findIndex((n, i) => before[i] !== n);
    const kept = same < 0 ? f.path.length : same;
    const wayTo = (i: number) => z!.spots[f.path[i]].ways[z!.spots[f.path[i]].gate];
    f.path.slice(0, -1).forEach((_, i) => {
      const p = el("polyline", { points: points(wayTo(i).line), class: "run", "stroke-width": 6 * k, pathLength: 1 });
      if (i + 1 >= kept) {
        p.classList.add("new");
        (p as SVGElement).style.animationDelay = `${(i + 1 - Math.max(kept, 1)) * STREET_MS}ms`;
      }
      body.push(p);
    });
    const wait = Math.max(0, f.path.length - Math.max(kept, 1)) * STREET_MS;
    z.spots.forEach((s, i) => {
      const wet = f.path.includes(i), end = f.path[f.path.length - 1] === i && f.stuck;
      if (i !== z!.goal)
        body.push(el("polyline", { points: points(head(s.ways[s.gate].line, Math.min(17 * k, len(s.ways[s.gate].line) * 0.5))), class: `gate${wet ? " wet" : ""}${end ? " stuck" : ""}`, "stroke-width": 6 * k }));
      const cls = i === z!.start ? "start" : i === z!.goal ? "goal" : z!.drops.includes(i) ? "drop" : "";
      spots.push(el("circle", { cx: s.p[0], cy: s.p[1], r: (cls ? 9 : 5.5) * k, class: `spot ${cls}${wet ? " wet" : ""}`, "stroke-width": 2 * k }));
      const icon = i === z!.goal ? "★" : cls === "drop" ? (z!.side === "water" ? "💧" : "🔥") : "";
      if (icon) spots.push(el("text", { x: s.p[0], y: s.p[1], class: "icon", "font-size": 11 * k }, icon));
      texts.push(el("text", { x: where[i][0], y: where[i][1], class: "height", "font-size": 9 * k, "stroke-width": 3 * k }, metres(s.h)));
    });
    pic.replaceChildren(...body, ...spots, ...texts);
    before = f.path;
    $("channel-taps").textContent = t("mini.taps", { n: taps });
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!z) return;
      const say = $("channel-say");
      say.className = "";
      if (f.won) {
        won = true;
        say.className = "won";
        say.textContent = taps <= z.par ? t("mini.best") : t("mini.won", { n: taps, par: z.par });
        $("channel-again").hidden = false;
        sound.chime();
      } else if (!taps) say.textContent = t(`mini.how.${z.side}`);
      else if (f.stuck) {
        const a = z.spots[f.path[f.path.length - 1]];
        say.textContent = t(`mini.stuck.${z.side}`, { a: metres(a.h), b: metres(z.spots[a.ways[a.gate].to].h) });
      } else say.textContent = t("mini.missing", { n: z.drops.length - f.got });
    }, wait);
  }

  function start() {
    z = makePuzzle(g, at, side() ?? "water", seed);
    if (!z) return close();
    taps = 0;
    won = false;
    before = [];
    // As large as the streets allow, with room for the labels.
    const all = z.spots.flatMap((s) => [s.p, ...s.ways.flatMap((w) => w.line)]);
    const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])];
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    const [w, h] = [Math.max(...xs) - x, Math.max(...ys) - y];
    k = Math.max(w, h) / 200;
    const pad = 20 * k;
    pic.setAttribute("viewBox", `${x - pad} ${y - pad} ${w + 2 * pad} ${h + 2 * pad}`);
    pic.style.aspectRatio = `${w + 2 * pad} / ${h + 2 * pad}`;
    const q = z;
    where = labels(z, k, (i) => i === q.start || i === q.goal || q.drops.includes(i));
    box.className = z.side;
    $("channel-title").textContent = t(`mini.title.${z.side}`);
    $("channel-again").hidden = true;
    $("channel-say").textContent = t(`mini.how.${z.side}`);
    draw();
  }

  function close() {
    clearTimeout(timer);
    clearInterval(watch);
    box.hidden = true;
    z = null;
  }

  pic.addEventListener("pointerdown", (e) => {
    const m = pic.getScreenCTM();
    if (!z || won || !m) return;
    let best = -1, near = TAP_PX;
    z.spots.forEach((s, i) => {
      const d = Math.hypot(s.p[0] * m.a + m.e - e.clientX, s.p[1] * m.d + m.f - e.clientY);
      if (i !== z!.goal && d < near) [near, best] = [d, i];
    });
    if (best < 0) return;
    const s = z.spots[best];
    s.gate = (s.gate + 1) % s.ways.length;
    taps++;
    sound.tick();
    draw();
  });
  $("channel-close").onclick = $("channel-done").onclick = close;
  $("channel-again").onclick = () => {
    seed++;
    start();
  };

  // Checks (`?sim`, e2e/channel.mjs).
  if (params.has("sim")) Object.assign(window, { __channel: () => z });

  return {
    /** The junction card's button: null where there is no puzzle. */
    button(node: number, leave: () => void): HTMLElement | null {
      const p = on ? g.nodePos.get(node) : undefined;
      const f = side() ?? "water";
      if (!p || !makePuzzle(g, p, f, node)) return null;
      const b = Object.assign(document.createElement("button"), { textContent: t(`mini.open.${f}`) });
      b.onclick = () => {
        leave();
        [at, from, seed] = [p, me(), node];
        box.hidden = false;
        start();
        clearInterval(watch);
        watch = window.setInterval(() => {
          const now = me();
          if (!from || !now || distM(from, now) <= STAND_M) return;
          close();
          toast(t("mini.moved"));
        }, 1000);
      };
      return b;
    },
  };
}

// Threads (server `thread.rs`): sources of one side that follow each other
// along the streets, drawn as a twisted cord in the side's colour. Those with a
// source of this player are thicker and say their length; one that grew or tore
// flashes for a moment. A tap says how long it is and of how many sources
// (`at`; on a junction of it in that junction's card, main.ts). Where one
// player's stretch is over the rule's cap, less of it counts (`counts`).
import type * as maplibregl from "maplibre-gl";
import { t } from "./i18n";
import { CORE, distM, GLOW } from "./geo";
import { toast } from "./page";
import type { ThreadView } from "./protocol";

const FLASH_MS = 1400;
/** Losing less than this is a source that faded, not worth a word (m). */
const TORN_M = 50;
/** A finger hits a thread this far from its middle (px). */
const TAP_PX = 22;

/** The point halfway along a line. */
function middle(l: [number, number][]): [number, number] {
  const d = l.slice(1).map((b, i) => distM(l[i], b));
  let left = d.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < d.length; i++) {
    if (left <= d[i] && d[i] > 0) {
      const k = left / d[i];
      return [l[i][0] + (l[i + 1][0] - l[i][0]) * k, l[i][1] + (l[i + 1][1] - l[i][1]) * k];
    }
    left -= d[i];
  }
  return l[0];
}

export function setupThreads(map: maplibregl.Map, d: { mine: () => Set<number>; side: () => string | null }) {
  map.addSource("threads", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const by = (c: { fire: string; water: string }) => ["match", ["get", "side"], "fire", c.fire, c.water] as maplibregl.ExpressionSpecification;
  /** Width by zoom; the player's own `k` times as wide. */
  const width = (far: number, near: number, k: number) =>
    ["interpolate", ["linear"], ["zoom"], 13, ["*", far, ["case", ["get", "mine"], k, 1]], 18, ["*", near, ["case", ["get", "mine"], k, 1]]] as maplibregl.ExpressionSpecification;
  const layout = { "line-join": "round", "line-cap": "round" } as const;
  const under = map.getLayer("nodes") ? "nodes" : undefined;
  const line = (id: string, paint: maplibregl.LineLayerSpecification["paint"], cap: "round" | "butt" = "round") =>
    map.addLayer({ id, type: "line", source: "threads", layout: { ...layout, "line-cap": cap }, paint }, under);
  line("threads-glow", { "line-color": ["case", ["get", "flash"], "#ffd43b", by(GLOW)], "line-width": width(9, 26, 1.3), "line-blur": 8, "line-opacity": ["case", ["get", "flash"], 0.9, 0.5] });
  // A dark edge lifts the cord off the glowing streets.
  line("threads-edge", { "line-color": ["case", ["get", "flash"], "#ffd43b", "#0b0f1a"], "line-width": width(4.5, 13, 1.35), "line-opacity": 0.85 });
  line("threads", { "line-color": by(GLOW), "line-width": width(3, 9, 1.35) });
  // The twist: short light strokes across it.
  line("threads-twist", { "line-color": by(CORE), "line-width": width(3, 9, 1.35), "line-dasharray": [0.35, 0.55], "line-opacity": 0.9 }, "butt");
  map.addLayer({
    id: "threads-name",
    type: "symbol",
    source: "threads",
    filter: ["==", ["geometry-type"], "Point"],
    minzoom: 14,
    // Beside the cord, on the side with room.
    layout: { "text-field": ["get", "text"], "text-font": ["Noto Sans Medium"], "text-size": 14, "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 1, "text-justify": "auto", "text-allow-overlap": true },
    paint: { "text-color": "#fff", "text-halo-color": "#0b0f1a", "text-halo-width": 2 },
  });
  let items: ThreadView[] = [];
  let first = true;
  let flash = new Set<ThreadView>();
  let timer = 0;
  const capped = (x?: ThreadView) => !!x && x.counts < x.m;
  const own = (x: ThreadView, mine = d.mine()) => x.nodes.some((n) => mine.has(n));

  function draw() {
    const mine = d.mine();
    const features: GeoJSON.Feature[] = items
      .filter((x) => x.line.length > 1)
      .map((x) => ({
        type: "Feature",
        properties: { side: x.side, mine: own(x, mine), flash: flash.has(x) },
        geometry: { type: "LineString", coordinates: x.line },
      }));
    // The length of the player's own, halfway along.
    for (const x of items) if (x.line.length > 1 && own(x, mine)) features.push({ type: "Feature", properties: { mine: true, text: capped(x) ? t("thread.label", { m: x.m, c: x.counts }) : `${x.m} m` }, geometry: { type: "Point", coordinates: middle(x.line) } });
    // Own threads on top.
    features.sort((a, b) => Number(a.properties!.mine) - Number(b.properties!.mine));
    (map.getSource("threads") as maplibregl.GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
  }
  /** What became of `old`: its longest piece now. */
  const heir = (old: ThreadView, next: ThreadView[]) =>
    next.filter((x) => x.side === old.side && x.nodes.some((n) => old.nodes.includes(n))).sort((a, b) => b.m - a.m)[0];

  /** How far `p` is from a line on the screen (px). */
  const off = (p: { x: number; y: number }, l: [number, number][]) => {
    let best = Infinity;
    let a = map.project(l[0]);
    for (const c of l.slice(1)) {
      const b = map.project(c);
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const k = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(a.x + dx * k - p.x, a.y + dy * k - p.y));
      a = b;
    }
    return best;
  };

  return {
    /** The thread within reach of a tap, nearest first: its words and how far (px). */
    at(p: { x: number; y: number }, reach = TAP_PX): { text: string; px: number } | null {
      let hit: { x: ThreadView; px: number } | null = null;
      for (const x of items) {
        const px = x.line.length > 1 ? off(p, x.line) : Infinity;
        if (px <= reach && (!hit || px < hit.px)) hit = { x, px };
      }
      if (!hit) return null;
      const { x, px } = hit;
      const text = t(`thread.tap.${x.side}`, { m: x.m, n: x.nodes.length });
      return { text: capped(x) ? `${text}. ${t("thread.counts", { c: x.counts })}` : text, px };
    },
    set(next: ThreadView[]) {
      const mine = d.mine();
      const before = items.filter((x) => own(x, mine));
      flash = new Set();
      let word = "";
      if (!first) {
        for (const old of before) {
          const now = heir(old, next);
          // Torn: a source from its middle is in no thread any more or in another piece.
          const kept = new Set(now?.nodes ?? []);
          const mid = old.nodes.slice(1, -1).some((n) => !kept.has(n));
          const pieces = next.filter((x) => x.side === old.side && x.nodes.some((n) => old.nodes.includes(n)));
          if (mid && old.m - (now?.m ?? 0) >= TORN_M) {
            pieces.forEach((x) => flash.add(x));
            word = now ? t("thread.torn", { m: old.m, now: now.m }) : t("thread.gone", { m: old.m });
          }
        }
        for (const x of next) {
          if (!own(x, mine)) continue;
          const olds = before.filter((o) => o.side === x.side && o.nodes.some((n) => x.nodes.includes(n)));
          const from = Math.max(0, ...olds.map((o) => o.m));
          if (x.m > from) flash.add(x);
          if (!from && x.side === d.side()) word ||= t(`thread.new.${x.side}`, { m: x.m });
          // It just went over what counts from one player.
          if (from && x.side === d.side() && capped(x) && !olds.some(capped)) word ||= t("thread.capped", { m: x.m, c: x.counts });
        }
      }
      first = false;
      items = next;
      draw();
      if (word) toast(word, 5000);
      clearTimeout(timer);
      if (flash.size) timer = window.setTimeout(() => ((flash = new Set()), draw()), FLASH_MS);
    },
    /** The player's sources changed. */
    redraw: draw,
  };
}

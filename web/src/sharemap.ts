// What the phone draws onto the city's picture (share.ts): names from our own
// basemap in the player's language, and the permanent sources with the looks
// their owners gave them. The frame comes from the server (`/api/share.json`,
// share.rs), the same as the picture's.
import * as maplibregl from "maplibre-gl";
import { basemapStyle } from "./basemap";
import { emblemSvg } from "./looks";
import { lang } from "./i18n";
import { withRegion } from "./region";
import type { Faction } from "./net";

export interface Frame {
  lat: number;
  lon: number;
  width_m: number;
  /** Permanent sources: lon, lat, 1 fire | 2 water, look, crest. */
  keeps: [number, number, 1 | 2, number, number][];
}
export type Look = "stitch" | "game" | "plan";

const W = 1080;
const H = 1350;
const DPR = 2;
/** Names are a nicety: no longer than this for them. */
const PATIENCE = 8000;

/** null: the server can't say (older, or busy); the picture goes without. */
export async function shareFrame(): Promise<Frame | null> {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(withRegion("/api/share.json")).catch(() => null);
    if (res?.ok) return (await res.json().catch(() => null)) as Frame | null;
    if (res?.status !== 503) return null;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return null;
}

/** Colours of the names: quarters and towns, water, the outline around them. */
const INKS: Record<Look, { place: string; water: string; halo: string }> = {
  game: { place: "#f1f3f5", water: "#8fc4f5", halo: "rgba(11, 14, 19, 0.9)" },
  stitch: { place: "#3a2d1e", water: "#2b5f7d", halo: "rgba(233, 225, 208, 0.95)" },
  plan: { place: "#3a2d1e", water: "#2b5468", halo: "rgba(234, 220, 188, 0.95)" },
};
/** Which of the basemap's names: water, quarters, towns; no streets. */
const NAMES = /^(water_|places_subplace|places_locality)/;

export type Rect = [x: number, y: number, w: number, h: number];

/** The names alone, on nothing, for the frame, clear of the edges and of `keepOff`
 *  (px of the picture). `city` is in the title already. null: no basemap, or
 *  too slow. */
export async function nameLayer(f: Frame, look: Look, city: string, keepOff: Rect[]): Promise<ImageBitmap | null> {
  const style = await basemapStyle("night", false).catch(() => null);
  if (!style || typeof style === "string") return null;
  const ink = INKS[look];
  const layers = style.layers
    .filter((l): l is maplibregl.SymbolLayerSpecification => l.type === "symbol" && NAMES.test(l.id))
    .map((l) => {
      const water = l.id.startsWith("water_");
      return {
        ...l,
        layout: { ...l.layout, "text-size": water ? 16 : 15, "text-padding": 4, "text-transform": "none", "icon-size": 0,
          ...(l.layout?.["symbol-placement"] === "line" ? { "symbol-spacing": 180 } : { "text-variable-anchor": ["center", "bottom", "top", "left", "right"], "text-radial-offset": 1.6 }) },
        ...(l.id === "places_locality" ? { filter: ["all", ["==", ["get", "kind"], "locality"], ["!=", ["get", "name"], city]] } : {}),
        paint: { "text-color": water ? ink.water : ink.place, "text-halo-color": ink.halo, "text-halo-width": 2 },
      } as maplibregl.SymbolLayerSpecification;
    });
  if (!layers.length) return null;
  // Unseen, but the map can tell where water is.
  const lakes = style.layers.filter((l) => l.id === "water").map((l) => ({ ...l, paint: { "fill-opacity": 0 } }) as maplibregl.FillLayerSpecification);
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  Object.assign(box.style, { position: "fixed", left: "-2000px", top: "0", width: `${W / DPR}px`, height: `${H / DPR}px`, pointerEvents: "none" });
  document.body.append(box);
  let map: maplibregl.Map | null = null;
  try {
    map = new maplibregl.Map({
      container: box,
      style: { ...style, layers: [...lakes, ...layers] },
      center: [f.lon, f.lat],
      // MapLibre's 512 px tiles.
      zoom: Math.log2((78_271.5 * Math.cos((f.lat * Math.PI) / 180) * (W / DPR)) / f.width_m),
      interactive: false,
      attributionControl: false,
      pixelRatio: DPR,
      fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });
    const m = map;
    const idle = () => new Promise<void>((r) => m.once("idle", () => r()));
    const work = async () => {
      await new Promise<void>((r) => m.once("load", () => r()));
      blockOff(m, [...EDGES, ...keepOff]);
      m.triggerRepaint();
      await idle();
      if (await nameLake(m, ink, idle, keepOff)) await idle();
      return createImageBitmap(m.getCanvas());
    };
    return await Promise.race([work(), new Promise<null>((r) => setTimeout(() => r(null), PATIENCE))]);
  } catch {
    return null;
  } finally {
    map?.remove();
    box.remove();
  }
}

/** No name may cross the picture's edge (the old map has a frame there). */
const RIM = 46;
const EDGES: Rect[] = [[0, 0, W, RIM], [0, H - RIM, W, RIM], [0, 0, RIM, H], [W - RIM, 0, RIM, H]];

/** Invisible symbols that take the room, so the map places its names elsewhere
 *  (the topmost layer is placed first). */
function blockOff(m: maplibregl.Map, rects: Rect[]) {
  const features = rects.map(([x, y, w, h], i): GeoJSON.Feature => {
    const id = `off-${i}`;
    const [iw, ih] = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))];
    m.addImage(id, { width: iw, height: ih, data: new Uint8Array(iw * ih * 4) }, { pixelRatio: DPR });
    const at = m.unproject([(x + w / 2) / DPR, (y + h / 2) / DPR]);
    return { type: "Feature", properties: { id }, geometry: { type: "Point", coordinates: [at.lng, at.lat] } };
  });
  m.addSource("off", { type: "geojson", data: { type: "FeatureCollection", features } });
  m.addLayer({ id: "off", type: "symbol", source: "off", layout: { "icon-image": ["get", "id"], "icon-allow-overlap": true, "icon-padding": 0 } });
}

/** A lake bigger than the frame has its name somewhere out there: found from
 *  further away, over open water all along, and written on the widest water in
 *  the frame. True if it changed the map. */
async function nameLake(m: maplibregl.Map, ink: { water: string; halo: string }, idle: () => Promise<void>, keepOff: Rect[]): Promise<boolean> {
  const wet = (x: number, y: number) => m.queryRenderedFeatures([x, y], { layers: ["water"] }).length > 0;
  const STEP = 20;
  const [w, h] = [W / DPR, H / DPR];
  const dry: [number, number][] = [];
  const water: [number, number][] = [];
  const off = [...EDGES, ...keepOff];
  for (let y = STEP / 2; y < h; y += STEP)
    for (let x = STEP / 2; x < w; x += STEP) (wet(x, y) && !off.some((o) => meet(o, [x * DPR, y * DPR, 1, 1])) ? water : dry).push([x, y]);
  let spot: [number, number] | null = null;
  // At least this far from land (CSS px): a name's width.
  let best = 60;
  for (const p of water) {
    const d = Math.min(...dry.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])));
    if (d > best) [best, spot] = [d, p];
  }
  if (!spot) return false;
  const named = m.queryRenderedFeatures({ layers: m.getStyle().layers.filter((l) => /^water_label/.test(l.id)).map((l) => l.id) });
  if (named.length) return false;
  const at = m.unproject(spot);
  const [center, zoom] = [m.getCenter(), m.getZoom()];
  let text = "";
  for (const z of [11, 9]) {
    m.jumpTo({ center: at, zoom: z });
    await idle();
    let near = Infinity;
    for (const f of m.querySourceFeatures("protomaps", { sourceLayer: "water" })) {
      if (f.geometry.type !== "Point" || !["lake", "water", "ocean", "sea", "bay"].includes(f.properties.kind)) continue;
      const name = f.properties[`name:${lang}`] ?? f.properties.name;
      const q = m.project(f.geometry.coordinates as [number, number]);
      const [dx, dy] = [q.x - w / 2, q.y - h / 2];
      const d = Math.hypot(dx, dy);
      if (!name || d >= near || q.x < 0 || q.y < 0 || q.x > w || q.y > h) continue;
      const n = Math.ceil(d / 3);
      let all = true;
      for (let i = 0; i <= n && all; i++) all = wet(w / 2 + (dx * i) / Math.max(1, n), h / 2 + (dy * i) / Math.max(1, n));
      if (all) [near, text] = [d, name];
    }
    if (text) break;
  }
  m.jumpTo({ center, zoom });
  if (text) {
    m.addSource("lake", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [at.lng, at.lat] } } });
    m.addLayer({
      id: "lake",
      type: "symbol",
      source: "lake",
      layout: { "text-field": text, "text-font": ["Noto Sans Italic"], "text-size": 21, "text-letter-spacing": 0.12 },
      paint: { "text-color": ink.water, "text-halo-color": ink.halo, "text-halo-width": 2 },
    });
  }
  return true;
}

/** A source ready to draw: its foot on the picture and its drawing. */
export interface Mark {
  x: number;
  y: number;
  side: Faction;
  img: HTMLImageElement;
  /** The drawing's box (viewBox: x, y, w, h); it stands on (12, 32). */
  box: [number, number, number, number];
}

/** The permanent sources in the frame, the northern ones first (behind). */
export async function keepMarks(f: Frame): Promise<Mark[]> {
  const kx = 111_320 * Math.cos((f.lat * Math.PI) / 180);
  const s = W / f.width_m;
  const made = [...f.keeps]
    .sort((a, b) => b[1] - a[1])
    .map(async ([lon, lat, side, look, crest]): Promise<Mark | null> => {
      const faction: Faction = side === 1 ? "fire" : "water";
      const svg = emblemSvg(faction, look, crest);
      const box = svg.match(/viewBox="([^"]+)"/)![1]!.split(" ").map(Number) as Mark["box"];
      const img = new Image();
      // Its size in pixels: without one some browsers draw nothing.
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" width="${box[2] * 6}" height="${box[3] * 6}" `))}`;
      await img.decode().catch(() => {});
      if (!img.naturalWidth) return null;
      return { x: W / 2 + (lon - f.lon) * kx * s, y: H / 2 - (lat - f.lat) * 110_540 * s, side: faction, img, box };
    });
  return (await Promise.all(made)).filter((m): m is Mark => !!m);
}

/** Soft light behind a source, so it stands out on each of the pictures. */
const HALO: Record<Look, Record<Faction, string>> = {
  game: { fire: "255, 122, 40", water: "90, 170, 255" },
  stitch: { fire: "233, 225, 208", water: "233, 225, 208" },
  plan: { fire: "238, 226, 197", water: "238, 226, 197" },
};

/** Smaller where there are many, so they don't hide the town. */
const sizeOf = (n: number) => (n > 60 ? 1.5 : n > 25 ? 1.9 : 2.4);

/** The room a source takes on the picture (of `n`). */
const roomOf = ({ x, y, box }: Mark, n: number): Rect => {
  const k = sizeOf(n);
  // Flame or crystal alone: 24 wide; a crest stands to its left.
  const left = box[0] < -5 ? -10 : 0;
  return [x + (left - 12) * k, y - 32 * k, (24 - left) * k, 34 * k];
};
export const rooms = (marks: Mark[]) => marks.map((m) => roomOf(m, marks.length));

const meet = (a: Rect, b: Rect) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/** `hidden`: the panels; no halves of sources beside them or at the edge. */
export function drawMarks(g: CanvasRenderingContext2D, marks: Mark[], look: Look, hidden: Rect[]) {
  const k = sizeOf(marks.length);
  const off = [...EDGES, ...hidden];
  for (const mark of marks) {
    const room = roomOf(mark, marks.length);
    if (off.some((o) => meet(o, room))) continue;
    const { x, y, side, img, box } = mark;
    const r = 19 * k;
    const cy = y - 14 * k;
    const glow = g.createRadialGradient(x, cy, 0, x, cy, r);
    const rgb = HALO[look][side];
    glow.addColorStop(0, `rgba(${rgb}, ${look === "game" ? 0.6 : 0.95})`);
    glow.addColorStop(0.55, `rgba(${rgb}, ${look === "game" ? 0.25 : 0.7})`);
    glow.addColorStop(1, `rgba(${rgb}, 0)`);
    g.fillStyle = glow;
    g.fillRect(x - r, cy - r, 2 * r, 2 * r);
    g.drawImage(img, x + (box[0] - 12) * k, y + (box[1] - 32) * k, box[2] * k, box[3] * k);
  }
}

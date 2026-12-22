import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { basemapStyle, localLabels } from "./basemap";
import { applyStatic, lang, langChosen, langSwitch, loadCity, t, tOr, type Key } from "./i18n";
import "./version";
import { TileLayer, loadMeta, type Meta } from "./tiles";
import { listRegions, region, setRegion, withRegion } from "./region";
import { COLORS, circle } from "./geo";
import { $ } from "./page";
import { KEYS, load as loadKey, save as saveKey } from "./store";
import { authHeaders, getAccess, type Access } from "./opsauth";

maplibregl.setWorkerUrl(workerUrl);

// Sequential blue ramp (steps 200..650), light -> dark = low -> high.
const RAMP = ["#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#104281"];
const CATS = ["voll", "leer", "laut", "ruhig", "unangenehm", "einladend", "dunkel", "kalt", "verkehr", "schmutzig"];
const catLabel = (c: string) => (CATS.includes(c) ? t(`cat.${c}` as Key) : c);

interface Summary {
  days: number;
  /** Set when one day was requested (the demo day). */
  day: string | null;
  demo_day: string;
  k: number;
  /** Playing time (s) before a new player counts; missing on an older server. */
  establish_s?: number;
  /** [edge, person-quarter-hours, dwell s, of which near an active hotspot s] */
  dwell: [number, number, number, number][];
  /** [local hour, persons per row summed, dwell s]; without what is only known per day or week. */
  hourly: [number, number, number][];
  /** [zone, category, ratings] (a person once an hour); a place counts from min_ratings persons on. */
  perception: [string, string, number][];
  /** [local hour, category, n] over the places known by the hour. */
  perception_by_hour: [number, string, number][];
  /** Before ratings counted persons: [zone, category, answers], one total per zone; days incl. */
  perception_old?: string | null;
  experiment: { active: boolean; slots: number; nearby: number; reached: number; reached_nearby: number }[];
  crowd?: { exposed: boolean; slots: number; inside: number; left: number; nearby: number; entered: number }[];
  zones: { id: string; name: string; lat: number; lon: number; focus?: boolean; radius_m?: number }[];
  /** Centres of areas with ratings from places with too few, by id. */
  areas?: Record<string, [number, number]>;
  flows: [string, string, number][];
  /** day, players who count, newcomers who left before counting, flagged (implausible tracks), new identities, of those claimed within five minutes */
  daily: [string, number, number, number, number?, number?][];
  /** Person-days per answer, one marginal each; null = hidden (below k). */
  profiles: { age: [string, number | null][]; local: [string, number | null][] };
  /** Ratings of a place need this many persons. */
  min_ratings: number;
  suppressed: { kept: number; dropped: number };
  /** Extent of the segments with dwell data [w, s, e, n], if any. */
  dwell_bounds: [number, number, number, number] | null;
  /** [day, seen that day, new that day, played on 2+ days, played in the last 30 days] */
  growth?: [string, number, number, number, number][];
  /** Most persons in the region in a quarter hour: [persons, window start unix s]. */
  peak?: [number, number] | null;
  /** Short-link hits in the period (all regions): [code, hits]. */
  links?: [string, number][];
}

/** Shown when the data was refused or failed: empty map and charts. */
const EMPTY: Summary = {
  days: 0,
  day: null,
  demo_day: "",
  k: 5,
  dwell: [],
  hourly: [],
  perception: [],
  perception_by_hour: [],
  experiment: [],
  crowd: [],
  zones: [],
  flows: [],
  daily: [],
  profiles: { age: [], local: [] },
  min_ratings: 3,
  suppressed: { kept: 0, dropped: 0 },
  dwell_bounds: null,
};

/** `/api/slices` (server `slices.rs`): the map per time slice. */
type By = "period" | "week" | "day" | "hour" | "quarter";
interface Slices {
  /** Local days [from, to). */
  from: string;
  to: string;
  k: number;
  /** Streets, hexagons: [index into ids, slot, dwell s, of which at hotspots s]. */
  values: [number, number, number, number][];
  /** Only known coarser than the slice: [index, hour or -1, span s, first day (offset from `from`), rows, dwell s]. */
  coarse: Coarse[];
  /** First days of weeks that began before the period but count in it (offsets). */
  early: number[];
  /** Slots (for quarters: hours) in which something stayed below k. */
  dropped: number[];
  kept: number;
  missed: number;
  ids: (number | string)[];
  rings: [number, number][][];
}
type Coarse = [number, number, number, number, number, number];
/** The same for ratings: [zone, slot, category, n]; coarse: [place, -1, span s, first day, rows, category, n]. */
interface RatingSlices {
  from: string;
  to: string;
  values: [string, number, string, number][];
  coarse: [string, number, number, number, number, string, number][];
  min_ratings: number;
  /** Last day of the answers from before V42 in it. */
  old?: string | null;
}

interface LiveLage {
  k: number | null;
  window_start: number | null;
  span_s?: number;
  age_s?: number;
  zones: Record<string, number>;
}

const AGES = ["u30", "30_59", "60p"];
const ageLabel = (a: string) => t(`dash.age.${a}` as Key);

/** Dwell seconds as minutes, from two hours on as hours. */
const dur = (sec: number) => (sec < 7200 ? t("dash.min", { n: fmt.format(Math.max(1, Math.round(sec / 60))) }) : t("dash.tile.dwell.value", { h: hours1(sec / 3600) }));

const DAY_MS = 86_400_000;
/** Local days as UTC noon-free dates: only ever formatted in UTC. */
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
/** "7.–13. Dez."; `last` included. */
const daysLabel = (first: string, last: string) =>
  new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", timeZone: "UTC" }).formatRange(new Date(`${first}T00:00:00Z`), new Date(`${last}T00:00:00Z`));
/** A date may end in a full stop ("15. Dez."): no second one behind it. */
const oneStop = (text: string) => text.replace(/\.\.(?=\s|$)/g, ".");
const hhmm = (q: number) => `${String(Math.floor(q / 4) % 24).padStart(2, "0")}:${String((q % 4) * 15).padStart(2, "0")}`;

/** H3 edge length in m per resolution. */
const HEX_M: Record<string, number> = { "8": 460, "9": 170, "10": 65, "11": 25 };
/** Hexagons of this level are only counted by the day (server `hex_daily`). */
const DAILY_RES = "11";
const hexSize = (res: string) => t("dash.hex.size", { m: fmt.format(HEX_M[res]) });
/** "17–18 Uhr" */
const hourRange = (h: number) => t("dash.hour.range", { h, h2: h + 1 });

type Mode = "dwell" | "hexes" | "ratings" | "flows" | "areas" | "live";

/** `/api/areas`: held area per side and hour, blocks held longest. */
interface Areas {
  days: number;
  /** [unix hour, fire ha, water ha, fire with players, water with players, fire peak, water peak, minutes] */
  hours: [number, number, number, number, number, number, number, number][];
  /** Properties: minutes held by fire (f) and water (w), area (ha). */
  blocks: GeoJSON.FeatureCollection<GeoJSON.Geometry, { id: number; f: number; w: number; ha: number }>;
  total_ha?: number;
}
const NO_AREAS: Areas = { days: 0, hours: [], blocks: { type: "FeatureCollection", features: [] } };
/** The list below the map needs a few more ratings than the map. */
const MIN_RATINGS_LIST = 5;
/** Share breaks for the 5 ramp steps. */
const SHARE_BREAKS = [0.2, 0.4, 0.6, 0.8];
const FLOW_COLOR = "#256abf";

// Number and date formats follow the UI language (which loadCity may switch).
const LOCALE: Record<string, string> = { de: "de-DE", en: "en-GB", fr: "fr-FR", es: "es-CO", pl: "pl-PL", it: "it-IT", pt: "pt-BR" };
const locale = () => LOCALE[lang] ?? "de-DE";
let fmt = new Intl.NumberFormat(locale());
let pct = new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 });
function setFormats() {
  fmt = new Intl.NumberFormat(locale());
  pct = new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 });
}
const SVG = "http://www.w3.org/2000/svg";

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

// Tooltip: value first, label second; text only.
const tip = $("tip");
function showTip(ev: PointerEvent | FocusEvent, value: string, label: string) {
  tip.replaceChildren(Object.assign(document.createElement("strong"), { textContent: value }), document.createTextNode(label));
  tip.hidden = false;
  const r = (ev.target as Element).getBoundingClientRect();
  const x = "clientX" in ev ? ev.clientX : r.left + r.width / 2;
  const y = "clientY" in ev ? ev.clientY : r.top;
  tip.style.left = `${Math.min(x + 12, innerWidth - 180)}px`;
  tip.style.top = `${y - 44}px`;
}
const hideTip = () => (tip.hidden = true);

/** Vertical bars from one baseline; 4px rounded tops, capped width. */
function columns(host: HTMLElement, data: { label: string; value: number; tip: string; tipLabel?: string }[], opts: { every?: number; fmtValue?: (v: number) => string } = {}) {
  host.replaceChildren();
  if (!data.length || data.every((d) => d.value === 0)) {
    host.append(Object.assign(document.createElement("div"), { className: "empty", textContent: t("dash.empty") }));
    return;
  }
  const W = Math.max(host.clientWidth, 280), H = 200, L = 36, B = 22, T = 18;
  const max = Math.max(...data.map((d) => d.value));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
  for (let v = 0; v <= top; v += step) {
    const y = H - B - ((H - B - T) * v) / top;
    svg.append(el("line", { x1: L, x2: W, y1: y, y2: y, class: v === 0 ? "base" : "grid" }));
    svg.append(el("text", { x: L - 6, y: y + 4, "text-anchor": "end" }, opts.fmtValue ? opts.fmtValue(v) : fmt.format(v)));
  }
  const band = (W - L) / data.length;
  const bw = Math.min(24, band - 2);
  data.forEach((d, i) => {
    const h = ((H - B - T) * d.value) / top;
    const x = L + i * band + (band - bw) / 2;
    const y = H - B - h;
    const r = Math.min(4, h);
    const path = `M${x},${H - B}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${H - B}Z`;
    const bar = el("path", { d: path, class: "bar", tabindex: 0 });
    bar.addEventListener("pointermove", (e) => showTip(e, d.tip, d.tipLabel ?? d.label));
    bar.addEventListener("focus", (e) => showTip(e, d.tip, d.tipLabel ?? d.label));
    bar.addEventListener("pointerleave", hideTip);
    bar.addEventListener("blur", hideTip);
    svg.append(bar);
    if (!opts.every || i % opts.every === 0) {
      svg.append(el("text", { x: x + bw / 2, y: H - 6, "text-anchor": "middle" }, d.label));
    }
  });
  // Label the extreme only.
  const iMax = data.findIndex((d) => d.value === max);
  const xm = L + iMax * band + band / 2;
  const ym = H - B - ((H - B - T) * max) / top;
  svg.append(el("text", { x: xm, y: ym - 5, "text-anchor": "middle", class: "val" }, opts.fmtValue ? opts.fmtValue(max) : fmt.format(max)));
  host.append(svg);
}

/** Horizontal bars with the value at the tip. */
function hbars(host: HTMLElement, data: { label: string; value: number; valueText: string; tip: string }[]) {
  host.replaceChildren();
  if (!data.length) {
    host.append(Object.assign(document.createElement("div"), { className: "empty", textContent: t("dash.empty") }));
    return;
  }
  const W = Math.max(host.clientWidth, 280), rowH = 32, L = 110, R = 70;
  const H = data.length * rowH + 4;
  const max = Math.max(...data.map((d) => d.value), 1e-9);
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
  svg.append(el("line", { x1: L, x2: L, y1: 0, y2: H, class: "base" }));
  data.forEach((d, i) => {
    const y = i * rowH + (rowH - 20) / 2;
    const w = Math.max(((W - L - R) * d.value) / max, d.value > 0 ? 2 : 0);
    const r = Math.min(4, w);
    const path = `M${L},${y}H${L + w - r}Q${L + w},${y} ${L + w},${y + r}V${y + 20 - r}Q${L + w},${y + 20} ${L + w - r},${y + 20}H${L}Z`;
    const bar = el("path", { d: path, class: "bar", tabindex: 0 });
    bar.addEventListener("pointermove", (e) => showTip(e, d.tip, d.label));
    bar.addEventListener("focus", (e) => showTip(e, d.tip, d.label));
    bar.addEventListener("pointerleave", hideTip);
    bar.addEventListener("blur", hideTip);
    svg.append(el("text", { x: L - 8, y: y + 14, "text-anchor": "end", class: "val" }, d.label));
    svg.append(bar);
    svg.append(el("text", { x: L + w + 6, y: y + 14, class: "val" }, d.valueText));
  });
  host.append(svg);
}

/** Lines over time from one baseline; x as unix seconds. */
function lines(host: HTMLElement, xs: number[], series: { values: number[]; color: string; thin?: boolean; name: string }[], fmtV: (v: number) => string, fmtX: (x: number) => string) {
  host.replaceChildren();
  if (!xs.length || series.every((s) => s.values.every((v) => v === 0))) {
    host.append(Object.assign(document.createElement("div"), { className: "empty", textContent: t("dash.empty") }));
    return;
  }
  const W = Math.max(host.clientWidth, 280), H = 200, L = 40, B = 22, T = 14, R = 8;
  const max = Math.max(...series.flatMap((s) => s.values), 1e-9);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const [x0, x1] = [xs[0], xs[xs.length - 1]];
  const sx = (x: number) => L + ((W - L - R) * (x - x0)) / Math.max(1, x1 - x0);
  const sy = (v: number) => H - B - ((H - B - T) * v) / top;
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
  for (let v = 0; v <= top + 1e-9; v += step) {
    svg.append(el("line", { x1: L, x2: W - R, y1: sy(v), y2: sy(v), class: v === 0 ? "base" : "grid" }));
    svg.append(el("text", { x: L - 6, y: sy(v) + 4, "text-anchor": "end" }, fmtV(v)));
  }
  const ticks = x1 > x0 ? 5 : 1;
  for (let i = 0; i < ticks; i++) {
    const x = x0 + ((x1 - x0) * i) / 4;
    svg.append(el("text", { x: sx(x), y: H - 6, "text-anchor": i === 0 ? "start" : i === 4 ? "end" : "middle" }, fmtX(x)));
  }
  for (const s of series) {
    // A gap of more than two hours breaks the line (region asleep).
    let d = "";
    s.values.forEach((v, i) => {
      d += `${i === 0 || xs[i] - xs[i - 1] > 7200 ? "M" : "L"}${sx(xs[i]).toFixed(1)},${sy(v).toFixed(1)}`;
    });
    svg.append(el("path", { d, class: `line${s.thin ? " thin" : ""}`, stroke: s.color }));
    // A lone hour has no line: a dot.
    s.values.forEach((v, i) => {
      const alone = (i === 0 || xs[i] - xs[i - 1] > 7200) && (i === xs.length - 1 || xs[i + 1] - xs[i] > 7200);
      if (alone && !s.thin) svg.append(el("circle", { cx: sx(xs[i]), cy: sy(v), r: 3, fill: s.color }));
    });
  }
  // Hover: the nearest hour, all series.
  const hit = el("rect", { x: L, y: T, width: W - L - R, height: H - B - T, fill: "transparent" });
  hit.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const x = x0 + (((e.clientX - r.left) * (W / r.width) - L) / (W - L - R)) * (x1 - x0);
    let i = 0;
    xs.forEach((v, k) => Math.abs(v - x) < Math.abs(xs[i] - x) && (i = k));
    showTip(e, series.map((s) => `${s.name} ${fmtV(s.values[i])}`).join(" · "), fmtX(xs[i]));
  });
  hit.addEventListener("pointerleave", hideTip);
  svg.append(hit);
  host.append(svg);
}

function niceStep(max: number) {
  const raw = Math.max(max, 1) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
}

function tile(label: string, value: string, note = "") {
  const t = document.createElement("div");
  t.className = "tile";
  t.append(
    Object.assign(document.createElement("div"), { className: "label", textContent: label }),
    Object.assign(document.createElement("div"), { className: "value", textContent: value }),
  );
  if (note) t.append(Object.assign(document.createElement("div"), { className: "note", textContent: note }));
  return t;
}

function table(caption: string, head: string[], rows: (string | number)[][]) {
  const t = document.createElement("table");
  t.createCaption().textContent = caption;
  const tr = t.createTHead().insertRow();
  for (const h of head) tr.append(Object.assign(document.createElement("th"), { textContent: h }));
  const body = t.createTBody();
  for (const r of rows) {
    const row = body.insertRow();
    for (const c of r) {
      const td = row.insertCell();
      td.textContent = typeof c === "number" ? fmt.format(c) : c;
      if (typeof c === "number") td.className = "num";
    }
  }
  return t;
}

/** Curved line a→b, bulging to the right so both directions stay apart. */
function arc(a: [number, number], b: [number, number]): [number, number][] {
  const k = Math.cos((a[1] * Math.PI) / 180);
  const dx = (b[0] - a[0]) * k, dy = b[1] - a[1];
  const c: [number, number] = [(a[0] + b[0]) / 2 + (dy * 0.18) / k, (a[1] + b[1]) / 2 - dx * 0.18];
  return Array.from({ length: 17 }, (_, i) => {
    const t = i / 16, u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
  });
}

/** Small arrow head for flow lines. */
function arrowImage() {
  const n = 24, c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.beginPath();
  g.moveTo(4, 4);
  g.lineTo(20, 12);
  g.lineTo(4, 20);
  g.lineTo(9, 12);
  g.closePath();
  g.fill();
  return g.getImageData(0, 0, n, n);
}

function quantileBreaks(vals: number[]) {
  const v = [...vals].sort((a, b) => a - b);
  return { max: v[v.length - 1] ?? 0, breaks: [0.2, 0.4, 0.6, 0.8].map((q) => v[Math.floor(q * (v.length - 1))] ?? 0) };
}

/** Per instance, from `/api/version` (the city comes via `loadCity`). */
/** Demo day label: a key (e.g. `christmas-saturday`) from the region; unknown values as sent. */
let demoLabel = "christmas-saturday";
const demoName = () => tOr(`dash.demo.${demoLabel}`, demoLabel);
let serverVersion = "";
/** Redraws the loaded summary in the current language (set once the map is up). */
let rerender = () => {};

/** Texts outside `data-i18n` that depend on `/api/version`. */
function applyLabels() {
  document.title = t("dash.doc.title");
  const opt = document.querySelector<HTMLOptionElement>('#data option[value="demo"]');
  if (opt) opt.textContent = t("dash.data.demo", { label: demoName() });
  if (serverVersion) $("server-version").textContent = t("dash.server", { version: serverVersion });
}

/** A login through the proxy (`opsauth.ts`), when no token is typed in. */
let login: Access | null = null;
const authed = (token: string) => !!token || !!login;

/** Regions a token or login opens (`/api/access`); null = all, or none (demo data is public). */
async function allowedRegions(token: string): Promise<string[] | null> {
  if (!authed(token)) return null;
  const { a } = await getAccess(token);
  return !a || a.all || !a.regions.length ? null : a.regions;
}

/** Next to the token field: what it opens (or that it is unknown); a login
 *  replaces the field, and "Abmelden" goes to its logout. */
async function showAccess(token: string) {
  const el = $("token-state");
  const { a, status } = await getAccess(token);
  login = !token && a?.user ? a : null;
  $("token").hidden = !!login;
  $("token-clear").hidden = login ? !login.logout : !token;
  void loadFeedback(a?.all ? token : null);
  void loadWishes(a?.all ? token : null);
  if (login) {
    const user = login.user!;
    if (login.all) return void (el.textContent = t("dash.login.all", { user }));
    if (!login.regions.length) return void (el.textContent = t("dash.login.none", { user }));
    const names = new Map((await listRegions().catch(() => [])).map((r) => [r.slug, r.city]));
    return void (el.textContent = t("dash.login.some", { user, cities: login.regions.map((r) => names.get(r) ?? r).join(", ") }));
  }
  if (!token) return void (el.textContent = t("dash.token.none"));
  if (!a) return void (el.textContent = status === 401 ? t("dash.token.bad") : t("dash.load.failed"));
  if (a.all) return void (el.textContent = t("dash.token.all"));
  const names = new Map((await listRegions().catch(() => [])).map((r) => [r.slug, r.city]));
  el.textContent = t("dash.token.some", { cities: a.regions.map((r) => names.get(r) ?? r).join(", ") });
}

// Operator only: shown for a token or login that opens all cities.
interface FeedbackRow {
  region: string;
  day: string;
  mood: number;
  text: string | null;
  lang: string | null;
  version: string | null;
}
const FACES = ["", "☹️", "😐", "😊"];
const MOODS: Key[] = ["feedback.sad", "feedback.neutral", "feedback.happy"];
/** null: no access to the feedback. */
let fbToken: string | null = null;
let fbScope: "region" | "all" = "region";
let fbRegion = "";
let fbRows: FeedbackRow[] | "failed" | null = null;
let fbCities = new Map<string, string>();
let fbSeq = 0;

async function loadFeedback(token: string | null) {
  const seq = ++fbSeq;
  fbToken = token;
  if (token === null) {
    fbRows = null;
    return drawFeedback();
  }
  const slug = fbScope === "region" ? region || $<HTMLSelectElement>("region").value : "";
  const [res, regions] = await Promise.all([
    fetch(`/api/feedback${slug ? `?region=${encodeURIComponent(slug)}` : ""}`, { headers: authHeaders(token) }).catch(() => null),
    listRegions().catch(() => []),
  ]);
  const rows: FeedbackRow[] | null = res?.ok ? await res.json().catch(() => null) : null;
  if (seq !== fbSeq) return;
  fbRegion = slug;
  fbCities = new Map(regions.map((r) => [r.slug, r.city]));
  fbRows = res?.status === 401 ? null : (rows ?? "failed");
  drawFeedback();
}

function drawFeedback() {
  const card = $("feedback-card");
  card.hidden = fbRows === null;
  if (fbRows === null) return;
  const caption = $("fb-caption");
  if (fbRows === "failed") {
    caption.textContent = t("dash.load.failed");
    $("fb-tiles").replaceChildren();
    $("fb-list").replaceChildren();
    return;
  }
  const rows = fbRows;
  const where = fbRegion ? (fbCities.get(fbRegion) ?? fbRegion) : t("dash.fb.scope.all");
  caption.textContent = t("dash.fb.caption", { n: fmt.format(rows.length), where });
  const texts = rows.filter((r) => r.text?.trim());
  $("fb-tiles").replaceChildren(
    ...[3, 2, 1].map((m) => {
      const n = rows.filter((r) => r.mood === m).length;
      return tile(`${FACES[m]} ${t(MOODS[m - 1])}`, rows.length ? pct.format(n / rows.length) : "–", t("dash.fb.count", { n: fmt.format(n) }));
    }),
    tile(t("dash.fb.texts"), fmt.format(texts.length), t("dash.fb.texts.note", { n: fmt.format(rows.length) })),
  );
  const list = $("fb-list");
  if (!texts.length) {
    list.replaceChildren(Object.assign(document.createElement("li"), { className: "empty", textContent: t("dash.fb.empty") }));
    return;
  }
  list.replaceChildren(
    ...texts.map((r) => {
      const li = document.createElement("li");
      const meta = [
        new Date(r.day).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
        ...(fbRegion ? [] : [fbCities.get(r.region) ?? r.region]),
        r.lang ?? "",
        r.version ?? "",
      ].filter(Boolean);
      li.append(
        Object.assign(document.createElement("span"), { className: "face", textContent: FACES[r.mood] ?? "", title: MOODS[r.mood - 1] ? t(MOODS[r.mood - 1]) : "" }),
        Object.assign(document.createElement("p"), { textContent: r.text! }),
        Object.assign(document.createElement("small"), { textContent: meta.join(" · ") }),
      );
      return li;
    }),
  );
}

for (const b of document.querySelectorAll<HTMLButtonElement>("#fb-scope button"))
  b.addEventListener("click", () => {
    fbScope = b.dataset.scope as "region" | "all";
    for (const o of document.querySelectorAll<HTMLButtonElement>("#fb-scope button")) o.classList.toggle("on", o === b);
    void loadFeedback(fbToken);
  });

// Operator only, like the feedback: "Ich will hier spielen" outside the cities,
// counts per H3 cell (res 6) from this server's database.
interface WishRow {
  cell: string;
  wishes: number;
  last: string;
  center: [number, number] | null;
}
let wishSeq = 0;

async function loadWishes(token: string | null) {
  const seq = ++wishSeq;
  const card = $("wish-card");
  if (token === null) return void (card.hidden = true);
  const [res, regions] = await Promise.all([
    fetch("/api/wishes", { headers: authHeaders(token) }).catch(() => null),
    listRegions().catch(() => []),
  ]);
  const rows: WishRow[] | null = res?.ok ? await res.json().catch(() => null) : null;
  if (seq !== wishSeq) return;
  card.hidden = res?.status === 401;
  if (card.hidden) return;
  $("wish-caption").textContent = rows ? t("dash.wish.caption", { host: location.host }) : t("dash.load.failed");
  const list = $("wish-list");
  if (!rows) return void ($("wish-tiles").replaceChildren(), list.replaceChildren());
  const total = rows.reduce((a, r) => a + r.wishes, 0);
  const last = rows.reduce((a, r) => (r.last > a ? r.last : a), "");
  const day = (d: string) => new Date(d).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  $("wish-tiles").replaceChildren(
    tile(t("dash.wish.total"), fmt.format(total)),
    tile(t("dash.wish.places"), fmt.format(rows.length)),
    tile(t("dash.wish.last"), last ? day(last) : "–"),
  );
  if (!rows.length) return void list.replaceChildren(Object.assign(document.createElement("li"), { className: "empty", textContent: t("dash.wish.empty") }));
  // Where it is, said by the nearest city in the game (centre of its bounds).
  const near = ([lon, lat]: [number, number]) => {
    let best: { city: string; km: number; inside: boolean } | null = null;
    for (const r of regions) {
      const [w, s, e, n] = r.bounds;
      const dy = (lat - (s + n) / 2) * 111.32;
      const dx = (lon - (w + e) / 2) * 111.32 * Math.cos((lat * Math.PI) / 180);
      const km = Math.hypot(dx, dy);
      if (!best || km < best.km) best = { city: r.city, km, inside: lon >= w && lon <= e && lat >= s && lat <= n };
    }
    if (!best) return "";
    return best.inside ? t("dash.wish.in", { city: best.city }) : t("dash.wish.near", { km: fmt.format(Math.round(best.km)), city: best.city });
  };
  list.replaceChildren(
    ...rows.map((r) => {
      const li = document.createElement("li");
      li.append(Object.assign(document.createElement("b"), { textContent: fmt.format(r.wishes) }));
      if (r.center) {
        const [lon, lat] = r.center;
        li.append(
          Object.assign(document.createElement("span"), { textContent: near(r.center) || `${lat.toFixed(3)}, ${lon.toFixed(3)}` }),
          Object.assign(document.createElement("a"), {
            href: `https://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lon.toFixed(5)}#map=12/${lat.toFixed(5)}/${lon.toFixed(5)}`,
            target: "_blank",
            rel: "noopener noreferrer",
            textContent: t("dash.wish.map"),
          }),
        );
      }
      li.append(Object.assign(document.createElement("small"), { textContent: t("dash.wish.lastday", { day: day(r.last) }) }));
      return li;
    }),
  );
}

// Before/after report for one place.
interface RepPeriod {
  from: string;
  to: string;
  days: number;
  days_with_data: number;
  streets: number;
  dwell_h_per_day: number;
  share_of_city: number;
  hours: number[];
  perception: Record<string, number>;
  inflow: { zone: string; name: string | null; persons: number }[];
  outflow: { zone: string; name: string | null; persons: number }[];
  interventions: { source: string; count: number; hours: number }[];
  players_per_day: number;
  player_days: number;
  thin: boolean;
  /** Counted at the focus place itself: visitors per hour summed, per day. */
  visits_per_day?: number;
  visit_h_per_day?: number;
  visit_hours?: number[];
  /** Days whose leftovers below k were pooled into one count. */
  visit_pooled_days?: number;
}
interface Report {
  region: string;
  zone: { id: string; name: string; radius_m: number; focus: boolean };
  data: string;
  a: RepPeriod;
  b: RepPeriod;
}

/** Paired columns per hour: A (grey) left, B (blue) right, same scale. */
function pairs(host: HTMLElement, a: number[], b: number[], fmtV: (v: number) => string) {
  host.replaceChildren();
  if ([...a, ...b].every((v) => v === 0)) {
    host.append(Object.assign(document.createElement("div"), { className: "empty", textContent: t("dash.empty") }));
    return;
  }
  const W = Math.max(host.clientWidth, 280), H = 200, L = 36, B = 22, T = 18;
  const max = Math.max(...a, ...b);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
  for (let v = 0; v <= top; v += step) {
    const y = H - B - ((H - B - T) * v) / top;
    svg.append(el("line", { x1: L, x2: W, y1: y, y2: y, class: v === 0 ? "base" : "grid" }));
    svg.append(el("text", { x: L - 6, y: y + 4, "text-anchor": "end" }, fmtV(v)));
  }
  const band = (W - L) / a.length;
  const bw = Math.max(2, Math.min(12, band / 2 - 2));
  a.forEach((_, i) => {
    for (const [k, v, cls, name] of [[0, a[i], "bar before", "A"], [1, b[i], "bar", "B"]] as const) {
      const h = ((H - B - T) * v) / top;
      if (h <= 0) continue;
      const x = L + i * band + band / 2 - bw - 1 + k * (bw + 2);
      const y = H - B - h, r = Math.min(3, h);
      const d = `M${x},${H - B}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${H - B}Z`;
      const bar = el("path", { d, class: cls, tabindex: 0 });
      const label = `${name} · ${hourRange(i)}`;
      bar.addEventListener("pointermove", (e) => showTip(e, fmtV(v), label));
      bar.addEventListener("focus", (e) => showTip(e, fmtV(v), label));
      bar.addEventListener("pointerleave", hideTip);
      bar.addEventListener("blur", hideTip);
      svg.append(bar);
    }
    if (i % 3 === 0) svg.append(el("text", { x: L + i * band + band / 2, y: H - 6, "text-anchor": "middle" }, `${i}`));
  });
  host.append(svg);
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayText = (s: string) => new Date(`${s}T12:00:00Z`).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const periodText = (p: { from: string; to: string }) => (p.from === p.to ? dayText(p.from) : `${dayText(p.from)} – ${dayText(p.to)}`);
const hours1 = (v: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: v < 10 ? 1 : 0 }).format(v);

/** Relative change B vs A as text and direction (none when A is 0). */
function change(a: number, b: number): [string, string] {
  if (a === 0) return [b === 0 ? "±0" : t("dash.rep.new"), b > 0 ? "up" : ""];
  const r = b / a - 1;
  const s = new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" }).format(r);
  return [s, Math.abs(r) < 0.005 ? "" : r > 0 ? "up" : "down"];
}

/** Table with a change column (class up/down). */
function repTable(caption: string, head: string[], rows: { cells: string[]; ch?: [string, string] }[]) {
  const tb = document.createElement("table");
  if (caption) tb.createCaption().textContent = caption;
  const tr = tb.createTHead().insertRow();
  for (const h of head) tr.append(Object.assign(document.createElement("th"), { textContent: h }));
  const body = tb.createTBody();
  for (const r of rows) {
    const row = body.insertRow();
    r.cells.forEach((c, i) => {
      const td = row.insertCell();
      td.textContent = c;
      if (i > 0) td.className = "num";
    });
    if (r.ch) {
      const td = row.insertCell();
      td.textContent = r.ch[0];
      td.className = "num ch";
    } else if (head.length > r.cells.length) row.insertCell();
  }
  return tb;
}

let report: Report | null = null;
let reportCity = "";

function drawReport() {
  const r = report;
  $("rep-out").hidden = !r;
  $<HTMLButtonElement>("rep-csv").disabled = $<HTMLButtonElement>("rep-print").disabled = !r;
  if (!r) return;
  const { a, b } = r;
  const dataNote = r.data === "real" ? "" : ` · ${t(r.data === "synthetic" ? "dash.data.synthetic" : "dash.data.all")}`;
  $("rep-head").textContent = t("dash.rep.head", { place: r.zone.name, r: fmt.format(Math.round(r.zone.radius_m)), n: fmt.format(a.streets) }) + dataNote;
  const thin = [a.thin ? "A" : "", b.thin ? "B" : ""].filter(Boolean);
  $("rep-thin").hidden = !thin.length;
  $("rep-thin").textContent = thin.length ? t("dash.rep.thin", { which: thin.join(", ") }) : "";
  const head = ["", `A: ${periodText(a)}`, `B: ${periodText(b)}`, t("dash.rep.change")];
  // Visitors at the place: focus places only.
  const visits = r.zone.focus || (a.visits_per_day ?? 0) + (b.visits_per_day ?? 0) > 0;
  const pp = (x: number, y: number): [string, string] => {
    const d = (y - x) * 100;
    const s = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(d);
    return [t("dash.rep.pp", { n: s }), Math.abs(d) < 0.05 ? "" : d > 0 ? "up" : "down"];
  };
  const hot = (p: RepPeriod) => {
    const n = p.interventions.reduce((s, i) => s + i.count, 0);
    const h = p.interventions.reduce((s, i) => s + i.hours, 0);
    return n ? t("dash.rep.hot.val", { n: fmt.format(n), h: hours1(h) }) : "–";
  };
  $("rep-table").replaceChildren(
    repTable("", head, [
      { cells: [t("dash.rep.dwell"), hours1(a.dwell_h_per_day), hours1(b.dwell_h_per_day)], ch: change(a.dwell_h_per_day, b.dwell_h_per_day) },
      ...(visits
        ? [
            { cells: [t("dash.rep.visits"), hours1(a.visits_per_day ?? 0), hours1(b.visits_per_day ?? 0)], ch: change(a.visits_per_day ?? 0, b.visits_per_day ?? 0) },
            { cells: [t("dash.rep.vdwell"), hours1(a.visit_h_per_day ?? 0), hours1(b.visit_h_per_day ?? 0)], ch: change(a.visit_h_per_day ?? 0, b.visit_h_per_day ?? 0) },
          ]
        : []),
      { cells: [t("dash.rep.share"), pct.format(a.share_of_city), pct.format(b.share_of_city)], ch: pp(a.share_of_city, b.share_of_city) },
      { cells: [t("dash.rep.players"), fmt.format(Math.round(a.players_per_day)), fmt.format(Math.round(b.players_per_day))], ch: change(a.players_per_day, b.players_per_day) },
      { cells: [t("dash.rep.days"), t("dash.rep.days.val", { k: a.days_with_data, n: a.days }), t("dash.rep.days.val", { k: b.days_with_data, n: b.days })] },
      { cells: [t("dash.rep.hot"), hot(a), hot(b)] },
    ]),
  );
  const leg = $("rep-legend");
  leg.replaceChildren(
    Object.assign(document.createElement("span"), { className: "sw before" }), `A ${periodText(a)}`,
    Object.assign(document.createElement("span"), { className: "sw after", style: "margin-left:12px" }), `B ${periodText(b)}`,
  );
  pairs($("rep-hours"), a.hours, b.hours, hours1);
  $("rep-visits-wrap").hidden = !visits;
  if (visits) pairs($("rep-vhours"), a.visit_hours ?? Array(24).fill(0), b.visit_hours ?? Array(24).fill(0), hours1);

  // Perception: counts and share of all ratings at the place.
  const tot = (p: RepPeriod) => Object.values(p.perception).reduce((s, n) => s + n, 0);
  const [ta, tb] = [tot(a), tot(b)];
  const cell = (n: number, total: number) => (total ? `${fmt.format(n)} (${pct.format(n / total)})` : "–");
  const perc = repTable(
    t("dash.rep.perc"),
    [t("dash.rep.perc.cat"), "A", "B", t("dash.rep.change")],
    [
      ...CATS.map((c) => {
        const x = a.perception[c] ?? 0, y = b.perception[c] ?? 0;
        return { cells: [catLabel(c), cell(x, ta), cell(y, tb)], ch: ta && tb ? pp(x / ta, y / tb) : (["–", ""] as [string, string]) };
      }),
      { cells: [t("dash.rep.perc.all"), fmt.format(ta), fmt.format(tb)], ch: change(ta / a.days, tb / b.days) },
    ],
  );
  const flowRows = (x: RepPeriod["inflow"], y: RepPeriod["inflow"]) => {
    const m = new Map<string, { name: string; a: number; b: number }>();
    for (const [k, list] of [["a", x], ["b", y]] as const)
      for (const f of list) {
        const e = m.get(f.zone) ?? { name: f.name ?? f.zone, a: 0, b: 0 };
        e[k] += f.persons;
        m.set(f.zone, e);
      }
    const rows = [...m.values()].sort((p, q) => q.a + q.b - (p.a + p.b));
    return rows.length
      ? rows.map((e) => ({ cells: [e.name, fmt.format(e.a), fmt.format(e.b)], ch: change(e.a / a.days, e.b / b.days) }))
      : [{ cells: [t("dash.rep.flows.none"), "–", "–"] }];
  };
  const fhead = [t("dash.rep.flows.zone"), "A", "B", t("dash.rep.change.day")];
  $("rep-more").replaceChildren(
    perc,
    repTable(t("dash.rep.in"), fhead, flowRows(a.inflow, b.inflow)),
    repTable(t("dash.rep.out"), fhead, flowRows(a.outflow, b.outflow)),
  );
}

function reportCsv(r: Report): string {
  const q = (v: string | number) => (typeof v === "number" ? String(Math.round(v * 10000) / 10000) : `"${v.replace(/"/g, '""')}"`);
  const rows: (string | number)[][] = [
    ["section", "item", "A", "B"],
    ["meta", "region", r.region, r.region],
    ["meta", "zone", `${r.zone.id} ${r.zone.name}`, `${r.zone.id} ${r.zone.name}`],
    ["meta", "radius_m", r.zone.radius_m, r.zone.radius_m],
    ["meta", "data", r.data, r.data],
    ["meta", "from", r.a.from, r.b.from],
    ["meta", "to", r.a.to, r.b.to],
    ["meta", "days", r.a.days, r.b.days],
    ["meta", "days_with_data", r.a.days_with_data, r.b.days_with_data],
    ["meta", "thin", String(r.a.thin), String(r.b.thin)],
    ["place", "dwell_person_hours_per_day", r.a.dwell_h_per_day, r.b.dwell_h_per_day],
    ["place", "share_of_city", r.a.share_of_city, r.b.share_of_city],
    ["city", "players_per_day", r.a.players_per_day, r.b.players_per_day],
    ["place", "visits_per_day", r.a.visits_per_day ?? 0, r.b.visits_per_day ?? 0],
    ["place", "visit_hours_per_day", r.a.visit_h_per_day ?? 0, r.b.visit_h_per_day ?? 0],
    ["place", "visit_pooled_days", r.a.visit_pooled_days ?? 0, r.b.visit_pooled_days ?? 0],
    ...Array.from({ length: 24 }, (_, h) => ["hour_visits_per_day", String(h), r.a.visit_hours?.[h] ?? 0, r.b.visit_hours?.[h] ?? 0]),
    ...Array.from({ length: 24 }, (_, h) => ["hour_person_hours_per_day", String(h), r.a.hours[h], r.b.hours[h]]),
    ...CATS.map((c) => ["perception_count", c, r.a.perception[c] ?? 0, r.b.perception[c] ?? 0]),
  ];
  for (const [sec, key] of [["inflow_persons", "inflow"], ["outflow_persons", "outflow"]] as const) {
    const ids = new Set([...r.a[key], ...r.b[key]].map((f) => f.zone));
    for (const id of ids) rows.push([sec, id, r.a[key].find((f) => f.zone === id)?.persons ?? 0, r.b[key].find((f) => f.zone === id)?.persons ?? 0]);
  }
  for (const src of new Set([...r.a.interventions, ...r.b.interventions].map((i) => i.source))) {
    const f = (p: RepPeriod, k: "count" | "hours") => p.interventions.find((i) => i.source === src)?.[k] ?? 0;
    rows.push(["hotspots_count", src, f(r.a, "count"), f(r.b, "count")], ["hotspots_hours", src, f(r.a, "hours"), f(r.b, "hours")]);
  }
  return rows.map((r) => r.map(q).join(",")).join("\n") + "\n";
}

/** The card: place picker (focus places first), periods, run, CSV, print. */
function setupReport(token: () => string, data: () => string) {
  const today = new Date();
  const back = (n: number) => isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));
  const set = (id: string, v: string) => ($<HTMLInputElement>(id).value ||= v);
  set("rep-b0", back(6));
  set("rep-b1", back(0));
  set("rep-a0", back(13));
  set("rep-a1", back(7));
  const state = $("rep-state");
  let seq = 0;
  $("rep-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const tok = token();
    if (!authed(tok)) return void (state.textContent = t("dash.rep.token"));
    const v = (id: string) => $<HTMLInputElement>(id).value;
    const d = data();
    const q = new URLSearchParams({ zone: $<HTMLSelectElement>("rep-zone").value, a: `${v("rep-a0")}..${v("rep-a1")}`, b: `${v("rep-b0")}..${v("rep-b1")}` });
    if (d !== "real") q.set("data", d === "demo" ? "synthetic" : d);
    if (region) q.set("region", region);
    const n = ++seq;
    state.textContent = t("dash.rep.loading");
    const res = await fetch(`/api/report?${q}`, { headers: authHeaders(tok) }).catch(() => null);
    const body = res?.ok ? await res.json().catch(() => null) : res ? await res.json().catch(() => null) : null;
    if (n !== seq) return;
    if (!res?.ok || !body) {
      report = null;
      state.textContent = res?.status === 401 ? t("dash.rep.token") : body?.error ? `${t("dash.load.failed")} ${body.error}` : t("dash.load.failed");
    } else {
      report = body as Report;
      state.textContent = "";
    }
    drawReport();
  });
  $("rep-csv").addEventListener("click", () => {
    if (!report) return;
    const a = Object.assign(document.createElement("a"), {
      href: URL.createObjectURL(new Blob([reportCsv(report)], { type: "text/csv" })),
      download: `elements-vorher-nachher-${report.region}-${report.zone.id}-${report.b.from}.csv`,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $("rep-print").addEventListener("click", () => {
    if (!report) return;
    const h2 = document.querySelector<HTMLElement>("#report-card > h2")!;
    h2.dataset.printMeta = t("dash.rep.printed", { city: reportCity, date: dayText(isoDay(new Date())) });
    document.body.classList.add("print-report");
    addEventListener("afterprint", () => document.body.classList.remove("print-report"), { once: true });
    print();
  });
}

/** Places for the picker: focus places first, then the other zones; keeps the choice. */
function reportZones(zones: Summary["zones"], city: string) {
  reportCity = city;
  const sel = $<HTMLSelectElement>("rep-zone");
  const keep = sel.value;
  const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name, locale());
  const group = (label: string, list: Summary["zones"]) => {
    const g = document.createElement("optgroup");
    g.label = label;
    g.append(...list.sort(byName).map((z) => new Option(z.name, z.id)));
    return g;
  };
  const focus = zones.filter((z) => z.focus), rest = zones.filter((z) => !z.focus);
  sel.replaceChildren(...(focus.length ? [group(t("dash.rep.focus"), focus)] : []), ...(rest.length ? [group(t("dash.rep.zones"), rest)] : []));
  if (keep && zones.some((z) => z.id === keep)) sel.value = keep;
}

/** A token typed in stays in this browser until "Abmelden" (localStorage); one
 * that came with a link only in its tab (sessionStorage, which wins). */
const TOKEN_KEY = "elements.ops";
function storedToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}
function storeToken(token: string, remember = true) {
  try {
    if (!token) {
      localStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(TOKEN_KEY);
    } else if (remember) {
      localStorage.setItem(TOKEN_KEY, token);
      sessionStorage.removeItem(TOKEN_KEY);
    } else {
      sessionStorage.setItem(TOKEN_KEY, token);
    }
  } catch {
    // storage blocked: this page only
  }
}

/** City picker: this server's active regions (those the token opens); a choice reloads with `?region=`.
 *  Regions of another shard (`url` set) keep their data there. */
async function regionPicker(token = "") {
  const [listed, allowed] = await Promise.all([listRegions().catch(() => []), allowedRegions(token)]);
  const all = listed.filter((r) => !("url" in r));
  const list = allowed ? all.filter((r) => allowed.includes(r.slug)) : all;
  if (allowed && list.length && !list.some((r) => r.slug === region)) {
    setRegion(list[0].slug);
    const u = new URL(location.href);
    u.searchParams.set("region", list[0].slug);
    location.replace(u.toString());
    return;
  }
  const sel = $<HTMLSelectElement>("region");
  sel.closest("label")!.hidden = list.length < 2;
  sel.replaceChildren(...list.map((r) => new Option(r.city, r.slug)));
  sel.value = region || list[0]?.slug || "";
  sel.onchange = () => {
    setRegion(sel.value);
    const u = new URL(location.href);
    u.searchParams.set("region", sel.value);
    location.href = u.toString();
  };
}

async function main() {
  fetch(withRegion("/api/version"))
    .then((r) => r.json())
    .then((v) => {
      serverVersion = String(v.version);
      demoLabel = v.demo_label ?? demoLabel;
      applyLabels();
    })
    .catch(() => {});
  const tokenInput = $<HTMLInputElement>("token");
  // From a link once, then out of the address bar (history, bookmarks,
  // screenshots) and kept for this tab only; a token typed in is remembered.
  const linked = new URLSearchParams(location.search).get("token");
  if (linked !== null) {
    const u = new URL(location.href);
    u.searchParams.delete("token");
    history.replaceState(history.state, "", u);
  }
  let remember = linked === null;
  tokenInput.value = linked ?? storedToken();
  // First: is someone logged in through the proxy (the picker and data need it).
  await showAccess(tokenInput.value.trim());
  void regionPicker(tokenInput.value.trim());
  tokenInput.addEventListener("change", () => {
    remember = true;
    void regionPicker(tokenInput.value.trim());
    void showAccess(tokenInput.value.trim());
    // Just let in: from the demo to the players (before the reload below reads it).
    if (tokenInput.value.trim() && !loadKey(KEYS.dashboardData)) $<HTMLSelectElement>("data").value = "real";
  });
  $("token-clear").addEventListener("click", () => {
    if (!tokenInput.value.trim() && login?.logout) return void location.assign(login.logout);
    tokenInput.value = "";
    storeToken("");
    void regionPicker("");
    void showAccess("");
    $<HTMLSelectElement>("data").value = "demo";
    $("data").dispatchEvent(new Event("change", { bubbles: true }));
    // Nobody chose that: the next login opens on the players again.
    saveKey(KEYS.dashboardData, "");
  });
  // Opens on the real players unless this browser chose another source before.
  const chosen = loadKey(KEYS.dashboardData);
  const dataSel = $<HTMLSelectElement>("data");
  // Without a token or login only the demo can load: start there.
  const known = chosen && [...dataSel.options].some((o) => o.value === chosen);
  dataSel.value = known && authed(tokenInput.value.trim()) ? chosen! : authed(tokenInput.value.trim()) ? "real" : "demo";
  dataSel.addEventListener("change", () => {
    saveKey(KEYS.dashboardData, dataSel.value);
  });

  // A city nobody plays in is asleep: wait until it is loaded (map first, data after).
  const meta: Meta = await loadMeta(() => {
    $("notice").textContent = t("region.waking");
    $("notice").hidden = false;
  });
  // The streets load by tiles (a city is too big at once).
  const zoneOf = (id: string) => s?.zones.find((z) => z.id === id);
  const placePos = (id: string): [number, number] | undefined => {
    const z = zoneOf(id);
    return z ? [z.lon, z.lat] : s?.areas?.[id];
  };
  // An area is named after the zone nearest to its centre.
  const placeName = (id: string) => {
    const a = s?.areas?.[id];
    if (!s || !a) return zoneOf(id)?.name ?? id;
    const d = (z: { lon: number; lat: number }) => Math.hypot((z.lon - a[0]) * Math.cos((a[1] * Math.PI) / 180), z.lat - a[1]);
    const z = s.zones.reduce<Summary["zones"][number] | undefined>((b, z) => (b && d(b) <= d(z) ? b : z), undefined);
    return z ? t("mood.around", { name: z.name }) : id;
  };
  const map = new maplibregl.Map({ container: "map", style: await basemapStyle("grayscale"), bounds: meta.region.bounds, fitBoundsOptions: { padding: 10 },
    transformRequest: (url) => (url.includes("/api/ops/layers/") ? { url, headers: authHeaders(tokenInput.value.trim()) } : { url }) });
  await new Promise<void>((r) => map.on("load", () => r()));
  localLabels(map);
  map.addImage("flow-arrow", arrowImage(), { sdf: true });
  const empty = { type: "FeatureCollection" as const, features: [] };

  // Optional layers from the operator's tile service (server: layers.rs), under the water: ratings mean nothing on a lake.
  const layerPick = $<HTMLSelectElement>("layer");
  const layerOpacity = $<HTMLInputElement>("layer-opacity");
  const layerRegion = () => region || $<HTMLSelectElement>("region").value;
  const setLayer = () => {
    if (map.getLayer("context")) map.removeLayer("context");
    if (map.getSource("context")) map.removeSource("context");
    const id = layerPick.value;
    $("layer-legend").hidden = !id;
    layerOpacity.hidden = !id;
    // Our own fills let the layer show through while one is on.
    if (map.getLayer("hexes")) map.setPaintProperty("hexes", "fill-opacity", id ? 0.3 : 0.7);
    if (map.getLayer("areas")) map.setPaintProperty("areas", "fill-opacity", id ? ["*", 0.5, ["get", "o"]] : ["get", "o"]);
    if (!id) return;
    const r = layerRegion();
    map.addSource("context", {
      type: "raster",
      tileSize: 256,
      maxzoom: 18,
      tiles: [`${location.origin}/api/ops/layers/${encodeURIComponent(id)}/{z}/{x}/{y}.png${r ? `?region=${encodeURIComponent(r)}` : ""}`],
    });
    map.addLayer({ id: "context", type: "raster", source: "context", paint: { "raster-opacity": +layerOpacity.value / 100 } }, map.getLayer("water") ? "water" : "edges");
  };
  layerPick.addEventListener("change", setLayer);
  layerOpacity.addEventListener("input", () => {
    if (map.getLayer("context")) map.setPaintProperty("context", "raster-opacity", +layerOpacity.value / 100);
  });
  let layersFor: string | null = null;
  const loadLayers = async () => {
    const token = tokenInput.value.trim();
    const r = layerRegion();
    if (layersFor === `${token}|${r}`) return;
    layersFor = `${token}|${r}`;
    const res = await fetch(`/api/ops/layers${r ? `?region=${encodeURIComponent(r)}` : ""}`, { headers: authHeaders(token) }).catch(() => null);
    const body: { layers: { id: string; label: string }[]; credit?: string } = res?.ok ? await res.json().catch(() => ({ layers: [] })) : { layers: [] };
    const kept = layerPick.value;
    layerPick.replaceChildren(new Option(t("dash.layers.none"), ""), ...body.layers.map((l) => new Option(l.label, l.id)));
    layerPick.value = body.layers.some((l) => l.id === kept) ? kept : "";
    $("layer-credit").textContent = body.credit ?? "";
    $("ctl-layers").hidden = !body.layers.length;
    setLayer();
  };

  map.addSource("edges", { type: "geojson", data: empty });
  map.addLayer({
    id: "edges",
    type: "line",
    source: "edges",
    layout: { "line-cap": "round" },
    paint: {
      "line-color": ["coalesce", ["feature-state", "color"], "#c3c2b7"],
      "line-width": ["case", ["to-boolean", ["feature-state", "color"]], 4, 1],
    },
  });
  // Desktop: more streets at once than on a phone.
  const tiles = new TileLayer(map, meta, () => {}, () => {}, () => {}, { view: 80_000, keep: 120_000, nodes: false });
  map.on("moveend", () => tiles.refresh());
  tiles.refresh();
  map.addSource("hexes", { type: "geojson", data: empty });
  map.addLayer({
    id: "hexes",
    type: "fill",
    source: "hexes",
    paint: { "fill-color": ["get", "c"], "fill-opacity": 0.7, "fill-outline-color": "#ffffff" },
  });
  // The region's boundary and its zones (focus places gold), on top of every mode.
  map.addSource("outline", { type: "geojson", data: empty });
  map.addLayer({ id: "outline", type: "line", source: "outline", paint: { "line-color": "#495057", "line-width": 2, "line-dasharray": [3, 2] } });
  map.addSource("zone-circles", { type: "geojson", data: empty });
  map.addLayer({
    id: "zone-circles",
    type: "line",
    source: "zone-circles",
    paint: { "line-color": ["case", ["get", "focus"], "#e8a400", "#5c7cfa"], "line-width": ["case", ["get", "focus"], 2.5, 1.5], "line-opacity": 0.9 },
  });
  map.addLayer({
    id: "zone-circle-labels",
    type: "symbol",
    source: "zone-circles",
    minzoom: 13,
    layout: { "symbol-placement": "point", "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 12 },
    paint: { "text-color": "#343a40", "text-halo-color": "#fff", "text-halo-width": 1.5 },
  });
  void listRegions()
    .then((list) => {
      const r = list.find((x) => x.slug === meta.region.slug);
      if (r?.outline) (map.getSource("outline") as maplibregl.GeoJSONSource).setData({ type: "Feature", properties: {}, geometry: r.outline });
    })
    .catch(() => {});
  const placesBox = $<HTMLInputElement>("show-places");
  const showPlaces = () => {
    map.setLayoutProperty("outline", "visibility", placesBox.checked ? "visible" : "none");
    // Live counts a smaller circle than these and labels its zones itself.
    map.setLayoutProperty("zone-circles", "visibility", placesBox.checked && mode !== "live" ? "visible" : "none");
    // "Wege" labels its zones already.
    map.setLayoutProperty("zone-circle-labels", "visibility", placesBox.checked && mode !== "flows" && mode !== "live" ? "visible" : "none");
  };
  placesBox.addEventListener("change", (e) => {
    e.stopPropagation();
    showPlaces();
  });
  map.addSource("areas", { type: "geojson", data: empty });
  map.addLayer({
    id: "areas",
    type: "fill",
    source: "areas",
    layout: { visibility: "none" },
    paint: { "fill-color": ["get", "c"], "fill-opacity": ["get", "o"], "fill-outline-color": "#ffffff" },
  });
  map.addSource("ratings", { type: "geojson", data: empty });
  map.addLayer({
    id: "ratings",
    type: "circle",
    source: "ratings",
    paint: {
      "circle-color": ["get", "c"],
      "circle-opacity": 0.85,
      "circle-radius": ["get", "r"],
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 2,
    },
  });
  map.addSource("flows", { type: "geojson", data: empty });
  map.addLayer({
    id: "flows",
    type: "line",
    source: "flows",
    layout: { "line-cap": "round" },
    paint: { "line-color": FLOW_COLOR, "line-opacity": 0.8, "line-width": ["get", "w"] },
  });
  map.addLayer({
    id: "flow-arrows",
    type: "symbol",
    source: "flows",
    layout: {
      "symbol-placement": "line-center",
      "icon-image": "flow-arrow",
      "icon-size": ["interpolate", ["linear"], ["get", "w"], 2, 0.5, 14, 1],
      "icon-rotation-alignment": "map",
      "icon-allow-overlap": true,
    },
    paint: { "icon-color": "#fff" },
  });
  map.addSource("zones", { type: "geojson", data: empty });
  map.addLayer({
    id: "zones",
    type: "circle",
    source: "zones",
    paint: { "circle-color": "#0b0b0b", "circle-radius": 5, "circle-stroke-color": "#fff", "circle-stroke-width": 2 },
  });
  map.addLayer({
    id: "zone-labels",
    type: "symbol",
    source: "zones",
    layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 13, "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": 0.8 },
    paint: { "text-color": "#0b0b0b", "text-halo-color": "#fff", "text-halo-width": 2 },
  });

  // Live-Lage: a city has many zones. Counted ones with number and (if there is
  // room) name; the rest are dots, named on hover. Biggest circles lowest.
  map.addSource("live", { type: "geojson", data: empty });
  map.addLayer({
    id: "live",
    type: "circle",
    source: "live",
    layout: { visibility: "none", "circle-sort-key": ["-", ["get", "n"]] },
    paint: {
      "circle-color": ["case", ["all", ["get", "fresh"], ["get", "known"]], "#256abf", "#868e96"],
      "circle-opacity": ["case", ["get", "known"], 0.85, 0.55],
      "circle-radius": ["get", "r"],
      "circle-stroke-color": "#fff",
      "circle-stroke-width": ["case", ["get", "known"], 2, 0.5],
    },
  });
  map.addLayer({
    id: "live-labels",
    type: "symbol",
    source: "live",
    filter: ["get", "known"],
    layout: {
      visibility: "none",
      "text-field": ["get", "name"],
      "text-font": ["Noto Sans Medium"],
      "text-size": 12,
      "text-variable-anchor": ["top", "bottom", "right", "left"],
      "text-radial-offset": ["/", ["get", "r"], 12],
      "symbol-sort-key": ["-", ["get", "n"]],
    },
    paint: { "text-color": "#0b0b0b", "text-halo-color": "#fff", "text-halo-width": 2 },
  });
  map.addLayer({
    id: "live-counts",
    type: "symbol",
    source: "live",
    filter: ["get", "known"],
    layout: {
      visibility: "none",
      "text-field": ["get", "count"],
      "text-font": ["Noto Sans Medium"],
      "text-size": 13,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": "#fff" },
  });

  let s: Summary | undefined;
  let ar: Areas = NO_AREAS;
  // Waben first: at realistic participation streets rarely reach k.
  let mode: Mode = "hexes";
  let live: LiveLage | null = null;
  let liveDenied = false;
  let liveSeq = 0;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let by: By = "period";
  /** Which days hours and quarters are taken from: "" = the period, else "week:…" or "day:…". */
  let scope = "";
  /** Slice on screen; -1 = pick one once the data is there. */
  let slot = -1;
  /** On "day" only because the period is a single one: back to the whole period with the next. */
  let onlyDay = false;
  const oneDay = () => !!range && daysBetween(range.from, range.to) <= 1;
  /** The chosen period, local days [from, to). */
  let range: { from: string; to: string } | null = null;
  let cat = "voll";
  let hexRes = "10";
  let timer: number | undefined;
  const shown = new Set<number>();
  /** On screen per segment id or hexagon index: dwell in the slice, and what is only known coarser. */
  type Cell = { d: number; hot: number; solid: boolean; coarse: Coarse[] };
  let cellOf = new Map<number, Cell>();

  // Hover popups per layer.
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
  const pop = (e: maplibregl.MapLayerMouseEvent, lines: string[]) => {
    const div = document.createElement("div");
    div.append(Object.assign(document.createElement("strong"), { textContent: lines[0] }));
    for (const l of lines.slice(1)) div.append(document.createElement("br"), l);
    popup.setLngLat(e.lngLat).setDOMContent(div).addTo(map);
  };
  map.on("mousemove", "edges", (e) => {
    if (mode !== "dwell") return;
    const c = cellOf.get(e.features?.[0]?.id as number);
    if (!c) return void popup.remove();
    pop(e, cellLines(c));
  });
  map.on("mousemove", "hexes", (e) => {
    const c = cellOf.get(e.features?.[0]?.properties?.i as number);
    if (c) pop(e, cellLines(c));
  });
  map.on("mousemove", "ratings", (e) => {
    const node = e.features?.[0]?.properties?.node as string | undefined;
    const solid = node !== undefined ? placeOf.get(node) : undefined;
    const r = solid ?? (node !== undefined ? placesCoarse.get(node) : undefined);
    if (!r) return void popup.remove();
    const mix = [...r.by].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${catLabel(c)} ${pct.format(n / r.total)}`);
    pop(e, [
      r.name,
      t("dash.map.ratings.popup", { pct: pct.format((r.by.get(cat) ?? 0) / r.total), cat: catLabel(cat), k: fmt.format(r.by.get(cat) ?? 0), n: fmt.format(r.total) }),
      mix.join(" · "),
      ...(solid ? [] : [t("dash.only.ratings", { when: scopeText() })]),
    ]);
  });
  map.on("mousemove", "flows", (e) => {
    const p = e.features?.[0]?.properties;
    if (p) pop(e, [t("dash.persons", { n: fmt.format(p.n), count: p.n }), `${p.from} → ${p.to}`]);
  });
  map.on("mousemove", "areas", (e) => {
    const p = e.features?.[0]?.properties;
    if (!p) return;
    const h = (m: number) => hours1(m / 60);
    pop(e, [t("dash.area.popup", { f: h(p.f), w: h(p.w) }), t("dash.area.popup.ha", { ha: hours1(p.ha) })]);
  });
  map.on("mousemove", "live", (e) => {
    const p = e.features?.[0]?.properties;
    if (p) pop(e, p.note ? [p.name, p.note] : [p.name]);
  });
  for (const l of ["edges", "hexes", "ratings", "flows", "areas", "live"]) map.on("mouseleave", l, () => popup.remove());

  // --- time slices ---

  const SLOTS: Record<By, number> = { period: 1, week: 7, day: 1, hour: 24, quarter: 96 };
  const slotCount = (r: { from: string; to: string }) =>
    by === "week" || by === "day" ? Math.max(1, Math.ceil(daysBetween(r.from, r.to) / SLOTS[by])) : SLOTS[by];
  const weekText = (first: string) => daysLabel(first, addDays(first, 6));
  const scopeDay = () => scope.slice(scope.indexOf(":") + 1);
  /** The days hours and quarters come from, or the whole period. */
  const scopeText = () =>
    scope.startsWith("day:") ? dayLabel(scopeDay()) : scope.startsWith("week:") ? t("dash.when.week", { range: weekText(scopeDay()) }) : range ? periodLabel(range) : "";
  const periodLabel = (r: { from: string; to: string }) => {
    const last = addDays(r.to, -1);
    return last <= r.from ? dayLabel(r.from) : daysLabel(r.from, last);
  };
  /** Name of a slice, e.g. "Wed, 9 Dec" or "17:15–17:30". */
  function slotText(r: { from: string; to: string }, i: number) {
    if (by === "period") return periodLabel(r);
    if (by === "day") return dayLabel(addDays(r.from, i));
    if (by === "hour") return hourRange(i);
    if (by === "quarter") return `${hhmm(i)}–${hhmm(i + 1)}`;
    const first = addDays(r.from, 7 * i);
    return weekText(first) + (addDays(first, 7) > r.to ? ` (${t("dash.slice.running")})` : "");
  }
  /** The slice in a sentence: hours name the days they are summed over. */
  const whenText = (r: { from: string; to: string }) =>
    by === "period"
      ? t("dash.when.sum", { range: periodLabel(r) })
      : by === "week"
        ? t("dash.when.week", { range: slotText(r, slot) })
        : by === "day"
          ? slotText(r, slot)
          : `${slotText(r, slot)}, ${scope.startsWith("day:") || oneDay() ? scopeText() : t("dash.when.sum", { range: scope ? weekText(scopeDay()) : periodLabel(r) })}`;

  /** Answers for the loaded period, region, data and token. */
  const slicesOf = new Map<string, Promise<Slices | RatingSlices | null>>();
  let sliceSeq = 0;
  function fetchSlices(b: By, layer: string, of: string) {
    const [kind, day] = of.split(":");
    const q = new URLSearchParams(query());
    if (kind) {
      q.delete("days");
      q.set(kind, day);
    }
    q.set("by", b);
    q.set("layer", layer);
    const key = q.toString();
    let p = slicesOf.get(key);
    if (!p) {
      p = fetch(`/api/slices?${key}`, { headers: authHeaders(tokenInput.value.trim()) })
        .then((res) => (res.ok ? (res.json() as Promise<Slices | RatingSlices>) : null))
        .catch(() => null);
      slicesOf.set(key, p);
      // A failed answer is asked for again next time.
      void p.then((v) => v ?? slicesOf.delete(key));
    }
    return p;
  }

  /** Fetch (or take from the cache) the slices on screen, then draw. */
  async function drawSliced() {
    const seq = ++sliceSeq;
    const layer = mode === "hexes" ? hexRes : mode === "dwell" ? "streets" : "ratings";
    const of = by === "hour" || by === "quarter" ? scope : "";
    const el = $("map");
    const wait = setTimeout(() => (el.style.opacity = "0.6"), 150);
    const r = s === EMPTY ? null : await fetchSlices(by, layer, of);
    clearTimeout(wait);
    // Only the latest choice draws, and only while its tab is open.
    if (seq !== sliceSeq) return;
    el.style.opacity = "";
    if (!s) return;
    const none = { from: "2000-01-01", to: "2000-01-02" };
    if (mode === "ratings") drawRatings((r as RatingSlices) ?? { ...none, values: [], coarse: [], min_ratings: s.min_ratings });
    else if (mode === "hexes" || mode === "dwell")
      drawCells((r as Slices) ?? { ...none, k: s.k, values: [], coarse: [], early: [], dropped: [], kept: 0, missed: 0, ids: [], rings: [] });
  }

  /** Slider, label and the choice of days, for the answer `r`. */
  function showSlots(r: { from: string; to: string; values: [number | string, number, ...unknown[]][] }, weight: (v: never) => number) {
    const n = slotCount(r);
    if (slot < 0 || slot >= n) {
      // Weeks and days: the latest with data. Hours: the busiest.
      const sum = new Map<number, number>();
      for (const v of r.values) sum.set(v[1], (sum.get(v[1]) ?? 0) + weight(v as never));
      const all = [...sum];
      const dated = by === "week" || by === "day";
      const inWeek = all.filter(([i]) => by === "day" && wantWeek && addDays(r.from, i) >= wantWeek && addDays(r.from, i) < addDays(wantWeek, 7));
      const best = (inWeek.length ? inWeek : all).sort((a, b) => (dated ? b[0] - a[0] : b[1] - a[1]))[0];
      slot = best?.[0] ?? (dated ? n - 1 : 12 * (by === "quarter" ? 4 : 1));
    }
    const input = $<HTMLInputElement>("slot");
    input.max = String(n - 1);
    input.value = String(slot);
    input.setAttribute("aria-valuetext", slotText(r, slot));
    $("slot-label").textContent = slotText(r, slot);
    $<HTMLButtonElement>("play").disabled = n < 2 || !r.values.length;
    showScope();
  }
  /** Week just looked at: days open in it. */
  let wantWeek = "";

  function showScope() {
    $("ctl-slot").hidden = by === "period" || (by === "day" && oneDay());
    const hours = by === "hour" || by === "quarter";
    const pick = $<HTMLSelectElement>("scope");
    $("scope-label").hidden = !hours || oneDay();
    if (!hours || !range) return;
    const group = (label: string, options: HTMLOptionElement[]) => {
      const g = Object.assign(document.createElement("optgroup"), { label });
      g.append(...options);
      return g;
    };
    const days = Array.from({ length: daysBetween(range.from, range.to) }, (_, i) => addDays(range!.from, i)).reverse();
    const monday = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
    const weeks = [...new Set(days.map(monday))];
    pick.replaceChildren(
      new Option(t("dash.scope.period", { range: periodLabel(range) }), ""),
      group(t("dash.scope.weeks"), weeks.map((d) => new Option(weekText(d), `week:${d}`))),
      group(t("dash.scope.days"), days.map((d) => new Option(dayLabel(d), `day:${d}`))),
    );
    pick.value = scope;
  }

  function setBy(next: By, r?: { from: string; to: string }) {
    if (next === by) return;
    stop();
    const hours = (b: By) => b === "hour" || b === "quarter";
    const at = r && slot >= 0 ? (by === "week" ? addDays(r.from, 7 * slot) : by === "day" ? addDays(r.from, slot) : "") : "";
    if (by === "week") wantWeek = at;
    if (hours(next) && !hours(by)) scope = at ? `${by}:${at}` : "";
    // Hours and quarters keep their place, the rest starts anew.
    if (hours(next) && hours(by)) slot = slot < 0 ? -1 : next === "quarter" ? slot * 4 : Math.floor(slot / 4);
    else slot = -1;
    by = next;
    onlyDay = false;
    showBy();
    redraw();
  }
  function showBy() {
    for (const b of document.querySelectorAll<HTMLButtonElement>("#ctl-slice button")) {
      b.classList.toggle("on", b.dataset.by === by);
      b.setAttribute("aria-pressed", String(b.dataset.by === by));
      // A period of one day is that day: neither a whole period nor a week beside it.
      b.hidden = oneDay() && (b.dataset.by === "period" || b.dataset.by === "week");
      const streetsOnly = b.dataset.by === "quarter" && mode !== "dwell";
      const tooFine = b.dataset.by === "hour" && mode === "hexes" && hexRes === DAILY_RES;
      b.disabled = streetsOnly || tooFine;
      b.title = streetsOnly ? t("dash.slice.streets") : tooFine ? t("dash.res.daily") : "";
    }
    const daily = document.querySelector<HTMLButtonElement>(`#ctl-hex [data-res="${DAILY_RES}"]`)!;
    daily.disabled = by === "hour";
    daily.title = daily.disabled ? t("dash.res.daily") : "";
    $("ctl-slot").hidden = by === "period" || !sliced() || (by === "day" && oneDay());
  }
  const sliced = () => mode === "dwell" || mode === "hexes" || mode === "ratings";

  /** Only known for something coarser than the slice. */
  const TINT = "#ecd3a4";
  function legendRamp(max: string, tint: boolean) {
    const legend = $("map-legend");
    const sw = (c: string, gap = false) => Object.assign(document.createElement("span"), { className: "sw", style: `background:${c}${gap ? ";margin-left:12px" : ""}` });
    legend.replaceChildren();
    if (max) legend.append(t("dash.legend.low"), ...RAMP.map((c) => sw(c)), t("dash.legend.high", { max }));
    if (tint) legend.append(sw(TINT, !!max), t("dash.legend.coarser"));
    legend.append(sw("#c3c2b7", !!max || tint), t("dash.legend.below", { k: s!.k }));
  }

  /** Tooltip of a segment or hexagon: the slice, then what is only known coarser.
   * Hexagons carry up to 10 min of noise per row (`HEX_DWELL_NOISE_S`), also where no hotspot was. */
  function cellLines(c: Cell) {
    const r = { from: cellsFrom };
    const lines = c.solid ? [t("dash.dwell.time", { v: dur(c.d) }) + (c.hot >= (mode === "hexes" ? 1200 : 30) ? ` · ${t("dash.dwell.hot", { v: dur(c.hot) })}` : "")] : [t("dash.only.head")];
    for (const [, h, span, first, n, d] of [...c.coarse].sort((a, b) => a[2] - b[2])) {
      const start = addDays(r.from, first);
      const when =
        span < 86_400
          ? hourRange(h)
          : span < 7 * 86_400
            ? n === 1 ? dayLabel(start) : t("dash.only.days", { n, count: n })
            : n === 1 ? weekText(start) : t("dash.only.weeks", { n, count: n });
      lines.push(`${c.solid ? "+ " : ""}${t(span < 86_400 ? "dash.only.hour" : span < 7 * 86_400 ? "dash.only.day" : "dash.only.week", { v: dur(d), when })}`);
    }
    return lines;
  }
  let cellsFrom = "2000-01-01";

  /** Streets and hexagons: solid what is known in the slice, pale what is only known coarser. */
  function drawCells(r: Slices) {
    if (!s) return;
    showSlots(r, (v: [number, number, number, number]) => v[2]);
    cellsFrom = r.from;
    const at = (i: number) => (mode === "dwell" ? (r.ids[i] as number) : i);
    cellOf = new Map();
    for (const [i, sl, d, hot] of r.values) if (sl === slot) cellOf.set(at(i), { d, hot, solid: true, coarse: [] });
    // Leftovers of a day or week can only lie where something fell below k.
    const hour = by === "quarter" ? Math.floor(slot / 4) : slot;
    const fell = by === "period" ? r.dropped.length > 0 : r.dropped.includes(hour);
    let pale = 0;
    for (const c of r.coarse) {
      const [i, h, span, first] = c;
      if (h >= 0 ? h !== hour : !fell) continue;
      if (by === "day" && (slot < first || slot >= first + span / 86_400)) continue;
      const cell = cellOf.get(at(i));
      if (cell) {
        cell.coarse.push(c);
        continue;
      }
      pale++;
      cellOf.set(at(i), { d: 0, hot: 0, solid: false, coarse: [c] });
    }
    // One scale for all slices, so stepping through them compares.
    const { breaks, max } = quantileBreaks(r.values.map((v) => v[2]));
    const color = (c: Cell) => (c.solid ? RAMP[breaks.filter((b) => c.d > b).length] : TINT);
    if (mode === "dwell") {
      for (const id of shown) map.removeFeatureState({ source: "edges", id });
      shown.clear();
      for (const [id, c] of cellOf) {
        shown.add(id);
        map.setFeatureState({ source: "edges", id }, { color: color(c) });
      }
    } else
      (map.getSource("hexes") as maplibregl.GeoJSONSource).setData({
        type: "FeatureCollection",
        features: [...cellOf].map(([i, c]) => ({ type: "Feature", properties: { i, c: color(c) }, geometry: { type: "Polygon", coordinates: [r.rings[i]] } })),
      });
    const size = hexSize(hexRes);
    const share = r.kept + r.missed > 0 ? pct.format(r.kept / (r.kept + r.missed)) : "–";
    const when = whenText(r);
    $("map-title").textContent = t(mode === "dwell" ? "dash.map.dwell.title" : "dash.map.hexes.title");
    $("map-caption").textContent = [
      mode === "dwell" ? t("dash.map.dwell.what", { when }) : t("dash.map.hexes.what", { when, size }),
      ...r.early.map((d) => t("dash.map.early", { range: weekText(addDays(r.from, d)) })),
      pale ? t("dash.map.coarser", { n: fmt.format(pale), count: pale, k: r.k }) : "",
      mode === "dwell" ? t("dash.map.dwell.rule", { k: r.k }) : t(hexRes === DAILY_RES ? "dash.map.hexes.rule.day" : "dash.map.hexes.rule", { k: r.k, share }),
    ]
      .filter(Boolean)
      .map(oneStop)
      .join(" ");
    if (r.values.length || pale) legendRamp(r.values.length ? dur(max) : "", pale > 0);
    else $("map-legend").replaceChildren(t("dash.empty"));
  }

  // Ratings per zone: total and per category.
  type Place = { id: string; name: string; total: number; by: Map<string, number> };
  // Map: places of the chosen slice, and those only known coarser; list and table: the period.
  let placeOf = new Map<string, Place>();
  let placesCoarse = new Map<string, Place>();
  let placesDay = new Map<string, Place>();
  function places(rows: [string, string, number][]) {
    const out = new Map<string, Place>();
    for (const [id, c, n] of rows) {
      let p = out.get(id);
      if (!p) {
        p = { id, name: placeName(id), total: 0, by: new Map() };
        out.set(id, p);
      }
      p.total += n;
      p.by.set(c, (p.by.get(c) ?? 0) + n);
    }
    return out;
  }
  // Same count, same size in every period (area ~ ratings; capped so one busy place stays readable).
  const ratingRadius = (n: number) => Math.min(24, Math.max(5, 2.5 * Math.sqrt(n)));
  // Frame the rated places (whole period); none: the segments with data.
  function fitRated() {
    const pts = [...placesDay.keys()].map(placePos).filter((p): p is [number, number] => !!p);
    if (!pts.length) {
      if (s?.dwell_bounds) map.fitBounds(s.dwell_bounds, { padding: 40, maxZoom: 16.5, duration: 0 });
      return;
    }
    const lons = pts.map((p) => p[0]);
    const lats = pts.map((p) => p[1]);
    map.fitBounds([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)], { padding: 40, maxZoom: 16.5, duration: 0 });
  }
  const shareColor = (share: number) => RAMP[SHARE_BREAKS.filter((b) => share > b).length];

  function drawRatings(r: RatingSlices) {
    if (!s) return;
    showSlots(r, (v: [string, number, string, number]) => v[3]);
    placeOf = places(r.values.filter((v) => v[1] === slot).map(([n, , c, k]) => [n, c, k]));
    // Pale: enough persons only in the day or week around this slice.
    const around = r.coarse.filter(([, , span, first]) => by !== "day" || (slot >= first && slot < first + span / 86_400));
    placesCoarse = places(around.map(([n, , , , , c, k]) => [n, c, k]));
    const pale = [...placesCoarse.values()].filter((p) => !placeOf.has(p.id));
    const features = [...pale, ...placeOf.values()].flatMap((p) => {
      const pos = placePos(p.id);
      if (!pos) return [];
      const solid = placeOf.has(p.id);
      const c = solid ? shareColor((p.by.get(cat) ?? 0) / p.total) : TINT;
      return [{ type: "Feature" as const, properties: { node: p.id, c, r: solid ? ratingRadius(p.total) : 5 }, geometry: { type: "Point" as const, coordinates: pos } }];
    });
    (map.getSource("ratings") as maplibregl.GeoJSONSource).setData({ type: "FeatureCollection", features });
    $("map-title").textContent = t("dash.map.ratings.title");
    $("map-caption").textContent = oneStop(
      t("dash.map.ratings.what", { cat: catLabel(cat), when: whenText(r), min: r.min_ratings, n: fmt.format(placeOf.size) }) +
      (pale.length ? " " + t("dash.map.ratings.coarser", { n: fmt.format(pale.length), count: pale.length, when: scopeText() }) : "") +
      oldNote(r.old),
    );
    const legend = $("map-legend");
    legend.replaceChildren(pct.format(0));
    for (const c of RAMP) legend.append(Object.assign(document.createElement("span"), { className: "sw", style: `background:${c}` }));
    legend.append(pct.format(1));
    if (pale.length) legend.append(Object.assign(document.createElement("span"), { className: "sw", style: `background:${TINT};margin-left:12px` }), t("dash.legend.coarser"));
    drawPlaces();
    drawRatingHours();
  }

  // Share of the chosen impression per local hour, over all places.
  function drawRatingHours() {
    if (!s) return;
    const label = catLabel(cat);
    const all = new Map<number, number>(), hit = new Map<number, number>();
    for (const [h, c, n] of s.perception_by_hour) {
      all.set(h, (all.get(h) ?? 0) + n);
      if (c === cat) hit.set(h, (hit.get(h) ?? 0) + n);
    }
    $("rating-hours-title").textContent = t("dash.ratinghours.title", { cat: label });
    $("rating-hours-caption").textContent = t("dash.ratinghours.caption", { cat: label, min: s.min_ratings }) + oldNote(s.perception_old);
    columns(
      $("rating-hours"),
      Array.from({ length: 24 }, (_, h) => {
        const n = all.get(h) ?? 0, k = hit.get(h) ?? 0;
        return {
          label: `${h}`,
          value: n ? k / n : 0,
          tip: n ? t("dash.share.of", { pct: pct.format(k / n), k: fmt.format(k), n: fmt.format(n) }) : t("dash.ratinghours.few"),
          tipLabel: hourRange(h),
        };
      }),
      { every: 3, fmtValue: (v) => pct.format(v) },
    );
  }

  // Ratings from before persons were counted are in the same sums.
  const oldNote = (until?: string | null) => (until ? " " + t("dash.old.note", { to: dayLabel(until) }) : "");

  // Places where the chosen impression is clearest; click flies there.
  function drawPlaces() {
    const label = catLabel(cat);
    $("places-title").textContent = t("dash.places.title", { cat: label });
    $("places-caption").textContent = t("dash.places.caption", { cat: label, min: MIN_RATINGS_LIST }) + oldNote(s?.perception_old);
    const top = [...placesDay.values()]
      .filter((p) => p.total >= MIN_RATINGS_LIST && (p.by.get(cat) ?? 0) > 0)
      .map((p) => ({ p, share: (p.by.get(cat) ?? 0) / p.total }))
      .sort((a, b) => b.share - a.share || b.p.total - a.p.total)
      .slice(0, 6);
    const host = $("places");
    hbars(
      host,
      top.map(({ p, share }, i) => ({
        label: `${i + 1}. ${p.name}`,
        value: share,
        valueText: `${pct.format(share)} (${fmt.format(p.total)})`,
        tip: t("dash.places.tip", { k: fmt.format(p.by.get(cat) ?? 0), n: fmt.format(p.total) }),
      })),
    );
    host.querySelectorAll<SVGPathElement>("path.bar").forEach((bar, i) => {
      bar.style.cursor = "pointer";
      bar.addEventListener("click", () => {
        if (mode !== "ratings") setMode("ratings");
        const pos = placePos(top[i].p.id);
        if (pos) map.flyTo({ center: pos, zoom: 17.5 });
        document.getElementById("map")?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });
  }

  function drawFlows() {
    if (!s) return;
    const zone = new Map(s.zones.map((z) => [z.id, z]));
    (map.getSource("zones") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: s.zones.map((z) => ({ type: "Feature", properties: { name: z.name }, geometry: { type: "Point", coordinates: [z.lon, z.lat] } })),
    });
    const max = Math.max(1, ...s.flows.map((f) => f[2]));
    const features = s.flows.flatMap(([a, b, n]) => {
      const za = zone.get(a), zb = zone.get(b);
      if (!za || !zb) return [];
      return [{
        type: "Feature" as const,
        properties: { n, w: 2 + 12 * (n / max), from: za.name, to: zb.name },
        geometry: { type: "LineString" as const, coordinates: arc([za.lon, za.lat], [zb.lon, zb.lat]) },
      }];
    });
    (map.getSource("flows") as maplibregl.GeoJSONSource).setData({ type: "FeatureCollection", features });
    const total = s.flows.reduce((a, f) => a + f[2], 0);
    $("map-title").textContent = t("dash.flows.title");
    $("map-caption").textContent = t("dash.flows.caption", { n: fmt.format(total), k: s.k });
    const legend = $("map-legend");
    legend.replaceChildren();
    for (const n of [Math.max(1, Math.round(max / 4)), max]) {
      legend.append(Object.assign(document.createElement("span"), { className: "sw", style: `background:${FLOW_COLOR};height:${2 + 12 * (n / max)}px;border-radius:2px` }), `${t("dash.persons", { n: fmt.format(n), count: n })} `);
    }
    if (!features.length) legend.replaceChildren(t("dash.flows.empty"));
  }

  function drawLive() {
    const zones = s?.zones ?? [];
    const counts = live?.zones ?? {};
    const k = live?.k ?? 10;
    const span = live?.span_s ?? 900;
    // A restart can skip one window: stale only after two are missing.
    const fresh = live?.age_s !== undefined && live.age_s < 3 * span + 120;
    const most = Math.max(k, ...Object.values(counts));
    (map.getSource("live") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: zones.map((z) => {
        const n = counts[z.id];
        return {
          type: "Feature",
          properties: {
            n: n ?? 0,
            known: n !== undefined,
            fresh,
            name: z.name,
            count: n === undefined ? "" : fmt.format(n),
            // "Under k" only where a window was measured.
            note: n !== undefined ? fmt.format(n) : live?.window_start == null ? "" : t("dash.live.below", { k }),
            r: n === undefined ? 3.5 : 11 + 15 * Math.sqrt(n / most),
          },
          geometry: { type: "Point", coordinates: [z.lon, z.lat] },
        };
      }),
    });
    $("map-title").textContent = t("dash.live.title");
    const clock = (u: number) => new Date(u * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
    const start = live?.window_start;
    $("map-caption").textContent = liveDenied
      ? t("dash.live.denied")
      : live?.k === null
        ? t("dash.live.off")
      : start == null
        ? t("dash.live.none")
        : t(fresh ? "dash.live.caption" : "dash.live.stale", { from: clock(start), to: clock(start + span), k });
    const legend = $("map-legend");
    const name = new Map(zones.map((z) => [z.id, z.name]));
    const rows = Object.entries(counts).filter(([id]) => name.has(id)).sort((a, b) => b[1] - a[1]);
    legend.replaceChildren(start == null ? "" : `${rows.length ? rows.map(([id, n]) => `${name.get(id)}: ${fmt.format(n)}`).join(" · ") : t("dash.live.nobody", { k })} (${t("dash.live.dots", { k })})`);
  }

  // The next window is there shortly after one closes (flush every 30 s).
  async function loadLive() {
    clearTimeout(liveTimer);
    if (mode !== "live") return;
    const seq = ++liveSeq;
    const data = $<HTMLSelectElement>("data").value;
    const r = region ? `&region=${encodeURIComponent(region)}` : "";
    const res = await fetch(`/api/ops/live?data=${data === "synthetic" ? "synthetic" : "real"}${r}`, { headers: authHeaders(tokenInput.value.trim()) }).catch(() => null);
    const body: LiveLage | null = res?.ok ? await res.json().catch(() => null) : null;
    if (seq !== liveSeq || mode !== "live") return;
    live = body;
    liveDenied = res?.status === 401;
    drawLive();
    if (document.hidden) return;
    const w = (live?.span_s ?? 900) * 1000;
    liveTimer = setTimeout(() => void loadLive(), w - (Date.now() % w) + 45_000);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void loadLive();
  });

  // Blocks by the side that held them longer; fainter = held for less of the period.
  function drawAreas() {
    const feats = ar.blocks.features;
    const most = Math.max(1, ...feats.map((f) => f.properties.f + f.properties.w));
    (map.getSource("areas") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: feats.map((f) => {
        const { f: fm, w: wm } = f.properties;
        return { ...f, properties: { ...f.properties, c: fm >= wm ? COLORS.fire : COLORS.water, o: 0.2 + 0.65 * Math.sqrt((fm + wm) / most) } };
      }),
    });
    $("map-title").textContent = t("dash.area.map.title");
    $("map-caption").textContent = t("dash.area.map.caption", { n: fmt.format(feats.length) });
    const legend = $("map-legend");
    legend.replaceChildren();
    for (const [c, k] of [[COLORS.fire, "dash.area.fire"], [COLORS.water, "dash.area.water"]] as const)
      legend.append(Object.assign(document.createElement("span"), { className: "sw", style: `background:${c};height:10px` }), `${t(k)} `);
    legend.append(`· ${t("dash.area.legend")}`);
    if (!feats.length) legend.replaceChildren(t("dash.area.none"));
  }

  function setMode(m: Mode) {
    const entering = m === "ratings" && mode !== "ratings";
    mode = m;
    if (entering) fitRated();
    stop();
    for (const b of document.querySelectorAll<HTMLButtonElement>(".tabs button")) {
      b.classList.toggle("on", b.dataset.mode === m);
      b.setAttribute("aria-selected", String(b.dataset.mode === m));
    }
    $("ctl-slice").hidden = !sliced();
    if (m !== "dwell" && by === "quarter") {
      slot = slot < 0 ? -1 : Math.floor(slot / 4);
      by = "hour";
    }
    if (m === "hexes" && by === "hour" && hexRes === DAILY_RES) {
      hexRes = "10";
      for (const o of document.querySelectorAll<HTMLButtonElement>("#ctl-hex button")) o.classList.toggle("on", o.dataset.res === hexRes);
    }
    showBy();
    map.setLayoutProperty("areas", "visibility", m === "areas" ? "visible" : "none");
    showPlaces();
    $("ctl-hex").hidden = m !== "hexes";
    map.setLayoutProperty("hexes", "visibility", m === "hexes" ? "visible" : "none");
    $("ctl-ratings").hidden = m !== "ratings";
    map.setLayoutProperty("ratings", "visibility", m === "ratings" ? "visible" : "none");
    for (const l of ["flows", "flow-arrows", "zones", "zone-labels"]) map.setLayoutProperty(l, "visibility", m === "flows" ? "visible" : "none");
    for (const l of ["live", "live-labels", "live-counts"]) map.setLayoutProperty(l, "visibility", m === "live" ? "visible" : "none");
    void loadLive();
    map.setPaintProperty("edges", "line-opacity", m === "dwell" ? 1 : 0.35);
    if (m !== "dwell") for (const id of shown) map.removeFeatureState({ source: "edges", id });
    redraw();
  }
  const redraw = () =>
    sliced() ? void drawSliced() : mode === "areas" ? drawAreas() : mode === "live" ? drawLive() : drawFlows();

  // Replay: step through the slices; empty ones show an empty map.
  function stop() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    $("play").textContent = "▶";
    $("play").setAttribute("aria-label", t("dash.play"));
  }
  $("play").addEventListener("click", () => {
    if (timer !== undefined) return stop();
    const step = () => {
      slot = (slot + 1) % (Number($<HTMLInputElement>("slot").max) + 1);
      redraw();
    };
    step();
    timer = setInterval(step, 900);
    $("play").textContent = "❚❚";
    $("play").setAttribute("aria-label", t("dash.pause"));
  });
  $("slot").addEventListener("input", () => {
    stop();
    slot = Number($<HTMLInputElement>("slot").value);
    redraw();
  });
  $("scope").addEventListener("change", () => {
    stop();
    scope = $<HTMLSelectElement>("scope").value;
    redraw();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>("#ctl-slice button"))
    b.addEventListener("click", async () => {
      const layer = mode === "hexes" ? hexRes : mode === "dwell" ? "streets" : "ratings";
      const dated = by === "week" || by === "day";
      setBy(b.dataset.by as By, (dated && (await fetchSlices(by, layer, ""))) || undefined);
    });
  for (const b of document.querySelectorAll<HTMLButtonElement>(".tabs button")) b.addEventListener("click", () => setMode(b.dataset.mode as Mode));
  for (const b of document.querySelectorAll<HTMLButtonElement>("#ctl-hex button"))
    b.addEventListener("click", () => {
      hexRes = b.dataset.res!;
      for (const o of document.querySelectorAll<HTMLButtonElement>("#ctl-hex button")) o.classList.toggle("on", o === b);
      showBy();
      redraw();
    });
  for (const b of document.querySelectorAll<HTMLButtonElement>("#ctl-ratings button"))
    b.addEventListener("click", () => {
      cat = b.dataset.cat!;
      for (const o of document.querySelectorAll<HTMLButtonElement>("#ctl-ratings button")) o.classList.toggle("on", o === b);
      redraw();
    });

  // Demo: the synthetic rows of the server's demo day instead of a period.
  const query = () => {
    const data = $<HTMLSelectElement>("data").value;
    const q = data === "demo" ? "day=demo&data=synthetic" : `days=${$<HTMLSelectElement>("days").value}&data=${data}`;
    return region ? `${q}&region=${encodeURIComponent(region)}` : q;
  };

  // Downloads go through fetch so the token stays in a header.
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-export]"))
    b.addEventListener("click", async () => {
      const name = b.dataset.export!;
      const res = await fetch(`/api/export/${name}?${query()}`, {
        headers: authHeaders(tokenInput.value.trim()),
      });
      if (!res.ok) {
        $("notice").textContent = res.status === 401 ? t("dash.export.denied") : t("dash.export.failed");
        $("notice").hidden = false;
        return;
      }
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await res.blob()), download: `elements-${name}` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });

  setupReport(() => tokenInput.value.trim(), () => $<HTMLSelectElement>("data").value);

  // Only the latest request may draw: a slow earlier answer (e.g. the demo day)
  // must not overwrite a later selection.
  let loadSeq = 0;
  /** Data source of the summary on screen. */
  let shownData = "demo";
  async function load() {
    const seq = ++loadSeq;
    const token = tokenInput.value.trim();
    if (token) storeToken(token, remember);
    void loadLayers();
    void loadLive();
    const data = $<HTMLSelectElement>("data").value;
    const notice = $("notice");
    $<HTMLSelectElement>("days").disabled = data === "demo";
    document.body.style.opacity = "0.6";
    slicesOf.clear();
    sliceSeq++;
    const [res, ares, days] = await Promise.all([
      fetch(`/api/analytics?${query()}`, { headers: authHeaders(token) }),
      fetch(`/api/areas?${query()}`, { headers: authHeaders(token) }).catch(() => null),
      fetchSlices("period", "streets", ""),
    ]);
    const body = res.ok ? await res.json() : null;
    const areas: Areas = ares?.ok ? await ares.json().catch(() => NO_AREAS) : NO_AREAS;
    if (seq !== loadSeq) return;
    ar = areas;
    document.body.style.opacity = "";
    if (!res.ok) {
      // Nothing from before stays on screen: it would look like the answer.
      stop();
      s = EMPTY;
      ar = NO_AREAS;
      shownData = data;
      render();
      notice.textContent = res.status === 401 ? t("dash.load.denied") : t("dash.load.failed");
      notice.hidden = false;
      return;
    }
    stop();
    s = body as Summary;
    shownData = data;
    range = days && { from: days.from, to: days.to };
    if (oneDay() && (by === "period" || by === "week")) {
      by = "day";
      onlyDay = true;
    } else if (!oneDay() && onlyDay) {
      by = "period";
      onlyDay = false;
    }
    // Days outside a new period are let go.
    const at = scopeDay();
    if (scope && (oneDay() || !range || at >= range.to || (scope.startsWith("week:") ? addDays(at, 7) : addDays(at, 1)) <= range.from)) scope = "";
    if (by === "week" || by === "day") slot = -1;
    wantWeek = "";
    showBy();
    render();
    // Frame what has data (once per load): rated places in the ratings view, else the segments.
    if (mode === "ratings") fitRated();
    else if (s.dwell_bounds) map.fitBounds(s.dwell_bounds, { padding: 40, maxZoom: 16.5, duration: 0 });
  }

  /** Draws the loaded summary; again after a language switch. */
  function render() {
    if (!s) return;
    const d = s;
    const data = shownData;
    const notice = $("notice");
    placesDay = places(d.perception);
    placeOf = placesDay;
    placesCoarse = new Map();
    notice.hidden = false;
    const released = " " + t("dash.notice.released");
    notice.textContent =
      data === "demo"
        ? t("dash.notice.demo", {
            label: demoName(),
            date: d.day ? new Date(d.day).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "",
            n: fmt.format(d.daily.reduce((a, x) => a + x[1], 0)),
            k: d.k,
          })
        : data === "synthetic"
          ? t("dash.notice.synthetic")
          : data === "real"
            ? t("dash.notice.real") + released
            : t("dash.notice.all") + released;

    // Tiles
    const dwellH = d.dwell.reduce((a, x) => a + x[2], 0) / 3600;
    const hotH = d.dwell.reduce((a, x) => a + (x[3] ?? 0), 0) / 3600;
    const act = d.experiment.find((e) => e.active);
    const ctl = d.experiment.find((e) => !e.active);
    const rate = (e?: { nearby: number; reached_nearby: number }) => (e && e.nearby ? e.reached_nearby / e.nearby : 0);
    $("tiles").replaceChildren(
      tile(t("dash.tile.segments"), fmt.format(d.dwell.length), t("dash.tile.segments.note", { k: d.k })),
      tile(
        t("dash.tile.dwell"),
        t("dash.tile.dwell.value", { h: fmt.format(Math.round(dwellH)) }),
        dwellH > 0 ? t("dash.tile.dwell.hot", { pct: pct.format(hotH / dwellH) }) : t("dash.tile.dwell.sum"),
      ),
      tile(
        t("dash.tile.follow"),
        act ? pct.format(rate(act)) : "–",
        (ctl ? t("dash.tile.follow.ctl", { pct: pct.format(rate(ctl)) }) : "") +
          (act && act.slots < 30 ? ` · ${t("dash.tile.follow.prelim", { n: fmt.format(act.slots) })}` : ""),
      ),
    );

    redraw();
    renderAreas();
    (map.getSource("zone-circles") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: d.zones.map((z) => ({ ...circle([z.lon, z.lat], z.radius_m ?? 400), properties: { name: z.name, focus: !!z.focus } })),
    });
    reportZones(d.zones, document.querySelector(".city")?.textContent ?? "");
    drawReport();

    // Hourly
    const byHour = new Map(d.hourly.map(([h, , sec]) => [h, sec / 3600]));
    columns(
      $("hourly"),
      Array.from({ length: 24 }, (_, h) => ({
        label: `${h}`,
        value: byHour.get(h) ?? 0,
        tip: t("dash.tile.dwell.value", { h: hours1(byHour.get(h) ?? 0) }),
        tipLabel: hourRange(h),
      })),
      { every: 3 },
    );

    // Ratings per place (map mode and the list next to the hourly chart)
    drawPlaces();
    drawRatingHours();
    const ratings = d.perception.reduce((a, x) => a + x[2], 0);

    // Experiment
    const exp = [
      { name: t("dash.exp.with"), e: act },
      { name: t("dash.exp.without"), e: ctl },
    ].filter((x) => x.e);
    hbars(
      $("experiment"),
      exp.map(({ name, e }) => ({
        label: name,
        value: rate(e),
        valueText: pct.format(rate(e)),
        tip: t("dash.exp.tip", { k: fmt.format(e!.reached_nearby), n: fmt.format(e!.nearby), slots: fmt.format(e!.slots) }),
      })),
    );
    // Push half: share who left a crowded zone.
    const crowd = [
      { name: t("dash.exp.with"), c: d.crowd?.find((c) => c.exposed) },
      { name: t("dash.exp.without"), c: d.crowd?.find((c) => !c.exposed) },
    ].filter((x) => x.c);
    const leave = (c?: { inside: number; left: number }) => (c && c.inside ? c.left / c.inside : 0);
    $("crowd-card").hidden = !crowd.length;
    hbars(
      $("crowd"),
      crowd.map(({ name, c }) => ({
        label: name,
        value: leave(c),
        valueText: pct.format(leave(c)),
        tip: t("dash.crowd.tip", { k: fmt.format(c!.left), n: fmt.format(c!.inside), slots: fmt.format(c!.slots) }),
      })),
    );

    // Player mix: shares among those who answered; counts if a group is hidden (below k).
    const mix = (cells: [string, number | null][], label: (k: string) => string, host: string) => {
      const answers = cells.filter(([k]) => k !== "na");
      const hidden = answers.some(([, n]) => n === null);
      const answered = answers.reduce((a, [, n]) => a + (n ?? 0), 0);
      hbars(
        $(host),
        answered
          ? answers.map(([k, n]) => ({
              label: label(k),
              value: hidden ? (n ?? 0) : (n ?? 0) / answered,
              valueText: n === null ? t("dash.mix.below", { k: d.k }) : hidden ? fmt.format(n) : pct.format(n / answered),
              tip: n === null ? t("dash.mix.hidden") : t("dash.mix.pd", { n: fmt.format(n), count: n }),
            }))
          : [],
      );
      const na = cells.find(([k]) => k === "na")?.[1];
      return hidden || na === null || na === undefined ? null : answered / (answered + na);
    };
    const ageRate = mix(d.profiles.age, ageLabel, "mix-age");
    const localRate = mix(d.profiles.local, (k) => (k === "yes" ? t("dash.mix.local.yes") : t("dash.mix.local.no")), "mix-local");
    const rateText = (r: number | null) => (r === null ? "–" : pct.format(r));
    $("mix-caption").textContent =
      t("dash.mix.caption") + " " + t("dash.mix.caption.more", { k: d.k, age: rateText(ageRate), local: rateText(localRate) });

    // Growth
    const gr = d.growth ?? [];
    const last = gr.at(-1);
    const atLeastK = (n: number) => (n >= d.k ? fmt.format(n) : t("dash.gr.below", { k: d.k }));
    const hits = (d.links ?? []).reduce((a, [, n]) => a + n, 0);
    $("growth-tiles").replaceChildren(
      tile(t("dash.gr.total"), last ? atLeastK(last[4]) : "–", t("dash.gr.total.note")),
      tile(t("dash.gr.multi"), last ? atLeastK(last[3]) : "–", t("dash.gr.multi.note")),
      tile(t("dash.gr.new"), gr.length ? atLeastK(gr.reduce((a, x) => a + x[2], 0)) : "–", t("dash.gr.new.note")),
      tile(
        t("dash.gr.peak"),
        d.peak ? fmt.format(d.peak[0]) : "–",
        d.peak
          ? t("dash.gr.peak.note", {
              when: new Date(d.peak[1] * 1000).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }),
            })
          : t("dash.gr.peak.none", { k: d.k }),
      ),
      tile(t("dash.gr.links"), fmt.format(hits), (d.links ?? []).map(([c, n]) => `/${c} ${fmt.format(n)}`).join(" · ") || t("dash.gr.links.note")),
    );
    columns(
      $("growth-chart"),
      gr.map(([day, n, fresh]) => ({
        label: new Date(day).toLocaleDateString(locale(), { day: "numeric", month: "numeric" }),
        value: n,
        tip: t("dash.gr.tip", { n: fmt.format(n), fresh: fmt.format(fresh) }),
        tipLabel: new Date(day).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" }),
      })),
      { every: Math.ceil(gr.length / 10) },
    );

    // Transparency
    const win = d.suppressed.kept + d.suppressed.dropped;
    const avgPlayers = d.daily.length ? d.daily.reduce((a, x) => a + x[1], 0) / d.daily.length : 0;
    $("transparency").replaceChildren(
      tile(
        t("dash.tile.players"),
        fmt.format(Math.round(avgPlayers)),
        d.daily.length === 1 ? t("dash.tile.players.one") : t("dash.tile.players.avg", { n: fmt.format(d.daily.length) }),
      ),
      tile(t("dash.tile.k"), fmt.format(d.k), t("dash.tile.k.note")),
      tile(
        t("dash.tile.withheld"),
        win ? pct.format(d.suppressed.dropped / win) : "–",
        t("dash.tile.withheld.note", { n: fmt.format(d.suppressed.dropped), total: fmt.format(win) }),
      ),
      tile(t("dash.tile.ratings"), fmt.format(ratings), t("dash.tile.ratings.note", { n: fmt.format(placesDay.size) })),
      tile(t("dash.tile.traces"), "0", t("dash.tile.traces.note")),
      tile(
        t("dash.tile.short"),
        fmt.format(Math.round(d.daily.length ? d.daily.reduce((a, x) => a + (x[2] ?? 0), 0) / d.daily.length : 0)),
        t("dash.tile.short.note", { min: fmt.format((d.establish_s ?? 600) / 60) }),
      ),
      tile(
        t("dash.tile.flagged"),
        fmt.format(d.daily.reduce((a, x) => a + (x[3] ?? 0), 0)),
        t("dash.tile.flagged.note"),
      ),
      tile(t("dash.tile.noise"), "± 2", t("dash.tile.noise.note")),
    );
    // The first five minutes: new players who claim within five minutes of joining.
    const joined = d.daily.reduce((a, x) => a + (x[4] ?? 0), 0);
    const quick = d.daily.reduce((a, x) => a + (x[5] ?? 0), 0);
    $("transparency").append(
      tile(t("dash.tile.first"), joined ? pct.format(quick / joined) : "–", t("dash.tile.first.note", { n: fmt.format(quick), total: fmt.format(joined) })),
    );
    columns(
      $("daily"),
      d.daily.map(([day, n]) => ({
        label: new Date(day).toLocaleDateString(locale(), { day: "numeric", month: "numeric" }),
        value: n,
        tip: t("dash.players", { n: fmt.format(n), count: n }),
        tipLabel: new Date(day).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" }),
      })),
      { every: Math.ceil(d.daily.length / 10) },
    );

    // Tables
    $("tables").replaceChildren(
      table(t("dash.t.hourly"), [t("dash.hour"), t("dash.t.hours")], Array.from({ length: 24 }, (_, h) => [hourRange(h), hours1(byHour.get(h) ?? 0)])),
      table(
        t("dash.t.places"),
        [t("dash.t.place"), t("dash.t.ratings"), ...CATS.map(catLabel)],
        [...placesDay.values()]
          .sort((a, b) => b.total - a.total)
          .map((p) => [
            p.name,
            p.total,
            ...CATS.map((c) => pct.format((p.by.get(c) ?? 0) / p.total)),
          ]),
      ),
      table(t("dash.t.exp"), [t("dash.t.group"), t("dash.t.slots"), t("dash.t.nearby"), t("dash.t.reached"), t("dash.t.reached.all")], exp.map(({ name, e }) => [name, e!.slots, e!.nearby, e!.reached_nearby, e!.reached])),
      table(
        t("dash.t.crowd"),
        [t("dash.t.group"), t("dash.t.slots"), t("dash.t.inside"), t("dash.t.left"), t("dash.t.outside"), t("dash.t.entered")],
        crowd.map(({ name, c }) => [name, c!.slots, c!.inside, c!.left, c!.nearby, c!.entered]),
      ),
      table(
        t("dash.t.ratinghours"),
        [t("dash.hour"), t("dash.t.ratings"), ...CATS.map(catLabel)],
        Array.from({ length: 24 }, (_, h) => h).flatMap((h) => {
          const rows = d.perception_by_hour.filter((r) => r[0] === h);
          const n = rows.reduce((a, r) => a + r[2], 0);
          return n ? [[hourRange(h), n, ...CATS.map((c) => pct.format(rows.filter((r) => r[1] === c).reduce((a, r) => a + r[2], 0) / n))]] : [];
        }),
      ),
      table(t("dash.flows.title"), [t("dash.t.from"), t("dash.t.to"), t("dash.t.persons")], d.flows.map(([a, b, n]) => [d.zones.find((z) => z.id === a)?.name ?? a, d.zones.find((z) => z.id === b)?.name ?? b, n])),
      table(t("dash.tile.players"), [t("dash.t.day"), t("dash.t.players")], d.daily.map(([day, n]) => [day, n])),
      table(
        t("dash.area.t"),
        [t("dash.t.day"), t("dash.area.fire"), t("dash.area.water"), t("dash.area.t.fp"), t("dash.area.t.wp")],
        areaDays().map(([day, v]) => [day, ...v.map((x) => hours1(x))]),
      ),
      table(
        t("dash.t.mix"),
        [t("dash.t.answer"), t("dash.t.count")],
        [
          ...d.profiles.age.map(([a, n]): [string, string | number] => [
            t("dash.t.age", { v: AGES.includes(a) ? ageLabel(a) : t("dash.t.none") }),
            n ?? t("dash.mix.below", { k: d.k }),
          ]),
          ...d.profiles.local.map(([l, n]): [string, string | number] => [
            l === "yes" ? t("dash.t.home.yes") : t("dash.t.home", { v: l === "no" ? t("dash.t.home.no") : t("dash.t.none") }),
            n ?? t("dash.mix.below", { k: d.k }),
          ]),
        ],
      ),
    );
  }

  /** Per local day: mean ha (fire, water, fire with players, water with players), weighted by minutes. */
  function areaDays(): [string, number[]][] {
    const by = new Map<string, { n: number; v: number[] }>();
    for (const [h, f, w, fp, wp, , , m] of ar.hours) {
      const day = new Date(h * 1000).toLocaleDateString("sv-SE");
      const e = by.get(day) ?? { n: 0, v: [0, 0, 0, 0] };
      [f, w, fp, wp].forEach((x, i) => (e.v[i] += x * m));
      e.n += m;
      by.set(day, e);
    }
    return [...by].map(([day, e]) => [day, e.v.map((x) => x / Math.max(1, e.n))]);
  }

  function renderAreas() {
    const h = ar.hours;
    const mins = h.reduce((a, r) => a + r[7], 0);
    const mean = (i: number) => (mins ? h.reduce((a, r) => a + r[i] * r[7], 0) / mins : 0);
    const peak = (i: number) => Math.max(0, ...h.map((r) => r[i]));
    const total = ar.total_ha ?? 0;
    const share = (ha: number) => (total ? ` · ${pct.format(ha / total)}` : "");
    $("areas-tiles").replaceChildren(
      tile(t("dash.area.fire"), t("dash.area.ha", { ha: hours1(mean(1)) }), t("dash.area.tile.note", { p: hours1(mean(3)), max: hours1(peak(5)) }) + share(mean(1))),
      tile(t("dash.area.water"), t("dash.area.ha", { ha: hours1(mean(2)) }), t("dash.area.tile.note", { p: hours1(mean(4)), max: hours1(peak(6)) }) + share(mean(2))),
      tile(t("dash.area.hours"), fmt.format(h.length), t("dash.area.hours.note", { total: fmt.format(Math.round(total)) })),
    );
    const legend = $("areas-legend");
    legend.replaceChildren();
    for (const [c, k, thin] of [[COLORS.fire, "dash.area.fire", false], [COLORS.water, "dash.area.water", false], [COLORS.neutral, "dash.area.players", true]] as const)
      legend.append(Object.assign(document.createElement("span"), { className: `ln${thin ? " thin" : ""}`, style: `border-color:${c}` }), `${t(k)} `);
    const xs = h.map((r) => r[0]);
    const long = xs.length > 1 && xs[xs.length - 1] - xs[0] > 2 * 86_400;
    lines(
      $("areas-chart"),
      xs,
      [
        { values: h.map((r) => r[1]), color: COLORS.fire, name: t("dash.area.fire") },
        { values: h.map((r) => r[2]), color: COLORS.water, name: t("dash.area.water") },
        { values: h.map((r) => r[3]), color: COLORS.fire, thin: true, name: `${t("dash.area.fire")} (${t("dash.area.players")})` },
        { values: h.map((r) => r[4]), color: COLORS.water, thin: true, name: `${t("dash.area.water")} (${t("dash.area.players")})` },
      ],
      (v) => `${hours1(v)} ha`,
      (x) => new Date(x * 1000).toLocaleString(locale(), long ? { day: "numeric", month: "short" } : { weekday: "short", hour: "2-digit", minute: "2-digit" }),
    );
    $<HTMLButtonElement>("areas-csv").disabled = !h.length;
  }
  $("areas-csv").addEventListener("click", () => {
    const head = "hour_start_utc,fire_ha,water_ha,fire_player_ha,water_player_ha,fire_max_ha,water_max_ha,minutes";
    const rows = ar.hours.map(([x, ...v]) => [new Date(x * 1000).toISOString(), ...v.map((n) => Math.round(n * 1000) / 1000)].join(","));
    const a = Object.assign(document.createElement("a"), {
      href: URL.createObjectURL(new Blob([[head, ...rows].join("\n") + "\n"], { type: "text/csv" })),
      download: `elements-flaechen-${region || "region"}.csv`,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  rerender = render;
  $("filters").addEventListener("change", load);
  await load();
  setMode("hexes");
}

applyStatic();
langSwitch();
applyLabels();
loadCity(() => {
  // City known, and maybe the region's language instead of German.
  setFormats();
  applyStatic();
  langSwitch();
  applyLabels();
  rerender();
  drawFeedback();
});
// Legal pages keep an explicitly chosen language.
if (langChosen) for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href$=".html"]')) a.href = `${a.getAttribute("href")}?lang=${lang}`;

main().catch((e) => {
  $("notice").textContent = t("dash.error");
  $("notice").hidden = false;
  console.error(e);
});

// The mood map (`/api/mood`): how places felt, from "Wie ist es hier?", per
// named place; only from k different people on. Places with too few count
// together for a hexagon around them, drawn paler and under the places. The legend picks the period
// (last day to everything), at first the shortest that has something. A button
// in the drawer shows the map, a tap on a place says the shares.
// The colours lie under the streets, the signs on top; the legend names them.
// On by itself for new visitors, if there is anything to show.
import * as maplibregl from "maplibre-gl";
import { t, type Key } from "./i18n";
import { $, toast } from "./page";

type Shares = Record<string, number>;
type Mood = { day: string | null; k: number; places: { name: string; area?: boolean; ring: [number, number][]; spans: Record<string, Shares> }[] };
/** Periods in days; 0 = everything so far. */
const SPANS = ["1", "7", "28", "0"] as const;
type Span = (typeof SPANS)[number];

/** Colour and sign per answer; the strongest share colours the cell. */
const LOOK: Record<string, [string, string]> = {
  einladend: ["#69db7c", "✨"],
  ruhig: ["#3bc9db", "🍃"],
  leer: ["#a5d8ff", "🪑"],
  voll: ["#ffa94d", "👥"],
  laut: ["#ff6b6b", "🔊"],
  unangenehm: ["#e64980", "😖"],
  dunkel: ["#7048e8", "🌑"],
  kalt: ["#74c0fc", "❄️"],
  verkehr: ["#fab005", "🚗"],
  schmutzig: ["#868e96", "🗑"],
};

export function setupMood(map: maplibregl.Map, slug: () => string, auto: boolean) {
  const btn = $("nav-mood");
  const key = $("mood-key");
  let on = false;
  let mood: Mood | null = null;
  let span: Span = "1";

  const top = (s: Record<string, number>) => Object.entries(s).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const label = (c: string) => t(`cat.${c}` as Key);

  /** The map's own font has no colour emoji: each sign as an image, from the device's emoji font. */
  function signImage(c: string) {
    const id = `mood-${c}`;
    if (map.hasImage(id) || !LOOK[c]) return;
    const px = 96;
    const cv = document.createElement("canvas");
    cv.width = cv.height = px;
    const g = cv.getContext("2d");
    if (!g) return;
    g.font = `${px * 0.72}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(LOOK[c][1], px / 2, px / 2 + px * 0.04);
    map.addImage(id, g.getImageData(0, 0, px, px), { pixelRatio: 3 });
  }

  const within = (m: Mood, s: Span) => m.places.filter((p) => p.spans[s]);

  function draw(m: Mood) {
    const features: GeoJSON.Feature[] = within(m, span).map((p) => {
      const c = top(p.spans[span]);
      signImage(c);
      return {
        type: "Feature",
        properties: { i: m.places.indexOf(p), area: !!p.area, color: LOOK[c]?.[0] ?? "#adb5bd", sign: LOOK[c] ? `mood-${c}` : "" },
        geometry: { type: "Polygon", coordinates: [p.ring] },
      };
    });
    const data: GeoJSON.FeatureCollection = { type: "FeatureCollection", features };
    const src = map.getSource("mood") as maplibregl.GeoJSONSource | undefined;
    if (src) return src.setData(data);
    map.addSource("mood", { type: "geojson", data });
    // Under everything of the game: who holds what stays readable.
    const under = map.getLayer("overview") ? "overview" : undefined;
    map.addLayer({ id: "mood", type: "fill", source: "mood", paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "area"], 0.12, 0.35] } }, under);
    map.addLayer({ id: "mood-line", type: "line", source: "mood", paint: { "line-color": ["get", "color"], "line-width": 1.5 } }, under);
    map.addLayer({
      id: "mood-sign",
      type: "symbol",
      source: "mood",
      layout: { "icon-image": ["get", "sign"], "icon-allow-overlap": true },
    });
    map.on("click", "mood", (e) => {
      // The place before the area around it.
      const f = e.features?.find((f) => !f.properties.area) ?? e.features?.[0];
      const place = mood?.places[f?.properties.i as number];
      const shares = place?.spans[span];
      if (!shares) return;
      const name = place.area ? t("mood.around", { name: place.name }) : place.name;
      const text = Object.entries(shares)
        .sort((a, b) => b[1] - a[1])
        .map(([c, p]) => `${LOOK[c]?.[1] ?? ""} ${label(c)} ${p} %`.trim())
        .join(" · ");
      toast(`${name}: ${text}`, 4000);
    });
  }

  /** The signs on the map in words, the most frequent first (ties as in LOOK), under the periods. */
  function legend(m: Mood) {
    const n = new Map<string, number>();
    for (const p of within(m, span)) {
      const c = top(p.spans[span]);
      if (LOOK[c]) n.set(c, (n.get(c) ?? 0) + 1);
    }
    const rank = Object.keys(LOOK);
    const day = new Date(`${m.day}T12:00:00Z`).toLocaleDateString(document.documentElement.lang || undefined, { weekday: "long", day: "numeric", month: "long" });
    $("mood-key-day").textContent = span === "1" ? t("mood.day", { day }) : t("mood.title");
    $("mood-key-spans").replaceChildren(
      ...SPANS.map((s) => {
        const b = document.createElement("button");
        b.textContent = t(`mood.span.${s}`);
        b.disabled = !within(m, s).length;
        b.setAttribute("aria-pressed", String(s === span));
        b.onclick = () => {
          span = s;
          draw(m);
          legend(m);
          $("mood-key-spans").querySelector<HTMLElement>("[aria-pressed=true]")?.focus();
        };
        return b;
      }),
    );
    $("mood-key-list").replaceChildren(
      ...[...n].sort((a, b) => b[1] - a[1] || rank.indexOf(a[0]) - rank.indexOf(b[0])).map(([c]) => {
        const li = document.createElement("li");
        li.style.setProperty("--c", LOOK[c][0]);
        li.textContent = `${LOOK[c][1]} ${label(c)}`;
        return li;
      }),
    );
  }
  $("mood-key-close").onclick = () => (key.hidden = true);

  function show(visible: boolean) {
    key.hidden = !visible;
    for (const id of ["mood", "mood-line", "mood-sign"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    }
    btn.classList.toggle("on", visible);
    btn.setAttribute("aria-pressed", String(visible));
  }

  /** `quiet`: nobody asked for it, so no word if there is nothing to show. */
  async function toggle(quiet: boolean) {
    on = !on;
    if (!on) return show(false);
    try {
      // `?mooddemo` (pitch): the region's simulated demo day instead of real players.
      const demo = new URLSearchParams(location.search).has("mooddemo") ? "&demo=1" : "";
      mood = await fetch(`/api/mood?region=${encodeURIComponent(slug())}${demo}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
    } catch {
      mood = null;
    }
    if (!on) return;
    const m = mood;
    const first = m && SPANS.find((s) => within(m, s).length);
    if (!m || !first) {
      on = false;
      show(false);
      if (quiet) return;
      return toast(t("mood.none", { k: m?.k ?? 3 }), 5000);
    }
    span = first;
    draw(m);
    legend(m);
    // Asked for: before a running challenge; by itself: after it.
    key.classList.toggle("auto", quiet);
    show(true);
  }
  btn.onclick = () => void toggle(false);
  if (auto) void toggle(true);
}

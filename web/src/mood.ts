// The mood map (`/api/mood`): how places felt, from "Wie ist es hier?", per
// H3 cell for one past day; only cells where at least k different people
// answered. A button in the drawer shows it, a tap on a cell says the shares.
// The colours lie under the streets, the signs on top; a legend names them.
// On by itself for new visitors, if there is anything to show.
import * as maplibregl from "maplibre-gl";
import { cellToBoundary } from "h3-js";
import { t, type Key } from "./i18n";
import { $, toast } from "./page";

type Mood = { day: string | null; k: number; cells: [string, Record<string, number>][] };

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

  function draw(m: Mood) {
    const features: GeoJSON.Feature[] = m.cells.map(([h3, shares]) => {
      const c = top(shares);
      signImage(c);
      return {
        type: "Feature",
        properties: { h3, color: LOOK[c]?.[0] ?? "#adb5bd", sign: LOOK[c] ? `mood-${c}` : "" },
        geometry: { type: "Polygon", coordinates: [cellToBoundary(h3, true)] },
      };
    });
    const data: GeoJSON.FeatureCollection = { type: "FeatureCollection", features };
    const src = map.getSource("mood") as maplibregl.GeoJSONSource | undefined;
    if (src) return src.setData(data);
    map.addSource("mood", { type: "geojson", data });
    // Under everything of the game: who holds what stays readable.
    const under = map.getLayer("overview") ? "overview" : undefined;
    map.addLayer({ id: "mood", type: "fill", source: "mood", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.35 } }, under);
    map.addLayer({ id: "mood-line", type: "line", source: "mood", paint: { "line-color": ["get", "color"], "line-width": 1.5 } }, under);
    map.addLayer({
      id: "mood-sign",
      type: "symbol",
      source: "mood",
      layout: { "icon-image": ["get", "sign"], "icon-allow-overlap": true },
    });
    map.on("click", "mood", (e) => {
      const h3 = e.features?.[0]?.properties?.h3 as string | undefined;
      const shares = mood?.cells.find((c) => c[0] === h3)?.[1];
      if (!shares) return;
      const text = Object.entries(shares)
        .sort((a, b) => b[1] - a[1])
        .map(([c, p]) => `${LOOK[c]?.[1] ?? ""} ${label(c)} ${p} %`.trim())
        .join(" · ");
      toast(text, 4000);
    });
  }

  /** The signs on the map in words, the most frequent first (ties as in LOOK), under the day. */
  function legend(m: Mood, day: string) {
    const n = new Map<string, number>();
    for (const [, shares] of m.cells) {
      const c = top(shares);
      if (LOOK[c]) n.set(c, (n.get(c) ?? 0) + 1);
    }
    const rank = Object.keys(LOOK);
    $("mood-key-day").textContent = t("mood.day", { day });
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
    if (!mood?.day || !mood.cells.length) {
      on = false;
      show(false);
      if (quiet) return;
      return toast(t("mood.none", { k: mood?.k ?? 5 }), 5000);
    }
    draw(mood);
    const day = new Date(`${mood.day}T12:00:00Z`).toLocaleDateString(document.documentElement.lang || undefined, { weekday: "long", day: "numeric", month: "long" });
    legend(mood, day);
    // Asked for: before a running challenge; by itself: after it.
    key.classList.toggle("auto", quiet);
    show(true);
  }
  btn.onclick = () => void toggle(false);
  if (auto) void toggle(true);
}

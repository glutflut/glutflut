// Campaign chapter (server: campaign.rs): a bar under the header while a
// chapter runs (race between the sides) or is coming up, a card when a side
// wins. Chapter names are kept per device for badge labels. A "hold" chapter
// rings its junctions on the map from the week before until it ends.
import * as maplibregl from "maplibre-gl";
import { lang, t, type Key } from "./i18n";
import type { ChapterMsg, NetworkMsg } from "./net";
import { layoutTop } from "./top";
import { $ } from "./page";
import type { Media } from "./media";
import { withRegion } from "./region";
import { calendarUrl, dateOf } from "./remind";
import { KEYS, load, loadJson, save, saveJson } from "./store";
import { fillEnding, markStorySeen, pickLang, showStory, storySeen } from "./story";


/** To the nearest minute: the relative seconds arrive a little late, and 17:59:58 must not read "17:59". */
const minute = (ms: number) => Math.round(ms / 60_000) * 60_000;

type Names = Record<string, Record<string, { title: string; text: string }>>;

function stored(): Names {
  return loadJson<Names>(KEYS.chapters) ?? {};
}

const WEATHER_ICON: Record<string, string> = {
  rain: "☔", frost: "❄", hot: "☀", cold: "🌡", warm: "🌡", sunny: "☀", grey: "🌫", mild: "⛅",
};

/** Title and text: a weather day's from the locales, a campaign's from the server. */
export function chapterName(m: ChapterMsg | NetworkMsg): { title: string; text: string } {
  const w = m.kind?.startsWith("weather:") ? m.kind.slice(8) : null;
  if (w) return { title: `${WEATHER_ICON[w] ?? ""} ${t(`wx.${w}.title` as Key)}`.trim(), text: t((w === "grey" && m.goal === "claims" ? "wx.grey.claims" : `wx.${w}.text`) as Key) };
  return m.names[lang] ?? m.names.de ?? m.names.en ?? Object.values(m.names)[0] ?? { title: m.key, text: "" };
}

/** Titles for the badges (`chapterTitle`). */
export function keepNames(m: ChapterMsg | NetworkMsg) {
  saveJson(KEYS.chapters, { ...stored(), [m.key]: m.names });
}

/** The first chapter of a campaign starts the levels again: say so wherever the chapter is announced. */
const hint = (m: ChapterMsg) => (m.resets ? t("campaign.reset") : "");

/** Title of chapter `key` in the current language (known on this device). */
export function chapterTitle(key: string): string {
  const n = stored()[key];
  return (n?.[lang] ?? n?.de ?? n?.en ?? (n ? Object.values(n)[0] : undefined))?.title ?? key;
}

/** A chapter's story parts in the app's language (or the city's). */
type StoryParts = { intro?: string; fire?: string; water?: string; tie?: string };
function storyOf(story: Record<string, StoryParts> | undefined): StoryParts {
  return pickLang(story, lang) ?? {};
}

/** A browser new to the game: endings of chapters it never saw are not told. */
let fresh = false;
export function freshPlayer() {
  fresh = true;
}
export const isFresh = () => fresh;

/** The intro once when the chapter runs; the ending for the outcome once it is over. */
/** Why a weather day asks more of one side (server: weather.rs `targets`): its
 *  last weeks; a small gap may be the weather alone (at most 15 %). */
function whyGoals(m: { kind?: string | null; target: number; target_water: number }): string {
  const [f, w] = [m.target, m.target_water];
  if (!m.kind || f === w) return "";
  if (Math.min(f, w) >= 0.8 * Math.max(f, w)) return t("campaign.why.near");
  return t(f > w ? "campaign.why.fire" : "campaign.why.water");
}

type Counts = { fire: number; water: number; target: number };
export function tell(key: string, title: string, story: Record<string, StoryParts> | undefined, phase: "intro" | "end", winner: string | null | undefined, extra = "", n?: Counts) {
  const s = storyOf(story);
  let text = phase === "intro" ? s.intro : winner === "fire" ? s.fire : winner === "water" ? s.water : s.tie;
  if (text && n && phase === "end") text = fillEnding(text, n);
  if (text && extra) text += `\n\n${extra}`;
  const mark = `${phase}:${key}`;
  if (!text || storySeen(mark)) return;
  markStorySeen(mark);
  // New here: the chronicle has it, the card would be backstory without context.
  if (phase === "end" && fresh) return;
  const kicker = phase === "intro" ? t("chapter.intro") : winner ? t(`campaign.won.${winner}` as Key) : t("chapter.end");
  showStory({
    cls: phase === "end" && winner ? winner : "badge",
    kicker,
    title,
    text,
    media: ["challenge", key],
    ...(phase === "end" ? { url: withRegion("/chronik.html"), urlLabel: t("chapter.chronicle") } : {}),
  });
}

/** A finished chapter of the chronicle (`/api/chronicle`). */
type Chron = { key: string; names: ChapterMsg["names"]; story?: Record<string, StoryParts>; ends: number; state: string; winner: string | null; fire: number; water: number; target: number };

export function duration(s: number): string {
  const m = Math.round(s / 60);
  if (m < 60) return t("time.min", { m });
  const h = Math.floor(m / 60);
  return h < 48 ? t("time.hmin", { h, m: m % 60 }) : t("time.days", { d: Math.round(h / 24) });
}

export function setupCampaign(
  map: maplibregl.Map,
  notice: (cls: string, kicker: string, name: string, line: string, media?: [Media["kind"], string]) => void,
) {
  let last: ChapterMsg | null = null;
  let at = 0;
  let announced = "";
  // The hold chapter's rings, for chapter `ringsOf`.
  let rings: maplibregl.Marker[] = [];
  let ringsOf = "";
  function ring(m: ChapterMsg | null) {
    const key = m?.at?.length ? m.key : "";
    if (key === ringsOf) return;
    for (const r of rings) r.remove();
    ringsOf = key;
    // The pulse on an inner element: the marker's own transform places it.
    rings = (key && m?.at ? m.at : []).map((ll) => {
      const el = document.createElement("div");
      el.className = "hold-mark";
      el.append(Object.assign(document.createElement("div"), { className: "hold-ring" }));
      return new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(map);
    });
  }

  function render() {
    const bar = $("chapter");
    const hide = () => {
      bar.hidden = true;
      layoutTop();
    };
    if (!last) return hide();
    const m = last;
    const gone = (Date.now() - at) / 1000;
    const startsIn = m.starts_in - gone, endsIn = m.ends_in - gone;
    const name = chapterName(m);
    // Coming up: only in the last week before; over: hidden.
    const shown = endsIn > 0 && startsIn <= 7 * 86400;
    ring(shown ? m : null);
    if (!shown) return hide();
    bar.hidden = false;
    bar.classList.toggle("folded", !open(m.key));
    // The chronicle: campaign chapters only (weather days are not in it).
    const chron = $("chapter-chron") as HTMLAnchorElement;
    chron.hidden = !!m.kind;
    chron.href = withRegion("/chronik.html");
    const cal = $("chapter-cal") as HTMLAnchorElement;
    const s = Date.now() / 1000;
    cal.hidden = !!m.kind || !dateOf({ starts: s + startsIn, ends: s + endsIn });
    if (!cal.hidden) cal.href = calendarUrl(m.key);
    layoutTop();
    $("chapter-title").textContent = name?.title ?? m.key;
    if (startsIn > 0) {
      bar.classList.add("soon");
      const when = new Date(minute(Date.now() + startsIn * 1000)).toLocaleString(lang, { weekday: "short", hour: "2-digit", minute: "2-digit" });
      $("chapter-time").textContent = t("campaign.starts", { when });
      $("chapter-goal").textContent = [name?.text, hint(m)].filter(Boolean).join(" ");
      return;
    }
    bar.classList.remove("soon");
    $("chapter-time").textContent = m.winner ? t(`campaign.won.${m.winner}` as Key) : t("campaign.ends", { time: duration(endsIn) });
    const goal = t(`campaign.goal.${m.goal}` as Key);
    const end = new Date(minute(Date.now() + endsIn * 1000)).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
    const race =
      m.goal === "hold"
        ? t("campaign.hold", { n: m.target, time: end })
        : m.target === m.target_water
        ? t("campaign.goal", { target: m.target.toLocaleString(lang), goal })
        : t("campaign.goal.sides", { fire: m.target.toLocaleString(lang), water: m.target_water.toLocaleString(lang), goal });
    $("chapter-goal").textContent = [whyGoals(m) ? `${race}. ${whyGoals(m)}` : race, hint(m)].filter(Boolean).join(" ");
    const fill = (id: string, v: number, target: number) => (($(id) as HTMLElement).style.width = `${Math.min(100, (100 * v) / target)}%`);
    fill("chapter-fire", m.fire, m.target);
    fill("chapter-water", m.water, m.target_water);
    $("chapter-fire-n").textContent = m.fire.toLocaleString(lang);
    $("chapter-water-n").textContent = m.water.toLocaleString(lang);
  }

  // One line unless opened by hand (until the next chapter).
  const open = (key: string) => load(KEYS.chapterOpen) === key;
  const fold = (key: string | null) => {
    save(KEYS.chapterOpen, key ? null : (last?.key ?? null));
    render();
  };
  $("chapter-fold").onclick = (e) => {
    e.stopPropagation();
    if (last) fold(last.key);
  };
  $("chapter").onclick = () => {
    if (!last) return;
    // Folded: a tap unfolds it; unfolded: the chapter's text as a card.
    if ($("chapter").classList.contains("folded")) return fold(null);
    const name = chapterName(last);
    // Read now: one line again.
    fold(last.key);
    notice("badge", t(last.kind ? "campaign.weather" : "campaign.chapter"), name.title, [name.text, whyGoals(last), hint(last)].filter(Boolean).join(" "), last.kind ? undefined : ["challenge", last.key]);
  };
  // The link in the bar: not a tap on the bar.
  for (const id of ["chapter-chron", "chapter-cal"]) $(id).onclick = (e) => e.stopPropagation();
  for (const a of document.querySelectorAll<HTMLAnchorElement>(".foot-chron")) a.href = withRegion("/chronik.html");
  $("chapter").onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") $("chapter").click();
  };
  setInterval(render, 30_000);

  return {
    onChapter(m: ChapterMsg) {
      if (!m.kind) keepNames(m);
      const before = last?.key === m.key ? last.winner : undefined;
      last = m;
      at = Date.now();
      render();
      // A side reached the target: once per chapter and device session.
      if (m.winner && !before && announced !== m.key && m.starts_in <= 0 && !(fresh && m.ends_in <= 0)) {
        announced = m.key;
        notice(m.winner, t(m.kind ? "campaign.weather" : "campaign.chapter"), t(`campaign.won.${m.winner}` as Key), chapterName(m).title);
      }
      // The story: its intro while it runs, its ending once it is over.
      if (!m.kind && m.story) {
        if (m.starts_in <= 0 && m.ends_in > 0) tell(m.key, chapterName(m).title, m.story, "intro", null, hint(m));
        if (m.ends_in <= 0) tell(m.key, chapterName(m).title, m.story, "end", m.winner ?? null, "", { fire: m.fire, water: m.water, target: m.target });
      }
    },
    /** Who wasn't there at the end: the newest ending of the last two weeks, once. */
    async catchUp() {
      try {
        const res = await fetch(withRegion("/api/chronicle"));
        if (!res.ok) return;
        const data = (await res.json()) as { campaigns: { network?: boolean; chapters: Chron[] }[] };
        const now = Date.now() / 1000;
        // The city's own first, then the campaign of many regions.
        for (const many of [false, true]) {
          const over = data.campaigns
            .filter((c) => !!c.network === many)
            .flatMap((c) => c.chapters)
            .filter((c) => c.state === "over" && c.story && now - c.ends < 14 * 86400)
            .sort((a, b) => b.ends - a.ends)[0];
          if (!over) continue;
          const name = pickLang(over.names, lang)?.title ?? over.key;
          tell(over.key, name, over.story, "end", over.winner, "", over);
        }
      } catch {
        // offline: next time
      }
    },
  };
}

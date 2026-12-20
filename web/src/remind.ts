// The next date for the player's calendar: after the third claim, once per
// chapter, a small card offers it as a calendar file (server: calendar.rs).
// Nothing is stored about who took it.
import { cardOpen } from "./cards";
import { lang, t } from "./i18n";
import { $ } from "./page";
import { withRegion } from "./region";
import { KEYS, loadJson, saveJson } from "./store";
import { pickLang } from "./story";

type Chapter = { key: string; names: Record<string, { title: string }>; starts: number; ends: number; state: string };
type Seen = { n: number; keys: string[] };

/** Claims before the card comes. */
const AFTER = 3;
/** Nobody needs a reminder for something this close (s). */
const SOON_S = 3 * 3600;

export const calendarUrl = (key: string) => withRegion(`/api/calendar.ics?key=${encodeURIComponent(key)}&lang=${lang}`);

/** Date worth a reminder: a chapter's start, while it runs its end. */
export function dateOf(c: { starts: number; ends: number }, now = Date.now() / 1000): { at: number; kind: "starts" | "ends" } | null {
  if (c.starts - now > SOON_S) return { at: c.starts, kind: "starts" };
  if (c.starts <= now && c.ends - now > SOON_S) return { at: c.ends, kind: "ends" };
  return null;
}

let asked = false;
export async function remindClaimed() {
  const seen = loadJson<Seen>(KEYS.remind) ?? { n: 0, keys: [] };
  if (seen.n < AFTER) saveJson(KEYS.remind, { ...seen, n: ++seen.n });
  if (seen.n < AFTER || asked) return;
  asked = true;
  try {
    const res = await fetch(withRegion("/api/chronicle"));
    if (!res.ok) return;
    const data = (await res.json()) as { campaigns: { chapters: Chapter[] }[] };
    const next = data.campaigns
      .flatMap((c) => c.chapters)
      .filter((c) => c.state !== "over" && dateOf(c))
      .sort((a, b) => a.starts - b.starts)[0];
    if (next && !seen.keys.includes(next.key)) wait(next, seen);
  } catch {
    // offline: next visit
  }
}

/** Once no other card is open. */
function wait(c: Chapter, seen: Seen) {
  if (cardOpen() || !$("install").hidden) return void setTimeout(() => wait(c, seen), 2000);
  setTimeout(() => (cardOpen() || !$("install").hidden ? wait(c, seen) : show(c, seen)), 4000);
}

function show(c: Chapter, seen: Seen) {
  const d = dateOf(c);
  if (!d) return;
  saveJson(KEYS.remind, { n: AFTER, keys: [...seen.keys, c.key].slice(-20) });
  const when = new Date(d.at * 1000).toLocaleString(lang, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  $("remind-text").textContent = t(d.kind === "starts" ? "remind.starts" : "remind.ends", { title: pickLang(c.names, lang)?.title ?? "Glut & Flut", when });
  const go = $("remind-go") as HTMLAnchorElement;
  go.href = calendarUrl(c.key);
  const close = () => ($("remind").hidden = true);
  go.onclick = () => void setTimeout(close, 300);
  $("remind-later").onclick = close;
  $("remind").hidden = false;
}

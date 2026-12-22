// Watching before playing: a first visit sees the live game, but is no player
// until it taps "Mitspielen" (no token, no row on the server, nothing counted;
// the server passes on only view, overview and node info). Players with a
// token play at once; test servers (`?sim`) and `?play` too.
import { t } from "./i18n";
import { offerBrowser } from "./inapp";
import { $ } from "./page";
import { locateWhy, regionAt, type NoPos, type RegionInfo } from "./region";
import { KEYS, load, save } from "./store";

const params = new URLSearchParams(location.search);

/** A screen (`?kiosk`): always only watching, no buttons, a camera tour (live.ts). */
export const kiosk = params.has("kiosk");

/** Players who picked another city (city list, globe) watch there: `?watch`. */
export const watching = (): boolean =>
  kiosk ||
  params.has("watch") ||
  (!load(KEYS.token) && load(KEYS.joined) !== "1" && !params.has("sim") && !params.has("play"));

/** Where people stop on the way to playing: only a number per day (opens.rs). */
const sent = new Set<string>();
/** Came through an ad link (`/a/<city>/<ad>`): its mark, kept in the address. */
const ad = params.get("c");
export function step(name: "ask" | "nopos" | NoPos | "away" | "ready" | "join" | "leave" | "stay") {
  if (kiosk || sent.has(name)) return;
  sent.add(name);
  void fetch("/api/step", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: name, ...(ad ? { ad } : {}) }), keepalive: true }).catch(() => {});
}

let gate: { slug: string; regions: () => RegionInfo[] } | null = null;
let pending = false;
/** Indoors: no position to check (a scanned code places the player). */
let free = false;

type JoinKey = "watch.join" | "watch.locate" | "watch.locating" | "watch.asking" | "watch.away" | "watch.nopos" | "watch.denied" | "watch.unavail";
function show(key: JoinKey, on: boolean) {
  const btn = $("join") as HTMLButtonElement;
  btn.textContent = t(key);
  btn.disabled = !on;
}

let locating = false;
/** How to allow the location (gpshelp.ts). */
const help = () => ($("gps-help").hidden = false);
/** The tap on the button that starts it all. */
const ask = () => {
  step("ask");
  wantJoin();
};
/** `fn` once the location gets allowed in the settings, without a reload. */
function onAllowed(fn: () => void) {
  void navigator.permissions
    ?.query({ name: "geolocation" })
    .then((p) => p.addEventListener("change", () => p.state === "granted" && (($("gps-help").hidden = true), fn()), { once: true }))
    .catch(() => {});
}

/** Ask for the position; "Mitspielen" only with one in this city. */
export async function tryJoin() {
  if (free) return join();
  if (!gate) return void (pending = true);
  const { slug, regions } = gate;
  if (locating) return;
  locating = true;
  const btn = $("join") as HTMLButtonElement;
  show("watch.locating", false);
  // The browser's question is open; a tap here explains it.
  let pos = await locateWhy(10_000, () => {
    show("watch.asking", true);
    btn.onclick = help;
  });
  // The rough position failed: once more by GPS.
  if (pos === "timeout" || pos === "unavail") {
    show("watch.locating", false);
    pos = await locateWhy(15_000, undefined, true);
  }
  locating = false;
  if (typeof pos === "string") {
    step("nopos");
    step(pos);
    const no = pos === "denied" || pos === "mute";
    btn.onclick = no ? help : ask;
    if (no) onAllowed(() => void tryJoin());
    return show(no ? "watch.denied" : pos === "unavail" ? "watch.unavail" : "watch.nopos", true);
  }
  if (regionAt(regions(), pos)?.slug !== slug) {
    step("away");
    return show("watch.away", false);
  }
  step("ready");
  show("watch.join", true);
  btn.onclick = () => offerBrowser(join, step);
}

/** A tap on the way to playing: out of an in-app browser first (inapp.ts). */
export const wantJoin = () => offerBrowser(() => void tryJoin(), step);

/** "Mitspielen" needs a position in this city: playing means being there.
 *  Checks at once if the browser already allows the position, else on a tap. */
export async function joinGate(slug: string, regions: () => RegionInfo[]) {
  gate = { slug, regions };
  ($("join") as HTMLButtonElement).onclick = ask;
  const perm = await navigator.permissions?.query({ name: "geolocation" }).catch(() => null);
  if (pending || perm?.state === "granted") void tryJoin();
  else show("watch.locate", true);
}

/** Join: from now on this browser plays (a new socket says hello as a player). */
export function join() {
  step("join");
  save(KEYS.joined, "1");
  const u = new URL(location.href);
  u.searchParams.delete("watch");
  location.href = u.toString();
}

/** Indoors: "Mitspielen" without a position check. */
export function joinFree() {
  free = true;
  show("watch.join", true);
  ($("join") as HTMLButtonElement).onclick = join;
  if (pending) join();
}

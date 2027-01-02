// Everything the app keeps in this browser (localStorage), in one place; the
// privacy page (datenschutz.html) describes it. Reads and writes never throw:
// with storage blocked or full, values live in memory for this visit.

export const KEYS = {
  /** Player token from `welcome` (net.ts), mirrored to the cookie. */
  token: "elements.token",
  /** First claim on this device got the big burst (burst.ts). */
  firstBurst: "elements.burst.first",
  lang: "elements.lang",
  region: "elements.region",
  /** The hall last opened (hall.ts): offered from the city around it. */
  hall: "elements.hall",
  intro: "elements.intro",
  /** Tapped "Mitspielen" (watch.ts); before that a first visit only watches. */
  joined: "elements.joined",
  /** Last "what's new" entry shown (news.ts). */
  newsSeen: "elements.news.seen",
  /** Age band and "local" answers, only from 16 (profile.ts). */
  profile: "elements.profile",
  adult: "elements.adult",
  /** Objection to the city statistics (consent.ts). */
  stats: "elements.stats",
  findsAsked: "elements.finds.asked",
  /** Pending presence code (presence.ts), at most 10 minutes. */
  presence: "elements.presence",
  /** Chapter titles from the server, by key. */
  chapters: "elements.chapters",
  /** Story cards shown on this device (chapter intros and endings, story.ts). */
  storySeen: "elements.story.seen",
  /** News flashes shown on this device (notices.ts). */
  noticesSeen: "elements.notices.seen",
  /** The fog hint was shown once (fog.ts). */
  fogSeen: "elements.fog.seen",
  /** The local date of a fool's day the server announced (fool.ts). */
  fool: "elements.fool",
  /** The will-o'-the-wisp was introduced once (wisp.ts). */
  wispSeen: "elements.wisp.seen",
  /** Carrying was introduced once (carry.ts). */
  carrySeen: "elements.carry.seen",
  /** The dream hint was shown on this date; the dawn summary for this dawn (dream.ts). */
  dreamSeen: "elements.dream.seen",
  dawnSeen: "elements.dawn.seen",
  /** The fool's day hint was shown on this date. */
  foolSeen: "elements.fool.seen",
  /** Maintenance window whose bar was closed / whose 10-minute toast came (maintenance.ts). */
  maintDismissed: "elements.maint.dismissed",
  maintWarned: "elements.maint.warned",
  /** Chapter bar opened by hand (its key); otherwise one line. */
  chapterOpen: "elements.chapter.open",
  challengeFolded: "elements.challenge.folded",
  topFolded: "elements.top.folded",
  /** Day of the last plain claim line (claim.ts): once a day, then the rising points. */
  claimToastDay: "elements.claim.toast.day",
  gfx: "elements.gfx",
  gfxAuto: "elements.gfx.auto",
  /** Earlier switches, read once for `gfx`. */
  oldView: "elements.view",
  oldAnim: "elements.anim",
  sound: "elements.sound",
  soundAmbient: "elements.sound.ambient",
  soundNotes: "elements.sound.notes",
  ar: "elements.ar",
  dashboardData: "elements.dashboard.data",
  /** Install hint (install.ts): first day seen, hidden until. */
  install: "elements.install",
  /** The way out of an in-app browser was offered (inapp.ts). */
  inapp: "elements.inapp",
  /** Calendar card (remind.ts): claims so far, chapters offered. */
  remind: "elements.remind",
  /** Rain radar layer on (radar.ts). */
  radar: "elements.radar",
  /** Cloud cover layer on (radar.ts). */
  clouds: "elements.clouds",
  /** Day of the last invite nudge (invite.ts). */
  inviteNudge: "elements.invite.nudge",
  /** Claims since then (invite.ts). */
  inviteClaims: "elements.invite.claims",
  /** The mini-game's trial is on (channel.ts). */
  mini: "elements.mini",
  /** Keys to others' permanent sources (gift.ts). */
  gifts: "elements.gifts",
} as const;

/** A fixed key, or one per region (permanent source tickets; fallen ones not yet read) or per place (wish sent). */
export type StoreKey = (typeof KEYS)[keyof typeof KEYS] | `elements.perm.${string}` | `elements.keepgone.${string}` | `elements.wish.${string}`;

const mem = new Map<string, string>();

/** Storage can't be used at all (blocked): values last this visit only. */
export const blocked = (() => {
  try {
    localStorage.getItem(KEYS.token);
    return false;
  } catch {
    return true;
  }
})();

export function load(key: StoreKey): string | null {
  try {
    return mem.get(key) ?? localStorage.getItem(key);
  } catch {
    return mem.get(key) ?? null;
  }
}

/** `null` removes the key. */
export function save(key: StoreKey, value: string | null) {
  mem.delete(key);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    if (value !== null) mem.set(key, value);
  }
}

/** The per-region keys in use that start with `prefix`. */
export function keysOf(prefix: "elements.perm."): `elements.perm.${string}`[] {
  const all = [...mem.keys()];
  try {
    for (let i = 0; i < localStorage.length; i++) all.push(localStorage.key(i) ?? "");
  } catch {
    // blocked: only this visit's
  }
  return [...new Set(all)].filter((k): k is `elements.perm.${string}` => k.startsWith(prefix));
}

/** Parsed JSON, or `null` if missing or broken. */
export function loadJson<T>(key: StoreKey): T | null {
  try {
    return JSON.parse(load(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}

export function saveJson(key: StoreKey, value: unknown) {
  save(key, value === null ? null : JSON.stringify(value));
}

// How an own permanent source looks in the player sheet (perm.ts): its
// strength between two answers of the server, and the pictures: ice that
// melts, embers that burn down.
import type { Faction } from "./net";
import type { KeepLook } from "./protocol";
import { emblem } from "./looks";

/** The server's last word on a source, and when it came (ms). */
export type Seen = KeepLook & { at: number };

const since = (l: Seen) => Math.max(0, (Date.now() - l.at) / 1000);

/** Strength now (0..1): fades evenly from `now` to `low`. */
export function strengthOf(l: Seen): number {
  const f = l.low_in > 0 ? Math.min(1, since(l) / l.low_in) : 1;
  return l.now + (l.low - l.now) * f;
}

/** Seconds until the other side can take it (0: now; `null`: never). */
export const safeFor = (l: Seen): number | null => (l.safe === undefined ? null : Math.max(0, l.safe - since(l)));

/** Just topped up: full again and fading over `fade` s, until the server answers. */
export function toppedUp(l: Seen, fade: number): Seen {
  const share = l.low < 1 ? Math.max(0, Math.min(1, (1 - (l.mark ?? 1)) / (1 - l.low))) : 0;
  return { ...l, now: 1, low_in: fade, ...(l.safe === undefined ? {} : { safe: fade * share }), at: Date.now() };
}

const ICE =
  '<path d="M50 6 82 26 88 66 60 94 24 86 10 48 22 18Z" fill="#74c0fc" stroke="#e7f5ff" stroke-width="3"/><path d="M50 6 46 44 10 48ZM46 44 60 94 88 66Z" fill="#a5d8ff"/><path d="M50 6 82 26 46 44Z" fill="#e7f5ff"/>';
const MELT =
  '<ellipse cx="50" cy="86" rx="40" ry="9" fill="#1c7ed6" opacity=".75"/><path d="M42 36 66 44 72 68 64 86 34 86 26 64Z" fill="#74c0fc" stroke="#e7f5ff" stroke-width="3"/><path d="M42 36 46 62 26 64ZM46 62 64 86 72 68Z" fill="#a5d8ff"/><path d="M78 52q8 12 0 17q-8-5 0-17ZM18 56q6 10 0 14q-7-4 0-14Z" fill="#4dabf7"/>';
const EMBER =
  '<path d="M50 4Q66 26 76 40Q94 66 76 84Q62 97 50 96Q30 97 20 80Q10 58 28 38Q32 48 38 50Q36 24 50 4Z" fill="#e8590c"/><path d="M52 34Q70 54 68 72Q64 90 50 90Q34 88 34 70Q35 58 44 56Q50 46 52 34Z" fill="#ffa94d"/><path d="M51 60Q61 70 58 79Q55 86 49 85Q41 82 43 73Z" fill="#ffe066"/>';

/** The picture: weaker is smaller, and ice that can be taken lies in its puddle. */
export function picture(side: Faction, strength: number, weak: boolean, look = 0, crest = 0, pic?: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "keep-pic";
  el.setAttribute("aria-hidden", "true");
  if (look || crest || pic) {
    // Its owner's look: weaker is smaller too.
    const k = 0.55 + 0.45 * strength;
    el.innerHTML = `<svg viewBox="${crest ? "-10 0 44 34" : "-5 0 34 34"}"><g transform="translate(12 33) scale(${k.toFixed(3)}) translate(-12 -33)">${emblem(side, look, crest, pic)}</g></svg>`;
    return el;
  }
  const melted = side === "water" && weak;
  const k = melted ? 1 : 0.55 + 0.45 * strength;
  const shape = side === "fire" ? EMBER : melted ? MELT : ICE;
  el.innerHTML = `<svg viewBox="0 0 100 100"><g transform="translate(50 96) scale(${k.toFixed(3)}) translate(-50 -96)">${shape}</g></svg>`;
  return el;
}

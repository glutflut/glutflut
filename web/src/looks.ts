// How a permanent source looks (server: `elements_shared::looks`, `[keep]
// looks`): the drawings of the kit's forms per side, colours within the side's
// range, and signs. A look is form + tint * 16 + sign * 256, each the part's
// place in the server's lists; parts this app doesn't know yet look usual.
import type { Faction } from "./net";
import type { LookKit, LookPart } from "./protocol";

export type Slot = "form" | "tint" | "sign";
export const SLOTS: Slot[] = ["form", "tint", "sign"];
const STEP = { form: 1, tint: 16, sign: 256 };

export const partOf = (look: number, slot: Slot) => (slot === "sign" ? Math.floor(look / 256) : Math.floor(look / STEP[slot]) % 16);
export const withPart = (look: number, slot: Slot, i: number) => look + (i - partOf(look, slot)) * STEP[slot];

export const partsOf = (kit: LookKit, slot: Slot): LookPart[] => (slot === "form" ? kit.forms : slot === "tint" ? kit.tints : kit.signs);
export const unlocked = (p: LookPart, level: number, badges: string[]) => (p.badge ? badges.some((b) => b.startsWith(p.badge!)) : level >= p.level);

/** Main colour, light, lightest, dark. */
type Tint = [string, string, string, string];
const TINTS: Record<Faction, Record<string, Tint>> = {
  fire: {
    classic: ["#ff6a00", "#ffa94d", "#ffe08a", "#c2410c"],
    light: ["#ffa51f", "#ffd43b", "#fff3bf", "#d9730d"],
    deep: ["#d9261c", "#ff6b4a", "#ffc078", "#8f1310"],
    bright: ["#ff4d6d", "#ff8fa3", "#ffe3e8", "#b3153a"],
    rare: ["#e8b008", "#ffe066", "#fffbe6", "#8a5a00"],
  },
  water: {
    classic: ["#5aa9e6", "#9fd8ff", "#e8f7ff", "#3d8bd4"],
    light: ["#63e6e2", "#a8f5ee", "#effffd", "#22a5a8"],
    deep: ["#3b6fe0", "#7ea6ff", "#dbe6ff", "#2146a8"],
    bright: ["#38d9a9", "#8ff0cf", "#e6fcf5", "#0f9b77"],
    rare: ["#9775fa", "#c9b6ff", "#f3efff", "#6741d9"],
  },
};

type Draw = (c: Tint) => string;
const p = (d: string, fill: string, more = "") => `<path d="${d}" fill="${fill}"${more}/>`;
// In a box of 24 x 34, standing on y 32.
const FORMS: Record<Faction, Record<string, Draw>> = {
  fire: {
    classic: ([a, , l]) =>
      p("M12 30C4 24 6 14 12 4C13 11 18 12 18 18C20 15 20 12 19 9C24 15 22 25 12 30Z", a, ' class="flame-out"') +
      p("M12 29C8 26 8 20 12 15C13 19 16 20 15 24C17 23 17 21 17 20C18 24 16 28 12 29Z", l, ' class="flame-in"'),
    // A campfire on two logs.
    small: ([a, , l]) =>
      p("M12 27C5 24 6 17 10 12C11 15 13 15 13 11C18 15 19 23 12 27Z", a, ' class="flame-out"') +
      p("M12 27C9 25 9 21 12 18C14 21 15 25 12 27Z", l, ' class="flame-in"') +
      p("M3 27.5L20 31.5L19.6 33.4L2.6 29.4Z", "#8a5a3c") +
      p("M21 27.5L4 31.5L4.4 33.4L21.4 29.4Z", "#a9714b"),
    torch: ([a, , l]) =>
      p("M9.5 18H14.5L13.2 33H10.8Z", "#8a5a3c") +
      p("M8 16.5H16L15 20H9Z", "#5c3d2e") +
      p("M12 17C5 14 7 8 12 2C13 6 16 6 16 9C17 8 17 7 17 6C20 11 18 16 12 17Z", a, ' class="flame-out"') +
      p("M12 16.5C9 15 9 11 12 8C13 11 15 14 12 16.5Z", l, ' class="flame-in"'),
    // Three tongues.
    spikes: ([a, m, l]) =>
      p("M12 32C2 29 1 20 4 12C6 15 7 17 8 18C8 12 9 7 12 2C15 7 16 12 16 18C17 17 18 15 20 12C23 20 22 29 12 32Z", a, ' class="flame-out"') +
      p("M12 31C6 29 6 23 8 20C9 22 10 22 10 20C10 16 11 14 12 12C13 14 14 16 14 20C14 22 15 22 16 20C18 23 18 29 12 31Z", m) +
      p("M12 30C9 28 10 24 12 21C14 24 15 28 12 30Z", l, ' class="flame-in"'),
    // A sun.
    star: ([a, m, l, d]) =>
      Array.from({ length: 10 }, (_, i) => `<path d="M12 5L14 10H10Z" fill="${i % 2 ? m : a}" transform="rotate(${i * 36} 12 17)"/>`).join("") +
      `<circle cx="12" cy="17" r="7" fill="${a}" stroke="${d}" stroke-width="0.6"/><circle cx="12" cy="17" r="4.6" fill="${m}"/><circle cx="10.8" cy="15.6" r="2" fill="${l}"/>`,
    // A volcano.
    mountain: ([a, m, l]) =>
      p("M12 12C9 9 10 6 12 2C13 5 15 6 14.5 9C14 11 13 12 12 12Z", a, ' class="flame-out"') +
      p("M8 13H16L23 32H1Z", "#5c4a45") +
      p("M8 13H12L8 32H1Z", "#79635c") +
      p("M8 13H16L17 16L15 20L14 16.5L12.5 25L11 17L9 21L7 16Z", a) +
      p("M9.5 13H14.5L13.4 15.5L12.4 20L11.4 15.5Z", l) +
      `<circle cx="6.5" cy="7" r="1.1" fill="${m}"/><circle cx="18" cy="5.5" r="0.9" fill="${m}"/>`,
  },
  water: {
    classic: ([a, m, l, d]) =>
      p("M12 2L20 12L16 30L12 32L8 30L4 12Z", m) +
      p("M12 2L20 12L12 15Z", l) +
      p("M12 2L12 15L4 12Z", m) +
      p("M4 12L12 15L12 32L8 30Z", a) +
      p("M20 12L16 30L12 32L12 15Z", d) +
      p("M9 8L10.5 9.5L9 11L7.5 9.5Z", "#fff", ' class="glint"'),
    // A drop.
    small: ([a, m, l, d]) =>
      p("M12 6C17 14 21 18 21 23A9 9 0 0 1 3 23C3 18 7 14 12 6Z", a, ` stroke="${d}" stroke-width="0.6"`) +
      p("M12 10C15 15 18 19 18 23A6 6 0 0 1 10 28.7C14 26 14 17 12 10Z", m, ' opacity="0.55"') +
      p("M6.4 22C6.6 19.6 8 18 9 17C8.4 20 8.4 22.4 9.4 24.6C7.6 25 6.4 24 6.4 22Z", l),
    // A stela of ice on a block.
    torch: ([a, m, l, d]) =>
      p("M7 27H17L20 33H4Z", d) +
      p("M12 2L16 8V28H8V8Z", m) +
      p("M12 2L16 8H12Z", l) +
      p("M12 8H16V28H12Z", a) +
      p("M12 2L12 8H8Z", l, ' opacity="0.7"') +
      p("M9.4 12L10.6 13.5L9.4 15L8.2 13.5Z", "#fff", ' class="glint"'),
    // Three crystals.
    spikes: ([a, m, l, d]) =>
      p("M5 13L9 18L8 32H3L1.5 18Z", a) +
      p("M5 13L9 18L5.5 20L1.5 18Z", l) +
      p("M19 11L22.5 17L21 32H16L15 17Z", d) +
      p("M19 11L22.5 17L18.5 19L15 17Z", m) +
      p("M12 1L17 10L15 33H9L7 10Z", m) +
      p("M12 1L17 10L12 13Z", l) +
      p("M12 13L17 10L15 33H12Z", a) +
      p("M10 6L11.2 7.5L10 9L8.8 7.5Z", "#fff", ' class="glint"'),
    // A snowflake.
    star: ([a, m, l]) =>
      `<circle cx="12" cy="17" r="11.5" fill="${a}" opacity="0.35"/>` +
      Array.from({ length: 6 }, (_, i) => `<path d="M12 17V6.5M12 10L9 7.5M12 10L15 7.5M12 13.4L9.8 11.6M12 13.4L14.2 11.6" stroke="${i % 2 ? m : l}" stroke-width="1.8" stroke-linecap="round" fill="none" transform="rotate(${i * 60} 12 17)"/>`).join("") +
      `<circle cx="12" cy="17" r="2" fill="${l}"/>`,
    // An iceberg: more of it below.
    mountain: ([a, m, l, d]) =>
      p("M2 20H22L18 29L12 33L6 29Z", d) +
      p("M2 20H12L12 33L6 29Z", a) +
      p("M3 20L8 9L11 12L14 4L21 20Z", m) +
      p("M14 4L21 20H15Z", a) +
      p("M8 9L11 12L9 20H3Z", l) +
      p("M0 19.2Q3 17.8 6 19.2T12 19.2T18 19.2T24 19.2V20.8Q21 19.6 18 20.8T12 20.8T6 20.8T0 20.8Z", "#fff", ' opacity="0.85"'),
  },
};

// In a box of 24 x 24, one colour.
const SIGNS: Record<string, string> = {
  star: "M12 2L15 9H22L16.5 13.5L18.5 21L12 16.6L5.5 21L7.5 13.5L2 9H9Z",
  heart: "M12 21C4 15 2 11 2 8A5 5 0 0 1 12 6.5A5 5 0 0 1 22 8C22 11 20 15 12 21Z",
  moon: "M15 2A10 10 0 1 0 22 16A8.5 8.5 0 0 1 15 2Z",
  leaf: "M21 3C9 3 3 8 3 15C3 17 3.6 18.6 4.4 19.6L3 22L5 23L6.6 20.4C14 22.6 21 16 21 3ZM7.5 17.5C9 13 12 10 16 8C12.6 11 10 14 8.8 18Z",
  anchor: "M12 1A3.5 3.5 0 0 0 10.5 7.6V9H7V11.6H10.5V19C7.6 18.5 5.6 16.8 5 14.4L7 15L4 10.5L1 15.5L2.6 15C3.6 19.6 7.4 22.6 12 23C16.6 22.6 20.4 19.6 21.4 15L23 15.5L20 10.5L17 15L19 14.4C18.4 16.8 16.4 18.5 13.5 19V11.6H17V9H13.5V7.6A3.5 3.5 0 0 0 12 1ZM12 3.2A1.4 1.4 0 1 1 12 6A1.4 1.4 0 0 1 12 3.2Z",
  key: "M7.5 6A6 6 0 1 0 13.2 14H15V17H18V14H19.5V16H22.5V10H13.2A6 6 0 0 0 7.5 6ZM7.5 10A2 2 0 1 1 7.5 14A2 2 0 0 1 7.5 10Z",
  fish: "M1 12C5 6 12 5 17 10L23 6V18L17 14C12 19 5 18 1 12ZM6.5 9.6A1.5 1.5 0 1 0 6.5 12.6A1.5 1.5 0 0 0 6.5 9.6Z",
  bolt: "M14 1L4 14H11L9 23L20 9H13Z",
  crown: "M2 6L7 11L12 4L17 11L22 6L20 20H4Z",
  ribbon: "M12 1A7 7 0 1 0 12 15A7 7 0 0 0 12 1ZM12 4.6A3.4 3.4 0 1 1 12 11.4A3.4 3.4 0 0 1 12 4.6ZM7.4 15.4L5 23L9 21.4L11.4 23.4L12.4 17C10.6 17 8.8 16.4 7.4 15.4ZM16.6 15.4L19 23L15 21.4L12.8 23.4L13 17C14.4 16.8 15.6 16.2 16.6 15.4Z",
  cup: "M6 2H18V4H22C22 9 20.4 11.6 17 12.2C16 14 14.8 15 13.4 15.4V18.6H17V22H7V18.6H10.6V15.4C9.2 15 8 14 7 12.2C3.6 11.6 2 9 2 4H6ZM6 6H4.2C4.4 8 5 9.2 6.3 9.8ZM18 6V9.8C19 9.2 19.6 8 19.8 6Z",
  compass: "M12 1A11 11 0 1 0 12 23A11 11 0 0 0 12 1ZM12 3.6A8.4 8.4 0 1 1 12 20.4A8.4 8.4 0 0 1 12 3.6ZM17 7L10 10L7 17L14 14Z",
};

const DARK = "#16181d";
export const signSvg = (key: string, color = "currentColor") => `<path d="${SIGNS[key] ?? ""}" fill="${color}" fill-rule="evenodd"/>`;
export const tintOf = (f: Faction, key: string): Tint => TINTS[f][key] ?? TINTS[f].classic!;

let kit: LookKit | null = null;
/** The server's kit (welcome); none: all sources look usual. */
export const setKit = (k: LookKit | null) => (kit = k);
export const theKit = () => kit;

const SIDE_COLOR: Record<Faction, string> = { fire: "#e8590c", water: "#1c7ed6" };
const FIELDS = ["#c92a2a", "#1864ab", "#2b8a3e", "#5f3dc4", "#0b7285", "#862e9c"];
const SHIELDS = [
  "M0 -7A7 7 0 1 1 0 7A7 7 0 1 1 0 -7Z",
  "M-6.4 -6.6H6.4V0.5C6.4 4.4 3.4 6.8 0 8C-3.4 6.8 -6.4 4.4 -6.4 0.5Z",
  "M0 -7.6L6.6 -3.8V3.8L0 7.6L-6.6 3.8V-3.8Z",
  "M0 -8L8 0L0 8L-8 0Z",
];
const CHARGES = Object.keys(SIGNS);

/** The emblem of a find (server: `keep::crest`): a golden crest drawn from its
 *  number, always the same for a find. Inside a box of 18 x 18 around 0/0. */
export function crestSvg(n: number): string {
  const charge = CHARGES[n % CHARGES.length]!;
  const field = FIELDS[Math.floor(n / CHARGES.length) % FIELDS.length]!;
  const shield = SHIELDS[Math.floor(n / (CHARGES.length * FIELDS.length)) % SHIELDS.length]!;
  return `<g class="crest"><path d="${shield}" fill="${field}" stroke="#ffd43b" stroke-width="1.6"/><g transform="translate(-4.6 -4.6) scale(0.38)">${signSvg(charge, "#ffec99")}</g></g>`;
}

const crestAt = (crest: number, at = "translate(1.5 12) scale(1.2)") => (crest ? `<g transform="${at}">${crestSvg(crest)}</g>` : "");

/** The drawing of a look (standing on y 33 in a viewBox of `0 0 24 34`), with
 *  the crest of the find it carries. With `pic` (its owner's image, a checked
 *  URL): the image in a frame of the look's colour, the form on top of it, so
 *  it reaches up to y -10. */
export function emblem(f: Faction, look: number, crest = 0, pic?: string): string {
  const key = (slot: Slot) => (kit ? (partsOf(kit, slot)[partOf(look, slot)]?.key ?? "") : "");
  const form = (FORMS[f][key("form")] ?? FORMS[f].classic!)(tintOf(f, key("tint")));
  const sign = key("sign");
  const badge = SIGNS[sign] ? `<g class="sign"><circle cx="17.6" cy="27.4" r="6.4" fill="${DARK}" stroke="#fff" stroke-width="0.9"/><g transform="translate(13.2 23) scale(0.367)">${signSvg(sign, "#fff")}</g></g>` : "";
  if (!pic) return form + badge + crestAt(crest);
  const [main, , , dark] = tintOf(f, key("tint"));
  return (
    `<g transform="translate(12 13) scale(0.75) translate(-12 -32)">${form}</g>` +
    `<path d="M7.5 28L12 33.5L16.5 28Z" fill="${dark}"/><circle cx="12" cy="19.5" r="11.2" fill="${main}" stroke="${dark}" stroke-width="0.8"/>` +
    `<image class="pic" href="${pic}" x="2.6" y="10.1" width="18.8" height="18.8" style="clip-path:circle(50%)"/>` +
    (badge && `<g transform="translate(7.3 5.4) scale(0.8)">${badge}</g>`) +
    crestAt(crest, "translate(1.6 27.4) scale(0.95)")
  );
}

/** The whole of an `emblem` as an image. */
export const emblemSvg = (f: Faction, look: number, crest = 0, pic?: string) =>
  `<svg viewBox="${pic ? "-12 -11 48 48" : crest ? "-10 0 44 36" : "-5 0 34 35"}">${emblem(f, look, crest, pic)}</svg>`;

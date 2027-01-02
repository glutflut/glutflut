// Permanent sources (Dauerquelle: Glut / Eis; server: keep.rs). The app holds
// one bearer ticket per source and region; the server stores only hashes of
// them. A player has a few slots (more by level). One button next to
// "Erobern": make an own fresh claim permanent while a slot is free, else
// move one of them here (a card picks which, the weakest first), or top one
// up when standing next to it. Tickets are redeemed on connect and every few
// minutes, one at a time (points for standing, or for a fallen source).
import type * as maplibregl from "maplibre-gl";
import { lang, t, type Key } from "./i18n";
import { COLORS } from "./geo";
import type { Faction, Net, ServerMsg } from "./net";
import type { LookKit, LookPart, MottoItem } from "./protocol";
import { $, plus } from "./page";
import { listRegions, openRegion, region } from "./region";
import { loadJson, saveJson, type StoreKey } from "./store";
import { ask } from "./ask";
import { mottoText, setMottos } from "./mottos";
import { arrivedGift, gifts, showGift } from "./gift";
import { isAdult, onAdult } from "./consent";
import { isPic, shrink } from "./keeppic";
import { emblem, emblemSvg, partOf, partsOf, setKit, signSvg, SLOTS, theKit, tintOf, unlocked, withPart, type Slot } from "./looks";
import { picture, safeFor, strengthOf, toppedUp, type Seen } from "./keeplook";

const KEY = () => `elements.perm.${region}` as const;
const REDEEM_EVERY_MS = 10 * 60_000;
/** The server takes one redeem per player every 20 s. */
const REDEEM_GAP_MS = 25_000;

/** `link`: the partner's ticket (linked permanent sources, server `[keep] link`).
 * `far`: the partner in another region of this server (only this device knows it).
 * `keys`: unused link keys to this source (server `[keep] link_keys`).
 * Only here, never sent: `nick` (its name), `since` (placed, ms), `got`
 * (points it brought), `seen` (the server's last word on its strength),
 * `look` (how it looks, as last seen on the map or chosen), `crest` and
 * `emblem` (the find whose emblem it carries: the crest, the name), `pic` (an own
 * image; leaves the device only when sent in: `picSent`, `picState`). */
type Stored = {
  ticket: string;
  node: number;
  ll?: [number, number];
  link?: string;
  far?: FarEnd;
  keys?: string[];
  nick?: string;
  since?: number;
  got?: number;
  seen?: Seen;
  look?: number;
  crest?: number;
  emblem?: string;
  pic?: string;
  picSent?: number;
  picState?: "pending" | "approved" | "refused" | "lost";
};
/** A fallen source until its owner has read it; `by`: the taker's level (0: unknown; none: nobody took it). */
type Gone = { name: string; side: Faction; by?: number; since?: number; at: number; emblem?: string };
const GONE_KEY = () => `elements.keepgone.${region}` as const;
const GONE_MAX = 3;
const NICK_MAX = 24;
/** The far end of a link: its region, its ticket (the key), where it is and the region's name. */
type FarEnd = { region: string; key: string; ll?: [number, number]; name?: string };

const valid = (v: Stored) => typeof v?.ticket === "string" && typeof v?.node === "number";

function load(): Stored[] {
  const v = loadJson<Stored | Stored[]>(KEY());
  // Before several: one object.
  const list = (Array.isArray(v) ? v : v ? [v] : []).filter(valid);
  // One link per source: a link here (the server's) wins over a far one
  // (an earlier version could set both).
  const both = list.filter((m) => m.link && m.far);
  for (const m of both) {
    setFarThere(m.far!.region, m.far!.key, null);
    delete m.far;
  }
  if (both.length) save(list);
  if (ticketFarLinks(list)) save(list);
  return list;
}

/** Far links of one's own sources go by the sources' tickets (keys expire
 *  unused): an earlier version stored a link key of each end. Repair those
 *  once, pairing with the source over there that links back here. */
function ticketFarLinks(list: Stored[]): boolean {
  let changed = false;
  const far = elsewhere();
  for (const m of list) {
    if (!m.far) continue;
    const there = far.get(m.far.region) ?? [];
    if (there.some((x) => x.ticket === m.far!.key)) continue;
    const back = there.filter((x) => x.far?.region === region);
    const near = (x: Stored) => {
      const [a, b] = [x.far?.ll, m.ll];
      return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
    };
    const x = back.sort((p, q) => near(p) - near(q))[0];
    if (!x) continue;
    m.far.key = x.ticket;
    setFarThere(m.far.region, x.ticket, { ...x.far!, key: m.ticket });
    changed = true;
  }
  return changed;
}

function save(list: Stored[]) {
  saveJson(KEY(), list.length ? list : null);
}

const PREFIX = "elements.perm.";

/** This device's permanent sources in the other regions, by region slug. */
function elsewhere(): Map<string, Stored[]> {
  const out = new Map<string, Stored[]>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const slug = k?.startsWith(PREFIX) ? k.slice(PREFIX.length) : "";
      if (!slug || slug === region) continue;
      const v = loadJson<Stored | Stored[]>(k as StoreKey);
      const list = (Array.isArray(v) ? v : v ? [v] : []).filter(valid);
      if (list.length) out.set(slug, list);
    }
  } catch {
    // Storage blocked: no far links.
  }
  return out;
}

/** Set (or with `to` null clear) the far end on a source of region `slug`'s list. */
function setFarThere(slug: string, ticket: string, to: FarEnd | null) {
  const key = `${PREFIX}${slug}` as StoreKey;
  const list = (loadJson<Stored[]>(key) ?? []).filter(valid);
  const m = list.find((x) => x.ticket === ticket);
  if (!m) return;
  if (to) m.far = to;
  else delete m.far;
  saveJson(key, list);
}

/** A source as main.ts knows it (the fields used here). */
export type PermSrc = {
  node: number;
  faction: Faction;
  mine: boolean;
  ll: [number, number];
  kind: string;
  until: number;
  full: number;
  nokeep?: boolean;
  motto?: string | null;
  sieged?: boolean;
  linked?: boolean;
  look?: number;
  crest?: number;
};

export type PermMsg = Extract<ServerMsg, { t: "keep" | "kept" | "released" | "motto" | "look" | "image" | "link" | "gift" }>;

/** An own linked permanent source in this city, with where its partner is. */
export type Link = {
  ticket: string;
  node: number;
  ll: [number, number];
  partnerNode: number;
  partner: [number, number];
  /** The partner is in another region (`claim`/`peek` with `far`). */
  far?: { region: string; key: string; name?: string };
};

export function setupPerm(
  net: Net,
  toast: (s: string, ms?: number) => void,
  distM: (a: [number, number], b: [number, number]) => number,
  /** The server's claim radius (rules, from the welcome). */
  radiusM: () => number,
  /** Show a source on the map (after placing, or from the list). */
  focus: (node: number, at?: [number, number]) => void,
  /** The player's level (1 without levels). */
  level: () => number,
  /** The player's badges (some tag lines need one). */
  badges: () => string[],
  /** The map: own links are drawn as lines (only this device knows the pairs). */
  map: maplibregl.Map,
) {
  const btn = document.getElementById("perm") as HTMLButtonElement;
  let on = false;
  /** A browser's first visit: the keep button waits (one thing less to learn). */
  let firstVisit = false;
  /** Slots in use on the server (also by tickets this device lacks). */
  let used = 0;
  let base = 1;
  let perLevel = 0;
  let gap = 60;
  let perHour = 0;
  let paid = 0;
  let gone = (loadJson<Gone[]>(GONE_KEY()) ?? []).filter((g) => g?.name);
  /** The source whose page is open in the sheet (its ticket). */
  let opened: string | null = null;
  let faction: Faction | null = null;
  let mine = load();
  let action: { node: number; kind: "place" | "move" | "topup"; ticket?: string } | null = null;
  let redeemTimers: number[] = [];
  let redeemEvery = 0;
  /** Tickets asked about in this round and not answered yet. */
  let asked = new Set<string>();
  /** The ticket of a move in flight (its source goes when the new one comes). */
  let moving: string | null = null;
  let lastSources: PermSrc[] = [];
  let lastMe: [number, number] | null = null;
  let mottos: MottoItem[] = [];
  /** Nodes whose source was in a ring at the last update. */
  let sieged = new Set<number>();
  let levels = false;
  /** Linked permanent sources are on (`[keep] link`). */
  let linkOn = false;
  /** Links take keys (`[keep] link_keys`; 0: no keys). */
  let linkKeys = 0;
  const keysOf = (m: Stored) => m.keys ?? [];
  const keyText = (m: Stored) => (linkKeys ? ` · ${keysOf(m).length ? t("perm.keys", { n: keysOf(m).length }) : t("perm.link.needkey")}` : "");
  /** A link (or unlink, `b` null) sent, until the server answers. */
  let pendingLink: { a: Stored; b: Stored | null; key?: string } | null = null;
  /** Tag lines just chosen, until the source list shows them. */
  const chosen = new Map<number, string>();
  /** Own sources' tag lines as last seen on the map (kept when out of view). */
  const shownMotto = new Map<number, string>();

  /** A look just chosen, until the source list shows it; `was`: before, if the server says no. */
  const choosing = new Map<number, { look: number; was: number }>();
  /** Own images are on (server `[keep] images`). */
  let pics = false;

  const name = (k: string) => t(`perm.${k}.${faction ?? "fire"}` as Key);

  // Own links as dashed lines between the two sources.
  map.addSource("links", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "links",
    type: "line",
    source: "links",
    layout: { "line-cap": "round" },
    paint: { "line-color": ["get", "color"], "line-width": 2.5, "line-dasharray": [1.5, 2], "line-opacity": 0.85 },
  });
  let linksKey = "";
  function drawLinks() {
    const pairs = links().filter((l) => l.ticket < (mine.find((m) => m.node === l.partnerNode)?.ticket ?? ""));
    const key = pairs.map((l) => `${l.node}-${l.partnerNode}`).join(",") + (faction ?? "");
    if (key === linksKey) return;
    linksKey = key;
    (map.getSource("links") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: pairs.map((l) => ({
        type: "Feature",
        properties: { color: COLORS[faction ?? "fire"] },
        geometry: { type: "LineString", coordinates: [l.ll, l.partner] },
      })),
    });
  }

  /** Own linked sources with a known position for both ends (claim.ts, the map). */
  function links(): Link[] {
    if (!linkOn) return [];
    const out: Link[] = [];
    for (const m of mine) {
      const a = where(m);
      if (m.far && a) {
        const { region: r, key, name, ll } = m.far;
        out.push({ ticket: m.ticket, node: m.node, ll: a, partnerNode: -1, partner: ll ?? a, far: { region: r, key, name } });
        continue;
      }
      const p = m.link ? mine.find((x) => x.ticket === m.link) : undefined;
      const b = p && where(p);
      if (p && a && b) out.push({ ticket: m.ticket, node: m.node, ll: a, partnerNode: p.node, partner: b });
    }
    return out;
  }

  /** "Verbinden …" or "Verbindung lösen" for an own source (list, junction card). */
  function linkButton(m: Stored): HTMLButtonElement {
    const lb = document.createElement("button");
    lb.className = "ghost link";
    lb.textContent = m.link || m.far ? t("perm.unlink") : t("perm.link");
    lb.onclick = () => {
      if (m.far) {
        // Far links live on this device only: both ends here.
        setFarThere(m.far.region, m.far.key, null);
        delete m.far;
        save(mine);
        toast(t("perm.link.off"), 6000);
      } else if (m.link) {
        pendingLink = { a: m, b: null };
        net.send({ t: "link", node: m.node, ticket: m.ticket, to: null });
      } else pickLink(m);
    };
    return lb;
  }
  /** Where `m`'s link goes, as a button that goes there (another city:
   *  opens it there); `leave` closes what it sits in first. */
  function partnerButton(m: Stored, leave: () => void): HTMLButtonElement | null {
    const p = partner(m);
    if (!p) return null;
    const pb = document.createElement("button");
    pb.className = "ghost link partner";
    pb.textContent = `↔ ${partnerName(p)}`;
    pb.onclick = () => {
      if ("here" in p) {
        leave();
        return focus(p.here.node);
      }
      void listRegions().then((rs) => {
        const there = rs.find((x) => x.slug === p.region);
        if (there) void openRegion(there, false, p.ll);
      });
    };
    return pb;
  }
  /** "Schlüssel verschenken": a key for someone else (server `gift`). */
  function giftButton(m: Stored): HTMLButtonElement {
    const gb = document.createElement("button");
    gb.className = "ghost link";
    gb.textContent = t("gift.button");
    gb.onclick = () => net.send({ t: "gift", node: m.node, ticket: m.ticket });
    return gb;
  }
  const max = () => base + perLevel * Math.max(0, level() - 1);
  const nodes = () => new Set(mine.map((m) => m.node));

  function redeemAll() {
    redeemTimers.forEach(clearTimeout);
    asked = new Set(mine.map((m) => m.ticket));
    const all = [...asked];
    const redeem = (ticket: string, i: number) => window.setTimeout(() => asked.has(ticket) && net.send({ t: "redeem", ticket }), i * REDEEM_GAP_MS);
    // A second round for those without an answer (asked again too soon, e.g. after a reload).
    redeemTimers = [...all, ...all].map(redeem);
  }

  /** Ask about one soon (just placed or topped up), once the server takes it again. */
  function redeemSoon(ticket: string) {
    redeemTimers.push(window.setTimeout(() => net.send({ t: "redeem", ticket }), REDEEM_GAP_MS));
  }

  /** Strength of an own source (0..1), once the server has told it. */
  const strength = (m: Stored): number | null => (m.seen ? strengthOf(m.seen) : null);

  function where(m: Stored): [number, number] | undefined {
    return lastSources.find((x) => x.node === m.node)?.ll ?? m.ll;
  }

  /** An own source's name here ("Glut 2"): by when it was placed, not by rank. */
  const label = (m: Stored) => m.nick || `${name("one")} ${mine.indexOf(m) + 1}`;
  /** Where `m`'s link goes: an own source here, or one in another city (its name and number there). */
  function partner(m: Stored): { here: Stored } | { region: string; city: string; n: number; nick?: string; ll?: [number, number] } | null {
    if (m.link) {
      const p = mine.find((x) => x.ticket === m.link);
      return p ? { here: p } : null;
    }
    if (!m.far) return null;
    const there = elsewhere().get(m.far.region) ?? [];
    const i = there.findIndex((x) => x.ticket === m.far!.key);
    return { region: m.far.region, city: m.far.name ?? m.far.region, n: i + 1, nick: there[i]?.nick, ll: m.far.ll };
  }
  const partnerName = (p: NonNullable<ReturnType<typeof partner>>) =>
    "here" in p ? label(p.here) : p.n > 0 ? `${p.city} · ${p.nick || `${name("one")} ${p.n}`}` : p.city;

  /** Own sources, weakest first (unknown strength last). */
  function ranked() {
    return mine
      .map((m) => ({ m, s: strength(m), d: lastMe && where(m) ? distM(lastMe, where(m)!) : null }))
      .sort((a, b) => (a.s ?? 2) - (b.s ?? 2));
  }

  const dist = (d: number) => (d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toLocaleString(lang, { maximumFractionDigits: 1 })} km`);
  function line(r: { s: number | null; d: number | null }) {
    const parts = [];
    if (r.d !== null) parts.push(dist(r.d));
    if (r.s !== null) parts.push(t("perm.strength", { p: Math.round(r.s * 100) }));
    return parts.join(" · ");
  }

  // Which one to move here: a card listing them, the weakest marked.
  function pick(spot: number) {
    const box = $("perm-pick");
    $("perm-pick-title").textContent = name("pick");
    const list = $("perm-pick-list");
    list.replaceChildren(
      ...ranked().map((r, i) => {
        const b = document.createElement("button");
        b.className = i === 0 ? "weakest" : "";
        b.textContent = label(r.m) + (line(r) ? ` · ${line(r)}` : "") + (i === 0 ? ` · ${t("perm.weakest")}` : "");
        b.onclick = () => {
          box.hidden = true;
          moving = r.m.ticket;
          net.send({ t: "keep", node: spot, ticket: r.m.ticket });
        };
        return b;
      }),
    );
    $("perm-pick-no").onclick = () => (box.hidden = true);
    box.hidden = false;
  }

  // Which one to link with: a card listing the others.
  function pickLink(a: Stored) {
    const box = $("perm-pick");
    $("perm-pick-title").textContent = name("link.pick");
    const list = $("perm-pick-list");
    const others = ranked().filter((r) => r.m.ticket !== a.ticket);
    // Own sources in the other regions of this server.
    const far = elsewhere();
    const got = gifts().filter((g) => g.region !== region);
    if (far.size || got.length)
      void listRegions().then((rs) => {
        const hereName = rs.find((r) => r.slug === region)?.name;
        // Keys given by others.
        for (const g of got) {
          const r = rs.find((x) => x.slug === g.region && !x.url);
          if (!r) continue;
          const btn = document.createElement("button");
          btn.textContent = `${r.name} · ${t(g.origin === "ember" ? "found.label.ember" : g.origin === "bottle" ? "found.label.bottle" : g.origin === "city" ? "city.label" : "gift.label")}`;
          btn.onclick = () => {
            box.hidden = true;
            if (a.far) setFarThere(a.far.region, a.far.key, null);
            a.far = { region: r.slug, key: g.key, name: r.name };
            save(mine);
            toast(t("perm.link.set"), 6000);
          };
          list.append(btn);
        }
        for (const r of rs) {
          const there = far.get(r.slug);
          if (!there || r.url) continue;
          there.forEach((b, i) => {
            const btn = document.createElement("button");
            btn.textContent = `${r.name} · ${b.nick || `${name("one")} ${i + 1}`}`;
            // Linked to another city: picking it moves that link here.
            if (b.far && !b.link) btn.textContent += ` · ${t("perm.linked.to", { city: b.far.name ?? b.far.region })}`;
            else if (b.link) btn.textContent += ` · ${t("perm.linked")}`;
            // Linked within its own city: only that city's server can undo it.
            if (b.link) {
              btn.disabled = true;
              btn.textContent += ` (${t("perm.linked.there", { city: r.name })})`;
              list.append(btn);
              return;
            }
            btn.onclick = () => {
              box.hidden = true;
              linkFar(a, { slug: r.slug, name: r.name }, b, hereName);
            };
            list.append(btn);
          });
        }
      });
    list.replaceChildren(
      ...others.map((r) => {
        const b = document.createElement("button");
        // Linked already (here or to another city): linking moves that link.
        const p = partner(r.m);
        b.textContent = label(r.m) + (line(r) ? ` · ${line(r)}` : "") + (p ? ` · ${t("perm.linked.to", { city: partnerName(p) })}` : "") + keyText(r.m);
        // With link keys: one of the other one's, standing here (the server checks).
        b.disabled = linkKeys > 0 && !keysOf(r.m).length;
        b.onclick = () => {
          box.hidden = true;
          const key = linkKeys ? keysOf(r.m)[0] : undefined;
          pendingLink = { a, b: r.m, key };
          net.send({ t: "link", node: a.node, ticket: a.ticket, to: r.m.node, to_ticket: r.m.ticket, ...(key ? { key } : {}) });
        };
        return b;
      }),
    );
    $("perm-pick-no").onclick = () => (box.hidden = true);
    box.hidden = false;
  }

  /** Link `a` here with `b` of region `slug` (this device only; the server checks at each claim). */
  function linkFar(a: Stored, { slug, name: regionName }: { slug: string; name: string }, b: Stored, hereName?: string) {
    if (a.far) setFarThere(a.far.region, a.far.key, null);
    if (b.far) {
      const old = b.far;
      if (old.region === region) {
        const x = mine.find((m) => m.ticket === old.key);
        if (x) delete x.far;
      } else setFarThere(old.region, old.key, null);
    }
    // Both ends are one's own: their tickets open them (no key to expire).
    const [bKey, aKey] = [b.ticket, a.ticket];
    a.far = { region: slug, key: bKey, ll: b.ll, name: regionName };
    save(mine);
    setFarThere(slug, b.ticket, { region, key: aKey, ll: where(a), name: hereName });
    toast(t("perm.link.set"), 6000);
  }

  // Tag lines: the side's, unlocked by level (without levels: those of
  // level 2) and badges; locked ones shown greyed with what unlocks them.
  function mottoPicker(m: Stored) {
    const sel = document.createElement("select");
    sel.className = "motto";
    const lvl = levels ? level() : 2;
    const have = badges();
    const none = new Option(t("perm.motto.none"), "");
    sel.append(none);
    // The city's campaign phrases first, in their own group (open to all).
    const city = mottos.filter((x) => x.side === faction && x.names);
    if (city.length) {
      const g = document.createElement("optgroup");
      g.label = t("perm.motto.city");
      g.append(...city.map((x) => new Option(mottoText(x.key), x.key)));
      sel.append(g);
    }
    for (const x of mottos.filter((x) => x.side === faction && !x.names)) {
      const open = lvl >= x.level && (!x.badge || have.some((b) => b.startsWith(x.badge!)));
      const why = x.badge ? t(x.badge === "coll:" ? "perm.motto.coll" : "perm.motto.win") : t("perm.motto.level", { n: x.level });
      const o = new Option(open ? mottoText(x.key) : `${mottoText(x.key)} (${why})`, x.key);
      o.disabled = !open;
      sel.append(o);
    }
    sel.value = chosen.get(m.node) ?? shownMotto.get(m.node) ?? "";
    sel.onchange = () => {
      chosen.set(m.node, sel.value);
      net.send({ t: "motto", node: m.node, ticket: m.ticket, motto: sel.value || null });
    };
    return sel;
  }

  /** How a source looks: what others see now (and what only this device shows),
   *  then form, colour, sign (locked ones say what unlocks them) and its image. */
  function looksPart(m: Stored): HTMLElement {
    const side = faction ?? "fire";
    const kit = theKit();
    const box = el("section", "looks");
    const now = kit ? (m.look ?? 0) : 0;
    const shot = (text: string, pic?: string) => {
      const f = el("figure", "");
      f.innerHTML = emblemSvg(side, now, m.crest, pic);
      f.append(el("figcaption", "", text));
      return f;
    };
    const pic = pics && isPic(m.pic) ? m.pic : undefined;
    const shots = el("div", "look-now");
    // Not approved (yet): others see the source without the image.
    if (pic && m.picState !== "approved") shots.append(shot(t("perm.look.you"), pic), shot(t("perm.look.all")));
    else shots.append(shot(t("perm.look.all"), pic));
    box.append(el("h4", "", t("perm.look")), shots);
    if (kit) box.append(...lookRows(m, kit), el("p", "keep-hint", t("perm.look.note")));
    if (pics) box.append(picPart(m));
    return box;
  }

  function lookRows(m: Stored, kit: LookKit): HTMLElement[] {
    const side = faction ?? "fire";
    const lvl = levels ? level() : 2;
    const have = badges();
    const why = (p: LookPart) =>
      p.badge ? t(p.badge === "coll:" ? "perm.motto.coll" : p.badge === "chapter:" ? "perm.look.part" : "perm.motto.win") : t("perm.motto.level", { n: p.level });
    const now = m.look ?? 0;
    const art = (slot: Slot, i: number, key: string) => {
      if (slot === "form") return `<svg viewBox="0 0 24 34">${emblem(side, i + partOf(now, "tint") * 16)}</svg>`;
      if (slot === "tint") return `<i style="background:linear-gradient(135deg,${tintOf(side, key)[1]} 45%,${tintOf(side, key)[0]} 55%)"></i>`;
      return `<svg viewBox="0 0 24 24">${key === "none" ? '<path d="M5 12H19" stroke="currentColor" stroke-width="2.5"/>' : signSvg(key)}</svg>`;
    };
    return SLOTS.map((slot) => {
      const part = el("div", "look-part");
      const head = el("div", "look-head");
      const note = el("span", "look-why");
      note.setAttribute("role", "status");
      head.append(el("b", "", t(`perm.look.${slot}`)), note);
      const row = el("div", "look-row");
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", t(`perm.look.${slot}`));
      row.append(
        ...partsOf(kit, slot).map((p, i) => {
          const open = unlocked(p, lvl, have);
          const b = button(open ? "" : "locked", "", () => {
            if (!open) return void (note.textContent = why(p));
            const look = withPart(m.look ?? 0, slot, i);
            if (look === (m.look ?? 0)) return;
            choosing.set(m.node, { look, was: choosing.get(m.node)?.was ?? m.look ?? 0 });
            m.look = look;
            save(mine);
            net.send({ t: "look", node: m.node, ticket: m.ticket, look });
            drawList();
          });
          b.innerHTML = art(slot, i, p.key);
          b.setAttribute("aria-label", `${t(`perm.look.${slot}`)} ${i + 1}${open ? "" : ` (${why(p)})`}`);
          b.setAttribute("aria-pressed", String(partOf(now, slot) === i));
          return b;
        }),
      );
      part.append(head, row);
      return part;
    });
  }

  /** The image of a source: only here until it is sent in (from 16) and approved. */
  function picPart(m: Stored): HTMLElement {
    const box = el("div", "look-part keep-pic-own");
    const head = el("div", "look-head");
    head.append(el("b", "", t("perm.pic")));
    const file = document.createElement("input");
    file.type = "file";
    file.accept = "image/*";
    file.hidden = true;
    file.onchange = async () => {
      const url = file.files?.[0] && (await shrink(file.files[0]));
      if (!url) return toast(t("perm.pic.bad"), 6000);
      takeBack(m);
      m.pic = url;
      save(mine);
      drawList();
    };
    const row = el("div", "keep-acts");
    row.append(button("", t(m.pic ? "perm.pic.other" : "perm.pic.choose"), () => file.click()));
    if (m.pic)
      row.append(
        button("", t("perm.pic.remove"), () => {
          takeBack(m);
          delete m.pic;
          save(mine);
          drawList();
        }),
      );
    box.append(head, file, row);
    if (!m.pic) return box;
    box.append(el("p", "keep-hint", t(m.picState ? `perm.pic.${m.picState}` : "perm.pic.only")));
    if (m.picState && m.picState !== "lost") return box;
    if (!isAdult()) box.append(el("p", "keep-hint", t("perm.pic.age")));
    else
      box.append(
        button("keep-send", t("perm.pic.send"), async () => {
          if (!m.pic || !(await ask(t("perm.pic.send.ask")))) return;
          net.send({ t: "image", node: m.node, ticket: m.ticket, image: m.pic });
        }),
      );
    return box;
  }
  /** The server forgets what it has of `m`'s image. */
  function takeBack(m: Stored) {
    if (m.picState === "pending" || m.picState === "approved") net.send({ t: "image", node: m.node, ticket: m.ticket });
    delete m.picSent;
    delete m.picState;
  }
  onAdult(() => drawList());

  /** May this player give a tag line now (level 2, or the city's phrases)? */
  const mottoOpen = () => mottos.length > 0 && (!levels || level() >= 2 || mottos.some((x) => x.names && x.side === faction));

  // Right after placing: offer the tag line at once (else it hides in the sheet).
  function offerMotto(m: Stored) {
    if (!mottoOpen()) return;
    const card = $("motto-pick");
    $("motto-pick-title").textContent = t(`perm.motto.ask.${faction ?? "fire"}` as Key);
    const sel = mottoPicker(m);
    const set = sel.onchange;
    sel.onchange = (e) => {
      set?.call(sel, e);
      card.hidden = true;
    };
    $("motto-pick-body").replaceChildren(sel);
    $("motto-pick-no").onclick = () => (card.hidden = true);
    card.hidden = false;
  }

  const el = (tag: string, cls: string, text = "") => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const button = (cls: string, text: string, go: () => void) => {
    const b = el("button", cls, text) as HTMLButtonElement;
    b.type = "button";
    b.onclick = go;
    return b;
  };
  const day = (ms: number) => new Date(ms).toLocaleDateString(lang, { day: "numeric", month: "numeric" });
  const closeSheet = () => ($("board-close") as HTMLButtonElement).click();

  /** In a ring of the other side: from the map where loaded, else as last heard. */
  const inRing = (m: Stored) => (m.seen && m.seen.mark === undefined ? false : lastSources.some((s) => s.node === m.node) ? sieged.has(m.node) : !!m.seen?.sieged);

  /** How long it is safe, in words, and whether it can be taken now. */
  function safety(m: Stored): { text: string; weak: boolean } {
    if (!m.seen) return { text: t("perm.asking"), weak: false };
    // The server doesn't say (`[keep] outlook`): the strength only.
    if (m.seen.mark === undefined) return { text: "", weak: false };
    const s = safeFor(m.seen);
    if (s === null) return { text: t("perm.safe.ever"), weak: false };
    if (s <= 0) return { text: name("open"), weak: true };
    const text = s < 5400 ? t("perm.safe.min", { n: Math.ceil(s / 60) }) : t("perm.safe.h", { n: Math.round(s / 3600) });
    return { text, weak: false };
  }

  /** The strength bar, with a mark where it can be taken. */
  function bar(m: Stored): HTMLElement {
    const box = el("span", "keep-bar");
    const fill = el("i", "");
    fill.style.width = `${Math.round((strength(m) ?? 0) * 100)}%`;
    box.append(fill);
    if (m.seen?.mark !== undefined && m.seen.safe !== undefined) {
      const mark = el("b", "");
      mark.style.left = `${Math.round(m.seen.mark * 100)}%`;
      box.append(mark);
    }
    return box;
  }

  const percent = (m: Stored) => {
    const s = strength(m);
    return s === null ? "" : t("perm.strength", { p: Math.round(s * 100) });
  };

  /** One source in the list: a tap opens its page. */
  function cardOf({ m, d }: { m: Stored; d: number | null }): HTMLElement {
    const safe = safety(m);
    const ring = inRing(m);
    const b = button(`keep-card${safe.weak || ring ? " weak" : ""}`, "", () => openPage(m.ticket));
    const head = el("span", "keep-head");
    head.append(el("span", "keep-name", label(m)), el("span", "keep-pct", percent(m)));
    const motto = chosen.get(m.node) ?? shownMotto.get(m.node);
    const p = linkOn ? partner(m) : null;
    const sub = [m.emblem ? `⚜ ${m.emblem}` : "", motto ? `„${mottoText(motto)}“` : "", p ? `↔ ${partnerName(p)}` : ""].filter(Boolean).join(" · ");
    const foot = el("span", "keep-foot");
    foot.append(el("span", "keep-safe", ring ? `${t("perm.ring")} · ${safe.text}` : safe.text), el("span", "keep-dist", d === null ? "" : dist(d)));
    const body = el("span", "keep-body");
    body.append(head, ...(sub ? [el("span", "keep-sub", sub)] : []), bar(m), foot);
    b.append(picture(faction ?? "fire", strength(m) ?? 1, safe.weak, theKit() ? m.look : 0, m.crest, pics ? m.pic : undefined), body);
    return b;
  }

  const takenText = (g: Gone) =>
    g.by === undefined ? t(`perm.fallen.${g.side}` as Key) : g.by > 0 ? t(`perm.taken.${g.side}` as Key, { n: g.by }) : t(`perm.taken.any.${g.side}` as Key);

  /** A fallen one, until read. */
  function goneCard(g: Gone): HTMLElement {
    const li = el("div", "keep-card gone");
    const body = el("span", "keep-body");
    const head = el("span", "keep-head");
    head.append(el("span", "keep-name", g.name), el("span", "keep-dist", g.since ? `${day(g.since)} – ${day(g.at)}` : ""));
    body.append(
      head,
      el("span", "keep-sub", takenText(g) + (g.emblem && g.by !== undefined ? ` ${t("perm.emblem.lost", { name: g.emblem })}` : "")),
      button("keep-ok", t("perm.gone.ok"), () => {
        gone = gone.filter((x) => x !== g);
        saveJson(GONE_KEY(), gone.length ? gone : null);
        drawList();
      }),
    );
    li.append(picture(g.side, 1, false), body);
    return li;
  }

  function openPage(ticket: string | null) {
    opened = ticket;
    drawList();
    $("board").scrollTop = 0;
  }

  /** The page of one source: name, strength, and what can be done with it. */
  function page(m: Stored): HTMLElement[] {
    const safe = safety(m);
    const ring = inRing(m);
    const back = button("keep-back", `‹ ${t(`perm.title.${faction ?? "fire"}` as Key)}`, () => openPage(null));
    const pic = picture(faction ?? "fire", strength(m) ?? 1, safe.weak, theKit() ? m.look : 0, m.crest, pics ? m.pic : undefined);
    pic.classList.add("big");
    const nick = document.createElement("input");
    nick.className = "keep-nick";
    nick.maxLength = NICK_MAX;
    nick.value = m.nick ?? "";
    nick.placeholder = `${name("one")} ${mine.indexOf(m) + 1} ✎`;
    nick.setAttribute("aria-label", t("perm.nick"));
    nick.autocomplete = "off";
    nick.enterKeyHint = "done";
    nick.onkeydown = (e) => {
      if (e.key === "Enter") nick.blur();
    };
    nick.onchange = () => {
      const v = nick.value.trim().slice(0, NICK_MAX);
      if (v) m.nick = v;
      else delete m.nick;
      save(mine);
    };
    const foot = el("div", `keep-foot${safe.weak || ring ? " weak" : ""}`);
    foot.append(el("span", "keep-pct", percent(m)), el("span", "keep-safe", ring ? `${t("perm.ring")} · ${safe.text}` : safe.text));
    const acts = el("div", "keep-acts");
    const p = linkOn ? partnerButton(m, closeSheet) : null;
    acts.append(
      button("", t("perm.map"), () => {
        closeSheet();
        focus(m.node, where(m));
      }),
      ...(p ? [p] : []),
    );
    // Linked permanent sources: link with another own one, or unlink.
    if (linkOn && (mine.length >= 2 || elsewhere().size || gifts().length || m.link || m.far)) {
      const lb = linkButton(m);
      if (!m.link && !m.far) lb.textContent += keyText(m);
      acts.append(lb);
    }
    if (linkOn) acts.append(giftButton(m));
    const out = [back, pic, nick, el("p", "keep-hint", t("perm.nick.note")), ...(m.emblem ? [el("p", "keep-emblem-of", t("perm.emblem", { name: m.emblem }))] : []), bar(m), foot, acts];
    // A tag line from level 2 (without levels: always); the city's for everyone.
    if (mottoOpen()) {
      const lab = el("label", "motto-row", t("perm.motto"));
      lab.append(" ", mottoPicker(m));
      out.push(lab);
    }
    if (theKit() || pics) out.push(looksPart(m));
    const facts = [m.since ? t("perm.since", { d: day(m.since) }) : "", m.got ? t("perm.got", { n: m.got }) : ""].filter(Boolean).join(" · ");
    if (facts) out.push(el("p", "keep-facts", facts));
    return out;
  }

  // The own sources in the player sheet: a card each (weakest first), or the
  // page of one.
  function drawList() {
    const box = $("my-keeps");
    box.hidden = !on || (!mine.length && !used && !gone.length);
    box.style.setProperty("--side", `var(--${faction ?? "fire"})`);
    const m = box.hidden ? undefined : mine.find((x) => x.ticket === opened);
    if (!m) opened = null;
    // Not under someone's fingers: again once they are done.
    const busy = document.activeElement;
    if (m && busy instanceof HTMLElement && box.contains(busy) && busy.matches("input, select")) {
      busy.addEventListener("blur", () => setTimeout(drawList), { once: true });
      return;
    }
    $("pane-me").classList.toggle("keep-open", !!m);
    if (box.hidden) return;
    if (m) return box.replaceChildren(...page(m));
    const n = Math.max(used, mine.length);
    const free = max() - n;
    const head = el("h3", "", t(`perm.mine.${faction ?? "fire"}` as Key, { n, max: max() }));
    const rate = mine.length && perHour > 0 ? [el("p", "keep-hint", t("perm.rate", { n: Math.round(perHour * (paid > 0 ? Math.min(paid, mine.length) : mine.length)) }))] : [];
    box.replaceChildren(head, ...rate, ...gone.map(goneCard), ...ranked().map(cardOf), ...(free > 0 ? [el("p", "keep-slot", t("perm.slot", { n: free }))] : []));
  }
  // Opening the sheet: the list, as of now.
  $("me").addEventListener("click", () => openPage(null));

  btn.onclick = () => {
    if (!action) return;
    if (action.kind === "move") return pick(action.node);
    moving = null;
    net.send({ t: "keep", node: action.node, ...(action.ticket ? { ticket: action.ticket } : {}) });
  };

  function forget(ticket: string) {
    const old = mine.find((m) => m.ticket === ticket);
    if (old) shownMotto.delete(old.node);
    mine = mine.filter((m) => m.ticket !== ticket);
    // Its partner is on its own again.
    for (const m of mine) if (m.link === ticket) delete m.link;
    if (old?.far) setFarThere(old.far.region, old.far.key, null);
    save(mine);
    drawLinks();
  }

  // A key that came with this visit.
  const came = arrivedGift();
  if (came)
    void listRegions().then((rs) => {
      const r = rs.find((x) => x.slug === came.region);
      toast(t(r && !r.url ? (came.origin === "city" ? "city.got" : "gift.got") : "gift.elsewhere", { region: r?.name ?? came.region }), 9000);
    });

  return {
    /** First visit of this browser: no keep button yet (its list in the profile stays). */
    quietFirstVisit() {
      firstVisit = true;
      btn.hidden = true;
    },
    /** The nodes of this device's permanent sources here. */
    nodes,
    /** Their tickets (Verstärken leaves them out). */
    tickets: () => mine.map((m) => m.ticket),
    links,
    /** For the junction card of an own source: where its link goes, and link / unlink. */
    linkControl(node: number, leave: () => void): HTMLElement | null {
      const m = mine.find((x) => x.node === node);
      // Something to link with, or a link to show (and undo).
      if (!m || !linkOn || (mine.length < 2 && !elsewhere().size && !gifts().length && !m.link && !m.far)) return null;
      const box = document.createElement("span");
      box.className = "link-ctl";
      const pb = partnerButton(m, leave);
      box.append(...(pb ? [pb, " "] : []), linkButton(m));
      return box;
    },
    drawList,
    onWelcome(
      m: { keep?: boolean; images?: boolean; keep_used?: number; keep_base?: number; keep_per_level?: number; keep_gap_m?: number; keep_points_h?: number; keep_paid?: number; keep_link?: boolean; keep_link_keys?: number; mottos?: MottoItem[]; looks?: LookKit; levels?: boolean },
      f: Faction,
    ) {
      mottos = m.mottos ?? [];
      setMottos(mottos);
      setKit(m.looks ?? null);
      pics = !!m.images;
      levels = !!m.levels;
      on = !!m.keep;
      used = m.keep_used ?? 0;
      base = m.keep_base ?? 1;
      perLevel = m.keep_per_level ?? 0;
      gap = m.keep_gap_m ?? 60;
      perHour = m.keep_points_h ?? 0;
      paid = m.keep_paid ?? 0;
      linkOn = !!m.keep_link;
      linkKeys = m.keep_link_keys ?? 0;
      faction = f;
      drawLinks();
      redeemTimers.forEach(clearTimeout);
      clearInterval(redeemEvery);
      if (!on) {
        btn.hidden = true;
        return drawList();
      }
      redeemAll();
      redeemEvery = window.setInterval(redeemAll, REDEEM_EVERY_MS);
      drawList();
    },
    onMsg(m: PermMsg) {
      if (m.t === "keep") {
        const moved = moving;
        moving = null;
        if (m.ok && m.ticket) {
          const spot = lastSources.find((s) => s.node === m.node);
          // A move takes the tag line along (the server keeps it on the source).
          const from = moved ? mine.find((x) => x.ticket === moved)?.node : undefined;
          const look = moved ? mine.find((x) => x.ticket === moved)?.look : undefined;
          const old = moved ? mine.find((x) => x.ticket === moved) : undefined;
          const picWith = old?.pic ? { pic: old.pic, picSent: old.picSent, picState: old.picState } : {};
          const carried = from === undefined ? "" : (shownMotto.get(from) ?? "");
          if (moved) forget(moved);
          else used++;
          const placed: Stored = { ticket: m.ticket, node: m.node, since: Date.now(), ...(spot ? { ll: spot.ll } : {}), ...(m.keys?.length ? { keys: m.keys } : {}), ...(look ? { look } : {}), ...picWith };
          mine.push(placed);
          save(mine);
          redeemSoon(placed.ticket);
          if (carried) shownMotto.set(m.node, carried);
          toast(name(moved ? "moved" : "placed"), 6000);
          focus(m.node);
          if (!carried) offerMotto(placed);
        } else if (m.ok && m.topup) {
          const own = mine.find((x) => x.node === m.node);
          if (own) {
            if (m.keys?.length) own.keys = [...keysOf(own), ...m.keys];
            const full = lastSources.find((s) => s.node === m.node)?.full;
            if (own.seen && full) own.seen = toppedUp(own.seen, full);
            save(mine);
            redeemSoon(own.ticket);
          }
          toast(name("topped") + (m.keys?.length ? `. ${t("perm.key.new")}` : ""), m.keys?.length ? 7000 : undefined);
        } else if (m.reason === "slot") {
          // Slots taken by tickets this device doesn't have (new phone, cleared browser).
          void ask(name("release.confirm")).then((yes) => yes && net.send({ t: "release", tickets: mine.map((x) => x.ticket) }));
        } else {
          const why: Record<string, string> = {
            near: "perm.near",
            range: "claim.range",
            cooldown: "claim.cooldown",
            moving: "perm.moving",
            notclaim: "perm.notclaim",
          };
          toast(t((why[m.reason ?? ""] ?? "perm.failed") as Key, { m: gap }));
        }
      } else if (m.t === "kept") {
        asked.delete(m.ticket);
        const own = mine.find((x) => x.ticket === m.ticket);
        if (m.state === "standing") {
          if (own) {
            if (m.node !== undefined) own.node = m.node;
            if (m.emblem && m.emblem !== own.emblem) toast(t("perm.emblem.got", { name: m.emblem }), 7000);
            if (m.emblem) own.emblem = m.emblem;
            else delete own.emblem;
            // Sent in a while ago and not there: refused (and deleted).
            // Approved before: it got lost (no refusal), and can be sent again.
            if (own.picSent && m.image === "none" && Date.now() - own.picSent > 120_000) own.picState = own.picState === "approved" || own.picState === "lost" ? "lost" : "refused";
            else if (own.picSent && (m.image === "pending" || m.image === "approved")) {
              if (m.image === "approved" && own.picState !== "approved") toast(t("perm.pic.approved"), 7000);
              own.picState = m.image;
            }
            if (m.look) own.seen = { ...m.look, at: Date.now() };
            if (m.points > 0) own.got = (own.got ?? 0) + m.points;
            save(mine);
          }
          if (m.points > 0) toast(name("points") + plus(m.points), 5000);
        } else {
          const g: Gone = { name: own ? label(own) : name("one"), side: faction ?? "fire", by: m.by, since: own?.since, at: Date.now(), ...(own?.emblem ? { emblem: own.emblem } : {}) };
          if (m.state === "fallen") toast(takenText(g) + plus(m.points), 7000);
          if (own) {
            if (m.state === "fallen") {
              gone = [g, ...gone].slice(0, GONE_MAX);
              saveJson(GONE_KEY(), gone);
            }
            forget(m.ticket);
            used = Math.max(0, used - 1);
          }
        }
      } else if (m.t === "motto") {
        if (!m.ok) chosen.delete(m.node);
        toast(t(m.ok ? "perm.motto.set" : m.reason === "locked" ? "perm.motto.locked" : "perm.failed"));
      } else if (m.t === "look") {
        const c = choosing.get(m.node);
        if (!m.ok) {
          choosing.delete(m.node);
          const own = mine.find((x) => x.node === m.node);
          if (c && own) {
            own.look = c.was;
            save(mine);
          }
          toast(t(m.reason === "locked" ? "perm.look.locked" : "perm.failed"));
        }
      } else if (m.t === "image") {
        const own = mine.find((x) => x.node === m.node);
        if (!m.ok) toast(t(m.reason === "soon" ? "perm.pic.soon" : "perm.failed"));
        else if (own?.pic && (!own.picState || own.picState === "lost")) {
          own.picSent = Date.now();
          own.picState = "pending";
          save(mine);
          toast(t("perm.pic.pending"), 7000);
        }
      } else if (m.t === "gift") {
        if (m.ok && m.key) showGift(region, m.key);
        else toast(t(m.reason === "soon" ? "gift.soon" : "perm.failed"));
      } else if (m.t === "link") {
        const p = pendingLink;
        pendingLink = null;
        // The key went with the link (or was no good any more).
        if (p?.b && p.key && (m.ok || m.reason === "nokey")) {
          p.b.keys = keysOf(p.b).filter((k) => k !== p.key);
          save(mine);
        }
        if (m.ok && p) {
          // A far link of either end goes (one link per source).
          const moved = [p.a, p.b].find((x) => x?.far)?.far?.name;
          for (const x of [p.a, p.b]) {
            if (x?.far) {
              setFarThere(x.far.region, x.far.key, null);
              delete x.far;
            }
          }
          if (p.b) {
            // Old partners of either end are on their own again.
            for (const x of mine) if (x.link === p.a.ticket || x.link === p.b.ticket) delete x.link;
            p.a.link = p.b.ticket;
            p.b.link = p.a.ticket;
          } else {
            for (const x of mine) if (x.link === p.a.ticket) delete x.link;
            delete p.a.link;
          }
          save(mine);
          drawLinks();
          toast(p.b && moved ? t("perm.link.moved", { city: moved }) : t(p.b ? "perm.link.set" : "perm.link.off"), 6000);
        } else toast(t(m.reason === "nokey" ? "perm.link.nokey" : m.reason === "range" ? "perm.link.range" : "perm.failed"), 7000);
      } else if (m.t === "released") {
        if (m.ok) {
          used = mine.length;
          toast(t("perm.released"));
        } else toast(t("perm.release.wait"));
      }
      drawList();
    },
    /** The own image of the source at `node`, if this device has one. */
    pic: (node: number) => {
      const p = pics ? mine.find((m) => m.node === node)?.pic : undefined;
      return isPic(p) ? p : undefined;
    },
    /** Button state from the position and the sources around. */
    update(me: [number, number] | null, sources: PermSrc[], f: Faction | null) {
      faction = f;
      // Own permanent source newly in a ring: tell the owner once.
      for (const s of sources) {
        const own = s.kind === "keep" && mine.some((m) => m.node === s.node);
        if (own && s.sieged && !sieged.has(s.node)) toast(t(`perm.sieged.${s.faction}` as Key), 7000);
      }
      sieged = new Set(sources.filter((s) => s.sieged).map((s) => s.node));
      lastSources = sources;
      lastMe = me;
      for (const [node, v] of chosen) if ((sources.find((s) => s.node === node)?.motto ?? "") === v) chosen.delete(node);
      // The list is drawn before the sources come: redraw when a tag line shows up or changes.
      let changed = false;
      for (const s of sources) {
        if (s.kind !== "keep" || !mine.some((m) => m.node === s.node)) continue;
        const v = s.motto ?? "";
        if (shownMotto.get(s.node) !== v) {
          shownMotto.set(s.node, v);
          changed = true;
        }
      }
      for (const s of sources) {
        const own = s.kind === "keep" ? mine.find((m) => m.node === s.node) : undefined;
        if (!own) continue;
        if ((own.crest ?? 0) !== (s.crest ?? 0)) {
          own.crest = s.crest ?? 0;
          save(mine);
          changed = true;
        }
        const c = choosing.get(s.node);
        if (c?.look === (s.look ?? 0)) choosing.delete(s.node);
        else if (c) continue;
        if ((own.look ?? 0) === (s.look ?? 0)) continue;
        own.look = s.look ?? 0;
        save(mine);
        changed = true;
      }
      if (changed) drawList();
      drawLinks();
      action = null;
      let label = "";
      if (on && me && f) {
        const near = (s: PermSrc) => distM(me, s.ll) <= radiusM();
        const own = mine
          .map((m) => ({ m, s: sources.find((s) => s.node === m.node && s.kind === "keep") }))
          .find((x) => x.s && near(x.s));
        if (own?.s && own.s.until - Date.now() < own.s.full * 500) {
          // Own permanent source in reach and half faded: top it up.
          action = { node: own.s.node, kind: "topup", ticket: own.m.ticket };
        } else if (!own) {
          // The latest own claim in reach (the one just made, not an older
          // one nearer by), away from other permanent sources.
          const keeps = sources.filter((s) => s.kind === "keep");
          const spot = sources
            // Not on or next to a natural source (the server says which: `nokeep`).
            .filter((s) => s.mine && s.faction === f && (s.kind === "" || s.kind === "cut") && !s.nokeep && near(s))
            .filter((s) => keeps.every((k) => distM(k.ll, s.ll) >= gap))
            .sort((a, b) => b.until - a.until)[0];
          const free = max() - Math.max(used, mine.length);
          if (spot && free > 0) {
            action = { node: spot.node, kind: "place" };
            label = `${name("place")} (${t("perm.free", { n: free })})`;
          } else if (spot && mine.length) action = { node: spot.node, kind: "move" };
          else if (spot) action = { node: spot.node, kind: "place" }; // the server asks to free a slot
        }
      }
      btn.hidden = !action || firstVisit;
      if (action) {
        btn.className = faction ?? "";
        btn.textContent = label || name(action.kind);
      }
    },
  };
}

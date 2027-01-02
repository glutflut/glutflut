// Finds (server: crates/server/src/finds.rs): named places a claim nearby
// uncovers. Found ones show on the map and in the album (ranking page); the
// collect switch is in the profile. The first find asks whether to collect
// them (opt-in, stored without times).
import * as maplibregl from "maplibre-gl";
import { badgeLabel, nameFind } from "./badges";
import { lang, t, type Key } from "./i18n";
import { pickLang, showStory } from "./story";
import type { FindItem, Net } from "./net";
import { confirmAdult, onAdult } from "./consent";
import { $, mark } from "./page";
import { cardOpen, whenFree } from "./cards";
import { KEYS, load, save } from "./store";
import { ask as question } from "./ask";
import { figure, mediaFor, preloadMedia, type Media } from "./media";

const COLOR: Record<string, string> = {
  fountains: "#4dabf7",
  trees: "#51cf66",
  gates: "#ff922b",
  views: "#ffd43b",
  art: "#da77f2",
  stones: "#ced4da",
};
/** Which element a collection belongs to (the animation). */
const ELEMENT: Record<string, "fire" | "water"> = { fountains: "water", trees: "water", gates: "fire" };

const collName = (c: string) => t(`finds.c.${c}` as Key);
/** Boundary stones are named by number in OSM. */
const findName = (f: FindItem) => (f.c === "stones" && /^\d/.test(f.name) ? t("finds.stone", { name: f.name }) : f.name);

function asked(): boolean {
  return load(KEYS.findsAsked) === "1";
}

export function setupFinds(map: maplibregl.Map, net: Net, toast: (text: string, ms?: number) => void) {
  let collect = false;
  let totals: Record<string, number> = {};
  const known = new Map<number, FindItem>();

  map.addSource("finds", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "finds",
    type: "circle",
    source: "finds",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 3, 17, 7],
      "circle-color": ["get", "color"],
      "circle-stroke-color": "#16181d",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: "finds-label",
    type: "symbol",
    source: "finds",
    minzoom: 16,
    layout: {
      "text-field": ["get", "name"],
      "text-font": ["Noto Sans Medium"],
      "text-size": 12,
      "text-offset": [0, 1.1],
      "text-anchor": "top",
      "text-optional": true,
    },
    paint: { "text-color": "#f1f3f5", "text-halo-color": "#16181d", "text-halo-width": 1.5 },
  });

  function redraw() {
    (map.getSource("finds") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [...known.values()].map((f) => ({
        type: "Feature",
        properties: { name: findName(f), color: COLOR[f.c] ?? "#fff" },
        geometry: { type: "Point", coordinates: [f.lon, f.lat] },
      })),
    });
  }

  function album() {
    ($("collect") as HTMLInputElement).checked = collect;
    // Every collection with something playing or found (sizes from the server
    // include found ones that no longer play, e.g. a past campaign's letters).
    const sizes: Record<string, number> = { ...totals };
    const mineOf: Record<string, number> = {};
    for (const f of known.values()) mineOf[f.c] = (mineOf[f.c] ?? 0) + 1;
    for (const [c, n] of Object.entries(mineOf)) sizes[c] = Math.max(sizes[c] ?? 0, n);
    const any = Object.keys(sizes).length > 0;
    $("album").hidden = !any;
    $("collect-row").hidden = $("collect-note").hidden = !any;
    $("album-off").hidden = collect;
    const list = $("finds-list");
    list.replaceChildren(
      ...Object.entries(sizes)
        .sort((a, b) => collName(a[0]).localeCompare(collName(b[0])))
        .map(([c, of]) => {
          const mine = [...known.values()].filter((f) => f.c === c);
          const color = COLOR[c] ?? "#fff";
          const li = document.createElement("li");
          li.className = "coll";
          // Name, bar and count in the collection's colour.
          const head = document.createElement("div");
          head.className = "coll-head";
          const name = Object.assign(document.createElement("b"), { textContent: collName(c) });
          name.style.color = color;
          const count = Object.assign(document.createElement("span"), { className: "coll-n", textContent: `${mine.length}/${of}` });
          if (mine.length === of) count.classList.add("full");
          head.append(name, count);
          const bar = Object.assign(document.createElement("div"), { className: "coll-bar" });
          const fill = document.createElement("span");
          fill.style.width = `${of ? (100 * mine.length) / of : 0}%`;
          fill.style.background = color;
          bar.append(fill);
          li.append(head, bar);
          if (!mine.length) return li;
          // Names; each opens its card again (image, and a letter's text).
          const names = Object.assign(document.createElement("div"), { className: "coll-names" });
          mine
            .sort((a, b) => findName(a).localeCompare(findName(b)))
            .forEach((f, i) => {
              if (i) names.append(", ");
              const b = document.createElement("button");
              b.className = f.text ? "find-letter" : "find-again";
              b.textContent = findName(f);
              b.onclick = () => {
                ($("board-close") as HTMLButtonElement).click();
                if (f.text) return letter(f, null);
                show({ cls: ELEMENT[f.c] ?? "other", kicker: t("finds.found"), name: findName(f), line: collName(f.c), ask: false, note: false, media: ["find", String(f.id)], find: f.id });
              };
              names.append(b);
            });
          li.append(names);
          return li;
        }),
    );
  }

  /** Cards waiting to hear who carries a find's emblem. */
  const asking = new Map<number, ((line: string | null) => void)[]>();
  /** The line about a find's emblem; null without an answer (an older server,
   * emblems off). */
  function emblemLine(id: number): Promise<string | null> {
    return new Promise((done) => {
      asking.set(id, [...(asking.get(id) ?? []), done]);
      net.send({ t: "emblem", find: id });
      setTimeout(() => done(null), 5000);
    });
  }

  /** Rings (and sparks for fire) at the place, gone after a moment. */
  function burst(f: FindItem) {
    const el = document.createElement("div");
    el.className = `find-burst ${ELEMENT[f.c] ?? "other"}`;
    for (let i = 0; i < 3; i++) el.append(document.createElement("span"));
    const m = new maplibregl.Marker({ element: el }).setLngLat([f.lon, f.lat]).addTo(map);
    setTimeout(() => m.remove(), 2600);
  }

  // Several at once (a fountain with a sculpture, a badge): one card after the other.
  interface Card {
    cls: string;
    kicker: string;
    name: string;
    line: string;
    /** Ask to collect (first find, not collecting). */
    ask: boolean;
    /** "For this visit only". */
    note: boolean;
    /** Its image, if the city gave it one. */
    media?: [Media["kind"], string];
    /** A find: who carries its emblem is asked when shown. */
    find?: number;
  }
  const queue: Card[] = [];
  let cardTimer = 0;
  let cardNo = 0;
  /** A letter to read once the find card (with its question) is closed. */
  let after: (() => void) | null = null;
  /** A card waits for another card (story, sheet) to close. */
  let waiting = false;
  preloadMedia();
  function hideCard() {
    clearTimeout(cardTimer);
    $("find-card").hidden = true;
    const read = after;
    after = null;
    if (read) return read();
    const next = queue.shift();
    if (next) setTimeout(() => show(next), 300);
  }
  /** A find's text (a letter, a diary page) as a story card. */
  function letter(f: FindItem, line: string | null) {
    const text = pickLang(f.text, lang);
    if (!text) return;
    showStory(
      { cls: ELEMENT[f.c] ?? "badge", kicker: t("finds.found"), title: findName(f), line: line ?? undefined, text, media: ["find", String(f.id)], more: () => emblemLine(f.id) },
      () => {
        const next = queue.shift();
        if (next) setTimeout(() => show(next), 300);
      },
    );
  }
  function card(f: FindItem, n: number, of: number, stored: boolean, together?: number) {
    const ask = !stored && !collect && !asked();
    const progress = t("finds.progress", { coll: collName(f.c), n, of });
    // A shared find: this one helped reveal it.
    const line = together ? `${t("finds.together", { n: together })} ${progress}` : progress;
    // A letter: read it right away; after the question to collect, if that is due.
    if (f.text && !ask) return letter(f, line);
    // Another find asks already: only the letter, after that card.
    if (f.text && (!$("find-card").hidden || waiting)) {
      const before = after;
      after = () => {
        before?.();
        letter(f, line);
      };
      return;
    }
    if (f.text) after = () => letter(f, line);
    show({
      cls: ELEMENT[f.c] ?? "other",
      kicker: t("finds.found"),
      name: findName(f),
      line,
      ask,
      note: !ask && !stored && !collect,
      media: ["find", String(f.id)],
      find: f.id,
    });
  }
  function show(c: Card) {
    const box = $("find-card");
    if (!box.hidden || waiting) {
      queue.push(c);
      return;
    }
    // Not over a story card, the welcome or the rating sheet.
    if (cardOpen("find-card")) {
      waiting = true;
      return whenFree("find-card", () => {
        waiting = false;
        show(c);
      });
    }
    const ask = c.ask && !collect && !asked();
    box.className = `card ${c.cls}`;
    $("find-kicker").textContent = c.kicker;
    $("find-name").textContent = c.name;
    $("find-progress").textContent = c.line;
    $("find-ask").hidden = !ask;
    $("find-note").hidden = !c.note || collect;
    const slot = $("find-media");
    slot.replaceChildren();
    const shown = ++cardNo;
    if (c.media)
      void mediaFor(...c.media).then((m) => {
        if (m && shown === cardNo) slot.append(figure(m));
      });
    const em = $("find-emblem");
    em.hidden = true;
    if (c.find !== undefined)
      void emblemLine(c.find).then((line) => {
        if (!line || shown !== cardNo) return;
        em.textContent = line;
        em.hidden = false;
      });
    box.hidden = false;
    // Restart the pop-in animation.
    box.style.animation = "none";
    void box.offsetWidth;
    box.style.animation = "";
    clearTimeout(cardTimer);
    // Long enough to notice while walking; a tap closes it sooner.
    if (!ask) cardTimer = window.setTimeout(hideCard, 12_000);
  }

  const answer = async (yes: boolean) => {
    save(KEYS.findsAsked, "1");
    if (yes && (await confirmAdult())) {
      collect = true;
      net.send({ t: "collect", on: true });
    }
    hideCard();
  };
  $("find-yes").onclick = () => answer(true);
  $("find-no").onclick = () => answer(false);
  $("find-card").onclick = (e) => {
    // Credit links open; a tap elsewhere closes.
    if (!(e.target as HTMLElement).closest("button, a") && $("find-ask").hidden) hideCard();
  };
  // The album's button switches collecting on (same consent as the switch).
  $("album-on").onclick = async () => {
    if (collect || !(await confirmAdult())) return;
    net.send({ t: "collect", on: true });
  };
  ($("collect") as HTMLInputElement).onchange = async (e) => {
    const box = e.target as HTMLInputElement;
    const on = box.checked;
    // Stays as it was until answered.
    box.checked = !on;
    if (on ? !(await confirmAdult()) : !(await question(t("finds.off.confirm")))) return;
    box.checked = on;
    net.send({ t: "collect", on });
  };

  // No longer 16 or older (unticked): consent gone, finds deleted.
  onAdult((on) => {
    if (!on && collect) {
      collect = false;
      net.send({ t: "collect", on: false });
    }
  });

  return {
    /** A card like a find's (campaign results). */
    notice(cls: string, kicker: string, name: string, line: string, media?: [Media["kind"], string]) {
      show({ cls, kicker, name, line, ask: false, note: false, media });
    },
    onFinds(m: { collect: boolean; items: FindItem[]; totals: Record<string, number> }) {
      collect = m.collect;
      totals = m.totals;
      known.clear();
      for (const f of m.items) {
        known.set(f.id, f);
        nameFind(f.id, findName(f));
      }
      redraw();
      album();
    },
    onFind(m: FindItem & { n: number; of: number; stored: boolean; together?: number }) {
      known.set(m.id, m);
      nameFind(m.id, findName(m));
      redraw();
      album();
      burst(m);
      card(m, m.n, m.of, m.stored, m.together);
      navigator.vibrate?.([80, 60, 80, 60, 160]);
    },
    onEmblem(m: { find: number; faction?: "fire" | "water"; days?: number }) {
      const since = m.days === undefined ? "" : ` · ${m.days ? t("finds.emblem.days", { n: m.days }) : t("finds.emblem.today")}`;
      const line = m.faction ? t(`finds.emblem.${m.faction}`) + since : t("finds.emblem.free");
      for (const done of asking.get(m.find) ?? []) done(line);
      asking.delete(m.find);
    },
    /** A shared find was revealed by others: now anyone can find it. */
    onRevealed(m: { name: string; c: string; n: number }) {
      show({ cls: ELEMENT[m.c] ?? "other", kicker: t("finds.revealed.kicker"), name: m.name, line: t("finds.revealed", { n: m.n }), ask: false, note: false });
    },
    /** The line for a find nearby (shown in the hotspot pill). */
    nearText(c: string, m: number) {
      return `${t(`finds.near.${c}` as Key)} ${t("finds.near.dist", { m })}`;
    },
    onBadge(badge: string) {
      // Small ones (claims, streaks, days) as a line; levels, full collections
      // and chapter wins as a card.
      if (!/^(level-|coll:|chapter-win:)/.test(badge)) return toast(`🏅 ${t("badge.new")} ${badgeLabel(badge)}`, 3500);
      if (badge.startsWith("level-")) mark("level-card");
      show({ cls: "badge", kicker: t("badge.new"), name: badgeLabel(badge), line: "", ask: false, note: false });
      navigator.vibrate?.([30, 40, 30, 40, 60]);
    },
  };
}

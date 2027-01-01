// Admin page, tab "Kampagnen": campaigns of many regions (server: network.rs),
// beside each city's own chapters. Like the notices (admin-broadcasts.ts) one
// campaign is the same row with the same id on every shard it concerns.
import { type Aim, type Ctx, freshId, local, targetFields, type Target } from "./admin-target";
import { NAMES } from "./lang";

type Names = Record<string, { title: string; text: string }>;
type Part = "intro" | "fire" | "water" | "tie";
type Story = Record<string, Partial<Record<Part, string>>>;
type Item = Aim & {
  id: number; names: Names; story: Story | null; goal: keyof typeof GOAL; target: number; thread_m: number | null; starts: number; ends: number;
  status: "draft" | "published"; by: string; played: number; fire: number; water: number; out: string[];
};
type Merged = Item & { on: string[] };

const PATH = "/api/ops/network";
/** Regions with this tag stay out unless listed (server: OWN). */
const OWN = "own-campaigns";
const LEAST = { claims: 50, points: 500, thread: 300, threadtime: 120 };
const REQUIRED = ["de", "en"];
const OTHER = Object.keys(NAMES).filter((l) => !REQUIRED.includes(l));
const PARTS: [Part, string][] = [["intro", "Einleitung"], ["fire", "Ende, wenn Feuer gewinnt"], ["water", "Ende, wenn Wasser gewinnt"], ["tie", "Ende bei Gleichstand"]];
const GOAL = { claims: "Eroberungen", points: "Punkte", thread: "längster Faden (m)", threadtime: "Faden halten (Minuten)" };
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(`nc-${id}`) as T;
const val = (id: string) => $<HTMLInputElement>(id).value.trim();
const num = (n: number) => n.toLocaleString("de");

let ctx: Ctx;
let target: Target;
let items: Merged[] = [];
let editing: Merged | null = null;
/** The id of a new one: kept until it is saved everywhere. */
let newId = 0;

export async function loadNetwork() {
  const lists = await Promise.all(ctx.shards().map(async (s) => [s.shard, s.ok ? await ctx.get<{ items: Item[] }>(s.shard, PATH) : null] as const));
  const by = new Map<number, Merged>();
  for (const [shard, l] of lists)
    for (const x of l?.items ?? []) {
      const m = by.get(x.id);
      if (!m) {
        by.set(x.id, { ...x, on: [shard] });
        continue;
      }
      m.on.push(shard);
      m.played += x.played;
      m.fire += x.fire;
      m.water += x.water;
      m.out.push(...x.out);
      // Published on one shard only: still to be saved on the others.
      if (x.status === "draft") m.status = "draft";
    }
  items = [...by.values()].sort((a, b) => b.starts - a.starts);
}

export function renderNetwork() {
  const now = Date.now() / 1000;
  $("badge").textContent = items.some((x) => x.status === "published" && x.starts <= now && x.ends > now) ? "●" : "";
  $("list").innerHTML = items.length
    ? `<tr><th>Kampagne</th><th>Für</th><th>Zeitraum</th><th>Ziel je Seite</th><th>Stand</th><th>von</th><th></th></tr>` +
      items
        .map((x) => {
          const n = x.names.de ?? Object.values(x.names)[0];
          const over = x.ends <= now;
          const state = over ? ctx.tag("vorbei") : x.status === "draft" ? ctx.tag("Entwurf") : x.starts <= now ? ctx.tag("läuft", "ok") : ctx.tag("geplant");
          const lacks = over || x.scope === "shard" ? [] : target.needed(x, x.on[0]).filter((s) => !x.on.includes(s));
          const warn = lacks.length ? `<div class="bc-lacks">fehlt auf ${ctx.esc(lacks.join(", "))}: bearbeiten und noch einmal speichern</div>` : "";
          const race = x.starts <= now && x.status === "published" ? `<div class="slug">${num(x.played)} Region${x.played === 1 ? "" : "en"} dabei, Feuer ${num(x.fire)} : Wasser ${num(x.water)}</div>` : "";
          const names = new Map(ctx.regions().map((r) => [r.slug, r.name]));
          const out = x.out.length ? `<div class="slug">ohne ${ctx.esc(x.out.map((r) => names.get(r) ?? r).join(", "))}</div>` : "";
          return `<tr${over ? ' class="done"' : ""}><td class="text"><b>${ctx.esc(n?.title ?? "")}</b><div class="slug">${ctx.esc(n?.text ?? "")}</div></td><td>${target.label(x, x.on)}${out}</td><td>${ctx.when(x.starts)}<div class="slug">bis ${ctx.when(x.ends)}</div></td><td>${GOAL[x.goal]}<div class="slug">${x.goal === "threadtime" ? `${num(x.target)} ab ${num(x.thread_m ?? 0)} m` : `mindestens ${num(x.target)}`}</div></td><td>${state}${race}${warn}</td><td>${ctx.esc(x.by)}</td><td><button data-nc-edit="${x.id}">Bearbeiten</button> <button data-nc-del="${x.id}">Löschen</button></td></tr>`;
        })
        .join("")
    : `<tr><td class="empty">Keine Kampagnen für mehrere Regionen.</td></tr>`;
}

// --- form -------------------------------------------------------------------

function open(x: Merged | null) {
  editing = x;
  newId = freshId();
  $("title").textContent = x ? "Kampagne bearbeiten" : "Neue Kampagne";
  const field = (l: string) => {
    const name = NAMES[l as keyof typeof NAMES];
    const need = REQUIRED.includes(l) ? "Pflicht, " : "";
    const n = x?.names[l];
    const parts = PARTS.map(([p, label]) => `<label>${label}<textarea id="nc-${l}-${p}" maxlength="1500">${ctx.esc(x?.story?.[l]?.[p] ?? "")}</textarea></label>`).join("");
    return `<label>${name}: Titel (${need}höchstens 60 Zeichen)<input id="nc-${l}-title" maxlength="60" value="${ctx.esc(n?.title ?? "")}" /></label><label>${name}: Text (${need}höchstens 240 Zeichen)<textarea id="nc-${l}-text" maxlength="240">${ctx.esc(n?.text ?? "")}</textarea></label><details${x?.story?.[l] ? " open" : ""}><summary>${name}: Geschichte (optional)</summary><div class="bc-texts">${parts}</div></details>`;
  };
  $("main").innerHTML = REQUIRED.map(field).join("");
  $("other").innerHTML = OTHER.map(field).join("");
  $<HTMLDetailsElement>("more").open = OTHER.some((l) => x?.names[l]?.title);
  const goal = $<HTMLSelectElement>("goal");
  goal.value = x?.goal ?? "claims";
  $<HTMLInputElement>("target").value = String(x?.target ?? LEAST.claims);
  $<HTMLInputElement>("thread-m").value = String(x?.thread_m ?? 300);
  drawGoal();
  // Two weeks ahead, so the cities' editors see it in time.
  const day = new Date();
  day.setDate(day.getDate() + 14);
  day.setHours(10, 0, 0, 0);
  const at = day.getTime() / 1000;
  $<HTMLInputElement>("starts").value = local(x?.starts ?? at);
  $<HTMLInputElement>("ends").value = local(x?.ends ?? at + 7 * 86_400);
  target.open(x, x?.on);
  // Running: only the texts.
  const fixed = !!x && x.status === "published" && x.starts <= Date.now() / 1000;
  $<HTMLFieldSetElement>("fixed").disabled = fixed;
  $("fixed-note").hidden = !fixed;
  $("draft").hidden = x?.status === "published";
  $("error").textContent = "";
  $("form").hidden = false;
  $("de-title").focus();
}

/** Threadtime also asks for the length. */
function drawGoal() {
  const g = $<HTMLSelectElement>("goal").value;
  $("thread-field").hidden = g !== "threadtime";
  $("goal-note").textContent = {
    thread: "Meter, die zählen: von jeder Person höchstens 300, mehr geht nur gemeinsam. Städte mit längeren Fäden bekommen mehr.",
    threadtime: "Minuten insgesamt, in denen der längste Faden der Seite mindestens so lang ist. Überall gleich; ab 300 m braucht es mehrere Personen.",
  }[g] ?? "Belebte Regionen bekommen mehr: ein Fünftel über dem, was eine Seite dort sonst in der Zeit schafft.";
}

async function save(publish: boolean) {
  const err = (s: string) => ($("error").textContent = s);
  err("");
  const names: Names = {};
  const story: Story = {};
  for (const l of [...REQUIRED, ...OTHER]) {
    const x = { title: val(`${l}-title`), text: val(`${l}-text`) };
    const parts = Object.fromEntries(PARTS.map(([p]) => [p, val(`${l}-${p}`)]).filter(([, v]) => v));
    const any = !!Object.keys(parts).length;
    if ((!x.title || !x.text) && (x.title || x.text || any || REQUIRED.includes(l))) return err(`Titel und Text fehlen: ${NAMES[l as keyof typeof NAMES]}`);
    if (x.title) names[l] = x;
    if (any) story[l] = parts;
  }
  if (Object.keys(story).length && !story.en) return err("Die Geschichte braucht auch ihren englischen Text.");
  const none = target.error();
  if (none) return err(none);
  // A running one keeps its times to the second (the fields know only minutes).
  const fixed = $<HTMLFieldSetElement>("fixed").disabled;
  const time = (id: "starts" | "ends") => (fixed ? editing![id] : new Date(val(id)).getTime() / 1000);
  const [starts, ends] = [time("starts"), time("ends")];
  if (!(ends > starts)) return err("Das Ende liegt nicht nach dem Beginn.");
  const t = target.chosen();
  const shard = target.shard();
  const to = target.needed(t, shard);
  const n = target.hits(t, shard).length;
  const what = publish ? "veröffentlichen" : "als Entwurf speichern";
  if (!confirm(`„${names.de.title}“ für ${n} aktive Region${n === 1 ? "" : "en"} (${to.join(", ")}) ${what}?`)) return;
  const id = editing?.id ?? newId;
  const body = { id, ...t, names, story: Object.keys(story).length ? story : null, goal: $<HTMLSelectElement>("goal").value, target: Number(val("target")), thread_m: $<HTMLSelectElement>("goal").value === "threadtime" ? Number(val("thread-m")) : null, starts, ends, publish };
  const buttons = [$<HTMLButtonElement>("draft"), $<HTMLButtonElement>("publish")];
  for (const b of buttons) b.disabled = true;
  // Shards it no longer concerns lose it.
  const off = (editing?.on ?? []).filter((s) => !to.includes(s));
  const jobs = [...to.map((s) => [s, body] as const), ...off.map((s) => [s, { delete: id }] as const)];
  const fails = (await Promise.all(jobs.map(async ([s, b]) => [s, await ctx.post(s, PATH, b)] as const))).filter(([, e]) => e);
  for (const b of buttons) b.disabled = false;
  await loadNetwork();
  renderNetwork();
  // Saved on some shards only: the form stays, the same id is tried again.
  if (fails.length) {
    editing = items.find((x) => x.id === id) ?? editing;
    return err(`Nicht überall gespeichert, bitte noch einmal: ${fails.map(([s, e]) => `${s}: ${e}`).join(" · ")}`);
  }
  $("form").hidden = true;
  editing = null;
}

async function remove(x: Merged) {
  const race = x.fire + x.water > 0 ? " Die Stände aller Regionen gehen verloren." : "";
  if (!confirm(`Kampagne „${x.names.de?.title ?? x.id}“ überall löschen?${race}`)) return;
  const fails = (await Promise.all(x.on.map(async (s) => [s, await ctx.post(s, PATH, { delete: x.id })] as const))).filter(([, e]) => e);
  ctx.msg(fails.map(([s, e]) => `Kampagne ${s}: ${e}`).join(" · "));
  if (editing?.id === x.id) {
    $("form").hidden = true;
    editing = null;
  }
  await loadNetwork();
  renderNetwork();
}

export function initNetwork(c: Ctx) {
  ctx = c;
  target = targetFields("nc", c, (r, scope) => !r.tags.includes(OWN) && (scope === "tags" || !r.tags.includes("indoor")));
  $("new").onclick = () => open(null);
  $("cancel").onclick = () => {
    $("form").hidden = true;
    editing = null;
  };
  $("form").addEventListener("submit", (e) => {
    e.preventDefault();
    void save(true);
  });
  $("draft").onclick = () => void save(false);
  $("goal").onchange = () => {
    const g = $<HTMLSelectElement>("goal").value as keyof typeof LEAST;
    if (Object.values(LEAST).map(String).includes(val("target"))) $<HTMLInputElement>("target").value = String(LEAST[g]);
    drawGoal();
  };
  $("list").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    const x = items.find((i) => String(i.id) === (b?.dataset.ncEdit ?? b?.dataset.ncDel));
    if (!x) return;
    if (b!.dataset.ncEdit) open(x);
    else void remove(x);
  });
}

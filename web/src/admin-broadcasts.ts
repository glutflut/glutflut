// Admin page, tab "Meldungen": notices for many regions (server:
// broadcasts.rs) — all, one shard's, a chosen list, or those with a tag. One
// notice is the same row with the same id on every shard it concerns, so the
// app shows it once; this page writes it to each and merges the lists by id.
import { type Aim, type Ctx, freshId, local, targetFields, type Target } from "./admin-target";
import { NAMES } from "./lang";

type Names = Record<string, { title: string; text: string }>;
type Item = Aim & { id: number; names: Names; url: string; starts: number; ends: number; by: string };
type Merged = Item & { on: string[] };
const PATH = "/api/ops/broadcasts";
const REQUIRED = ["de", "en"];
const OTHER = Object.keys(NAMES).filter((l) => !REQUIRED.includes(l));
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const val = (id: string) => $<HTMLInputElement>(id).value.trim();

let ctx: Ctx;
let target: Target;
let items: Merged[] = [];
let editing: Merged | null = null;
/** The id of a new notice: kept until it is saved everywhere, so a second try doesn't double it. */
let newId = 0;

export async function loadBroadcasts() {
  const lists = await Promise.all(ctx.shards().map(async (s) => [s.shard, s.ok ? await ctx.get<{ items: Item[] }>(s.shard, PATH) : null] as const));
  const by = new Map<number, Merged>();
  for (const [shard, l] of lists)
    for (const x of l?.items ?? []) {
      const m = by.get(x.id);
      if (m) m.on.push(shard);
      else by.set(x.id, { ...x, on: [shard] });
    }
  items = [...by.values()].sort((a, b) => b.starts - a.starts);
}

export function renderBroadcasts() {
  const now = Date.now() / 1000;
  $("badge-bc").textContent = items.some((x) => x.starts <= now && x.ends > now) ? "●" : "";
  $("bc-list").innerHTML = items.length
    ? `<tr><th>Meldung</th><th>Für</th><th>Zeitraum</th><th>Stand</th><th>von</th><th></th></tr>` +
      items
        .map((x) => {
          const n = x.names.de ?? Object.values(x.names)[0];
          const over = x.ends <= now;
          const state = over ? ctx.tag("vorbei") : x.starts <= now ? ctx.tag("läuft", "ok") : ctx.tag("geplant");
          const lacks = over || x.scope === "shard" ? [] : target.needed(x, x.on[0]).filter((s) => !x.on.includes(s));
          const warn = lacks.length ? `<div class="bc-lacks">fehlt auf ${ctx.esc(lacks.join(", "))}: bearbeiten und noch einmal speichern</div>` : "";
          return `<tr${over ? ' class="done"' : ""}><td class="text"><b>${ctx.esc(n?.title ?? "")}</b>${n?.text ? `<div class="slug">${ctx.esc(n.text)}</div>` : ""}${x.url ? `<div class="slug">${ctx.esc(x.url)}</div>` : ""}</td><td>${target.label(x, x.on)}</td><td>${ctx.when(x.starts)}<div class="slug">bis ${ctx.when(x.ends)}</div></td><td>${state}${warn}</td><td>${ctx.esc(x.by)}</td><td><button data-bc-edit="${x.id}">Bearbeiten</button> <button data-bc-del="${x.id}">Löschen</button></td></tr>`;
        })
        .join("")
    : `<tr><td class="empty">Keine Meldungen für mehrere Regionen.</td></tr>`;
}

// --- form -------------------------------------------------------------------

function open(x: Merged | null) {
  editing = x;
  newId = freshId();
  $("bc-title").textContent = x ? "Meldung bearbeiten" : "Neue Meldung";
  const field = (l: string) => {
    const n = x?.names[l];
    const need = REQUIRED.includes(l) ? "Pflicht, " : "";
    return `<label>${NAMES[l as keyof typeof NAMES]}: Titel (${need}höchstens 60 Zeichen)<input id="bc-${l}-title" maxlength="60" value="${ctx.esc(n?.title ?? "")}" /></label><label>${NAMES[l as keyof typeof NAMES]}: Text (höchstens 400 Zeichen)<textarea id="bc-${l}-text" maxlength="400">${ctx.esc(n?.text ?? "")}</textarea></label>`;
  };
  $("bc-main").innerHTML = REQUIRED.map(field).join("");
  $("bc-other").innerHTML = OTHER.map(field).join("");
  $<HTMLDetailsElement>("bc-more").open = OTHER.some((l) => x?.names[l]?.title);
  $<HTMLInputElement>("bc-url").value = x?.url ?? "";
  const now = Math.floor(Date.now() / 60_000) * 60;
  $<HTMLInputElement>("bc-starts").value = local(x?.starts ?? now);
  $<HTMLInputElement>("bc-ends").value = local(x?.ends ?? now + 2 * 86_400);
  $("bc-error").textContent = "";
  target.open(x, x?.on);
  $("bc-form").hidden = false;
  $("bc-de-title").focus();
}

async function save() {
  const err = (s: string) => ($("bc-error").textContent = s);
  err("");
  const names: Names = {};
  for (const l of [...REQUIRED, ...OTHER]) {
    const x = { title: val(`bc-${l}-title`), text: val(`bc-${l}-text`) };
    if (!x.title && (x.text || REQUIRED.includes(l))) return err(`Titel fehlt: ${NAMES[l as keyof typeof NAMES]}`);
    if (x.title) names[l] = x;
  }
  const t = target.chosen();
  const none = target.error();
  if (none) return err(none);
  const starts = new Date(val("bc-starts")).getTime() / 1000;
  const ends = new Date(val("bc-ends")).getTime() / 1000;
  if (!(ends > starts)) return err("Das Ende liegt nicht nach dem Beginn.");
  const shard = target.shard();
  const id = editing?.id ?? newId;
  const to = target.needed(t, shard);
  const n = target.hits(t, shard).length;
  if (!confirm(`„${names.de.title}“ für ${n} aktive Region${n === 1 ? "" : "en"} (${to.join(", ")}) speichern?`)) return;
  const button = $<HTMLButtonElement>("bc-save");
  button.disabled = true;
  const body = { id, ...t, names, url: val("bc-url"), starts, ends };
  // Shards it no longer concerns lose it.
  const off = (editing?.on ?? []).filter((s) => !to.includes(s));
  const jobs = [...to.map((s) => [s, body] as const), ...off.map((s) => [s, { delete: id }] as const)];
  const fails = (await Promise.all(jobs.map(async ([s, b]) => [s, await ctx.post(s, PATH, b)] as const))).filter(([, e]) => e);
  button.disabled = false;
  await loadBroadcasts();
  renderBroadcasts();
  // Saved on some shards only: the form stays, the same id is tried again.
  if (fails.length) {
    editing = items.find((x) => x.id === id) ?? editing;
    return err(`Nicht überall gespeichert, bitte noch einmal: ${fails.map(([s, e]) => `${s}: ${e}`).join(" · ")}`);
  }
  $("bc-form").hidden = true;
  editing = null;
}

async function remove(x: Merged) {
  if (!confirm(`Meldung „${x.names.de?.title ?? x.id}“ überall löschen?`)) return;
  const fails = (await Promise.all(x.on.map(async (s) => [s, await ctx.post(s, PATH, { delete: x.id })] as const))).filter(([, e]) => e);
  ctx.msg(fails.map(([s, e]) => `Meldung ${s}: ${e}`).join(" · "));
  if (editing?.id === x.id) {
    $("bc-form").hidden = true;
    editing = null;
  }
  await loadBroadcasts();
  renderBroadcasts();
}

export function initBroadcasts(c: Ctx) {
  ctx = c;
  target = targetFields("bc", c);
  $("bc-new").onclick = () => open(null);
  $("bc-cancel").onclick = () => {
    $("bc-form").hidden = true;
    editing = null;
  };
  $("bc-form").addEventListener("submit", (e) => {
    e.preventDefault();
    void save();
  });
  $("bc-list").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    const x = items.find((i) => String(i.id) === (b?.dataset.bcEdit ?? b?.dataset.bcDel));
    if (!x) return;
    if (b!.dataset.bcEdit) open(x);
    else void remove(x);
  });
}

// Admin page, tab "Meldungen": notices for many regions (server:
// broadcasts.rs) — all, one shard's, a chosen list, or those with a tag. One
// notice is the same row with the same id on every shard it concerns, so the
// app shows it once; this page writes it to each and merges the lists by id.
import { NAMES } from "./lang";

export type Reg = { slug: string; name: string; active: boolean; shard: string; tags: string[] };
export type Sh = { shard: string; ok: boolean };
type Names = Record<string, { title: string; text: string }>;
type Scope = "all" | "shard" | "regions" | "tags";
type Item = { id: number; scope: Scope; regions: string[]; tags: string[]; names: Names; url: string; starts: number; ends: number; by: string };
type Merged = Item & { on: string[] };
/** What this tab needs from the page (admin.ts). */
export type Ctx = {
  shards: () => Sh[];
  regions: () => Reg[];
  get: <T>(shard: string, path: string) => Promise<T | null>;
  /** Null when done, else what went wrong. */
  post: (shard: string, path: string, body: unknown) => Promise<string | null>;
  esc: (s: string) => string;
  tag: (text: string, cls?: string) => string;
  when: (t: number) => string;
  msg: (s: string) => void;
};

const PATH = "/api/ops/broadcasts";
const REQUIRED = ["de", "en"];
const OTHER = Object.keys(NAMES).filter((l) => !REQUIRED.includes(l));
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const val = (id: string) => $<HTMLInputElement>(id).value.trim();

let ctx: Ctx;
let items: Merged[] = [];
let editing: Merged | null = null;
/** The id of a new notice: kept until it is saved everywhere, so a second try doesn't double it. */
let newId = 0;
let picked = new Set<string>();
let pickedTags = new Set<string>();

/** Random, above the ids of the cities' notices (server: IDS). */
const freshId = () => 2 ** 40 + Math.floor(Math.random() * 2 ** 52);
const local = (s: number) => {
  const d = new Date(s * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/** Active regions a target reaches. */
function hits(x: { scope: Scope; regions: string[]; tags: string[] }, shard: string): Reg[] {
  return ctx.regions().filter((r) => {
    if (!r.active) return false;
    if (x.scope === "all") return true;
    if (x.scope === "shard") return r.shard === shard;
    if (x.scope === "regions") return x.regions.includes(r.slug);
    return r.tags.some((t) => x.tags.includes(t));
  });
}

/** Shards that must hold it. Tags: all, so a region tagged later gets it too. */
function needed(x: { scope: Scope; regions: string[] }, shard: string): string[] {
  const all = ctx.shards().map((s) => s.shard);
  if (x.scope === "shard") return [shard];
  if (x.scope === "regions") return all.filter((s) => ctx.regions().some((r) => r.shard === s && x.regions.includes(r.slug)));
  return all;
}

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

function target(x: Merged): string {
  const n = hits(x, x.on[0]).length;
  const many = `<div class="slug">${n} aktive Region${n === 1 ? "" : "en"}</div>`;
  if (x.scope === "all") return `alle Regionen${many}`;
  if (x.scope === "shard") return `Shard ${ctx.esc(x.on.join(", "))}${many}`;
  if (x.scope === "tags") return `${x.tags.map((t) => ctx.tag(t)).join("")}${many}`;
  const names = new Map(ctx.regions().map((r) => [r.slug, r.name]));
  const l = x.regions.map((r) => names.get(r) ?? r);
  return `${ctx.esc(l.slice(0, 4).join(", "))}${l.length > 4 ? ` und ${l.length - 4} weitere` : ""}${many}`;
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
          const lacks = over || x.scope === "shard" ? [] : needed(x, x.on[0]).filter((s) => !x.on.includes(s));
          const warn = lacks.length ? `<div class="bc-lacks">fehlt auf ${ctx.esc(lacks.join(", "))}: bearbeiten und noch einmal speichern</div>` : "";
          return `<tr${over ? ' class="done"' : ""}><td class="text"><b>${ctx.esc(n?.title ?? "")}</b>${n?.text ? `<div class="slug">${ctx.esc(n.text)}</div>` : ""}${x.url ? `<div class="slug">${ctx.esc(x.url)}</div>` : ""}</td><td>${target(x)}</td><td>${ctx.when(x.starts)}<div class="slug">bis ${ctx.when(x.ends)}</div></td><td>${state}${warn}</td><td>${ctx.esc(x.by)}</td><td><button data-bc-edit="${x.id}">Bearbeiten</button> <button data-bc-del="${x.id}">Löschen</button></td></tr>`;
        })
        .join("")
    : `<tr><td class="empty">Keine Meldungen für mehrere Regionen.</td></tr>`;
}

// --- form -------------------------------------------------------------------

const scope = () => $<HTMLSelectElement>("bc-scope").value as Scope;
const chosen = () => ({ scope: scope(), regions: [...picked], tags: [...pickedTags] });

function drawTarget() {
  const s = scope();
  $("bc-shard-field").hidden = s !== "shard";
  $("bc-regions-field").hidden = s !== "regions";
  $("bc-tags-field").hidden = s !== "tags";
  const n = hits(chosen(), $<HTMLSelectElement>("bc-shard").value);
  const per = ctx
    .shards()
    .map((x) => [x.shard, n.filter((r) => r.shard === x.shard).length] as const)
    .filter(([, k]) => k);
  $("bc-hits").textContent = `Erreicht ${n.length} aktive Region${n.length === 1 ? "" : "en"}${per.length > 1 ? ` (${per.map(([a, k]) => `${a} ${k}`).join(", ")})` : ""}`;
}

function drawRegions() {
  const q = val("bc-region-q").toLowerCase();
  const rows = ctx
    .regions()
    .filter((r) => (r.active || picked.has(r.slug)) && (!q || `${r.name} ${r.slug} ${r.shard} ${r.tags.join(" ")}`.toLowerCase().includes(q)))
    // Chosen first.
    .sort((a, b) => Number(picked.has(b.slug)) - Number(picked.has(a.slug)) || a.name.localeCompare(b.name));
  $("bc-region-sum").textContent = `${picked.size} gewählt, ${rows.length} in der Liste`;
  $("bc-region-list").innerHTML = rows
    .map((r) => `<label class="check"><input type="checkbox" value="${ctx.esc(r.slug)}"${picked.has(r.slug) ? " checked" : ""} /> ${ctx.esc(r.name)} <small>${ctx.esc(r.shard)}${r.active ? "" : " · aus"}</small></label>`)
    .join("");
}

function drawTags() {
  const count = new Map<string, number>();
  for (const r of ctx.regions()) if (r.active) for (const t of r.tags) count.set(t, (count.get(t) ?? 0) + 1);
  for (const t of pickedTags) if (!count.has(t)) count.set(t, 0);
  $("bc-tag-list").innerHTML = count.size
    ? [...count]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([t, n]) => `<label class="check"><input type="checkbox" value="${ctx.esc(t)}"${pickedTags.has(t) ? " checked" : ""} /> ${ctx.esc(t)} <small>${n}</small></label>`)
        .join("")
    : "Noch keine Tags: im Reiter „Regionen“ vergeben.";
}

function open(x: Merged | null) {
  editing = x;
  newId = freshId();
  picked = new Set(x?.regions ?? []);
  pickedTags = new Set(x?.tags ?? []);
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
  $<HTMLSelectElement>("bc-scope").value = x?.scope ?? "all";
  const sh = $<HTMLSelectElement>("bc-shard");
  sh.innerHTML = ctx.shards().map((s) => `<option value="${ctx.esc(s.shard)}">Shard ${ctx.esc(s.shard)}</option>`).join("");
  if (x?.scope === "shard") sh.value = x.on[0];
  $<HTMLInputElement>("bc-region-q").value = "";
  $("bc-error").textContent = "";
  drawRegions();
  drawTags();
  drawTarget();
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
  const t = chosen();
  if (t.scope === "regions" && !t.regions.length) return err("Keine Region gewählt.");
  if (t.scope === "tags" && !t.tags.length) return err("Kein Tag gewählt.");
  const starts = new Date(val("bc-starts")).getTime() / 1000;
  const ends = new Date(val("bc-ends")).getTime() / 1000;
  if (!(ends > starts)) return err("Das Ende liegt nicht nach dem Beginn.");
  const shard = $<HTMLSelectElement>("bc-shard").value;
  const id = editing?.id ?? newId;
  const to = needed(t, shard);
  if (!to.length) return err("Kein Shard für diese Auswahl erreichbar.");
  const n = hits(t, shard).length;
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
  $("bc-new").onclick = () => open(null);
  $("bc-cancel").onclick = () => {
    $("bc-form").hidden = true;
    editing = null;
  };
  $("bc-form").addEventListener("submit", (e) => {
    e.preventDefault();
    void save();
  });
  $("bc-scope").onchange = drawTarget;
  $("bc-shard").onchange = drawTarget;
  $("bc-region-q").oninput = drawRegions;
  const toggle = (set: () => Set<string>) => (e: Event) => {
    const i = e.target as HTMLInputElement;
    if (i.checked) set().add(i.value);
    else set().delete(i.value);
    $("bc-region-sum").textContent = `${picked.size} gewählt`;
    drawTarget();
  };
  $("bc-region-list").onchange = toggle(() => picked);
  $("bc-tag-list").onchange = toggle(() => pickedTags);
  $("bc-list").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    const x = items.find((i) => String(i.id) === (b?.dataset.bcEdit ?? b?.dataset.bcDel));
    if (!x) return;
    if (b!.dataset.bcEdit) open(x);
    else void remove(x);
  });
}

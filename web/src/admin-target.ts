// Admin page: the fields that say which regions something is for — all, one
// shard's, a chosen list, or those with a tag (notices: admin-broadcasts.ts,
// campaigns: admin-network.ts). Elements `<prefix>-scope`, `-shard`, `-hits`, …
export type Reg = { slug: string; name: string; active: boolean; shard: string; tags: string[] };
export type Sh = { shard: string; ok: boolean };
export type Scope = "all" | "shard" | "regions" | "tags";
export type Aim = { scope: Scope; regions: string[]; tags: string[] };
/** What these tabs need from the page (admin.ts). */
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

/** Random, above the ids of the cities' notices (server: IDS). */
export const freshId = () => 2 ** 40 + Math.floor(Math.random() * 2 ** 52);
export const local = (s: number) => {
  const d = new Date(s * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function targetFields(p: string, ctx: Ctx, /** In for all, a shard or a tag? */ open: (r: Reg, scope: Scope) => boolean = () => true) {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(`${p}-${id}`) as T;
  let picked = new Set<string>();
  let pickedTags = new Set<string>();
  const scope = () => $<HTMLSelectElement>("scope").value as Scope;
  const shard = () => $<HTMLSelectElement>("shard").value;
  const chosen = (): Aim => ({ scope: scope(), regions: [...picked], tags: [...pickedTags] });

  /** Active regions a target reaches. */
  function hits(x: Aim, shard: string): Reg[] {
    return ctx.regions().filter((r) => {
      if (!r.active) return false;
      if (x.scope === "regions") return x.regions.includes(r.slug);
      if (!open(r, x.scope)) return false;
      if (x.scope === "all") return true;
      if (x.scope === "shard") return r.shard === shard;
      return r.tags.some((t) => x.tags.includes(t));
    });
  }
  /** Shards that must hold it. Tags: all, so a region tagged later gets it too. */
  function needed(x: Aim, shard: string): string[] {
    const all = ctx.shards().map((s) => s.shard);
    if (x.scope === "shard") return [shard];
    if (x.scope === "regions") return all.filter((s) => ctx.regions().some((r) => r.shard === s && x.regions.includes(r.slug)));
    return all;
  }
  /** For a list's cell (HTML); `on`: the shards that hold it. */
  function label(x: Aim, on: string[]): string {
    const n = hits(x, on[0]).length;
    const many = `<div class="slug">${n} aktive Region${n === 1 ? "" : "en"}</div>`;
    if (x.scope === "all") return `alle Regionen${many}`;
    if (x.scope === "shard") return `Shard ${ctx.esc(on.join(", "))}${many}`;
    if (x.scope === "tags") return `${x.tags.map((t) => ctx.tag(t)).join("")}${many}`;
    const names = new Map(ctx.regions().map((r) => [r.slug, r.name]));
    const l = x.regions.map((r) => names.get(r) ?? r);
    return `${ctx.esc(l.slice(0, 4).join(", "))}${l.length > 4 ? ` und ${l.length - 4} weitere` : ""}${many}`;
  }

  function draw() {
    const s = scope();
    $("shard-field").hidden = s !== "shard";
    $("regions-field").hidden = s !== "regions";
    $("tags-field").hidden = s !== "tags";
    const n = hits(chosen(), shard());
    const per = ctx
      .shards()
      .map((x) => [x.shard, n.filter((r) => r.shard === x.shard).length] as const)
      .filter(([, k]) => k);
    $("hits").textContent = `Erreicht ${n.length} aktive Region${n.length === 1 ? "" : "en"}${per.length > 1 ? ` (${per.map(([a, k]) => `${a} ${k}`).join(", ")})` : ""}`;
  }
  function drawRegions() {
    const q = $<HTMLInputElement>("region-q").value.trim().toLowerCase();
    const rows = ctx
      .regions()
      .filter((r) => (r.active || picked.has(r.slug)) && (!q || `${r.name} ${r.slug} ${r.shard} ${r.tags.join(" ")}`.toLowerCase().includes(q)))
      // Chosen first.
      .sort((a, b) => Number(picked.has(b.slug)) - Number(picked.has(a.slug)) || a.name.localeCompare(b.name));
    $("region-sum").textContent = `${picked.size} gewählt, ${rows.length} in der Liste`;
    $("region-list").innerHTML = rows
      .map((r) => `<label class="check"><input type="checkbox" value="${ctx.esc(r.slug)}"${picked.has(r.slug) ? " checked" : ""} /> ${ctx.esc(r.name)} <small>${ctx.esc(r.shard)}${r.active ? "" : " · aus"}</small></label>`)
      .join("");
  }
  function drawTags() {
    const count = new Map<string, number>();
    for (const r of ctx.regions()) if (r.active) for (const t of r.tags) count.set(t, (count.get(t) ?? 0) + 1);
    for (const t of pickedTags) if (!count.has(t)) count.set(t, 0);
    $("tag-list").innerHTML = count.size
      ? [...count]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([t, n]) => `<label class="check"><input type="checkbox" value="${ctx.esc(t)}"${pickedTags.has(t) ? " checked" : ""} /> ${ctx.esc(t)} <small>${n}</small></label>`)
          .join("")
      : "Noch keine Tags: im Reiter „Regionen“ vergeben.";
  }

  $("scope").onchange = draw;
  $("shard").onchange = draw;
  $("region-q").oninput = drawRegions;
  const toggle = (set: () => Set<string>) => (e: Event) => {
    const i = e.target as HTMLInputElement;
    if (i.checked) set().add(i.value);
    else set().delete(i.value);
    $("region-sum").textContent = `${picked.size} gewählt`;
    draw();
  };
  $("region-list").onchange = toggle(() => picked);
  $("tag-list").onchange = toggle(() => pickedTags);

  return {
    hits,
    needed,
    label,
    chosen,
    shard,
    /** Nothing picked: what to say. */
    error(): string | null {
      const t = chosen();
      if (t.scope === "regions" && !t.regions.length) return "Keine Region gewählt.";
      if (t.scope === "tags" && !t.tags.length) return "Kein Tag gewählt.";
      return needed(t, shard()).length ? null : "Kein Shard für diese Auswahl erreichbar.";
    },
    open(x: Aim | null, on: string[] = []) {
      picked = new Set(x?.regions ?? []);
      pickedTags = new Set(x?.tags ?? []);
      $<HTMLSelectElement>("scope").value = x?.scope ?? "all";
      const sh = $<HTMLSelectElement>("shard");
      sh.innerHTML = ctx.shards().map((s) => `<option value="${ctx.esc(s.shard)}">Shard ${ctx.esc(s.shard)}</option>`).join("");
      if (x?.scope === "shard") sh.value = on[0];
      $<HTMLInputElement>("region-q").value = "";
      drawRegions();
      drawTags();
      draw();
    },
  };
}
export type Target = ReturnType<typeof targetFields>;

// Notices for many regions (admin-broadcasts.ts, server broadcasts.rs) and tags
// of regions, across two shards. Writes to both databases: test ones only. Two
// servers with ELEMENTS_OPS_TOKEN=local and ELEMENTS_WEB_DIR, shards eu and na,
// ELEMENTS_ADMIN_PEERS on the first, ELEMENTS_ADMIN_ORIGINS on the second; each
// with the active regions region-<shard>-a, -b and -hall (rules `indoor`):
//   node e2e/broadcasts.mjs http://127.0.0.1:5180 http://127.0.0.1:5181 out-
import { chromium } from "playwright";
const [eu = "http://127.0.0.1:5180", na = "http://127.0.0.1:5181", out = ""] = process.argv.slice(2);
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const auth = { Authorization: "Bearer local" };
const items = (b) => fetch(`${b}/api/ops/broadcasts`, { headers: auth }).then((r) => r.json()).then((j) => j.items);
/** The notices a region sends when it is loaded anew: [id, title]. */
async function told(base, region) {
  await fetch(`${base}/api/ops/reload?region=${region}`, { method: "POST", headers: auth });
  // 202: a region that was loaded unloads in its own time.
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const { regions } = await fetch(`${base}/api/ops/regions`, { headers: auth }).then((r) => r.json());
    if (!regions.find((r) => r.slug === region).loaded) break;
  }
  // Still unloading: refused, the app comes back too.
  for (let i = 0; ; i++) {
    const got = await listen(base, region);
    if (got || i === 5) return got ?? [["ws refused"]];
    await new Promise((r) => setTimeout(r, 1000));
  }
}
function listen(base, region) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws?region=${region}`, { headers: { Origin: base } });
  return new Promise((done) => {
    let got = [];
    const end = () => { ws.close(); done(got); };
    const late = setTimeout(end, 4000);
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", token: null, tiles: true, watch: true }));
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      const m = JSON.parse(e.data);
      if (m.t === "notices") { got = m.items.map((n) => [n.id, n.names.de?.title, n.names.es?.title]); clearTimeout(late); end(); }
    };
    ws.onerror = () => { clearTimeout(late); done(null); };
  });
}
const titles = async (b, r) => (await told(b, r)).map((n) => n[1]).join("|");

const br = await chromium.launch();
const p = await (await br.newContext({ viewport: { width: 1280, height: 1000 }, locale: "de-DE" })).newPage();
p.setDefaultTimeout(8000);
p.on("pageerror", (e) => check(false, `page error ${e.message}`));
p.on("dialog", (d) => d.accept());
await p.addInitScript(() => localStorage.setItem("elements.ops", "local"));
await p.goto(`${eu}/admin.html`);
await p.waitForSelector("#regions button[data-reload]");
check((await p.textContent("#msg")) === "", `both shards answer ${await p.textContent("#msg")}`);

for (const b of [eu, na]) await fetch(`${b}/api/ops/region-tags`, { method: "POST", headers: auth, body: JSON.stringify({ regions: ["eu", "na"].flatMap((s) => ["a", "b"].map((x) => `region-${s}-${x}`)), tag: "see", on: false }) });
await p.reload();
await p.waitForSelector("#regions button[data-reload]");
// Tags: the filtered list, one × away again.
await p.fill("#region-q", "stadt");
await p.fill("#tag-name", "see");
await p.click("#tag-add");
await p.waitForSelector('[data-untag="see"][data-slug="region-na-b"]');
check((await p.locator('[data-untag="see"]').count()) === 4, "tag on the four in the list");
await p.click('[data-untag="see"][data-slug="region-eu-b"]');
await p.waitForFunction(() => document.querySelectorAll('[data-untag="see"]').length === 3);
await p.fill("#region-q", "indoor");
check((await p.locator("#regions tr").count()) === 3, "search finds the automatic tag");
await p.screenshot({ path: `${out}tags.png` });

await p.click('[data-tab="meldungen"]');
const add = async (title, pick) => {
  await p.click("#bc-new");
  await p.fill("#bc-de-title", title);
  await p.fill("#bc-en-title", `${title} en`);
  await pick();
  const hits = await p.textContent("#bc-hits");
  await p.click("#bc-save");
  await p.waitForSelector("#bc-form", { state: "hidden" });
  return hits;
};
check(/ 6 .*eu 3, na 3/.test(await add("Alle", async () => {})), "all: six active regions");
await add("Nur NA", async () => { await p.selectOption("#bc-scope", "shard"); await p.selectOption("#bc-shard", "na"); });
await add("Auswahl", async () => {
  await p.selectOption("#bc-scope", "regions");
  await p.fill("#bc-region-q", "bstadt");
  await p.check('#bc-region-list input[value="region-eu-b"]');
  await p.screenshot({ path: `${out}form.png`, fullPage: true });
});
await add("Am See", async () => { await p.selectOption("#bc-scope", "tags"); await p.check('#bc-tag-list input[value="see"]'); });
await add("Drinnen", async () => { await p.selectOption("#bc-scope", "tags"); await p.check('#bc-tag-list input[value="indoor"]'); });
await p.screenshot({ path: `${out}list.png`, fullPage: true });
const [e, n] = [await items(eu), await items(na)];
const id = (l, t) => l.find((x) => x.names.de.title === t)?.id;
check(id(e, "Alle") && id(e, "Alle") === id(n, "Alle"), "same id on both shards");
check(!id(e, "Nur NA") && id(n, "Nur NA"), "one shard's only there");
check(id(e, "Auswahl") && !id(n, "Auswahl"), "a list only where its regions are");

const want = { "eu-a": "Am See|Alle|Stadtmeldung", "eu-b": "Auswahl|Alle", "eu-hall": "Drinnen|Alle", "na-a": "Am See|Nur NA|Alle|Stadtmeldung", "na-b": "Am See|Nur NA|Alle", "na-hall": "Drinnen|Nur NA|Alle" };
const sorted = (s) => s.split("|").sort().join("|");
const got = await Promise.all(Object.keys(want).map((k) => titles(k.startsWith("eu") ? eu : na, `region-${k}`)));
Object.entries(want).forEach(([k, w], i) => check(sorted(got[i]) === sorted(w), `region-${k}: ${got[i]}`));
const es = await told(eu, "region-eu-b");
check(es.length === 2 && es.every((x) => x[2] === `${x[1]} en`), `Spanish shows the English text: ${JSON.stringify(es)}`);

// Narrow "Alle" to eu: na loses it.
const row = (t) => p.locator("#bc-list tr", { hasText: t });
await row("Alle").getByText("Bearbeiten").click();
await p.selectOption("#bc-scope", "shard");
await p.selectOption("#bc-shard", "eu");
await p.click("#bc-save");
await p.waitForSelector("#bc-form", { state: "hidden" });
check(id(await items(eu), "Alle") === id(e, "Alle") && !id(await items(na), "Alle"), "narrowed: kept its id on eu, gone on na");

// One shard down while saving: the form stays; again with the same id.
await p.route(`${na}/api/ops/broadcasts`, (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
await p.click("#bc-new");
await p.fill("#bc-de-title", "Zweimal");
await p.fill("#bc-en-title", "Twice");
await p.click("#bc-save");
await p.waitForFunction(() => document.getElementById("bc-error").textContent.includes("na:"));
check((await p.textContent("#bc-list")).includes("fehlt auf na"), "the list says where it is missing");
await p.unroute(`${na}/api/ops/broadcasts`);
await p.click("#bc-save");
await p.waitForSelector("#bc-form", { state: "hidden" });
const twice = [...(await items(eu)), ...(await items(na))].filter((x) => x.names.de.title === "Zweimal");
check(twice.length === 2 && twice[0].id === twice[1].id, "second try: one notice, both shards");

for (let i = await p.locator("[data-bc-del]").count(); i > 0; i--) {
  await p.locator("[data-bc-del]").first().click();
  await p.waitForFunction((k) => document.querySelectorAll("[data-bc-del]").length === k, i - 1);
}
check(!(await items(eu)).length && !(await items(na)).length, "deleted everywhere");
check((await titles(eu, "region-eu-a")) === "Stadtmeldung", "the city's own notice stays");
const no = await fetch(`${eu}/api/ops/broadcasts`, { method: "POST", body: "{}" });
check(no.status === 401, "not without a token");
await br.close();
process.exit(ok ? 0 : 1);

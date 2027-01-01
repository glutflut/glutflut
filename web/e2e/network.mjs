// Campaigns of many regions (network.rs, admin-network.ts, editor-network.ts,
// network.ts) beside a city's chapter, across two shards. Writes to both
// databases: test ones only. Servers as for broadcasts.mjs, plus
// ELEMENTS_POW_BITS=0; region-eu-a has a running chapter (goal claims, intro),
// region-na-b two weeks of 400 claims per side and day:
//   node e2e/network.mjs http://127.0.0.1:5180 http://127.0.0.1:5181 out-
import { chromium } from "playwright";
const [eu = "http://127.0.0.1:5180", na = "http://127.0.0.1:5181", out = ""] = process.argv.slice(2);
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = { Authorization: "Bearer local", "Content-Type": "application/json" };
const get = (b, p) => fetch(b + p, { headers: auth }).then((r) => r.json());
const post = (b, p, body) => fetch(b + p, { method: "POST", headers: auth, body: JSON.stringify(body) });
const items = async (b) => (await get(b, "/api/ops/network")).items;
/** Load the region anew: it reads its campaigns at once. */
async function reload(base, region) {
  await post(base, `/api/ops/reload?region=${region}`);
  for (let i = 0; i < 60; i++) {
    await wait(250);
    if (!(await get(base, "/api/ops/regions")).regions.find((r) => r.slug === region).loaded) return;
  }
}
/** A player's socket; `got`: the newest message of each kind. */
async function player(base, region, token = null) {
  for (let i = 0; i < 8; i++) {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws?region=${region}`, { headers: { Origin: base } });
    const got = {};
    ws.onmessage = (e) => { if (typeof e.data === "string") { const m = JSON.parse(e.data); got[m.t] = m; } };
    const up = await new Promise((r) => { ws.onopen = () => r(true); ws.onerror = () => r(false); });
    if (up) {
      const send = (m) => ws.send(JSON.stringify(m));
      const until = async (f, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(50)) if (f(got)) return true; return false; };
      send({ t: "hello", token });
      if (await until((g) => g.welcome)) {
        await wait(1200);
        return { ws, got, send, until };
      }
      ws.close();
    }
    await wait(700);
  }
  throw new Error(`no welcome from ${region}`);
}
/** Somebody claims something (a new player per try: no one jumps about). */
async function claim(base, region) {
  const nodes = (await get(base, `/api/region?region=${region}`)).nodes.features;
  for (const n of nodes.slice(12, 40)) {
    const p = await player(base, region);
    const [lon, lat] = n.geometry.coordinates;
    p.send({ t: "pos", lat, lon, acc: 5 });
    await wait(400);
    p.send({ t: "claim", node: n.id });
    await p.until((g) => g.claim, 3000);
    if (p.got.claim?.ok) return p;
    console.log("     claim:", JSON.stringify(p.got.claim));
    p.ws.close();
  }
  return null;
}

await post(eu, "/api/ops/region-tags", { regions: ["region-eu-b"], tag: "own-campaigns", on: true });
const br = await chromium.launch();
const ctx = await br.newContext({ viewport: { width: 1280, height: 1100 }, locale: "de-DE" });
await ctx.addInitScript(() => localStorage.setItem("elements.ops", "local"));
const p = await ctx.newPage();
p.setDefaultTimeout(8000);
p.on("pageerror", (e) => check(false, `page error ${e.message}`));
p.on("dialog", (d) => d.accept());
await p.goto(`${eu}/admin.html`);
await p.waitForSelector("#regions button[data-reload]");
check((await p.textContent("#msg")) === "", "both shards answer");
await p.click('[data-tab="kampagnen"]');
const local = (t) => new Date(t - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
async function fill(title, least) {
  await p.click("#nc-new");
  for (const [l, x] of [["de", title], ["en", `${title} en`]]) {
    await p.fill(`#nc-${l}-title`, x);
    await p.fill(`#nc-${l}-text`, `${x}: Wer erobert mehr?`);
    await p.click(`details:has(#nc-${l}-intro) > summary`);
    await p.fill(`#nc-${l}-intro`, `Es beginnt (${l}).`);
    await p.fill(`#nc-${l}-fire`, `Feuer: {fire} von {target} (${l}).`);
  }
  await p.fill("#nc-target", String(least));
  await p.fill("#nc-starts", local(Date.now()));
}
await fill("Lichterwoche", 7);
check(/ 3 .*eu 1, na 2/.test(await p.textContent("#nc-hits")), `all: without the hall and own-campaigns (${await p.textContent("#nc-hits")})`);
await p.screenshot({ path: `${out}admin-form.png`, fullPage: true });
const saved = () => p.waitForSelector("#nc-form", { state: "hidden" }).catch(async () => check(false, `not saved: ${await p.textContent("#nc-error")}`));
await p.click("#nc-draft");
await saved();
check((await items(eu))[0].status === "draft" && (await p.textContent("#nc-list")).includes("Entwurf"), "draft on both");
await reload(eu, "region-eu-a");
let a = await player(eu, "region-eu-a");
check(a.got.chapter && !a.got.network, "a draft doesn't play");
a.ws.close();
await p.click("[data-nc-edit]");
await p.click("#nc-publish");
await saved();
const [e, n] = [(await items(eu))[0], (await items(na))[0]];
check(e.id === n.id && e.status === "published" && n.status === "published", "published, same id on both shards");
// Another at the same time: refused; running: only the texts.
const body = (x) => ({ id: x.id, scope: x.scope, regions: x.regions, tags: x.tags, names: x.names, story: x.story, goal: x.goal, target: x.target, starts: x.starts, ends: x.ends, publish: true });
const say = async (r) => `${r.status} ${await r.text()}`;
check((await say(await post(eu, "/api/ops/network", { ...body(e), id: 2 ** 41 + 1 }))).startsWith("400 overlaps"), "overlap refused");
check((await post(eu, "/api/ops/network", { ...body(e), id: 2 ** 41 + 1, scope: "regions", regions: ["region-eu-b"] })).ok, "not where the other isn't");
await post(eu, "/api/ops/network", { delete: 2 ** 41 + 1 });
check((await say(await post(eu, "/api/ops/network", { ...body(e), target: 9 }))).startsWith("400 started"), "started: the target stays");

// Each region for itself, beside its chapter.
await Promise.all([reload(eu, "region-eu-a"), reload(eu, "region-eu-b"), reload(na, "region-na-b")]);
a = await player(eu, "region-eu-a");
const [b, c] = await Promise.all([player(eu, "region-eu-b"), player(na, "region-na-b")]);
check(a.got.chapter?.key === "lokal-1" && a.got.network?.key === `net-${e.id}`, "both slots in region-eu-a");
check(a.got.network.target === 7 && c.got.network?.target === Math.ceil(400 * ((e.ends - e.starts) / 86400) * 1.2), `targets: quiet 7, busy ${c.got.network?.target}`);
check(c.got.network?.names.es?.title === "Lichterwoche en", "Spanish gets the English text");
check(!b.got.network, "own-campaigns: none");
b.ws.close();
c.ws.close();
a.ws.close();
a = await claim(eu, "region-eu-a");
check(a, "claimed");
const side = a.got.welcome.faction;
await a.until((g) => g.network[side] === 1 && g.chapter[side] === 1);
check(a.got.network[side] === 1 && a.got.chapter[side] === 1, "one claim, counted in both");

// The app: two bars, the city's story first.
const app = await (await br.newContext({ viewport: { width: 390, height: 780 }, locale: "de-DE", permissions: ["geolocation"], geolocation: { latitude: 47.701, longitude: 9.002 } })).newPage();
app.setDefaultTimeout(8000);
app.on("pageerror", (x) => check(false, `page error ${x.message}`));
a.ws.close();
await app.addInitScript((t) => {
  for (const [k, v] of [["elements.token", t], ["elements.intro", "1"], ["elements.news.seen", "9999"]]) localStorage.setItem(k, v);
  setInterval(() => { for (const id of ["gps-help", "profile-ask"]) { const e = document.getElementById(id); if (e) e.hidden = true; } }, 50);
}, a.got.welcome.token);
await app.goto(`${eu}/?region=region-eu-a`);
const stories = [];
for (let i = 0; i < 40 && stories.length < 2; i++) {
  await wait(400);
  const s = await app.evaluate(() => (document.getElementById("story")?.hidden === false ? document.getElementById("story").innerText : ""));
  if (!s) continue;
  stories.push(s);
  await app.evaluate(() => document.getElementById("story-close").click());
}
check(/Lokal/.test(stories[0]) && /Lichterwoche/.test(stories[1] ?? ""), `stories in order: ${JSON.stringify(stories.map((s) => s.slice(0, 50)))}`);
// The city's notice, if there is one.
for (let i = 0; i < 4; i++) {
  await wait(700);
  await app.evaluate(() => { const e = document.getElementById("story"); if (!e.hidden) document.getElementById("story-close").click(); });
}
const box = (id) => app.locator(id).boundingBox();
const [hc, hn, nav] = [await box("#chapter"), await box("#network"), await box("#nav")];
check(hc && hn && hn.y >= hc.y + hc.height && nav.y >= hn.y + hn.height, `below each other: ${[hc, hn, nav].map((x) => Math.round(x?.y))}`);
await app.screenshot({ path: `${out}app.png` });
await app.click("#network");
await app.waitForSelector("#story:not([hidden])");
check(/jede Stadt spielt für sich/.test(await app.textContent("#story")), "a tap opens the card");
await app.screenshot({ path: `${out}card.png` });
const chron = (await get(eu, "/api/chronicle?region=region-eu-a")).campaigns;
check(chron.filter((x) => x.network).length === 1 && chron.length === 2, "chronicle has both");
check((await (await fetch(`${eu}/api/calendar.ics?region=region-eu-a&key=net-${e.id}&lang=en`)).text()).includes("Lichterwoche en"), "calendar entry");

// The city's editors leave and join again; the count stays.
const ed = await ctx.newPage();
ed.setDefaultTimeout(8000);
ed.on("pageerror", (x) => check(false, `editor error ${x.message}`));
await ed.goto(`${eu}/editor.html?region=region-eu-a`);
await ed.waitForSelector("#network-list button");
await ed.screenshot({ path: `${out}editor.png` });
await ed.click("#network-list button");
await ed.locator("dialog button, .ask button").filter({ hasText: "Nicht mitmachen" }).click();
await ed.waitForFunction(() => document.querySelector("#network-list button")?.textContent === "Wieder mitmachen");
check((await items(eu))[0].out.join() === "region-eu-a", "out, and the admin page sees it");
await reload(eu, "region-eu-a");
a = await player(eu, "region-eu-a", a.got.welcome.token);
check(a.got.chapter?.key === "lokal-1" && !a.got.network, "only the city's chapter now");
a.ws.close();
await ed.click("#network-list button");
await ed.waitForFunction(() => document.querySelector("#network-list button")?.textContent === "Nicht mitmachen");

// The end: the winner, once; the chapter runs on.
const sql = process.env.E2E_SQL; // a command that runs its last argument on eu's database
if (sql) {
  const { execFileSync } = await import("node:child_process");
  const [cmd, ...args] = sql.split(" ");
  const run = (q) => execFileSync(cmd, [...args, q]).toString().trim();
  run(`UPDATE game.network_campaigns SET ends = now() + interval '20 seconds' WHERE id = ${e.id}`);
  await reload(eu, "region-eu-a");
  a = await player(eu, "region-eu-a", a.got.welcome.token);
  check(a.got.network?.[side] === 1, `joined again, count kept (${a.got.network?.[side]})`);
  check(await a.until((g) => g.network?.winner === side && g.network.ends_in === 0, 30000), "over: the winner");
  check(a.got.chapter.ends_in > 0 && !a.got.chapter.winner, "the chapter runs on");
  await wait(1500);
  check(run(`SELECT count(*) FROM pg_tables WHERE tablename = 'network_progress'`) === "1" && Number(run(`SELECT fire + water FROM game.network_progress WHERE region = 'region-eu-a'`)) === 1, "stored");
  a.ws.close();
  // A database without V51: no such campaigns, all else as before.
  run("ALTER TABLE game.network_out RENAME TO network_out_x");
  await reload(eu, "region-eu-a");
  a = await player(eu, "region-eu-a", a.got.welcome.token);
  const no = await post(eu, "/api/ops/network", body(e));
  check(a.got.chapter?.key === "lokal-1" && !a.got.network && (await items(eu)).length === 0 && no.status === 400, "without the tables: only the chapter");
  check((await get(eu, "/api/chronicle?region=region-eu-a")).campaigns.length === 1, "and the chronicle works");
  a.ws.close();
  run("ALTER TABLE game.network_out_x RENAME TO network_out");
}
await p.reload();
await p.waitForSelector("[data-nc-del]", { state: "attached" });
await p.click('[data-tab="kampagnen"]');
await p.screenshot({ path: `${out}admin-list.png`, fullPage: true });
await p.click("[data-nc-del]");
await p.waitForFunction(() => !document.querySelector("[data-nc-del]"));
check(!(await items(eu)).length && !(await items(na)).length, "deleted everywhere");
check((await fetch(`${eu}/api/ops/network`, { method: "POST", body: "{}" })).status === 401, "not without a token");
await br.close();
process.exit(ok ? 0 : 1);

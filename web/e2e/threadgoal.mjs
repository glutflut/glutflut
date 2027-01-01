// Chapters and campaigns with a thread as their goal (campaign.rs, editor.ts).
// Writes to the database: a test one only, with region-eu-a (an 8 x 8 grid,
// junctions <base>+10*i+j, no chapter) and no other network campaign.
// Server: ELEMENTS_RULES=rules/threads.toml ELEMENTS_POW_BITS=0
// ELEMENTS_OPS_TOKEN=local; E2E_SQL as in network.mjs.
//   node e2e/threadgoal.mjs http://127.0.0.1:5180 out-
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
const [eu = "http://127.0.0.1:5180", out = ""] = process.argv.slice(2);
const R = "region-eu-a";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const [cmd, ...args] = process.env.E2E_SQL.split(" ");
const sql = (q) => execFileSync(cmd, [...args, q]).toString().trim();
const auth = { Authorization: "Bearer local", "Content-Type": "application/json" };
const get = (p) => fetch(eu + p, { headers: auth }).then((r) => r.json());
const post = (p, body) => fetch(eu + p, { method: "POST", headers: auth, body: JSON.stringify(body) });
async function unload() {
  await post(`/api/ops/reload?region=${R}`);
  for (let i = 0; i < 60 && (await get("/api/ops/regions")).regions.find((r) => r.slug === R).loaded; i++) await wait(250);
}
async function player(token = null) {
  for (let i = 0; i < 8; i++, await wait(700)) {
    const ws = new WebSocket(`${eu.replace("http", "ws")}/ws?region=${R}`, { headers: { Origin: eu } }), got = {};
    ws.onmessage = (e) => { if (typeof e.data === "string") { const m = JSON.parse(e.data); got[m.t] = m; } };
    if (!(await new Promise((r) => { ws.onopen = () => r(true); ws.onerror = () => r(false); }))) continue;
    const send = (m) => ws.send(JSON.stringify(m));
    const until = async (f, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(50)) if (f(got)) return true; return false; };
    send({ t: "hello", token });
    if (await until((g) => g.welcome)) return { ws, got, send, until };
    ws.close();
  }
  throw new Error("no welcome");
}

// The editor's form: the length only for "Faden halten".
const br = await chromium.launch();
const ctx = await br.newContext({ viewport: { width: 1100, height: 1200 }, locale: "de-DE" });
await ctx.addInitScript(() => localStorage.setItem("elements.ops", "local"));
const ed = await ctx.newPage();
ed.setDefaultTimeout(8000);
ed.on("pageerror", (e) => check(false, `page error ${e.message}`));
await ed.goto(`${eu}/editor.html?region=${R}`);
// What still loads moves the form.
await ed.waitForLoadState("networkidle");
await ed.waitForFunction(() => /Noch keine/.test(document.getElementById("list").textContent));
await ed.click("#new");
const shown = () => ed.isVisible("#thread-m");
check(!(await shown()), "claims: no length");
await ed.selectOption("#goal", "thread");
check(!(await shown()) && (await ed.isVisible("#thread-note")), "longest thread: no length, a note");
await ed.selectOption("#goal", "threadtime");
check(await shown(), "hold a thread: with a length");
await ed.fill("#campaign", "fadenprobe");
await ed.fill("#lang-fields input", "Fadenprobe");
await ed.fill("#lang-fields textarea", "Haltet einen Faden.");
await ed.fill("#target", "1");
await ed.fill("#thread-m", "300");
check(/300 m/.test(await ed.textContent("#pv-goal")), `preview: ${await ed.textContent("#pv-goal")}`);
await ed.screenshot({ path: `${out}editor.png`, fullPage: true });
// By key: the form may still scroll into view.
await ed.press("#publish", "Enter");
await ed.waitForSelector("#form-card", { state: "hidden" }).catch(async () => check(false, `not saved: ${await ed.textContent("#form-error")}`));
const ch = (await get(`/api/ops/chapters?region=${R}`)).find((c) => c.campaign === "fadenprobe");
check(ch?.thread_m === 300 && ch.goal === "threadtime", "saved with its length");
check(/≥ 300 m/.test(await ed.textContent("#list")), "the list says it");
const bad = await post(`/api/ops/chapters?region=${R}`, { ...ch, thread_m: null, publish: false });
check(bad.status === 422, `without a length: ${await bad.text()}`);

// And a campaign of many regions: the longest.
const now = Date.now() / 1000, names = { de: { title: "Fadenwoche", text: "Spinnt." }, en: { title: "Thread week", text: "Spin." } };
const net = { id: 2 ** 41 + 7, scope: "regions", regions: [R], tags: [], names, goal: "thread", target: 400, starts: now - 60, ends: now + 86400, publish: true };
const res = await post("/api/ops/network", net);
check(res.ok, `campaign: ${res.status} ${await res.text()}`);

// Both sides' sources along two streets; the chapter runs.
await unload();
await wait(800);
const base = Number(sql(`SELECT min(n.id) FROM geo.nodes n JOIN geo.regions r ON r.id = n.region_id WHERE r.slug = '${R}'`));
const row = (i, j, fire) => ({ node: base + 10 * i + j, fire, kind: 0, life: 3000, age: 60, strength: 1, ramp: 0, built: 600, mult: 1, newcomer: false, supply: 1 });
const rows = [2, 5].flatMap((i) => [0, 1, 2, 3, 4, 5, 6].map((j) => row(i, j, i === 2)));
sql(`UPDATE game.chapters SET starts = now() - interval '1 minute' WHERE campaign = 'fadenprobe'`);
sql(`INSERT INTO game.live_sources (region, saved_at, sources) VALUES ('${R}', now(), '${JSON.stringify(rows)}') ON CONFLICT (region) DO UPDATE SET saved_at = now(), sources = EXCLUDED.sources`);
const a = await player();
const side = a.got.welcome.faction;
check(await a.until((g) => g.threads?.items.filter((t) => t.counts >= 300).length === 2, 30000), `a thread each: ${JSON.stringify(a.got.threads?.items.map((t) => [t.side, t.m, t.counts]))}`);
check(a.got.chapter?.thread_m === 300, "the app gets the length");
// The next junction of the own side's.
const n = (await get(`/api/region?region=${R}`)).nodes.features.find((f) => f.id === base + (side === "fire" ? 27 : 57));
const [lon, lat] = n.geometry.coordinates;
a.send({ t: "pos", lat, lon, acc: 5 });
await wait(400);
a.send({ t: "claim", node: n.id });
await a.until((g) => g.claim, 3000);
check(a.got.claim?.ok, `claimed ${side}: ${JSON.stringify(a.got.claim)}`);
check(await a.until((g) => g.network?.[side] >= 400, 30000), `longest: ${a.got.network?.fire} : ${a.got.network?.water}`);
const badges = () => sql(`SELECT string_agg(badge, ' ' ORDER BY badge) FROM game.player_badges WHERE badge LIKE 'chapter:%'`);
let have = "";
for (let i = 0; i < 40 && !(have.includes(ch.key) && have.includes("net-")); i++) { await wait(500); have = badges(); }
check(have.includes(`chapter:${ch.key}`) && have.includes(`chapter:net-${net.id}`), `takes part in both: ${have}`);
check(await a.until((g) => g.chapter?.[side] >= 1, 60000), `minutes: ${a.got.chapter?.fire} : ${a.got.chapter?.water}`);

const app = await (await br.newContext({ viewport: { width: 390, height: 780 }, locale: "de-DE" })).newPage();
app.setDefaultTimeout(8000);
app.on("pageerror", (x) => check(false, `page error ${x.message}`));
await app.addInitScript(() => { for (const k of ["elements.intro", "elements.joined"]) localStorage.setItem(k, "1"); localStorage.setItem("elements.news.seen", "9999"); setInterval(() => { for (const id of ["gps-help", "profile-ask", "find-card"]) { const e = document.getElementById(id); if (e) e.hidden = true; } }, 50); });
await app.goto(`${eu}/?region=${R}`);
await app.waitForSelector("#network:not([hidden])");
for (let i = 0; i < 8; i++) { await wait(500); await app.evaluate(() => { const e = document.getElementById("story"); if (!e.hidden) document.getElementById("story-close").click(); }); }
const goal = await app.textContent("#chapter-goal");
check(/1 min/.test(goal) && /300/.test(goal), `bar: ${goal}`);
await app.click("#network");
const card = await app.textContent("#story");
check(/400/.test(card) && /\d m : /.test(card), `card: ${card.slice(0, 160)}`);
await app.screenshot({ path: `${out}card.png` });
const chron = (await get(`/api/chronicle?region=${R}`)).campaigns;
check(JSON.stringify(chron).includes('"thread_m":300'), "chronicle has the length");
a.ws.close();
await post("/api/ops/network", { delete: net.id });
await br.close();
process.exit(ok ? 0 : 1);

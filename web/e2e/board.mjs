// The ranking next to the live map (score.rs, `publish_batch`): others'
// points as of midnight, own ones live, a batch only after a crowd.
// Local server with a local database, ELEMENTS_K=2, ELEMENTS_POW_BITS=0,
// ELEMENTS_ALLOW_SIM=1, ELEMENTS_TRUST_AFTER_S=0 and
// ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1', started by this test's caller
// after SEED=1 node e2e/board.mjs; takes up to 16 minutes.
//   DB=<url of the local database> node e2e/board.mjs out-
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
const out = process.argv[2] ?? "", { DB } = process.env;
const BASE = "http://127.0.0.1:5080", APP = "http://127.0.0.1:5173", R = "region-konstanz";
const AT = (process.env.AT ?? "47.6600,9.1750").split(",").map(Number);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const sql = (q) => execFileSync("psql", [DB, "-XAtc", q], { encoding: "utf8" }).trim();

if (process.env.SEED) {
  sql("delete from game.live_sources");
  sql("delete from game.players where name like 'Test %'");
  // total, today, played on (days ago)
  for (const [n, f, total, pts, ago] of [["Anna", "fire", 900, 120, 0], ["Bo", "water", 500, 80, 1], ["Cy", "fire", 300, 300, 0]]) {
    const id = `sha256('${n}')`, day = `(now() at time zone 'Europe/Berlin')::date - ${ago}`;
    sql(`insert into game.players (region, id, faction, name, day, last_seen) values ('${R}', ${id}, '${f}', 'Test ${n}', ${day}, ${day})`);
    sql(`insert into game.player_region (region, id, points_total, points_day, day, last_seen, week, points_week, since) select '${R}', ${id}, ${total}, ${pts}, d, d, date_trunc('week', d)::date, ${pts}, d from (select ${day} as d) x`);
  }
  process.exit();
}

async function player(faction) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${R}`);
  const waiters = [], me = { mine: null };
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.name && "rank_today" in m) me.mine = m;
    if (m.mine?.name) me.mine = m.mine;
    for (const w of [...waiters]) w(m);
  });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (m) => ws.send(JSON.stringify(m));
  const next = (t, ms = 20000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("no " + t)), ms);
    const w = (m) => { if (m.t === t) { clearTimeout(to); waiters.splice(waiters.indexOf(w), 1); res(m); } };
    waiters.push(w);
  });
  const hello = { t: "hello", token: null }; answerPow(ws, hello); send(hello);
  const w = await next("welcome");
  await sleep(1500); // the score slot comes a tick later
  if (w.faction !== faction) { send({ t: "side", faction }); await next("side"); }
  return Object.assign(me, { send, next, token: w.token });
}
const board = async () => (await fetch(`${BASE}/api/leaderboard?region=${R}`)).json();
const pts = (list, n) => list.find((e) => e.name === `Test ${n}`)?.points;

const b0 = await board();
check(pts(b0.season, "Anna") === 780 && pts(b0.season, "Bo") === 500, "after a restart: totals of last midnight");
check(pts(b0.season, "Cy") === undefined, "someone new today isn't on it yet");
check(b0.today.length === 0 && b0.yesterday === true, "no list of today");
const w = await (await fetch(`${BASE}/api/world?scope=shard`)).json();
check(pts(w.players, "Anna") === 780 && pts(w.players, "Bo") === 500 && pts(w.players, "Cy") === undefined, "the world ranking too");

const j = await (await fetch(`${BASE}/api/region?region=${R}`)).json();
const near = j.nodes.features.map((f) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }))
  .map((n) => ({ ...n, d: Math.hypot(n.lat - AT[0], (n.lon - AT[1]) * 0.67) })).sort((a, b) => a.d - b.d).slice(0, 80);
async function claim(p, from) {
  for (const n of near.slice(from)) {
    p.send({ t: "pos", lat: n.lat, lon: n.lon, acc: 5 }); await sleep(300);
    p.send({ t: "claim", node: n.id });
    const c = await p.next("claim"); await sleep(1300);
    if (c.ok) return true;
  }
  return false;
}
const a = await player("fire");
check(await claim(a, 0), "one player claims");
await sleep(12000);
const b1 = await board();
check(b1.today.length === 0 && JSON.stringify(b1.season) === JSON.stringify(b0.season), "nobody sees it in the ranking");
check(b1.fire.points > b0.fire.points, `the side's points are live (${b0.fire.points} -> ${b1.fire.points})`);

const br = await chromium.launch();
const page = await br.newPage({ viewport: { width: 360, height: 640 }, locale: "de-DE" });
const shot = async (n) => {
  await page.goto(`${APP}/?region=${R}&lang=de`); await page.waitForTimeout(4000);
  await page.evaluate(() => document.getElementById("me").click()); await page.waitForTimeout(1500);
  const v = await page.evaluate(() => ({ tab: document.querySelector('.tabs [data-tab="today"]').textContent, list: document.getElementById("ranks").innerText, at: document.getElementById("ranks-at").innerText, wide: document.documentElement.scrollWidth > innerWidth }));
  await page.screenshot({ path: `${out}${n}.png` }); return v;
};
await page.addInitScript((t) => { localStorage.setItem("elements.token", t); localStorage.setItem("elements.intro", "1"); }, a.token);
let v = await shot("quiet"); console.log(v);
check(v.list.includes("spätestens um Mitternacht") && /Stand/.test(v.at) && !v.wide, "the app says when");

const c = await player("fire");
check(await claim(c, 30), "a second one claims (k = 2)");
await sleep(15000);
const b2 = await board();
check(JSON.stringify(b2.season) === JSON.stringify(b0.season), "still the old points until the quarter hour");
const left = 900 - ((Date.now() / 1000) % 900) + 14; console.log(`waiting ${Math.round(left)} s`); await sleep(left * 1000);
const b3 = await board();
check(b3.yesterday === false && b3.today.length >= 3 && pts(b3.today, "Cy") === 300 && pts(b3.season, "Anna") === 900, "then fire's points of today");
check(pts(b3.today, "Bo") === undefined && b3.at[0] > b3.at[1], "water still waits");
check(b3.at[0] % 900 < 15, "published on the quarter hour");
v = await shot("batch"); console.log(v);
check(/Feuer/.test(v.at) && v.tab === "Heute", "the app shows both times");
await br.close();
sql("delete from game.players where name like 'Test %'");
console.log(ok ? "ok" : "FAILED"); process.exit(ok ? 0 : 1);

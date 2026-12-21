// A changed look reaches others at once, on their map: watchers and players
// (`[keep] looks`). Places one source on a test server (sim), releases it after.
//   ELEMENTS_GATEWAY=https://dev.glutflut.com npm run dev
//   SERVER=https://dev.glutflut.com node e2e/looklive.mjs http://127.0.0.1:5173 [an older app to compare]
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
const [APP = "http://127.0.0.1:5173", OLD] = process.argv.slice(2);
const BASE = process.env.SERVER ?? "http://127.0.0.1:5080", R = process.env.KEEPS_REGION ?? "region-baden-baden";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true, ticket = null;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };

const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${R}`), ls = [];
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); for (const f of [...ls]) f(m); });
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
const send = (m) => ws.send(JSON.stringify(m));
const next = (t, ms = 20000) => new Promise((res) => {
  const f = (m) => { if (m.t === t) { ls.splice(ls.indexOf(f), 1); res(m); } };
  ls.push(f);
  setTimeout(() => res({ ok: false, reason: `no ${t}` }), ms);
});
const release = async () => { if (!ticket) return; const r = next("released", 5000); send({ t: "release", tickets: [ticket] }); check((await r).ok, "source released"); };
setTimeout(async () => { check(false, "timeout"); await release(); process.exit(1); }, 75_000);

const get = async (u) => { for (let i = 0; i < 25; i++) { const j = await fetch(u).then((r) => r.json()).catch(() => null); if (j) return j; await sleep(1000); } };
await get(`${BASE}/api/region?region=${R}`); // wakes it
const [meta, all] = await Promise.all([get(`${BASE}/api/region/meta?region=${R}`), get(`${BASE}/api/region?region=${R}`)]);
const at = meta.hotspot ?? meta.region.centroid;
const ns = all.nodes.features.map((f) => ({ id: f.id, ll: f.geometry.coordinates })).map((n) => ({ ...n, d: Math.hypot((n.ll[0] - at[0]) * 0.66, n.ll[1] - at[1]) })).sort((a, b) => a.d - b.d);
const w = next("welcome", 30_000), hello = { t: "hello", token: null };
answerPow(ws, hello); send(hello); await w;
let node;
for (let i = 0; i < 6 && !ticket; i++) {
  const n = ns[i * 3];
  send({ t: "pos", lat: n.ll[1], lon: n.ll[0], acc: 5 }); await sleep(400);
  let r = next("claim"); send({ t: "claim", node: n.id });
  const c = await r; if (!c.ok) { console.log("claim:", c.reason); await sleep(2500); continue; }
  await sleep(1500); r = next("keep"); send({ t: "keep", node: n.id });
  const k = await r; if (k.ok && k.ticket) { node = n; ticket = k.ticket; } else { console.log("keep:", k.reason); await sleep(2500); }
}
if (!ticket) { check(false, "no source placed"); process.exit(1); }

const br = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const open = async (name, app, player) => {
    const p = await (await br.newContext({ viewport: { width: 360, height: 640 } })).newPage();
    p.on("pageerror", (e) => check(false, `${name}: page error ${e.message}`));
    await p.route("**/api/step", (r) => r.fulfill({ status: 204 }));
    await p.addInitScript(() => localStorage.setItem("elements.intro", "1"));
    await p.goto(`${app}/?region=${R}&lang=de${player ? `&sim&at=${node.ll[1]},${node.ll[0]}` : "&watch"}`);
    await p.waitForSelector(".keep-emblem", { state: "attached", timeout: 30_000 });
    return { name, p, html: () => p.evaluate(() => [...document.querySelectorAll(".keep-emblem")].map((e) => e.innerHTML).join("|")) };
  };
  const views = await Promise.all([open("watcher", APP), open("player", APP, true), ...(OLD ? [open("old watcher", OLD)] : [])]);
  for (const look of [1, 17]) {
    const before = await Promise.all(views.map((v) => v.html())), t = Date.now(), r = next("look");
    send({ t: "look", node: node.id, ticket, look });
    check((await r).ok, `look ${look} taken`);
    await Promise.all(views.map(async (v, i) => {
      let ms = null;
      while (ms === null && Date.now() - t < 6000) { if ((await v.html()) !== before[i]) ms = Date.now() - t; else await sleep(50); }
      if (v.name.startsWith("old")) return console.log(`     ${v.name}: ${ms === null ? "never" : `${ms} ms`}`);
      check(ms !== null, `${v.name}: drawn after ${ms ?? "–"} ms`);
    }));
  }
} catch (e) { check(false, e.message); }
await release();
await br.close();
process.exit(ok ? 0 : 1);

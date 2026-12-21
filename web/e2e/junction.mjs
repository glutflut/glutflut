// Only real junctions can be claimed (`[junction]`): no dot elsewhere, the
// button never picks another spot, the server refuses it. Server with
// ELEMENTS_ALLOW_SIM=1, ELEMENTS_POW_BITS=0 and
//   ELEMENTS_RULES_OVERRIDE='junction.min_streets=3; claim_cooldown_s=1'
// (vite on 5173, a region no other server runs: where.mjs).
//   node e2e/junction.mjs http://127.0.0.1:5173 out-
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
import { REGION, inRegion } from "./where.mjs";
const [base = "http://127.0.0.1:5173", out = ""] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const get = async (u) => { for (let i = 0; i < 30; i++) { const j = await fetch(base + inRegion(u)).then((r) => r.json()).catch(() => null); if (j) return j; await sleep(1000); } };
const [meta, all] = await Promise.all([get("/api/region/meta"), get("/api/region")]);
const at = meta.region.centroid, m = ([x, y]) => [(x - at[0]) * 111320 * Math.cos((at[1] * Math.PI) / 180), (y - at[1]) * 110540];
const N = new Map(all.nodes.features.map((f) => [f.properties.id, { id: f.properties.id, ll: f.geometry.coordinates, p: m(f.geometry.coordinates), n: 0, type: f.properties.node_type }]));
for (const e of all.edges.features) for (const k of ["source", "target"]) { const n = N.get(e.properties[k]); if (n) n.n++; }
const dist = (a, b) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]);
const real = [...N.values()].filter((n) => n.n >= 3);
// Spots on a two-street point or dead end within 25 m of a junction, near the middle, apart from each other.
const spots = [];
for (const n of [...N.values()].filter((n) => n.n < 3).sort((a, b) => Math.hypot(...a.p) - Math.hypot(...b.p)))
  if (real.some((r) => dist(n, r) < 25) && spots.every((s) => dist(s, n) > 250)) { spots.push(n); if (spots.length === 4) break; }
const closedAt = (n) => n.n < 3 && real.some((r) => dist(n, r) <= 49);

// The server: refuses the spot, takes the junction beside it.
const ws = new WebSocket(`${base.replace("http", "ws")}/ws?region=${REGION}`), ls = new Set();
ws.addEventListener("message", (e) => { const x = JSON.parse(e.data); for (const f of [...ls]) f(x); });
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
const next = (t) => new Promise((res) => { const f = (x) => { if (x.t === t) { ls.delete(f); res(x); } }; ls.add(f); setTimeout(() => res({ reason: `no ${t}` }), 15_000); });
const send = (x) => ws.send(JSON.stringify(x)), hello = { t: "hello", token: null };
const w = next("welcome"); answerPow(ws, hello); send(hello); await w;
const s = spots[0], beside = real.filter((r) => dist(s, r) < 60).sort((a, b) => dist(s, a) - dist(s, b))[0];
send({ t: "pos", lat: s.ll[1], lon: s.ll[0], acc: 5 }); await sleep(500);
let r = next("claim"); send({ t: "claim", node: s.id }); r = await r;
check(!r.ok && r.reason === "junction", `server refuses ${s.id} (${s.n} streets): ${r.reason}`);
r = next("claim"); send({ t: "claim", node: beside.id }); r = await r;
check(r.ok, `server takes the junction beside it (${beside.n} streets) ${r.reason ?? ""}`);
ws.close();

const br = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
await Promise.all(spots.slice(1).map(async (s, i) => {
  const c = await br.newContext({ viewport: { width: 360, height: 640 } });
  const p = await c.newPage(), sent = [], got = [];
  p.on("pageerror", (e) => check(false, `page error ${e.message}`));
  p.on("websocket", (k) => {
    k.on("framesent", (f) => { const x = JSON.parse(f.payload); if (x.t === "claim") sent.push(x.node); });
    k.on("framereceived", (f) => { if (String(f.payload).startsWith('{"t":"claim"')) got.push(JSON.parse(f.payload)); });
  });
  await p.addInitScript(() => localStorage.setItem("elements.intro", "1"));
  await p.goto(`${base}/?sim&lang=de&region=${REGION}&at=${s.ll[1]},${s.ll[0]}`);
  await p.waitForFunction(() => document.getElementById("me-sub")?.textContent?.includes("Punkte"), null, { timeout: 40_000 });
  await sleep(3000);
  if (!i) await p.screenshot({ path: `${out}junction.png` });
  for (let k = 0; k < 5; k++) { await p.evaluate(() => document.getElementById("claim").click()); await sleep(1500); }
  const bad = sent.filter((id) => closedAt(N.get(id)) && !N.get(id).type.includes("source"));
  check(sent.length && !bad.length, `app on a ${s.n}-street point: claims at ${sent.map((id) => N.get(id)?.n).join(", ")} streets`);
  check(got.some((x) => x.ok) && !got.some((x) => x.reason === "junction"), `app: answers ${got.map((x) => (x.ok ? "ok" : x.reason)).join(", ")}`);
}));
await br.close();
console.log(ok ? "passed" : "FAILED");
process.exit(ok ? 0 : 1);

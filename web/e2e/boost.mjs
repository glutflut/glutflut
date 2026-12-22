// Verstärken for a permanent source ([keep] boost): a teammate's, once, not the
// own one. Raw sockets on a local server with ELEMENTS_ALLOW_SIM=1,
// ELEMENTS_POW_BITS=0, ELEMENTS_TRUST_AFTER_S=0 and
//   ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1; keep.fade_s=40; keep.boost=0.25; progression.boost_cooldown_s=1'
//   node e2e/boost.mjs [off]     # off: the server without keep.boost
const BASE = "http://127.0.0.1:5080", R = process.env.REGION ?? "region-stockach", OFF = process.argv[2] === "off";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
async function player() {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${R}`), waiters = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); for (const w of [...waiters]) w(m); });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (m) => ws.send(JSON.stringify(m));
  const next = (t, ms = 8000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("no " + t)), ms);
    const w = (m) => { if (m.t === t) { clearTimeout(to); waiters.splice(waiters.indexOf(w), 1); res(m); } };
    waiters.push(w);
  });
  const ask = (m, t) => { const a = next(t); send(m); return a; };
  const w = next("welcome", 20000);
  send({ t: "hello", token: null });
  if ((await w).faction !== "water") await ask({ t: "side", faction: "water" }, "side");
  await sleep(1500);
  return { ws, send, ask };
}
const j = await (await fetch(`${BASE}/api/region?region=${R}`)).json();
const ns = j.nodes.features.map((f) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
const [a, b] = [await player(), await player()];
let at, ticket;
for (const n of ns.filter((_, i) => i % 41 === 7).slice(Math.floor(Math.random() * 60))) {
  a.send({ t: "pos", lat: n.lat, lon: n.lon, acc: 5 }); await sleep(300);
  if (!(await a.ask({ t: "claim", node: n.id }, "claim")).ok) continue;
  await sleep(1200);
  const k = await a.ask({ t: "keep", node: n.id }, "keep");
  if (k.ok && k.ticket) { at = n; ticket = k.ticket; break; }
}
check(at, "a permanent source stands");
b.send({ t: "pos", lat: at.lat, lon: at.lon, acc: 5 });
for (const p of [a, b]) p.send({ t: "level", level: 4 });
await sleep(1000);
const left = async () => (await b.ask({ t: "info", node: at.id }, "info")).source;
const boost = (p, tickets) => p.ask({ t: "ability", name: "boost", ...(tickets ? { tickets } : {}) }, "ability");
if (!OFF) check((await boost(b)).reason === "nothing", "a fresh one needs nothing");
await sleep(26000);
const s0 = await left();
check((await boost(a, [ticket])).reason === "nothing", "not the own one");
const r = await boost(b);
await sleep(1200);
const s1 = await left();
if (OFF) check(!r.ok && r.reason === "nothing", `switched off: nothing to boost (fades in ${s0.left} -> ${s1.left} s)`);
else {
  check(r.ok, "a teammate boosts it");
  check(s1.left > s0.left, `it fades later (in ${s0.left} -> ${s1.left} s)`);
  check(s1.gone < s0.gone, "the owner's days run on");
  await sleep(20000);
  check((await boost(b)).reason === "nothing", "only once a day");
  const before = await a.ask({ t: "redeem", ticket }, "kept");
  check(before.points === 10, `10 points for its owner (${before.points})`);
}
for (const p of [a, b]) { p.send({ t: "forget" }); await sleep(300); p.ws.close(); }
process.exit(ok ? 0 : 1);

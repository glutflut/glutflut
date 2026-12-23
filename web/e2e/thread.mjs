// Tapping a thread (thread.ts). Watching only, the threads are staged on real
// streets, so any gateway will do:
//   ELEMENTS_GATEWAY=https://glutflut.com npm run dev
//   node e2e/thread.mjs http://127.0.0.1:5173 out-
import { chromium } from "playwright";
const [base = "http://127.0.0.1:5173", out = ""] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const REGION = "region-konstanz", HOME = [9.1752, 47.6612];
const kx = 111320 * Math.cos((HOME[1] * Math.PI) / 180), m = ([x, y]) => [(x - HOME[0]) * kx, (y - HOME[1]) * 110540];
const ll = ([x, y]) => [HOME[0] + x / kx, HOME[1] + y / 110540];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const all = await fetch(`${base}/api/region?region=${REGION}`).then((r) => r.json());
const P = new Map(all.nodes.features.map((f) => [f.properties.id, m(f.geometry.coordinates)]));
const E = new Map();
for (const e of all.edges.features) {
  const { source: a, target: b } = e.properties, c = e.geometry.coordinates;
  (E.get(a) ?? E.set(a, []).get(a)).push([b, c]);
  (E.get(b) ?? E.set(b, []).get(b)).push([a, [...c].reverse()]);
}
// Streets from the junction nearest `from`, always away from the start, not over `used`.
const used = new Set();
function chain(from, n) {
  let id = [...P.keys()].filter((i) => !used.has(i) && E.has(i)).sort((a, b) => dist(P.get(a), from) - dist(P.get(b), from))[0];
  const start = P.get(id), nodes = [id], line = [ll(start)];
  used.add(id);
  while (nodes.length < n) {
    const next = E.get(id).filter(([b]) => P.has(b) && !used.has(b)).sort((a, b) => dist(P.get(b[0]), start) - dist(P.get(a[0]), start))[0];
    if (!next) break;
    line.push(...next[1].slice(1));
    used.add((id = next[0]));
    nodes.push(id);
  }
  return { nodes, line };
}
const threads = [
  // One without a line must not shift what a tap finds.
  { side: "fire", m: 111, counts: 111, nodes: [1, 2, 3, 4], line: [HOME] },
  { side: "fire", m: 640, counts: 640, ...chain([-150, -60], 9) },
  // One player's stretch over the cap: less counts.
  { side: "water", m: 480, counts: 300, ...chain([60, 60], 9) },
];
const br = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await (await br.newContext({ viewport: { width: 360, height: 640 } })).newPage();
p.on("pageerror", (e) => check(false, `page error ${e.message}`));
await p.addInitScript(() => localStorage.setItem("elements.intro", "1"));
await p.route("**/api/step", (r) => r.fulfill({ status: 204 }));
await p.routeWebSocket(/\/ws/, (ws) => {
  const s = ws.connectToServer();
  ws.onMessage((d) => s.send(d));
  s.onMessage((d) => {
    ws.send(d);
    if (String(d).startsWith('{"t":"welcome"')) setTimeout(() => ws.send(JSON.stringify({ t: "threads", items: threads })), 1500);
  });
});
await p.goto(`${base}/?region=${REGION}&lang=de&watch&video`);
await p.waitForSelector("body.watching", { timeout: 40_000 });
await p.evaluate(() => setInterval(() => { for (const i of ["intro", "news", "story", "notice", "mood-key"]) { const e = document.getElementById(i); if (e) e.hidden = true; } }, 50));
await sleep(5000);
const state = () => p.evaluate(() => { const v = (i) => { const e = document.getElementById(i); return e && !e.hidden && e.getBoundingClientRect().height > 0 ? e.innerText : ""; }; return { toast: v("toast"), card: v("node-card") }; });
const Z = 17, X = 180, Y = 250, mpp = (40075017 * Math.cos((HOME[1] * Math.PI) / 180)) / (512 * 2 ** Z);
/** Tap `off` px beside the point `at` (m) of a thread. */
async function tap(at, [nx, ny], off) {
  const c = ll([at[0], at[1] + (Y - 320) * mpp]);
  await p.evaluate((o) => {
    window.__video.jump({ ...o, bearing: 0, pitch: 0, padding: { top: 0, left: 0, right: 0, bottom: 0 } });
    document.getElementById("node-close").click();
    document.getElementById("toast").hidden = true;
  }, { center: c, zoom: Z });
  await sleep(500);
  await p.mouse.click(X + nx * off, Y - ny * off);
  await sleep(500);
  return state();
}
const t0 = Date.now();
for (const th of threads.slice(1)) {
  const pts = th.line.map(m), spots = [];
  // Every 40 m along it.
  let left = 12;
  for (let k = 1; k < pts.length; k++) {
    const [a, b] = [pts[k - 1], pts[k]], d = dist(a, b);
    for (; left < d; left += 40) spots.push([[a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d], [-(b[1] - a[1]) / d, (b[0] - a[0]) / d]]);
    left -= d;
  }
  for (const off of [0, 12]) {
    const seen = {};
    for (const [n, [at, norm]] of spots.slice(0, 8).entries()) {
      await tap(at, norm, off);
      const s = await state(), said = `${s.toast} ${s.card}`;
      // Another junction nearer to the finger than the thread: its card.
      const f = [at[0] + norm[0] * off * mpp, at[1] + norm[1] * off * mpp];
      const near = [...P].filter(([i, q]) => !th.nodes.includes(i) && dist(q, f) < off * mpp);
      const kind = near.length && s.card && !/Faden/.test(said) ? "nearer junction" : said.includes(`${th.m} m`) ? (s.toast && s.card ? "both" : s.card ? "in card" : "toast") : /Faden/.test(said) ? "WRONG" : s.card ? "card only" : "nothing";
      seen[kind] = (seen[kind] ?? 0) + 1;
      if (n === 2) await p.screenshot({ path: `${out}${th.side}-${off}.png` });
    }
    const n = Math.min(8, spots.length);
    check((seen.toast ?? 0) + (seen["in card"] ?? 0) + (seen["nearer junction"] ?? 0) === n, `${th.side}, ${off} px beside: ${JSON.stringify(seen)} of ${n}`);
  }
}
// Beside every thread: nothing about one.
const away = [...P.values()].filter((q) => dist(q, [0, 0]) < 400 && threads.slice(1).every((th) => th.line.every((c, i, l) => dist(m(c), q) > 40 && (!i || dist(m([(c[0] + l[i - 1][0]) / 2, (c[1] + l[i - 1][1]) / 2]), q) > 40))));
for (const q of away.slice(0, 2)) {
  const s = await tap(q, [0, 0], 0);
  check(s.card && !/Faden/.test(`${s.toast} ${s.card}`), "a junction away from threads: only its card");
}
// A junction on it: its card says so, and nothing leaves the screen.
const j = threads[1].nodes[4];
const c = await tap(P.get(j), [0, 0], 0);
check(/Glut-Faden: 640 m/.test(c.card) && !c.toast, `junction on a thread: ${c.card.split("\n").find((x) => /Faden/.test(x))}`);
check(await p.evaluate(() => { const r = document.getElementById("node-card").getBoundingClientRect(); return r.top >= 0 && r.bottom <= document.getElementById("join").getBoundingClientRect().top; }), "its card fits above the button");
await p.screenshot({ path: `${out}card.png` });
const w = await tap(P.get(threads[2].nodes[4]), [0, 0], 0);
check(/Flut-Faden: 480 m/.test(w.card) && /Es zählen 300 m/.test(w.card), `over the cap: ${w.card.split("\n").find((x) => /Faden/.test(x))}`);
check(await p.evaluate(() => { const r = document.getElementById("node-card").getBoundingClientRect(); return r.top >= 0 && r.bottom <= document.getElementById("join").getBoundingClientRect().top; }), "that card fits too");
await p.screenshot({ path: `${out}capped.png` });
console.log(`${Math.round((Date.now() - t0) / 1000)} s`);
await br.close();
console.log(ok ? "all ok" : "FAILED");
process.exit(ok ? 0 : 1);

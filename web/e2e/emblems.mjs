// Emblems of finds (`[keep] emblem_m`): a source near an uncovered find
// carries its crest (once), the other side takes source and emblem.
// Server as for keeps.mjs with a local database and
//   ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1; keep.fade_s=40; keep.per_player=5; keep.gap_m=5; keep.looks=true; keep.emblem_m=150'
// A find with no other within ~350 m:
//   EMBLEM_AT=<lat>,<lon> node e2e/emblems.mjs run state.json out-
//   EMBLEM_AT=... node e2e/emblems.mjs kept state.json     # after a server restart
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
const [what, file, out = ""] = process.argv.slice(2);
const BASE = "http://127.0.0.1:5080", R = process.env.KEEPS_REGION ?? "region-konstanz";
const [flat, flon] = process.env.EMBLEM_AT.split(",").map(Number);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (good, text) => { ok &&= good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const dist = (a, b) => Math.hypot((a.lat - b.lat) * 111_320, (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180));

async function player(faction) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${R}`);
  const seen = new Map(), finds = [], waiters = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "find") finds.push(m);
    for (const i of m.t === "sources" ? m.items : m.t === "sourcesdiff" ? m.set : []) seen.set(i[0], i);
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
  if (w.faction !== faction) { send({ t: "side", faction }); await next("side"); }
  const at = (n) => send({ t: "pos", lat: n.lat, lon: n.lon, acc: 5 });
  const claim = async (n) => { at(n); await sleep(300); send({ t: "claim", node: n.id }); return next("claim"); };
  const keep = async (n, ticket) => { send({ t: "keep", node: n.id, ticket }); return next("keep"); };
  return { ws, seen, finds, send, next, at, claim, keep, token: w.token, crest: (n) => (seen.has(n.id) ? (seen.get(n.id)[15]?.[0] ?? 0) : undefined) };
}

if (what === "kept") {
  const st = JSON.parse(readFileSync(file, "utf8"));
  const p = await player("fire");
  p.at(st.node); await sleep(3000);
  check(p.crest(st.node) === st.crest, `kept over the restart (${p.crest(st.node)})`);
  p.ws.close();
} else {
  const find = { lat: flat, lon: flon };
  const j = await (await fetch(`${BASE}/api/region?region=${R}`)).json();
  const near = j.nodes.features.map((f) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }))
    .map((n) => ({ ...n, d: dist(n, find) })).filter((n) => n.d < 140).sort((a, b) => b.d - a.d);
  const a = await player("water"), b = await player("fire");
  // Two sources near the find before it is uncovered by anyone: no emblem.
  const place = async (p, skip = []) => {
    const why = [];
    for (const n of near.filter((n) => n.d > 60 && !skip.includes(n.id))) {
      const c = await p.claim(n);
      if (!c.ok) { why.push(`claim: ${c.reason}`); continue; }
      await sleep(1300);
      const k = await p.keep(n);
      if (k.ok && k.ticket) { await sleep(1200); return { n, ticket: k.ticket }; }
      why.push(`keep: ${k.reason}`);
    }
    throw new Error(`no place for a source (${why.join(", ")})`);
  };
  const first = await place(a);
  check(a.crest(first.n) === 0, "find not uncovered yet: no emblem");
  for (let i = 0; i < 8 && !a.finds.length; i++) { a.at(find); await sleep(2500); }
  check(a.finds.length > 0, `uncovered "${a.finds[0]?.name}"`);
  const id = a.finds[0].id;
  const status = async (p) => { p.send({ t: "emblem", find: id }); return p.next("emblem", 3000).catch(() => null); };
  let st = await status(a);
  check(st && !st.faction, "its card says: free");
  a.at(first.n); await sleep(1500);
  check((await a.keep(first.n, first.ticket)).topup, "topped up");
  await sleep(1500);
  const crest = a.crest(first.n);
  check(crest > 0, `topping up takes the free emblem (${crest})`);
  st = await status(a);
  check(st?.faction === "water" && st.days === 0, `its card says: water, since today (${JSON.stringify(st)})`);
  check((await status(b)) === null, "no answer to who hasn't uncovered it");
  // Someone else who knows the find too (the other side: near an own source all is supplied).
  const c = await player("fire");
  for (let i = 0; i < 8 && !c.finds.length; i++) { c.at(find); await sleep(2500); }
  const second = await place(c, [first.n.id]);
  check(c.finds.length > 0 && c.crest(second.n) === 0, "each emblem once: another source there has none");
  c.ws.close();
  a.send({ t: "redeem", ticket: first.ticket });
  let r = await a.next("kept");
  check(r.emblem === a.finds[0].name, `its owner reads the name (${r.emblem})`);
  // The other side, which hasn't uncovered the find.
  let got = null;
  for (let i = 0; i < 40 && !got?.ok; i++) { got = await b.claim(first.n); if (!got.ok) await sleep(3000); }
  check(got.ok && b.finds.length === 0, "taken by the other side, without the find");
  let k = null;
  for (let i = 0; i < 10 && !k?.ok; i++) { await sleep(1500); k = await b.keep(first.n); }
  await sleep(1500);
  check(k.ok && b.crest(first.n) === crest, `the emblem went with it (${b.crest(first.n)}, ${k.reason ?? "kept"}, kind "${b.seen.get(first.n.id)?.[9] ?? ""}")`);
  check(!JSON.stringify([...b.seen.values()]).includes(a.finds[0].name), "the map names no find");
  st = await status(a);
  check(st?.faction === "fire" && st.days === 0, `its card says: fire, since today (${JSON.stringify(st)})`);
  await sleep(20_000);
  a.send({ t: "redeem", ticket: first.ticket });
  r = await a.next("kept");
  check(r.state === "fallen" && r.by !== undefined, "the old owner reads who took it");
  a.ws.close(); b.ws.close();
  writeFileSync(file, JSON.stringify({ node: first.n, crest }));
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await page.addInitScript(([tok, r, s]) => { localStorage.setItem("elements.token", tok); localStorage.setItem(`elements.perm.${r}`, JSON.stringify(s)); },
    [b.token, R, [{ ticket: k.ticket, node: first.n.id, ll: [first.n.lon, first.n.lat] }]]);
  await page.goto(`http://127.0.0.1:5173/?sim&side=fire&lang=de&region=${R}&at=${first.n.lat + 0.0003},${first.n.lon}`);
  await page.waitForTimeout(9000);
  await page.getByText("Los geht's").click({ timeout: 1500 }).catch(() => {});
  await page.waitForTimeout(1500);
  // Shown once the source has built up.
  await page.locator(".source .crest").first().waitFor({ state: "attached", timeout: 60_000 }).catch(() => {});
  check((await page.locator(".source .crest").count()) === 1, "one crest on the map");
  await page.screenshot({ path: `${out}map.png` });
  const box = await page.locator(".source .crest").first().boundingBox();
  await page.screenshot({ path: `${out}crest.png`, clip: { x: box.x - 40, y: box.y - 40, width: 110, height: 110 } });
  await page.locator("#me").click();
  await page.locator('#board .seg [data-pane="me"]').click();
  await page.waitForTimeout(25_000);
  await page.locator("#my-keeps button.keep-card").first().click();
  check((await page.locator("#my-keeps").innerText()).includes(a.finds[0].name), "the new holder reads its name");
  await page.screenshot({ path: `${out}page.png` });
  // The album's card, for who knows the find.
  const p2 = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 });
  p2.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await p2.addInitScript((tok) => localStorage.setItem("elements.token", tok), a.token);
  await p2.goto(`http://127.0.0.1:5173/?sim&lang=de&region=${R}&at=${first.n.lat + 0.003},${first.n.lon}`);
  await p2.waitForTimeout(9000);
  await p2.getByText("Los geht's").click({ timeout: 1500 }).catch(() => {});
  await p2.locator("#me").click();
  await p2.locator("#finds-list button").first().evaluate((b) => b.click());
  await p2.locator("#find-emblem:visible, #story-line:visible").first().waitFor({ timeout: 8000 }).catch(() => {});
  await p2.waitForTimeout(800);
  const line = await p2.locator("#find-emblem:visible, #story-line:visible").first().innerText().catch(() => "");
  check(line.includes("Zeichen: bei Feuer") && line.includes("seit heute"), `the album's card: "${line}"`);
  await p2.screenshot({ path: `${out}album.png` });
  await browser.close();
}
console.log(ok ? "ok" : "FAILED");
process.exit(ok ? 0 : 1);

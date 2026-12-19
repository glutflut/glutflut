// Own permanent sources in the player sheet (perm.ts): cards, the page of
// one, a name that stays on the device, and who took a fallen one.
// Server with ELEMENTS_ALLOW_SIM=1, ELEMENTS_POW_BITS=0, ELEMENTS_TRUST_AFTER_S=0
// (new players claim at half strength otherwise), vite on 5173 and
//   ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1; keep.fade_s=240; keep.per_player=5'
//   node e2e/keeps.mjs place state.json        # a player with 4 sources
//   node e2e/keeps.mjs show state.json out-    # the sheet, screenshots
//   node e2e/keeps.mjs take state.json         # the other side takes one (retries until weak)
//   node e2e/keeps.mjs gone state.json out-    # ... (restart the server before) and its owner reads it
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
const [what, file, out = ""] = process.argv.slice(2);
const BASE = "http://127.0.0.1:5080", R = process.env.KEEPS_REGION ?? "region-baden-baden";
const LANG = process.env.KEEPS_LANG ?? "de";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function player(token, faction) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${R}`);
  const waiters = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); for (const w of [...waiters]) w(m); });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (m) => ws.send(JSON.stringify(m));
  const next = (t, ms = 8000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("no " + t)), ms);
    const w = (m) => { if (m.t === t) { clearTimeout(to); waiters.splice(waiters.indexOf(w), 1); res(m); } };
    waiters.push(w);
  });
  const hello = { t: "hello", token }; answerPow(ws, hello); send(hello);
  const w = await next("welcome", 20000);
  if (faction && w.faction !== faction) { send({ t: "side", faction }); await next("side"); }
  return { ws, send, next, token: w.token };
}

let ok = true;
const check = (good, text) => { ok &&= good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };

if (what === "place") {
  let j;
  for (let i = 0; i < 60 && !j; i++) { const r = await fetch(`${BASE}/api/region?region=${R}`).catch(() => null); if (r?.ok) j = await r.json(); else await sleep(1000); }
  const ns = j.nodes.features.map((f) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
  const p = await player(null, "water");
  const keeps = [];
  for (const n of ns.filter((_, i) => i % 41 === 7).slice(Math.floor(Math.random() * 60))) {
    if (keeps.length >= 4) break;
    p.send({ t: "pos", lat: n.lat, lon: n.lon, acc: 5 }); await sleep(300);
    p.send({ t: "claim", node: n.id }); if (!(await p.next("claim")).ok) continue;
    await sleep(1200); p.send({ t: "keep", node: n.id });
    const k = await p.next("keep");
    if (k.ok && k.ticket) keeps.push({ ticket: k.ticket, node: n.id, ll: [n.lon, n.lat], since: Date.now() - 6 * 86_400_000, ...(k.keys ? { keys: k.keys } : {}) });
  }
  p.ws.close();
  check(keeps.length === 4, `placed ${keeps.length}`);
  keeps[0].nick = "Am Hafen";
  keeps[1].nick = "Wwwwwwwwwwwwwwwwwwwwwwww";
  writeFileSync(file, JSON.stringify({ token: p.token, keeps }));
} else if (what === "take") {
  const { keeps } = JSON.parse(readFileSync(file, "utf8"));
  const k = keeps[0], p = await player(null, "fire");
  let got = null;
  for (let i = 0; i < 60 && !got?.ok; i++) {
    p.send({ t: "pos", lat: k.ll[1], lon: k.ll[0], acc: 5 }); await sleep(300);
    p.send({ t: "claim", node: k.node });
    got = await p.next("claim");
    if (!got.ok) await sleep(5000);
  }
  p.ws.close();
  check(got?.ok, `taken by the other side (${got?.reason ?? "ok"})`);
} else {
  const st = JSON.parse(readFileSync(file, "utf8"));
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 });
  const sent = [];
  page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  page.on("websocket", (w) => w.on("framesent", (f) => sent.push(String(f.payload))));
  await page.addInitScript(([s, r]) => {
    if (sessionStorage.getItem("seeded")) return; sessionStorage.setItem("seeded", "1");
    localStorage.setItem("elements.token", s.token);
    localStorage.setItem(`elements.perm.${r}`, JSON.stringify(s.keeps));
  }, [st, R]);
  const [lon, lat] = st.keeps[0].ll;
  await page.goto(`http://127.0.0.1:5173/?sim&lang=${LANG}&region=${R}&at=${lat},${lon}`);
  await page.waitForTimeout(6000);
  for (let i = 0; i < 4; i++) await page.locator("#intro button, #story button, #sheet button").last().click({ timeout: 800 }).catch(() => {});
  const shot = (n) => page.screenshot({ path: `${out}${n}.png` });
  const text = () => page.$eval("#my-keeps", (e) => e.innerText);
  // Nothing sticks out to the side.
  const fits = async (n) => check(await page.$eval("#board", (b) => b.scrollWidth <= b.clientWidth && [...b.querySelectorAll("#my-keeps *")].every((e) => e.getBoundingClientRect().right <= b.getBoundingClientRect().right + 1)), `${n} fits 360 px`);
  if (what === "show") await page.waitForTimeout(st.keeps.length * 25_000 + 5000);
  await page.locator("#me").click();
  await page.locator('#board .seg [data-pane="me"]').click();
  await page.waitForTimeout(400);
  console.log(await text());
  await fits("list"); await shot("list");
  if (what === "show") {
    await page.locator("#my-keeps .keep-card").last().click();
    await page.waitForTimeout(300);
    await fits("page"); await shot("page");
    const nick = page.locator(".keep-nick");
    await nick.fill("Zuhause <b>"); await nick.press("Enter");
    await page.waitForTimeout(300);
    const got = await page.evaluate((r) => localStorage.getItem(`elements.perm.${r}`), R);
    check(got.includes("Zuhause <b>"), "name kept on the device");
    await page.locator(".keep-back").click();
    check((await text()).includes("Zuhause <b>"), "name in the list, as text");
    check(!sent.some((s) => s.includes("Zuhause")), `name never sent (${sent.length} messages)`);
    check((await page.locator("#my-keeps .keep-pct").allInnerTexts()).filter((x) => /\d/.test(x)).length === st.keeps.length, "every source shows its strength");
  } else {
    check(/Stufe \d/.test(await text()) || LANG !== "de", "who took it, with the level");
    await page.locator(".keep-ok").click();
    check((await page.locator(".keep-card.gone").count()) === 0, "read: gone");
    check((await page.locator("button.keep-card").count()) === 3, "the others stay");
  }
  await browser.close();
}
console.log(ok ? "ok" : "FAILED");
process.exit(ok ? 0 : 1);

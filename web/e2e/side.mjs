// Choosing the side (first card, invite link, settings) until the first claim.
// Local server WITHOUT ELEMENTS_ALLOW_SIM, ELEMENTS_POW_BITS=0, the built app
// (ELEMENTS_WEB_DIR) and a test database:
//   E2E_REGION=region-stockach E2E_AT=47.85,9.01 node e2e/side.mjs [shots-dir]
import { chromium } from "playwright";
import { AT, REGION } from "./where.mjs";

const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:5080", SHOTS = process.argv[2];
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
async function player(token = null, invite) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${REGION}`), waiters = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); for (const w of [...waiters]) w(m); });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (m) => ws.send(JSON.stringify(m));
  const next = (t, ms = 8000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("no " + t)), ms);
    const w = (m) => { if (m.t === t) { clearTimeout(to); waiters.splice(waiters.indexOf(w), 1); res(m); } };
    waiters.push(w);
  });
  const ask = (m, t) => { const a = next(t); send(m); return a; };
  return { ws, send, ask, w: await ask({ t: "hello", token, ...(invite ? { invite } : {}) }, "welcome") };
}
const other = (f) => (f === "fire" ? "water" : "fire");

const a = await player();
check(a.w.pick && !a.w.friend, "a new player may choose, no friend");
const mine = other(a.w.faction);
check((await a.ask({ t: "side", faction: mine }, "side")).faction === mine, "switched");
await new Promise((r) => setTimeout(r, 1500));
const again = await player(a.w.token);
check(again.w.faction === mine && again.w.pick, "kept after a reconnect, still open");
again.ws.close();
const guests = [];
for (let i = 0; i < 6; i++) guests.push(await player(null, a.w.invite));
check(guests.every((g) => g.w.faction === mine && g.w.friend === mine), "six guests: all suggested the friend's side");

// The first claim settles it.
const nodes = (await (await fetch(`${BASE}/api/region?region=${REGION}`)).json()).nodes.features;
let claimed = false;
for (const n of nodes.filter((_, i) => i % 37 === 5).slice(0, 25)) {
  const [lon, lat] = n.geometry.coordinates;
  const p = await player();
  await new Promise((r) => setTimeout(r, 300)); // the server adds the player a tick after the welcome
  p.send({ t: "pos", lat, lon, acc: 5 });
  await new Promise((r) => setTimeout(r, 400));
  if ((await p.ask({ t: "claim", node: n.id }, "claim")).ok) {
    const s = await p.ask({ t: "side", faction: other(p.w.faction) }, "side");
    check(s.faction === p.w.faction, "after the first claim the side stays");
    await new Promise((r) => setTimeout(r, 1500));
    p.ws.close();
    check(!(await player(p.w.token)).w.pick, "and the next welcome says so");
    claimed = true;
    break;
  }
  p.ws.close();
}
check(claimed, "someone claimed");

// The browser: the card from an invite link, a tap, the settings.
const [lat, lon] = AT.split(",").map(Number);
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
for (const lang of (process.env.E2E_LANGS ?? "de").split(",")) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, geolocation: { latitude: lat, longitude: lon }, permissions: ["geolocation"] });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await page.addInitScript(() => { localStorage.setItem("elements.intro", "1"); localStorage.setItem("elements.news.seen", "9999"); });
  await page.goto(`${BASE}/?play&lang=${lang}&region=${REGION}#i=${a.w.invite}`);
  await page.waitForSelector("#story .side-pick", { timeout: 20_000 });
  const pressed = () => page.getAttribute(`#story .side-pick-row .${mine}`, "aria-pressed");
  check((await pressed()) === "true", `${lang}: the friend's side is preselected`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/side-${lang}.png` });
  await page.click(`#story .side-pick-row .${other(mine)}`);
  await page.waitForFunction((f) => document.body.dataset.side === f, other(mine), { timeout: 5000 });
  check((await pressed()) === "false" && (await page.getAttribute("#story", "class")).includes(other(mine)), `${lang}: a tap switches card and map`);
  const fits = await page.$eval("#story", (e) => e.scrollWidth <= e.clientWidth);
  check(fits, `${lang}: fits the width`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/side-${lang}-2.png` });
  check(!(await page.$eval("#side-switch", (e) => e.hidden)), `${lang}: the settings offer the switch`);
  await ctx.close();
}
// A real first visit, no invite: the welcome card.
{
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, geolocation: { latitude: lat, longitude: lon }, permissions: ["geolocation"] });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await page.goto(`${BASE}/?play&lang=de&region=${REGION}`);
  await page.waitForSelector(".side-pick:visible", { timeout: 20_000 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/side-first.png` });
  const side = () => page.evaluate(() => document.body.dataset.side);
  const to = other(await side());
  await page.click(`.side-pick:visible .${to}`, { timeout: 5000 });
  await page.waitForFunction((f) => document.body.dataset.side === f, to, { timeout: 5000 });
  check(true, "first visit: a tap on the welcome card switches");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/side-first-2.png` });
}
await browser.close();
process.exit(ok ? 0 : 1);

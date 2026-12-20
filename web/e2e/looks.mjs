// Looks of permanent sources (looks.ts, `[keep] looks`): chosen in the player
// sheet, seen by others, locked parts refused, kept over a restart.
// Server as for keeps.mjs, with `keep.looks=true` in ELEMENTS_RULES_OVERRIDE:
//   node e2e/keeps.mjs place state.json         # a player with 4 sources
//   node e2e/looks.mjs pick state.json out-     # choose in the app, screenshots
//   node e2e/looks.mjs kept state.json          # (after a server restart) still there
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
const [what, file, out = ""] = process.argv.slice(2);
const BASE = "http://127.0.0.1:5080", R = process.env.KEEPS_REGION ?? "region-baden-baden";
const LANG = process.env.KEEPS_LANG ?? "de";
let ok = true;
const check = (good, text) => { ok &&= good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const st = JSON.parse(readFileSync(file, "utf8"));
const [lon, lat] = st.keeps[0].ll;

async function socket(token) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${R}`);
  const seen = new Map(), waiters = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    for (const i of m.t === "sources" ? m.items : m.t === "sourcesdiff" ? m.set : []) seen.set(i[0], i);
    for (const w of [...waiters]) w(m);
  });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (m) => ws.send(JSON.stringify(m));
  const next = (t, ms = 15000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("no " + t)), ms);
    const w = (m) => { if (m.t === t) { clearTimeout(to); waiters.splice(waiters.indexOf(w), 1); res(m); } };
    waiters.push(w);
  });
  const hello = { t: "hello", token }; answerPow(ws, hello); send(hello);
  await next("welcome");
  send({ t: "pos", lat, lon, acc: 5 });
  await new Promise((r) => setTimeout(r, 2500));
  return { ws, send, next, seen };
}

if (what === "pick") {
  const other = await socket(null);
  check(other.seen.get(st.keeps[0].node)?.[14] === 0, "starts with the usual look");
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await page.addInitScript(([s, r]) => {
    if (sessionStorage.getItem("seeded")) return; sessionStorage.setItem("seeded", "1");
    localStorage.setItem("elements.token", s.token);
    localStorage.setItem(`elements.perm.${r}`, JSON.stringify(s.keeps));
  }, [st, R]);
  await page.goto(`http://127.0.0.1:5173/?sim&lang=${LANG}&region=${R}&at=${lat},${lon}`);
  await page.waitForTimeout(7000);
  for (let i = 0; i < 4; i++) await page.locator("#intro button, #story button, #sheet button").last().click({ timeout: 800 }).catch(() => {});
  await page.locator("#me").click();
  await page.locator('#board .seg [data-pane="me"]').click();
  await page.locator("#my-keeps button.keep-card", { hasText: "Am Hafen" }).click();
  await page.locator(".looks summary").click();
  const row = (i) => page.locator(".look-row").nth(i).locator("button");
  await row(0).nth(1).click(); await page.waitForTimeout(400);
  await row(1).nth(1).click(); await page.waitForTimeout(400);
  await row(2).nth(2).click(); await page.waitForTimeout(1500);
  check(await page.locator(".looks").evaluate((e) => e.open), "the picker stays open while choosing");
  check(other.seen.get(st.keeps[0].node)?.[14] === 1 + 16 + 2 * 256, `others see it (${other.seen.get(st.keeps[0].node)?.[14]})`);
  // A locked part says why and changes nothing.
  await page.locator(".look-row button.locked").last().click();
  check((await page.locator(".looks .keep-hint").innerText()).length > 5 && (await page.locator('.look-row button[aria-pressed="true"]').count()) === 3, `locked: "${await page.locator(".looks .keep-hint").innerText()}"`);
  check(await page.$eval("#board", (b) => b.scrollWidth <= b.clientWidth && [...b.querySelectorAll("#my-keeps *")].every((e) => e.getBoundingClientRect().right <= b.getBoundingClientRect().right + 1)), "fits 360 px");
  const small = await page.$$eval(".look-row button", (bs) => bs.filter((b) => b.getBoundingClientRect().width < 44 || b.getBoundingClientRect().height < 44).length);
  check(small === 0, "buttons at least 44 px");
  await page.locator(".looks").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}picker.png` });
  await page.locator(".keep-back").click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}list.png` });
  await page.locator("#board-close").click();
  await page.getByText("Los geht's").click({ timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}map.png` });
  await browser.close();
  // Past the app: the server refuses locked parts, unknown numbers and others' sources.
  const own = await socket(st.token);
  const ask = async (look, ticket = st.keeps[0].ticket) => { own.send({ t: "look", node: st.keeps[0].node, ticket, look }); return own.next("look"); };
  check((await ask(9 * 256)).reason === "locked", "crown: locked");
  check((await ask(15)).reason === "locked", "unknown form: refused");
  check((await ask(0, st.keeps[1].ticket)).reason === "notyours", "another source's ticket: refused");
  own.ws.close(); other.ws.close();
  writeFileSync(file, JSON.stringify({ ...st, look: 1 + 16 + 2 * 256 }));
} else {
  const other = await socket(null);
  check(other.seen.get(st.keeps[0].node)?.[14] === st.look, `kept over the restart (${other.seen.get(st.keeps[0].node)?.[14]})`);
  other.ws.close();
}
console.log(ok ? "ok" : "FAILED");
process.exit(ok ? 0 : 1);

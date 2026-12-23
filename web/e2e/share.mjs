// The share sheet (share.ts): a player claims, opens the ranking, shares each
// kind of picture. Local server with ELEMENTS_ALLOW_SIM=1, ELEMENTS_POW_BITS=0,
// ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1', vite on 5173.
//   REGION=region-stockach AT=47.85,9.01 node e2e/share.mjs http://127.0.0.1:5173 out-
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";
const [base = "http://127.0.0.1:5173", out = ""] = process.argv.slice(2);
const { REGION = "region-stockach", AT = "", LANG_ = "de" } = process.env;
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, locale: LANG_ });
page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
await page.addInitScript(() => {
  navigator.canShare = (d) => !window.noShare && !!d.files?.length;
  navigator.share = async (d) => { window.shared = { text: d.text, name: d.files[0].name, type: d.files[0].type, size: d.files[0].size }; };
});
// Names and points of others: staged, so nobody real is on the picture.
const rows = ["Stiller Dampf", "Kecke Glut", "Leise Welle", "Flinker Funke", "Tiefe Quelle", "Alte Esche", "Heller Docht", "Kühler Kiesel", "Rascher Ruß", "Ganz besonders langer Spielname"].map((name, i) => ({ name, faction: i % 2 ? "fire" : "water", points: 4210 - i * 377 }));
await page.route("**/api/leaderboard*", (r) => r.fulfill({ json: { today: rows, season: rows, campaign: [], at: [Date.now() / 1000 - 900, Date.now() / 1000 - 900], fire: { points: 8120, wins: 3, node_minutes: 0 }, water: { points: 6930, wins: 2, node_minutes: 0 } } }));
// Own points: staged too, so nothing has to be scored.
await page.routeWebSocket(/\/ws/, (ws) => {
  const up = ws.connectToServer();
  up.onMessage((m) => {
    if (typeof m === "string" && m.includes('"rank_today"'))
      m = m.replace(/"today":\d+/, '"today":420').replace(/"rank_today":(null|\d+)/, '"rank_today":12').replace(/"hidden":true/, '"hidden":false');
    ws.send(m);
  });
});
await page.route("**/api/share.json*", async (r) => {
  const res = await r.fetch();
  if (!res.ok()) return r.fulfill({ response: res });
  const f = await res.json();
  check(f.width_m > 0 && Array.isArray(f.keeps), "the server tells the frame");
  await r.fulfill({ json: { ...f, keeps: [[f.lon - 0.004, f.lat, 1, 0, 0], [f.lon + 0.004, f.lat, 2, 17, 77]] } });
});
await page.goto(`${base}/?sim&region=${REGION}${AT ? `&at=${AT}` : ""}`);
await page.waitForTimeout(6000);
await page.screenshot({ path: `${out}start.png` });
await page.evaluate(() => document.getElementById("me").click());
await page.waitForSelector("#share-open", { state: "visible", timeout: 10000 });
await page.evaluate(() => document.getElementById("share-open").scrollIntoView({ block: "center" }));
await page.screenshot({ path: `${out}board.png` });
await page.click("#share-open");
await page.waitForFunction(() => !document.getElementById("share-save").disabled, null, { timeout: 25000 });
for (const what of ["me", "top", "city"]) {
  check(await page.isVisible(`[data-share="${what}"]`), `offers "${what}"`);
  await page.click(`[data-share="${what}"]`);
  await page.waitForFunction(() => !document.getElementById("share-save").disabled);
  await page.screenshot({ path: `${out}sheet-${what}.png` });
  const url = await page.evaluate(() => document.getElementById("share-pic").toDataURL("image/jpeg", 0.9));
  writeFileSync(`${out}${what}.jpg`, Buffer.from(url.split(",")[1], "base64"));
}
for (const look of ["stitch", "plan", "game"]) {
  await page.click(`[data-look="${look}"]`);
  await page.waitForFunction((l) => document.querySelector(`[data-look="${l}"]`).classList.contains("on") && !document.getElementById("share-save").disabled, look, { timeout: 25000 });
  for (const what of ["top", "me"]) {
    await page.click(`[data-share="${what}"]`);
    await page.waitForFunction(() => !document.getElementById("share-save").disabled);
    const url = await page.evaluate(() => document.getElementById("share-pic").toDataURL("image/jpeg", 0.9));
    writeFileSync(`${out}${look}-${what}.jpg`, Buffer.from(url.split(",")[1], "base64"));
  }
  await page.screenshot({ path: `${out}sheet-${look}.png` });
  check(true, `style "${look}"`);
}
// The permanent sources (staged: two, one with a look and a crest) come and go with the switch.
const pic = () => page.evaluate(() => document.getElementById("share-pic").toDataURL());
check(await page.isVisible("#share-keeps-row"), "offers the permanent sources");
const withKeeps = await pic();
await page.click("#share-keeps");
await page.waitForFunction(() => !document.getElementById("share-save").disabled);
check((await pic()) !== withKeeps, "the picture without them differs");
await page.click("#share-keeps");
await page.waitForFunction(() => !document.getElementById("share-save").disabled);
check((await pic()) === withKeeps, "and with them it is the same again");
const box = await page.evaluate(() => { const r = (i) => document.getElementById(i).getBoundingClientRect(); return { card: r("share").bottom, go: r("share-go").bottom, h: innerHeight, pic: r("share-pic").width / r("share-pic").height }; });
check(box.go < box.h && box.card <= box.h, `fits 360x640 (${Math.round(box.card)} of ${box.h})`);
check(Math.abs(box.pic - 0.8) < 0.01, "not distorted");
await page.click("#share-go");
const s = await page.evaluate(() => window.shared);
check(s?.type === "image/jpeg" && s.size > 50000, `shares a JPEG (${Math.round(s?.size / 1024)} KB)`);
check(/https?:\/\//.test(s?.text), `with a link: ${s?.text}`);
// A browser that can't share files: saving is the way.
await page.evaluate(() => { window.noShare = true; });
await page.click('[data-share="city"]');
await page.waitForFunction(() => !document.getElementById("share-save").disabled);
check(!(await page.isVisible("#share-go")), "no share button where it can't");
const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#share-save")]);
check(dl.suggestedFilename() === "glut-und-flut.jpg", "saves the picture");
// A style that can't be drawn: the old one stays.
await page.click("#share-close");
await page.click("#share-open");
await page.waitForFunction(() => !document.getElementById("share-save").disabled, null, { timeout: 25000 });
await page.route("**/api/share.jpg*look=plan*", (r) => r.fulfill({ status: 500 }));
await page.click('[data-look="plan"]');
await page.waitForFunction(() => !document.getElementById("share-save").disabled);
check(await page.evaluate(() => document.querySelector('[data-look="game"]').classList.contains("on")), "keeps the style when another fails");
// The server busy: a word, no empty sheet.
await page.click("#share-close");
await page.route("**/api/share.jpg*", (r) => r.fulfill({ status: 500 }));
await page.click("#share-open");
await page.waitForFunction(() => document.getElementById("share").hidden, null, { timeout: 5000 });
check(true, "closes with a word when there is no picture");
await browser.close();
process.exit(ok ? 0 : 1);

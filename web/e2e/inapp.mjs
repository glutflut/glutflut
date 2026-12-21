// The card out of in-app browsers (inapp.ts). Watching only, never joins, and
// steps are not counted, so any gateway will do (the player is staged on a
// watching socket):
//   ELEMENTS_GATEWAY=https://glutflut.com npm run dev
//   node e2e/inapp.mjs http://127.0.0.1:5173 out-
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://127.0.0.1:5173", out = process.argv[3] ?? "";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const AND = "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36";
const cases = [
  ["ig-android", `${AND} Instagram 400.0 Android`, /^intent:\/\/.*region=region-konstanz.*#i=0123456789ab#Intent;scheme=https;/, "de"],
  ["ig-ios", `${IOS} Instagram 400.0`, /^instagram:\/\/extbrowser\/\?url=http.*region-konstanz.*%23i%3D0123456789ab$/, "de"],
  ["threads-ios", `${IOS} Barcelona 400.0`, /^barcelona:\/\/extbrowser\/\?url=http/, "fr"],
  ["fb-ios", `${IOS} [FBAN/FBIOS;FBAV/500.0]`, /^x-safari-https:\/\//, "pl"],
  ["chrome", AND.replace("; wv", "").replace("Version/4.0 ", ""), null, "de"],
];
const br = await chromium.launch();
await Promise.all(cases.map(async ([name, userAgent, href, lang]) => {
  const c = await br.newContext({ userAgent, viewport: { width: 360, height: 640 } });
  const p = await c.newPage(), steps = [];
  p.on("pageerror", (e) => check(false, `${name}: page error ${e.message}`));
  await p.route("**/api/step", (r) => { steps.push(r.request().postDataJSON().step); return r.fulfill({ status: 204 }); });
  await p.goto(`${base}/?region=region-konstanz&lang=${lang}&watch#i=0123456789ab`);
  await p.waitForSelector("body.watching", { timeout: 40_000 });
  await p.click("#intro-ok");
  if (!href) return check(await p.isHidden("#inapp"), `${name}: no card`);
  check(await p.isVisible("#inapp"), `${name}: card before the location`);
  const got = await p.getAttribute("#inapp-go", "href");
  check(href.test(got) && !got.includes("watch"), `${name}: ${got}`);
  // The scheme itself opens nothing here; only the page's side is checked.
  await p.evaluate(() => document.getElementById("inapp-go").addEventListener("click", (e) => e.preventDefault()));
  await p.click("#inapp-go");
  await p.waitForSelector("#inapp-help:not([hidden])");
  const fits = await p.evaluate(() => { const r = document.getElementById("inapp").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; });
  check(fits, `${name}: fits with the help`);
  await p.screenshot({ path: `${out}${name}.png` });
  await p.click("#inapp-stay");
  await p.waitForTimeout(500);
  await p.waitForFunction(() => !document.getElementById("join").disabled, null, { timeout: 15_000 });
  await p.click("#join");
  check(await p.isHidden("#inapp"), `${name}: asked once`);
  check(steps.includes("leave") && steps.includes("stay") && !steps.includes("join"), `${name}: steps ${steps}`);
}));

async function player(userAgent, lang) {
  const c = await br.newContext({ userAgent, viewport: { width: 360, height: 640 } });
  const p = await c.newPage(), name = `player ${lang}`;
  p.on("pageerror", (e) => check(false, `${name}: page error ${e.message}`));
  await p.addInitScript(() => { localStorage.setItem("elements.token", "staged"); localStorage.setItem("elements.intro", "1"); });
  for (const u of ["step", "session"]) await p.route(`**/api/${u}`, (r) => r.fulfill({ status: 204 }));
  await p.routeWebSocket(/\/ws/, (ws) => {
    const s = ws.connectToServer();
    ws.onMessage((d) => {
      const m = JSON.parse(d);
      if (m.t === "hello") s.send(JSON.stringify({ t: "hello", token: null, tiles: true, watch: true }));
      else if (["view", "ping"].includes(m.t)) s.send(d);
    });
    s.onMessage((d) => {
      const m = JSON.parse(d);
      ws.send(m.t === "welcome" ? JSON.stringify({ ...m, token: "staged", watch: false, faction: "fire" }) : d);
    });
  });
  await p.goto(`${base}/?region=region-konstanz&lang=${lang}`);
  await p.waitForSelector("body[data-side]", { timeout: 40_000 });
  await p.waitForTimeout(500);
  return { p, name };
}
await Promise.all([
  ...["de", "en", "fr", "es", "it", "pl", "pt"].map(async (lang) => {
    const { p, name } = await player(cases[0][1], lang);
    check(await p.isVisible("#inapp") && await p.isHidden("#news"), `${name}: card, no news over it`);
    await p.evaluate(() => (document.getElementById("inapp-help").hidden = false));
    check(await p.evaluate(() => { const r = document.getElementById("inapp").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; }), `${name}: fits with the help`);
    await p.screenshot({ path: `${out}player-${lang}.png` });
    await p.click("#inapp-stay");
    await p.reload();
    await p.waitForSelector("body[data-side]", { timeout: 40_000 });
    await p.waitForTimeout(500);
    check(await p.isHidden("#inapp"), `${name}: only once`);
  }),
  player(cases[4][1], "de").then(async ({ p }) => check(await p.isHidden("#inapp"), "player in chrome: no card")),
]);

// An ad link's page: the mark goes with every step and out to the real browser.
{
  const c = await br.newContext({ userAgent: cases[0][1], viewport: { width: 360, height: 640 } });
  const p = await c.newPage(), ads = [];
  await p.route("**/api/step", (r) => { ads.push(r.request().postDataJSON().ad); return r.fulfill({ status: 204 }); });
  await p.goto(`${base}/?region=region-konstanz&c=konstanz.a&lang=de`);
  await p.waitForSelector("body.watching", { timeout: 40_000 });
  await p.click("#intro-ok");
  check((await p.getAttribute("#inapp-go", "href")).includes("c=konstanz.a"), "ad: mark in the way out");
  await p.click("#inapp-stay");
  await p.waitForTimeout(500);
  check(ads.length && ads.every((a) => a === "konstanz.a"), `ad: mark in the steps ${ads}`);
}
// No city and no location: the city list, with the card on top.
for (const [ua, card] of [[cases[0][1], true], [cases[4][1], false]]) {
  const c = await br.newContext({ userAgent: ua, viewport: { width: 360, height: 640 } });
  const p = await c.newPage();
  await p.route("**/api/step", (r) => r.fulfill({ status: 204 }));
  await p.goto(`${base}/?lang=de`);
  await p.waitForSelector("#outside:not([hidden])", { timeout: 40_000 });
  check((await p.isVisible("#inapp")) === card, `city list: card ${card}`);
  if (!card) continue;
  await p.screenshot({ path: `${out}outside.png` });
  await p.click("#inapp-stay");
  check(await p.isHidden("#inapp") && await p.isVisible("#out-cities button"), "city list: usable after staying");
}
await br.close();
process.exit(ok ? 0 : 1);

// The location on the way to playing (watch.ts, region.ts `locateWhy`): the
// browser's question may stay open, each reason has its words and is counted.
// Watching only and steps staged, so any gateway will do:
//   ELEMENTS_GATEWAY=https://glutflut.com npm run dev
//   node e2e/locate.mjs http://127.0.0.1:5173 out-
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://127.0.0.1:5173", out = process.argv[3] ?? "";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
// Staged browser: `state` of the permission, answers in turn: [after ms, code or 0 for a fix, state then].
const stage = ({ state, answers }) => {
  const perm = new EventTarget();
  perm.state = state;
  window.__set = (s) => { if (s !== perm.state) { perm.state = s; perm.dispatchEvent(new Event("change")); } };
  navigator.permissions.query = async () => perm;
  window.__asked = [];
  navigator.geolocation.getCurrentPosition = (good, bad, o) => {
    window.__asked.push(o.enableHighAccuracy);
    const a = answers.shift();
    if (!a) return;
    setTimeout(() => {
      if (a[2]) window.__set(a[2]);
      if (a[1]) bad({ code: a[1], PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
      else good({ coords: { longitude: 9.1757, latitude: 47.6603 } });
    }, a[0]);
  };
};
const cases = [
  // name, staged, tap?, [text, steps]
  ["read for 14 s, then allowed", { state: "prompt", answers: [[14_000, 0, "granted"]] }, true, /^Mitspielen$/, "ask,ready", "read"],
  ["refused", { state: "prompt", answers: [[500, 1, "denied"]] }, true, /nicht erlaubt/, "ask,nopos,denied", "help"],
  ["closed without an answer", { state: "prompt", answers: [[500, 1]] }, true, /nochmal/, "ask,nopos,dismissed"],
  ["allowed, rough fails, GPS works", { state: "granted", answers: [[300, 3], [300, 0]] }, false, /^Mitspielen$/, "ready", "gps"],
  ["allowed, nothing works", { state: "granted", answers: [[300, 3], [300, 2]] }, false, /am Handy/, "nopos,unavail"],
];
const br = await chromium.launch();
await Promise.all(cases.map(async ([name, staged, tap, text, want, extra]) => {
  const p = await (await br.newContext({ viewport: { width: 360, height: 640 } })).newPage(), steps = [];
  p.on("pageerror", (e) => check(false, `${name}: page error ${e.message}`));
  await p.addInitScript(() => localStorage.setItem("elements.intro", "1"));
  await p.addInitScript(stage, staged);
  await p.route("**/api/step", (r) => { steps.push(r.request().postDataJSON().step); return r.fulfill({ status: 204 }); });
  await p.goto(`${base}/?region=region-konstanz&lang=de&watch`);
  await p.waitForSelector("body.watching", { timeout: 40_000 });
  // Other cards of the day would cover the button.
  await p.evaluate(() => setInterval(() => { for (const i of ["intro", "news", "story", "notice"]) { const e = document.getElementById(i); if (e) e.hidden = true; } }, 50));
  const join = p.locator("#join");
  if (tap) {
    await p.waitForFunction(() => /freigeben/.test(document.getElementById("join").textContent), null, { timeout: 15_000 });
    await p.evaluate(() => document.getElementById("join").click());
  }
  if (extra === "read") {
    await p.waitForTimeout(12_500);
    check(/erlauben/.test(await join.textContent()), `${name}: still waiting after 12 s: ${await join.textContent()}`);
    await p.screenshot({ path: `${out}asking.png` });
  }
  const re = [text.source, text.flags];
  await p.waitForFunction(([s, f]) => new RegExp(s, f).test(document.getElementById("join").textContent), re, { timeout: 20_000 }).catch(() => {});
  const said = await join.textContent();
  check(text.test(said) && !(await join.isDisabled()), `${name}: ${said}`);
  check(steps.join() === want, `${name}: steps ${steps}`);
  if (extra === "gps") check((await p.evaluate(() => window.__asked.join())) === "false,true", `${name}: second try precise`);
  if (extra === "help") {
    await p.screenshot({ path: `${out}denied.png` });
    await join.click();
    check(await p.isVisible("#gps-help"), `${name}: a tap opens the help`);
    await p.screenshot({ path: `${out}help.png` });
    // Allowed in the settings: goes on by itself.
    await p.evaluate(() => { navigator.geolocation.getCurrentPosition = (g) => g({ coords: { longitude: 9.1757, latitude: 47.6603 } }); window.__set("granted"); });
    await p.waitForTimeout(500);
    check((await p.isHidden("#gps-help")) && (await join.textContent()) === "Mitspielen", `${name}: allowed later: ${await join.textContent()}`);
  }
}));
// The start page (no city known): shown after 9 s though the question is open,
// a later answer opens the city.
const start = async () => {
  const p = await (await br.newContext({ viewport: { width: 360, height: 640 } })).newPage();
  p.on("pageerror", (e) => check(false, `start: page error ${e.message}`));
  await p.addInitScript(stage, { state: "prompt", answers: [[13_000, 0, "granted"], [100, 0]] });
  await p.route("**/api/step", (r) => r.fulfill({ status: 204 }));
  // Only up to the choice of the city: playing would join.
  await p.goto(`${base}/?lang=de`);
  await p.waitForSelector("#outside:not([hidden])", { timeout: 20_000 });
  check(!/region=/.test(p.url()), "start: page while the question is open");
  await p.route(/region=region-konstanz/, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "city" }));
  await p.waitForURL(/region=region-konstanz/, { timeout: 15_000 }).then(() => check(true, "start: a late answer opens the city"), () => check(false, `start: ${p.url()}`));
};
// Every text fits the button beside the two cheers, in all languages.
const texts = async () => {
  const p = await (await br.newContext({ viewport: { width: 360, height: 640 } })).newPage();
  await p.goto(`${base}/?region=region-konstanz&lang=de&watch`);
  await p.waitForSelector("body.watching", { timeout: 40_000 });
  for (const lang of ["de", "en", "es", "fr", "it", "pl", "pt"]) {
    const bad = await p.evaluate(async (lang) => {
      const all = (await import(`/src/locales/${lang}.ts`))[lang], b = document.getElementById("join");
      return ["asking", "denied", "unavail", "nopos", "locating"].map((k) => all[`watch.${k}`]).filter((x) => {
        b.textContent = x ?? "";
        const r = b.getBoundingClientRect();
        return !x || b.scrollWidth > b.clientWidth + 1 || r.height > 80 || r.right > innerWidth;
      });
    }, lang);
    check(!bad.length, `${lang}: texts fit ${bad}`);
  }
};
await Promise.all([start(), texts()]);
await br.close();
console.log(ok ? "all ok" : "FAILED");
process.exit(ok ? 0 : 1);

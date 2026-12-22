// The mood map on by itself for new visitors (mood.ts). Watching only, the
// moods are staged, so any gateway will do:
//   ELEMENTS_GATEWAY=https://glutflut.com npm run dev
//   node e2e/mood.mjs http://127.0.0.1:5173 out-
// MOOD_FROM=<server>: take the demo day's moods from another server than the gateway.
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://127.0.0.1:5173", out = process.argv[3] ?? "";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const br = await chromium.launch();
async function visit(name, { data, places, token = false, query = "" }) {
  const c = await br.newContext({ viewport: { width: 360, height: 640 } });
  const p = await c.newPage(), asked = [];
  p.on("pageerror", (e) => check(false, `${name}: page error ${e.message}`));
  if (token) await p.addInitScript(() => localStorage.setItem("elements.token", "staged"));
  await p.addInitScript(() => localStorage.setItem("elements.intro", "1"));
  await p.route("**/api/step", (r) => r.fulfill({ status: 204 }));
  // Staged from the region's demo day.
  await p.route("**/api/mood?*", async (r) => {
    asked.push(1);
    if (places) return r.fulfill({ json: { day: "2025-12-06", k: 3, places } });
    if (!data) return r.fulfill({ json: { day: null, k: 3, places: [] } });
    const u = new URL(r.request().url());
    return r.fulfill({ response: await r.fetch({ url: `${process.env.MOOD_FROM ?? u.origin}${u.pathname}${u.search}&demo=1` }) });
  });
  await p.goto(`${base}/?region=region-konstanz&lang=de&watch${query}`);
  await p.waitForSelector("body.watching", { timeout: 40_000 });
  await p.waitForTimeout(4000);
  const on = () => p.evaluate(() => document.getElementById("nav-mood").classList.contains("on"));
  return { p, asked, on, toast: () => p.evaluate(() => { const t = document.getElementById("toast"); return t.hidden ? "" : t.textContent; }) };
}
const staged = (name, lon, spans) => ({ name, spans, ring: [[lon, 47.66], [lon + 0.003, 47.66], [lon + 0.003, 47.663], [lon, 47.663], [lon, 47.66]] });
await Promise.all([
(async () => {
  // An area lies pale under its places: a tap says the place, beside it the area.
  const area = { ...staged("Altstadt", 9.16, { 7: { ruhig: 60, voll: 40 } }), area: true, ring: [[9.16, 47.65], [9.19, 47.65], [9.19, 47.67], [9.16, 47.67], [9.16, 47.65]] };
  const v = await visit("area", { places: [area, staged("Altstadt", 9.174, { 7: { laut: 100 } })] });
  await v.p.addStyleTag({ content: "#news, #story, #notice, .card { display: none !important }" });
  const said = [];
  for (const y of [180, 230, 280, 330]) for (const x of [40, 110, 180, 250]) {
    await v.p.mouse.click(x, y);
    await v.p.waitForTimeout(60);
    said.push(await v.toast());
  }
  check(said.some((s) => s.startsWith("Rund um Altstadt: 🍃")), "area says its name and shares");
  check(!said.some((s) => s.startsWith("Rund um Altstadt") && s.includes("laut")), "never the place's shares");
  if (out) await v.p.screenshot({ path: `${out}area.png` });
})(),
(async () => {
  // Nothing on the last day: opens on the shortest period with something; the buttons switch.
  const v = await visit("spans", { places: [staged("Alt", 9.17, { 28: { ruhig: 100 }, 0: { ruhig: 60, voll: 40 } }), staged("Neu", 9.176, { 0: { laut: 100 } })] });
  const state = () => v.p.evaluate(() => ({
    b: [...document.querySelectorAll("#mood-key-spans button")].map((b) => (b.disabled ? "-" : b.getAttribute("aria-pressed") === "true" ? "X" : "o")).join(""),
    n: document.querySelectorAll("#mood-key-list li").length,
    title: document.getElementById("mood-key-day").textContent,
  }));
  const a = await state();
  check(a.b === "--Xo" && a.n === 1 && !a.title.includes("Dezember"), `opens on 4 weeks: ${JSON.stringify(a)}`);
  await v.p.evaluate(() => document.querySelectorAll("#mood-key-spans button")[3].click());
  const b = await state();
  check(b.b === "--oX" && b.n === 2, `all: ${JSON.stringify(b)}`);
})(),
(async () => {
  // Equally common signs: the same order however the server lists the places.
  const places = [["A", "voll"], ["B", "ruhig"], ["C", "leer"]].map(([name, c], i) => staged(name, 9.17 + i * 0.004, { 1: { [c]: 100 } }));
  const texts = await Promise.all([places, [...places].reverse()].map(async (c) => {
    const v = await visit("order", { places: c });
    return v.p.evaluate(() => [...document.querySelectorAll("#mood-key-list li")].map((l) => l.textContent).join(" | "));
  }));
  check(texts[0] && texts[0] === texts[1], `legend order is fixed: ${texts[0]} / ${texts[1]}`);
})(),
(async () => {
  const v = await visit("new", { data: true });
  check(await v.on(), "new visitor: on by itself");
  // The news card of the day would cover the map.
  await v.p.addStyleTag({ content: "#news, #story, #notice, .card { display: none !important }" });
  await v.p.waitForFunction(() => document.getElementById("toast").hidden, null, { timeout: 20_000 }).catch(() => {});
  const look = () => v.p.evaluate(() => {
    const k = document.getElementById("mood-key"), r = k.getBoundingClientRect(), j = document.getElementById("join").getBoundingClientRect();
    return { shown: r.height > 0, h: Math.round(r.height), fits: r.left >= 0 && r.right <= innerWidth && r.bottom <= j.top, n: k.querySelectorAll("li").length, text: k.innerText };
  });
  const l = await look();
  check(l.shown && l.fits && l.n > 0, `legend: ${l.h}px, ${l.text.replace(/\n/g, " | ")}`);
  // Worst case: every sign at once.
  await v.p.evaluate(() => {
    const ul = document.getElementById("mood-key-list"), li = ul.firstElementChild;
    globalThis.kept = [...ul.children];
    ul.replaceChildren(...["einladend", "ruhig", "leer", "voll", "laut", "unangenehm", "dunkel", "kalt", "Verkehr", "schmutzig"].map((w) => Object.assign(li.cloneNode(), { textContent: `✨ ${w}` })));
  });
  const w = await look();
  const sp = await v.p.evaluate(() => { const r = [...document.querySelectorAll("#mood-key-spans button")].map((b) => b.getBoundingClientRect()); return { row: new Set(r.map((x) => x.top)).size, h: r[0].height, right: r.at(-1).right }; });
  check(sp.row === 1 && sp.h >= 32 && sp.right <= 360, `periods in one row: ${JSON.stringify(sp)}`);
  check(w.fits && w.h <= 200, `legend with all ten signs: ${w.h}px`);
  await v.p.evaluate(() => document.getElementById("mood-key-list").replaceChildren(...globalThis.kept));
  await v.p.screenshot({ path: `${out}mood.png` });
  await v.p.evaluate(() => document.getElementById("nav-mood").click());
  check(!(await v.on()) && !(await look()).shown, "new visitor: the button turns it off, legend too");
  await v.p.evaluate(() => document.getElementById("nav-mood").click());
  await v.p.waitForSelector("#mood-key:not([hidden])", { state: "attached" });
  await v.p.evaluate(() => document.getElementById("mood-key-close").click());
  check((await v.on()) && !(await look()).shown, "legend closed: the map stays");
})(),
(async () => {
  const v = await visit("empty", { data: false });
  const said = await v.toast();
  check(v.asked.length === 1 && !(await v.on()) && !said.includes("Stimmung") && (await v.p.isHidden("#mood-key")), `no data: off and silent (${said})`);
  await v.p.evaluate(() => document.getElementById("nav-mood").click());
  await v.p.waitForFunction(() => document.getElementById("toast").textContent.includes("Stimmung"), null, { timeout: 8000 });
  check(true, "no data: a tap says so");
})(),
(async () => {
  const v = await visit("player", { data: true, token: true });
  check(!v.asked.length && !(await v.on()), "known player: stays off");
})(),
(async () => {
  const v = await visit("kiosk", { data: true, query: "&kiosk" });
  check(!v.asked.length && !(await v.on()), "screen: stays off");
})(),
]);
await br.close();
process.exit(ok ? 0 : 1);

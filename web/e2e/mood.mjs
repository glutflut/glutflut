// The mood map on by itself for new visitors (mood.ts). Watching only, the
// moods are staged, so any gateway will do:
//   ELEMENTS_GATEWAY=https://glutflut.com npm run dev
//   node e2e/mood.mjs http://127.0.0.1:5173 out-
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://127.0.0.1:5173", out = process.argv[3] ?? "";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const br = await chromium.launch();
async function visit(name, { data, cells, token = false, query = "" }) {
  const c = await br.newContext({ viewport: { width: 360, height: 640 } });
  const p = await c.newPage(), asked = [];
  p.on("pageerror", (e) => check(false, `${name}: page error ${e.message}`));
  if (token) await p.addInitScript(() => localStorage.setItem("elements.token", "staged"));
  await p.addInitScript(() => localStorage.setItem("elements.intro", "1"));
  await p.route("**/api/step", (r) => r.fulfill({ status: 204 }));
  // Staged from the region's demo day.
  await p.route("**/api/mood?*", async (r) => {
    asked.push(1);
    if (cells) return r.fulfill({ json: { day: "2025-12-06", k: 5, cells } });
    if (!data) return r.fulfill({ json: { day: null, k: 5, cells: [] } });
    return r.fulfill({ response: await r.fetch({ url: `${r.request().url()}&demo=1` }) });
  });
  await p.goto(`${base}/?region=region-konstanz&lang=de&watch${query}`);
  await p.waitForSelector("body.watching", { timeout: 40_000 });
  await p.waitForTimeout(4000);
  const on = () => p.evaluate(() => document.getElementById("nav-mood").classList.contains("on"));
  return { p, asked, on, toast: () => p.evaluate(() => { const t = document.getElementById("toast"); return t.hidden ? "" : t.textContent; }) };
}
await Promise.all([
(async () => {
  // Equally common signs: the same order however the server lists the cells.
  const cells = [["891f8e813cbffff", { voll: 100 }], ["891f8e8ac93ffff", { ruhig: 100 }], ["891f8e81223ffff", { leer: 100 }]];
  const texts = await Promise.all([cells, [...cells].reverse()].map(async (c) => {
    const v = await visit("order", { cells: c });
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
  check(w.fits && w.h <= 160, `legend with all ten signs: ${w.h}px`);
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

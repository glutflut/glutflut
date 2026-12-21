// The mood map on by itself for new visitors (mood.ts). Watching only, the
// moods are staged, so any gateway will do:
//   ELEMENTS_GATEWAY=https://glutflut.com npm run dev
//   node e2e/mood.mjs http://127.0.0.1:5173 out-
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://127.0.0.1:5173", out = process.argv[3] ?? "";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const br = await chromium.launch();
async function visit(name, { data, token = false, query = "" }) {
  const c = await br.newContext({ viewport: { width: 360, height: 640 } });
  const p = await c.newPage(), asked = [];
  p.on("pageerror", (e) => check(false, `${name}: page error ${e.message}`));
  if (token) await p.addInitScript(() => localStorage.setItem("elements.token", "staged"));
  await p.addInitScript(() => localStorage.setItem("elements.intro", "1"));
  await p.route("**/api/step", (r) => r.fulfill({ status: 204 }));
  // Staged from the region's demo day.
  await p.route("**/api/mood?*", async (r) => {
    asked.push(1);
    if (!data) return r.fulfill({ json: { day: null, k: 5, cells: [] } });
    return r.fulfill({ response: await r.fetch({ url: `${r.request().url()}&demo=1` }) });
  });
  await p.goto(`${base}/?region=region-konstanz&lang=de&watch${query}`);
  await p.waitForSelector("body.watching", { timeout: 40_000 });
  await p.waitForTimeout(4000);
  const on = () => p.evaluate(() => document.getElementById("nav-mood").classList.contains("on"));
  return { p, asked, on, toast: () => p.evaluate(() => { const t = document.getElementById("toast"); return t.hidden ? "" : t.textContent; }) };
}
{
  const v = await visit("new", { data: true });
  check(await v.on(), "new visitor: on by itself");
  await v.p.screenshot({ path: `${out}mood.png` });
  await v.p.evaluate(() => document.getElementById("nav-mood").click());
  check(!(await v.on()), "new visitor: the button turns it off");
}
{
  const v = await visit("empty", { data: false });
  const said = await v.toast();
  check(v.asked.length === 1 && !(await v.on()) && !said.includes("Stimmung"), `no data: off and silent (${said})`);
  await v.p.evaluate(() => document.getElementById("nav-mood").click());
  await v.p.waitForFunction(() => document.getElementById("toast").textContent.includes("Stimmung"), null, { timeout: 8000 });
  check(true, "no data: a tap says so");
}
{
  const v = await visit("player", { data: true, token: true });
  check(!v.asked.length && !(await v.on()), "known player: stays off");
}
{
  const v = await visit("kiosk", { data: true, query: "&kiosk" });
  check(!v.asked.length && !(await v.on()), "screen: stays off");
}
await br.close();
process.exit(ok ? 0 : 1);

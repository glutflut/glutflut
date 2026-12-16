// Dashboard map by time slice: every slice draws, solid and pale add up, the
// choice of days carries over. Needs simulated weeks in a test database:
//   elements-server demo --weeks /tmp/w.jsonl --write --runs 3 --players 80 --day <a Monday>
// and zones (geo.zones) for the ratings.
//   node e2e/slices.mjs [base] [token] [data] [shots-dir]
import { chromium } from "playwright";
import { REGION } from "./where.mjs";

const [base = "http://127.0.0.1:5080", token = "test", data = "synthetic", S = ""] = process.argv.slice(2);
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
const b = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
for (const [name, viewport] of [["wide", { width: 1200, height: 1100 }], ["phone", { width: 360, height: 800 }]]) {
  const p = await (await b.newContext({ viewport, locale: "de-DE" })).newPage();
  p.on("pageerror", (e) => check(false, `[pageerror] ${e.message}`));
  await p.goto(`${base}/dashboard.html?region=${REGION}&token=${token}`);
  await p.waitForFunction(() => document.querySelectorAll("#tiles .tile").length > 0, null, { timeout: 60000 });
  await p.selectOption("#data", data);
  await p.waitForTimeout(2500);
  const caption = () => p.locator("#map-caption").textContent();
  const label = () => p.locator("#slot-label").textContent();
  const shot = async (n) => {
    if (!S) return;
    await p.waitForTimeout(700);
    await p.locator("section.card:has(#map)").screenshot({ path: `${S}/${name}-${n}.png` });
  };
  const by = async (k) => {
    await p.locator(`#ctl-slice [data-by=${k}]`).click();
    await p.waitForTimeout(700);
  };
  check(await p.locator("#ctl-slice [data-by=period].on").isVisible(), `${name}: from the demo day back to the whole period`);
  check(/Summe/.test(await caption()) && (await p.locator("#ctl-slot").isHidden()), `${name}: whole period: ${(await caption()).slice(0, 120)}`);
  check(await p.locator("#ctl-slice [data-by=quarter]").isDisabled(), `${name}: no quarter hours for hexagons`);
  await shot("hex-period");
  await by("week");
  const week = await label();
  check(/\d/.test(week), `${name}: week ${week}`);
  await shot("hex-week");
  await by("hour");
  check((await p.locator("#scope").inputValue()).startsWith("week:"), `${name}: the week carries over to its hours, ${await label()}`);
  await by("day");
  const day = await label();
  await shot("hex-day");
  await by("hour");
  check((await p.locator("#scope").inputValue()).startsWith("day:"), `${name}: so does the day ${day}`);
  await p.selectOption("#scope", "");
  await p.waitForTimeout(700);
  check(/Blass/.test(await caption()), `${name}: pale cells in the hour view`);
  await shot("hex-hour");
  check(await p.locator("#ctl-hex [data-res='11']").isDisabled(), `${name}: no hours for 25 m hexagons`);
  await by("day");
  await p.locator("#ctl-hex [data-res='11']").click();
  await p.waitForTimeout(700);
  check((await p.locator("#ctl-slice [data-by=hour]").isDisabled()) && (await p.locator("#map-legend .sw").count()) > 1, `${name}: 25 m hexagons by the day`);
  await shot("hex-25m-day");
  await p.locator(".tabs [data-mode=dwell]").click();
  await by("quarter");
  check(/^\d\d:\d\d–\d\d:\d\d$/.test(await label()), `${name}: quarter hour ${await label()}`);
  await shot("streets-quarter");
  const before = await label();
  await p.locator("#play").click();
  await p.waitForTimeout(1200);
  await p.locator("#play").click();
  check((await label()) !== before, `${name}: replay moves on`);
  await p.locator(".tabs [data-mode=ratings]").click();
  await p.waitForTimeout(700);
  check(await p.locator("#ctl-slice [data-by=hour].on").isVisible(), `${name}: ratings fall back to hours`);
  await shot("ratings-hour");
  await by("period");
  check(/mindestens 3 Personen/.test(await caption()), `${name}: ratings per place: ${(await caption()).slice(-110)}`);
  const top = (await p.locator("#places text").allTextContents()).join(" ");
  check(/^1\. \D/.test(top) && !/Knoten/.test(top), `${name}: places by name: ${top.slice(0, 60)}`);
  await shot("ratings-period");
  // Ratings from before V42 show with real data only.
  const old = p.locator("#old-ratings-card");
  check((await old.isVisible()) === (data !== "synthetic" && (await p.locator("#old-ratings li").count()) > 0), `${name}: earlier ratings: ${await p.locator("#old-ratings li").count()} places`);
  if (S && (await old.isVisible())) await old.screenshot({ path: `${S}/${name}-old-ratings.png` });
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(wide <= 0, `${name}: nothing wider than the screen (${wide})`);
  await p.selectOption("#data", "demo");
  await p.waitForTimeout(2500);
  const shows = (k) => p.locator(`#ctl-slice [data-by=${k}]`).isVisible();
  check(!(await shows("period")) && !(await shows("week")) && (await shows("day")) && (await shows("hour")), `${name}: the demo is one day, with hours; ${(await caption()).slice(0, 90)}`);
  await shot("demo-hour");
}
await b.close();
process.exit(failed ? 1 : 0);

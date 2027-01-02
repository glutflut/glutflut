// The mini-game on trial (`?mini`, channel.ts): off without the switch, opens
// from a junction's card, solved by tapping, closes when walking on.
//   node e2e/channel.mjs [out-]      # server with ELEMENTS_ALLOW_SIM=1, vite on 5173
import { chromium } from "playwright";
import { AT, REGION } from "./where.mjs";
const out = process.argv[2] ?? "";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const [lat, lon] = AT.split(",").map(Number);
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

async function open(side, mini) {
  const page = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await page.goto(`http://127.0.0.1:5173/?sim&side=${side}&lang=de&region=${REGION}&at=${AT}${mini ? "&mini" : ""}`);
  await page.waitForFunction(() => window.__card, null, { timeout: 30_000 });
  await page.waitForTimeout(6000);
  await page.getByText("Los geht's").click({ timeout: 1500 }).catch(() => {});
  return page;
}
// Cards of the junctions nearest to the player until one offers the game.
async function offer(page) {
  const d = await (await fetch(`http://127.0.0.1:5080/api/region?region=${REGION}`)).json();
  const near = d.nodes.features.map((f) => [f.id, Math.hypot((f.geometry.coordinates[0] - lon) * 0.67, f.geometry.coordinates[1] - lat) * 111_320]).sort((a, b) => a[1] - b[1]).slice(0, 8);
  for (const [id] of near) {
    await page.evaluate((i) => window.__card(i), id);
    await page.waitForTimeout(1500);
    if (await page.locator("#node-mini button").isVisible()) return true;
  }
  return false;
}
const plain = await open("water", false);
check(!(await offer(plain)), "no game without the switch");
await plain.close();
for (const side of ["water", "fire"]) {
  const page = await open(side, true);
  check(await offer(page), `${side}: a junction here offers it`);
  await page.screenshot({ path: `${out}${side}-card.png` });
  await page.locator("#node-mini button").click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}${side}-start.png` });
  for (let round = 0; round < 3; round++) {
    // The ways through, and the one with the fewest taps.
    const plan = await page.evaluate(() => {
      const z = window.__channel(), down = (a, b) => (z.side === "water" ? a - b : b - a) >= 0.05;
      const all = [], go = (p) => {
        const n = p.at(-1);
        if (n === z.goal) return void (z.drops.every((d) => p.includes(d)) && all.push([...p]));
        for (const w of z.spots[n].ways) if (down(z.spots[n].h, z.spots[w.to].h)) go([...p, w.to]);
      };
      go([z.start]);
      const taps = all.map((p) => p.slice(0, -1).map((n, i) => { const s = z.spots[n], k = s.ways.length; return [n, (s.ways.findIndex((w) => w.to === p[i + 1]) - s.gate + k) % k]; }));
      return { taps: taps.sort((a, b) => a.reduce((s, x) => s + x[1], 0) - b.reduce((s, x) => s + x[1], 0))[0], par: z.par, spots: z.spots.map((s) => s.p) };
    });
    let n = 0;
    for (const [spot, k] of plan.taps) for (let i = 0; i < k; i++, n++) {
      const at = await page.evaluate((p) => { const m = document.getElementById("channel-pic").getScreenCTM(); return [p[0] * m.a + m.e, p[1] * m.d + m.f]; }, plan.spots[spot]);
      await page.mouse.click(...at);
      if (n === 2 && !round) { await page.waitForTimeout(1600); await page.screenshot({ path: `${out}${side}-mid.png` }); }
    }
    await page.waitForTimeout(2000);
    const say = await page.locator("#channel-say").innerText();
    check(say.startsWith("Geschafft") && n === plan.par, `${side}: solved in ${n} taps ("${say}")`);
    await page.screenshot({ path: `${out}${side}-won${round}.png` });
    if (round < 2) await page.locator("#channel-again").click();
    await page.waitForTimeout(800);
  }
  if (side === "fire") {
    // A step away: closed (sim: a tap on the map moves, so behind the dialog).
    await page.evaluate(() => { document.getElementById("channel").style.pointerEvents = "none"; });
    await page.evaluate(() => { document.querySelector(".channel-box").style.visibility = "hidden"; });
    await page.mouse.click(60, 250);
    await page.waitForTimeout(2500);
    check(await page.locator("#channel").isHidden(), "walking on closes it");
  } else {
    await page.locator("#channel-done").click();
    check(await page.locator("#channel").isHidden(), "finish closes it");
  }
  await page.close();
}
await browser.close();
console.log(ok ? "ok" : "FAILED");
process.exit(ok ? 0 : 1);

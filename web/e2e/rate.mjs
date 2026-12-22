// "Wie ist es hier?" (rate.ts): after the second claim near a zone the app asks by itself
// (a card, with the city's question first if one runs there); one tap answers.
// Then the mood map button. Screenshots at 360x640.
//   node e2e/rate.mjs [base, default http://127.0.0.1:5173] [out dir]
// E2E_OUTSKIRTS=1 with E2E_AT far from every zone: the card must stay away.
// Server: ELEMENTS_ALLOW_SIM=1, ELEMENTS_POW_BITS=0, ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1'.
import { chromium } from "playwright";
import { tmpdir } from "node:os";
import { AT, REGION } from "./where.mjs";

const [base = "http://127.0.0.1:5173", out = tmpdir()] = process.argv.slice(2);
let failed = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed++;
};

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
// The server's replies to claims, not the toast: points float over the map.
const replies = [];
page.on("websocket", (ws) =>
  ws.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string" || !payload.includes('"claim"')) return;
    for (const m of [JSON.parse(payload)].flat()) if (m.t === "claim") replies.push(m);
  }),
);
await page.goto(`${base}/?sim&at=${AT}&region=${REGION}`);
await page.waitForFunction(() => document.getElementById("me-sub")?.textContent?.match(/\d/), null, { timeout: 60_000 });
// The first-visit card goes first.
if (await page.isVisible("#intro")) await page.click("#intro-ok");
await page.waitForTimeout(500);

const claim = async () => {
  await page.waitForFunction(() => !(document.getElementById("claim")).disabled, null, { timeout: 15_000 });
  await page.click("#claim");
  await page.waitForTimeout(1300);
  return page.textContent("#toast");
};
// Two claims that take (a spot may run out of junctions to take).
let took = 0;
for (let i = 0; i < 20 && took < 2; i++) {
  // Walk on (sim: a tap on the map), the junctions here are taken.
  if (i) {
    // Cards after the first claim cover the map.
    while (await page.isVisible("#story")) await page.click("#story-close");
    await page.mouse.click(300, 200 + (i % 3) * 70);
    await page.waitForTimeout(2500);
  }
  const msg = await claim();
  console.log(`claim ${i + 1}:`, msg);
  const m = replies.at(-1);
  console.log("  reply:", m ? `ok=${m.ok} reason=${m.reason ?? "-"} place=${!!m.place}` : "none");
  if (replies.filter((x) => x.ok).length === took) continue;
  took++;
  check(!!m.place === !process.env.E2E_OUTSKIRTS, "the reply says whether a zone is near", String(!!m.place));
  if (took === 1) check(await page.isHidden("#sheet"), "no card after the first claim");
}
check(took === 2, "two claims took", String(took));
// A story card (the side card after joining) holds the question back until closed.
for (let i = 0; i < 16 && (await page.isHidden("#sheet")); i++) {
  if (await page.isVisible("#story")) await page.click("#story-close");
  // A find on the way goes first too.
  if (await page.isVisible("#find-card")) await page.locator("#find-card button:visible").first().click();
  await page.waitForTimeout(500);
}
const asked = await page.evaluate(() => {
  const s = document.getElementById("sheet");
  return !s.hidden && s.classList.contains("asked");
});
if (process.env.E2E_OUTSKIRTS) {
  check(!asked, "no card away from every zone");
  await browser.close();
  process.exit(failed ? 1 : 0);
}
check(asked, "card after the second claim");
const q = await page.evaluate(() => (document.getElementById("sheet-q").hidden ? null : document.getElementById("sheet-q-title").textContent));
console.log("city question:", q ?? "(none here)");
await page.screenshot({ path: `${out}/rate-card.png` });
const box = await page.locator("#sheet").boundingBox();
const bar = await page.locator("#actions").boundingBox();
console.log("card", box, "actions", bar);
check(box && box.y >= 0 && box.y + box.height <= 640, "card fits the screen (a sheet over the buttons)", `${Math.round(box.y)}..${Math.round(box.y + box.height)}`);
if (q) await page.click("#sheet-q-chips button");
await page.click(".pair:nth-child(1) button:nth-child(1)");
await page.click(".pair:nth-child(3) button:nth-child(2)");
await page.click("#sheet button[data-tag]");
check(await page.isVisible("#sheet-done"), "Fertig shows after a choice");
await page.screenshot({ path: `${out}/rate-chosen.png` });
const card = await page.locator("#sheet").boundingBox();
check(card.y >= 0 && card.y + card.height <= 640, "chosen card fits the screen", `${Math.round(card.y)}..${Math.round(card.y + card.height)}`);
await page.click("#sheet-done");
await page.waitForTimeout(800);
// The thanks may give way to a streak note at once; the server's rows are checked by the caller.
console.log("after the answer:", await page.textContent("#toast"));
check(await page.isHidden("#sheet"), "card gone after the answer");

while (await page.isVisible("#story")) await page.click("#story-close");
await page.click("#nav-more");
await page.waitForTimeout(300);
await page.click("#nav-mood");
await page.waitForTimeout(1500);
console.log("mood:", await page.textContent("#toast"));
await page.screenshot({ path: `${out}/rate-mood.png` });
await browser.close();
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);

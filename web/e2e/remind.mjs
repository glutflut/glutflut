// The calendar card after the third claim (remind.ts, calendar.rs), and page
// loads and steps counted per day (opens.rs). Local server with a local
// database that has the chapter test-1 in region-konstanz, coming or (for the
// chapter bar too) running; ELEMENTS_POW_BITS=0,
// ELEMENTS_TRUST_AFTER_S=0, ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1'.
//   DB=<url of the local database> node e2e/remind.mjs out-
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
const out = process.argv[2] ?? "", { DB } = process.env;
const BASE = "http://127.0.0.1:5080", APP = process.env.APP ?? BASE, R = "region-konstanz";
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const sql = (q) => execFileSync("psql", [DB, "-XAtc", q], { encoding: "utf8" }).trim();
const hits = () => Object.fromEntries(sql("select code, hits from analytics.link_day where day = current_date").split("\n").filter(Boolean).map((l) => l.split("|")).map(([c, n]) => [c, +n]));
const IG = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0";

const cal = await fetch(`${BASE}/api/calendar.ics?region=${R}&key=test-1&lang=de`), ics = await cal.text();
check(cal.status === 200 && cal.headers.get("content-type").startsWith("text/calendar") && ics.includes("SUMMARY:Glut & Flut: Testkapitel\\, eins"), "calendar file"); console.log(ics);
check((await fetch(`${BASE}/api/calendar.ics?region=${R}&key=nope`)).status === 404, "unknown chapter: 404");
check((await fetch(`${BASE}/api/step`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"step":"x"}' })).status === 400, "unknown step: 400");

const br = await chromium.launch();
const at = { latitude: 47.6604, longitude: 9.1764 };
const open = async (o, path = `/?region=${R}&lang=de`) => {
  const c = await br.newContext({ viewport: { width: 360, height: 640 }, locale: "de-DE", geolocation: at, ...o });
  const p = await c.newPage(); p.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await p.goto(APP + path); await p.waitForTimeout(5000); return p;
};
// Instagram's browser without a location.
const p1 = await open({ userAgent: IG });
await p1.evaluate(() => document.getElementById("intro").hidden = true);
await p1.click("#join"); await p1.waitForTimeout(12000);
// One that plays.
const p2 = await open({ userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36", permissions: ["geolocation"] });
await p2.evaluate(() => document.getElementById("intro").hidden = true);
await p2.waitForTimeout(3000); await p2.click("#join"); await p2.waitForTimeout(7000);
const h = hits(); console.log(h);
check(h["open:ig"] === 1 && h["step:ask:ig"] === 1 && h["step:nopos:ig"] === 1, "Instagram's browser: opened, asked, no location");
check(h.open === 1 && h["step:ready"] === 1 && h["step:join"] === 1, "the other: opened, ready, joined");

// Two claims behind it: the next one brings the card.
await p2.evaluate(() => { localStorage.setItem("elements.remind", '{"n":2,"keys":[]}'); localStorage.setItem("elements.intro", "1"); localStorage.setItem("elements.storySeen", "[]"); });
await p2.reload(); await p2.waitForTimeout(7000);
const closeCards = () => p2.evaluate(() => { for (const id of ["intro", "news"]) { const e = document.getElementById(id); if (e) e.hidden = true; } });
await closeCards();
for (let i = 0; i < 8 && (await p2.evaluate(() => JSON.parse(localStorage.getItem("elements.remind")).n)) < 3; i++) {
  await p2.evaluate(() => document.getElementById("claim").click()); await p2.waitForTimeout(3000);
}
for (let i = 0; i < 15 && (await p2.evaluate(() => document.getElementById("remind").hidden)); i++) {
  await p2.evaluate(() => { for (const b of document.querySelectorAll("#story button, #profile-ask button")) if (b.offsetParent) { b.click(); break; } });
  await p2.waitForTimeout(2000);
}
const v = await p2.evaluate(() => { const r = document.getElementById("remind"), b = r.getBoundingClientRect(); const cs = document.getElementById("chapter-cal"); return { hidden: r.hidden, text: r.innerText, href: document.getElementById("remind-go").getAttribute("href"), in: b.bottom <= innerHeight && b.right <= innerWidth, cal: cs.hidden, wide: document.documentElement.scrollWidth > innerWidth }; });
console.log(v); await p2.screenshot({ path: `${out}card.png` });
check(!v.hidden && /Testkapitel, eins (beginnt|endet) am/.test(v.text) && v.in && !v.wide, "the card names the date");
check((await p2.request.get(`${BASE}${v.href}`)).status() === 200, "its link works");
await p2.evaluate(() => { document.getElementById("remind-later").click(); document.getElementById("chapter").click(); }); await p2.waitForTimeout(800);
await p2.screenshot({ path: `${out}bar.png` });
const running = sql("select starts < now() from game.chapters where key = 'test-1'") === "t";
check(await p2.evaluate(() => document.getElementById("remind").hidden), "closed");
if (running) check(await p2.evaluate(() => !document.getElementById("chapter-cal").hidden && document.getElementById("chapter-cal").offsetParent !== null), "also in the chapter bar");
await br.close();
console.log(ok ? "ok" : "FAILED"); process.exit(ok ? 0 : 1);

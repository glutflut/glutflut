// Post editor (editor-posts.ts): the outcome tabs only where the outcome
// matters, "ahead" while a chapter runs, "wins" at its end. Opens the form
// only, saves nothing. Server with ELEMENTS_OPS_TOKEN=local, vite on 5173:
//   node e2e/posttabs.mjs http://127.0.0.1:5173 out-
import { chromium } from "playwright";
import { REGION } from "./where.mjs";
const [base = "http://127.0.0.1:5173", out = ""] = process.argv.slice(2);
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const br = await chromium.launch();
const p = await (await br.newContext({ viewport: { width: 1280, height: 900 }, locale: "de-DE" })).newPage();
p.setDefaultTimeout(8000);
p.on("pageerror", (e) => check(false, `page error ${e.message}`));
await p.addInitScript(([r]) => { localStorage.setItem("elements.ops", "local"); localStorage.setItem("ed-region", r); }, [REGION]);
await p.goto(`${base}/editor.html?lang=de`);
await p.click('[data-tab="beitraege"]');
await p.click("#post-new");
await p.waitForSelector("#post-form:not([hidden])");
const look = () => p.evaluate(() => ({
  tabs: getComputedStyle(document.getElementById("post-variants")).display !== "none",
  labels: [...document.querySelectorAll("#post-variants button")].map((b) => b.textContent).join(" | "),
  hint: document.getElementById("post-variants-hint").textContent,
  on: document.querySelector("#post-variants button.on")?.dataset.v,
}));
const set = async (tr, off) => {
  await p.selectOption("#post-trigger", tr);
  // Hidden for the other triggers: set it as the page would keep it.
  await p.evaluate((v) => { const o = document.getElementById("post-offset"); o.value = v; o.dispatchEvent(new Event("input")); }, String(off));
};
for (const [tr, off, want, labels] of [
  ["chapter_end", 0, true, "Glut gewinnt"],
  ["chapter_end", -120, true, "Glut liegt vorn"],
  ["chapter_start", 4 * 24 * 60, true, "Glut liegt vorn"],
  ["chapter_start", -2400, false],
  ["at", 0, false],
  ["manual", 0, false],
]) {
  await set(tr, off);
  const l = await look();
  check(l.tabs === want && (!labels || l.labels.includes(labels)), `${tr} ${off}: ${l.tabs ? `tabs ${l.labels}` : "no tabs"}`);
}
// A text for "Glut liegt vorn", then a trigger without outcomes: the tabs stay, with a warning.
await set("chapter_start", 100);
await p.click('#post-variants button[data-v="fire"]');
await p.fill("#post-text", "Glut vorn: {fire}");
await set("at", 0);
let l = await look();
check(l.tabs && /nutzt der Beitrag so nicht/.test(l.hint), `a filled outcome text stays visible: ${l.hint.slice(0, 60)}`);
await p.screenshot({ path: `${out}posttabs.png` });
await p.click('#post-variants button[data-v="fire"]');
await p.fill("#post-text", "");
await p.click('#post-variants button[data-v="any"]');
await set("manual", 0);
l = await look();
check(!l.tabs && l.on === "any", "emptied again: no tabs");
await br.close();
console.log(ok ? "passed" : "FAILED");
process.exit(ok ? 0 : 1);

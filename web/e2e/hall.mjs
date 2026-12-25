// A hall and the city around it (hall.ts, indoor.ts), at 360x640 with a fake
// camera showing a real QR code: a hall's sheet scanned in the city goes there
// and places the player; back and forth with the bar; the bar only near a
// listed hall or where one was before; the location button indoors.
//   E2E_TOKEN=<ops token> node e2e/hall.mjs <base> <city> <hall> [out prefix]
// Server: not a sim server, ELEMENTS_POW_BITS=0, ELEMENTS_INDOOR_KEY,
// ELEMENTS_OPS_TOKEN; the hall (rules `indoor`) lies in the city. Run it once with the
// hall unlisted and once listed (`geo.regions.listed`; restart the server, the
// list is read every 5 min). Needs ffmpeg.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import qrcode from "qrcode-generator";

const [base, city, hall, out = ""] = process.argv.slice(2);
let failed = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed++;
};
const list = await (await fetch(`${base}/api/ops/indoor?region=${hall}`, { headers: { Authorization: `Bearer ${process.env.E2E_TOKEN}` } })).json();
// Any sheet: earlier claims may still hold one.
const sheets = list.nodes.filter((n) => n.code);
const regions = await (await fetch(`${base}/api/regions?v=2`)).json();
const H = regions.find((r) => r.slug === hall), C = regions.find((r) => r.slug === city);
check(H.indoor === true && C.indoor === undefined, "the list marks the hall, not the city");

/** A video of the QR code for `text`, as the camera. */
const dir = mkdtempSync(join(tmpdir(), "hall-"));
let n = 0;
const camera = (text) => {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  const W = 640, Y = 480, c = 9, k = q.getModuleCount(), x0 = (W - k * c) >> 1, y0 = (Y - k * c) >> 1;
  const px = Buffer.alloc(W * Y, 255);
  for (let y = 0; y < k * c; y++) for (let x = 0; x < k * c; x++) if (q.isDark((y / c) | 0, (x / c) | 0)) px[(y + y0) * W + x + x0] = 0;
  const f = join(dir, `${n++}`);
  writeFileSync(`${f}.pgm`, Buffer.concat([Buffer.from(`P5 ${W} ${Y} 255\n`), px]));
  execFileSync("ffmpeg", ["-v", "error", "-loop", "1", "-i", `${f}.pgm`, "-t", "1", "-r", "10", "-pix_fmt", "yuv420p", `${f}.y4m`]);
  return `${f}.y4m`;
};
const [cx, cy] = [(H.bounds[0] + H.bounds[2]) / 2, (H.bounds[1] + H.bounds[3]) / 2];
const link = (r) => `${base}/?region=${r}&q=${sheets[(Math.random() * sheets.length) | 0].code}`;

/** A player's phone at `at`, its camera on `text`. */
async function phone(text, at, storage = {}) {
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${camera(text)}`],
  });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, locale: "de-DE", permissions: ["geolocation", "camera"], geolocation: { longitude: at[0], latitude: at[1], accuracy: 8 } });
  await ctx.addInitScript((s) => { for (const k in s) localStorage.getItem(k) ?? localStorage.setItem(k, s[k]); }, { "elements.joined": "1", "elements.intro": "1", ...storage });
  // Cards of a first visit (what's new, notices, sides) aren't the subject.
  await ctx.addInitScript(() => addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: ".card { display: none !important }" }))));
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  const got = [];
  page.on("pageerror", (e) => check(false, "page error", e.message));
  page.on("websocket", (ws) => ws.on("framereceived", (f) => { try { got.push(JSON.parse(f.payload)); } catch {} }));
  const until = async (f, ms = 25_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(150)) if (await Promise.resolve().then(f).catch(() => false)) return true;
    return false;
  };
  const tap = (id) => page.evaluate((id) => document.getElementById(id).click(), id);
  const at_ = (r) => until(() => new URL(page.url()).searchParams.get("region") === r && page.evaluate(() => !!document.getElementById("me-label").textContent && document.getElementById("nav-me").onclick !== null));
  return { browser, page, got, until, tap, at: at_ };
}
const near = [cx + 0.0005, cy], away = [C.bounds[0] + 0.0005, C.bounds[3] - 0.0002];

let took = 0, given = 0;
/** One claim in the hall (on own ground nothing is taken: the sides are by chance). */
async function claimHere(p) {
  p.got.length = 0;
  await p.until(() => p.page.locator("#claim").isEnabled());
  await p.tap("claim");
  if (await p.until(() => p.got.some((m) => m.t === "claim" && m.ok), 5000)) took++;
  else console.log(`     (no claim: ${p.got.find((m) => m.t === "claim")?.reason ?? "no answer"})`);
  await p.page.waitForTimeout(1500);
  if (p.got.some((m) => m.t === "challenge")) given++;
}

// 1. In the city, a hall's sheet: goes there, placed.
async function crossing() {
  const p = await phone(link(hall), near);
  await p.page.goto(`${base}/?region=${city}`);
  check(await p.until(() => p.got.some((m) => m.t === "welcome" && !m.watch)), "plays in the city");
  check(await p.page.locator("#hall-bar").isHidden(), "near an unlisted hall never opened: no bar");
  await p.page.locator("#nav-more").click();
  check(await p.page.locator("#nav-scan").isVisible(), "scanner in the … menu");
  const box = await p.page.locator("#nav-drawer").boundingBox();
  check(box.y >= 0 && box.y + box.height <= 640 && box.x >= 0, "menu fits 360x640", JSON.stringify(box));
  await p.page.screenshot({ path: `${out}menu.png` });
  const who = () => p.page.evaluate(() => localStorage.getItem("elements.token"));
  const me = await who();
  p.got.length = 0;
  await p.page.locator("#nav-scan").click();
  check(await p.until(() => p.got.some((m) => m.t === "scan"), 40_000) && p.got.find((m) => m.t === "scan").ok, "hall's sheet scanned in the city: placed", JSON.stringify(p.got.find((m) => m.t === "scan") ?? {}).slice(0, 90));
  check(new URL(p.page.url()).searchParams.get("region") === hall && !p.page.url().includes("q="), "in the hall now, code gone from the address");
  check(!!me && (await who()) === me, "same player as in the city, seconds after the first hello");
  check((await p.page.locator("#hall-go").innerText()).includes(C.city) && (await p.page.locator("#hall-scan").isHidden()) && (await p.page.locator("#scan").isVisible()), "bar: outside; one scan button");
  await p.page.waitForTimeout(1500);
  await p.page.screenshot({ path: `${out}hall.png` });
  await p.tap("nav-me");
  await p.page.waitForTimeout(500);
  check((await p.page.locator("#scanner").isHidden()) && (await p.page.locator("#nav-me").getAttribute("class"))?.includes("follow"), "location button: to the junction");
  await claimHere(p);
  // Out, and in again without a code: the bar is remembered.
  p.got.length = 0;
  await p.page.locator("#hall-go").click();
  check((await p.at(city)) && (await p.until(() => p.got.some((m) => m.t === "welcome" && !m.watch && !m.indoor))), "bar: out to the city, playing");
  check(await p.until(() => p.page.locator("#hall-bar").isVisible()), "opened once: the bar is there in the city");
  const inView = await p.page.evaluate(() => ["hall-go", "hall-scan", "claim"].every((i) => { const r = document.getElementById(i).getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.height >= 44; }));
  check(inView, "bar fits, targets 44 px");
  await p.page.waitForTimeout(1500);
  await p.page.screenshot({ path: `${out}city.png` });
  p.got.length = 0;
  await p.page.locator("#hall-go").click();
  check((await p.at(hall)) && (await p.until(() => p.got.some((m) => m.t === "welcome" && m.indoor))), "bar: into the hall");
  await p.page.reload();
  await p.until(() => p.got.filter((m) => m.t === "welcome").length > 1);
  await p.page.waitForTimeout(1000);
  await p.browser.close();
}
// 2. In the hall without a junction: the location button opens the scanner.
async function lost() {
  const p = await phone(link(hall), near);
  await p.page.goto(`${base}/?region=${hall}`);
  await p.until(() => p.got.some((m) => m.t === "welcome" && m.indoor));
  await p.page.waitForTimeout(800);
  await p.tap("nav-me");
  check(await p.until(() => p.got.some((m) => m.t === "scan" && m.ok), 30_000), "location button in the hall, nowhere yet: scanner, placed");
  await claimHere(p);
  check((await p.page.locator(".help-item.gps-help-open").evaluate((e) => e.hidden)), "no location help in the hall");
  await p.browser.close();
}
// 3. A code of the city itself with GPS: told, not silent. Unknown region: told.
async function told() {
  // Messages wait while a big card is open.
  const ready = async (p) => {
    await p.until(() => p.got.some((m) => m.t === "welcome"));
    await p.page.waitForTimeout(2500);
    await p.page.evaluate(() => ["story", "intro", "sheet"].forEach((i) => (document.getElementById(i).hidden = true)));
  };
  const seen = (p, s) => p.until(() => p.page.evaluate((s) => document.getElementById("toast").textContent.includes(s), s), 15_000);
  const own = (await (await fetch(`${base}/api/ops/indoor?region=${city}&at=${away[1]},${away[0]}`, { headers: { Authorization: `Bearer ${process.env.E2E_TOKEN}` } })).json()).nodes[0].code;
  const a = await phone(`${base}/?region=${city}&q=${own}`, away);
  await a.page.goto(`${base}/?region=${city}`);
  await ready(a);
  await a.tap("nav-scan");
  check(await seen(a, "Dein Standort funktioniert"), "the city's own code with GPS: told", JSON.stringify(a.got.find((m) => m.t === "scan") ?? {}).slice(0, 80));
  await a.browser.close();
  const b = await phone(link("region-nowhere"), away);
  await b.page.goto(`${base}/?region=${city}`);
  await ready(b);
  await b.tap("nav-scan");
  check(await seen(b, "Diesen Code kennt das Spiel hier nicht"), "a region that isn't there: told");
  await b.browser.close();
}
// 4. Watching in the hall and out: stays watching.
async function watcher() {
  const p = await phone(link(hall), near, { "elements.joined": "" });
  await p.page.addInitScript(() => localStorage.removeItem("elements.joined"));
  await p.page.goto(`${base}/?region=${hall}&watch`);
  await p.until(() => p.got.some((m) => m.t === "welcome" && m.watch));
  check((await p.until(() => p.page.locator("#hall-bar").isVisible())) && (await p.page.locator("#hall-scan").isVisible()), "watching a hall: bar with the scanner");
  p.got.length = 0;
  await p.tap("hall-go");
  check((await p.at(city)) && (await p.until(() => p.got.some((m) => m.t === "welcome" && m.watch))), "out to the city: still watching");
  await p.browser.close();
}
if (!H.listed) {
  await Promise.all([crossing(), lost()]);
  await Promise.all([told(), watcher()]);
  for (let i = 0; i < 5 && !took; i++) await lost();
  check(took > 0 && !given, "claims in the hall bring no personal challenge", `${took} claims`);
} else {
  await Promise.all([
    (async () => {
      const p = await phone(link(hall), near);
      await p.page.goto(`${base}/`);
      check(await p.until(() => p.got.some((m) => m.t === "welcome" && !m.indoor)), "GPS in a listed hall: still the city");
      check(await p.until(() => p.page.locator("#hall-bar").isVisible()), "near a listed hall: the bar");
      await p.browser.close();
    })(),
    (async () => {
      const p = await phone(link(hall), away);
      await p.page.goto(`${base}/`);
      await p.until(() => p.got.some((m) => m.t === "welcome"));
      await p.page.waitForTimeout(3000);
      check(await p.page.locator("#hall-bar").isHidden(), "far from it: no bar");
      await p.browser.close();
    })(),
  ]);
}
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);

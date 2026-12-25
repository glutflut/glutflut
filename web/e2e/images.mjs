// Own images of sources (`[keep] images`): chosen on the device (GPS data
// stays out), sent in, approved and refused on the admin page, reported by
// someone else, deleted with the source.
// Server as for keeps.mjs with a local database, ELEMENTS_OPS_TOKEN=local and
//   ELEMENTS_RULES_OVERRIDE='claim_cooldown_s=1; keep.fade_s=40; keep.per_player=5; keep.gap_m=5; keep.looks=true; keep.images=true'
//   PHOTO=photo.jpg DB=<url of the local database> node e2e/images.mjs out-
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
const out = process.argv[2] ?? "", { PHOTO, DB } = process.env;
const BASE = "http://127.0.0.1:5080", APP = "http://127.0.0.1:5173", R = process.env.KEEPS_REGION ?? "region-konstanz";
const AT = (process.env.AT ?? "47.6600,9.1750").split(",").map(Number);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const sql = (q) => execFileSync("psql", [DB, "-XAtc", q], { encoding: "utf8" }).trim();
const until = async (f, s = 90) => { for (let i = 0; i < s; i++) { const v = await f(); if (v) return v; await sleep(1000); } return null; };

async function player(faction) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${R}`);
  const seen = new Map(), waiters = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    for (const i of m.t === "sources" ? m.items : m.t === "sourcesdiff" ? m.set : []) seen.set(i[0], i);
    for (const w of [...waiters]) w(m);
  });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (m) => ws.send(JSON.stringify(m));
  const next = (t, ms = 20000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error("no " + t)), ms);
    const w = (m) => { if (m.t === t) { clearTimeout(to); waiters.splice(waiters.indexOf(w), 1); res(m); } };
    waiters.push(w);
  });
  const hello = { t: "hello", token: null }; answerPow(ws, hello); send(hello);
  const w = await next("welcome");
  if (w.faction !== faction) { send({ t: "side", faction }); await next("side"); }
  return { ws, send, next, token: w.token, image: (n) => seen.get(n)?.[15]?.[1] ?? null };
}

const j = await (await fetch(`${BASE}/api/region?region=${R}`)).json();
const near = j.nodes.features.map((f) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }))
  .map((n) => ({ ...n, d: Math.hypot(n.lat - AT[0], (n.lon - AT[1]) * 0.67) })).sort((a, b) => a.d - b.d).slice(0, 60);
const a = await player("water"), b = await player("fire");
let node, ticket;
const why = [];
for (const n of near) {
  a.send({ t: "pos", lat: n.lat, lon: n.lon, acc: 5 }); await sleep(300);
  a.send({ t: "claim", node: n.id });
  const c = await a.next("claim");
  if (!c.ok) { why.push(c.reason); continue; }
  await sleep(1300);
  a.send({ t: "keep", node: n.id });
  const k = await a.next("keep");
  if (k.ok && k.ticket) { node = n; ticket = k.ticket; break; }
  why.push(k.reason);
}
if (!node) throw new Error(`no source: ${why}`);
b.send({ t: "pos", lat: node.lat, lon: node.lon, acc: 5 });

a.send({ t: "image", node: node.id, ticket: "0".repeat(32), image: "AAAA" });
check((await a.next("image")).reason === "notyours", "a foreign ticket is refused");

const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const open = async (tok, side, adult, stored, size = { width: 360, height: 640 }) => {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(false, `page error: ${e.message}`));
  await page.addInitScript(([tok, r, s, adult]) => {
    if (sessionStorage.getItem("set")) return;
    sessionStorage.setItem("set", "1");
    if (tok) localStorage.setItem("elements.token", tok);
    if (adult) localStorage.setItem("elements.adult", "1");
    if (s) localStorage.setItem(`elements.perm.${r}`, JSON.stringify(s));
  }, [tok, R, stored, adult]);
  await page.goto(`${APP}/?sim&side=${side}&lang=de&region=${R}&at=${node.lat + 0.0003},${node.lon}`);
  await page.waitForTimeout(8000);
  await page.getByText("Los geht's").click({ timeout: 1500 }).catch(() => {});
  return page;
};
const own = [{ ticket, node: node.id, ll: [node.lon, node.lat] }];
const sheet = async (p) => { await p.locator("#me").click(); await p.locator('#board .seg [data-pane="me"]').click(); await p.locator("#my-keeps button.keep-card").first().click(); };
const local = (p) => p.evaluate((r) => JSON.parse(localStorage.getItem(`elements.perm.${r}`))[0], R);
a.ws.close();

// Under 16 (not confirmed): only on the device, no button to send it.
const kid = await open(a.token, "water", false, own);
await sheet(kid);
await kid.locator(".keep-pic-own input[type=file]").setInputFiles(PHOTO);
await kid.waitForTimeout(1500);
check((await kid.locator(".keep-send").count()) === 0 && (await local(kid)).pic, "not confirmed 16: picture on the device, no button to send");
check(sql("select count(*) from game.keep_images") === "0", "nothing on the server");
await kid.context().close();

const page = await open(a.token, "water", true, own);
await sheet(page);
await page.locator(".keep-pic-own input[type=file]").setInputFiles(PHOTO);
await page.locator(".keep-send").waitFor();
const pic = Buffer.from((await local(page)).pic.split(",")[1], "base64");
check(readFileSync(PHOTO).includes("Exif") && !pic.includes("Exif") && pic.length < 11_000, `no Exif in the picture (${pic.length} bytes)`);
const h = await page.locator(".keep-send").boundingBox();
check(h.height >= 44 && (await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)), "fits 360 px, button large enough");
check((await page.locator(".look-now image.pic").count()) === 1 && (await page.locator(".look-now figure").count()) === 2, "previews: with it for the owner, without it for everyone");
await page.locator(".looks").evaluate((e) => e.scrollIntoView());
await page.screenshot({ path: `${out}preview.png` });
await page.locator(".keep-send").scrollIntoViewIfNeeded();
await page.screenshot({ path: `${out}own.png` });
await page.locator(".keep-send").click();
await page.locator("#ask-yes").waitFor();
await page.screenshot({ path: `${out}ask.png` });
await page.locator("#ask-yes").click();
check(await until(() => sql("select count(*) from game.keep_images where not approved") === "1", 20), "sent in, waiting");
check(!sql("select image from game.keep_images").includes("45786966"), "no Exif on the server");
await page.locator("#board-close").click();
await page.locator(".source .pic-zoom").first().click();
await page.waitForTimeout(500);
check((await page.locator("#pic-view").isVisible()) && (await page.locator("#pic-view-report").isHidden()), "the own one large too, nothing to report");
await page.locator("#pic-view-close").click();
const id = () => sql("select lpad(to_hex(id), 16, '0') from game.keep_images");
check((await fetch(`${BASE}/api/keep-image/${id()}`)).status === 404 && b.image(node.id) === null, "others don't get it before approval");
check((await fetch(`${BASE}/api/ops/keep-images/decide?region=${R}`, { method: "POST", body: JSON.stringify({ id: id(), approve: true }) })).status === 401, "approving needs an admin");

const admin = await (await browser.newContext({ viewport: { width: 1100, height: 900 } })).newPage();
admin.on("pageerror", (e) => check(false, `admin: ${e.message}`));
const adminOpen = async () => {
  await admin.goto(`${APP}/admin.html#freigaben`);
  await admin.reload(); // the same address with a # does not load again
  const f = admin.locator("#token-field input");
  if (await f.isVisible().catch(() => false)) { await f.fill("local"); await f.press("Enter"); }
  await admin.waitForTimeout(2500);
  await admin.locator('[data-tab="freigaben"], a[href="#freigaben"]').first().click({ timeout: 3000 }).catch(() => {});
  await admin.locator("#pend-keeps .card").waitFor({ timeout: 15000 });
};
await adminOpen();
await admin.locator("#pend-keeps").scrollIntoViewIfNeeded();
await admin.screenshot({ path: `${out}admin.png` });
await admin.locator('#pend-keeps [data-approve="1"]').click();
check(await until(() => b.image(node.id) === id()), "approved: others get its address");
const res = await fetch(`${BASE}/api/keep-image/${id()}`);
check(res.status === 200 && res.headers.get("content-type") === "image/jpeg", "and the image");

const other = await open(b.token, "fire", false, null);
await other.locator(".source image.pic").first().waitFor({ state: "attached", timeout: 60000 }).catch(() => {});
check((await other.locator(".source image.pic").count()) === 1, "on the map of someone else");
await other.screenshot({ path: `${out}map.png` });
const large = () => other.evaluate(() => { const i = document.getElementById("pic-view-img"), r = i.getBoundingClientRect(); return document.getElementById("pic-view").open && i.naturalWidth > 0 ? r.width : 0; });
await other.locator(".source .pic-zoom").click();
await other.waitForTimeout(800);
check((await large()) >= 240 && (await other.locator("#ask").isHidden()), `a tap shows it large (${await large()} px), no question yet`);
await other.screenshot({ path: `${out}large.png` });
await other.mouse.click(180, 6);
check(!(await large()), "a tap beside it closes");
// Only watching (before "Mitspielen"): the same.
const watcher = await (await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 2 })).newPage();
watcher.on("pageerror", (e) => check(false, `watching: ${e.message}`));
await watcher.goto(`${APP}/?lang=de&region=${R}`);
await watcher.waitForTimeout(6000);
const watching = await watcher.locator("#join").isVisible();
await watcher.locator(".source .pic-zoom").first().dispatchEvent("click");
await watcher.waitForTimeout(800);
check(watching && (await watcher.locator("#pic-view").isVisible()), "and while only watching");
await watcher.screenshot({ path: `${out}watch.png` });
await watcher.context().close();
await other.locator(".source .pic-zoom").click();
await other.locator("#pic-view-report").click();
await other.locator("#ask-yes").click();
check(await until(() => sql("select reported from game.keep_images where not approved") === "1", 10), "reported: hidden until checked");
check((await fetch(`${BASE}/api/keep-image/${id()}`)).status === 404, "no longer served");
check(await until(() => b.image(node.id) === null), "gone from the map");
await adminOpen();
check((await admin.locator("#pend-keeps").innerText()).includes("gemeldet"), "the admin sees the report");
await admin.locator('#pend-keeps [data-approve="1"]').click();
check(await until(() => b.image(node.id) === id()), "approved again");
await fetch(`${BASE}/api/keep-image/${id()}/report`, { method: "POST" });
check(sql("select approved and checked and reported = 1 from game.keep_images") === "t", "a second report no longer hides it, the admin hears of it");

// Refused: deleted at once, the device keeps its own.
await admin.locator("#pend-keeps").waitFor();
await adminOpen();
await admin.locator('#pend-keeps [data-approve="0"]').click();
check(await until(() => sql("select count(*) from game.keep_images") === "0", 5), "refused: deleted at once");

// A new one, then the other side takes the source: gone with it.
await page.waitForTimeout(1000);
await page.evaluate((r) => { const k = `elements.perm.${r}`; const v = JSON.parse(localStorage.getItem(k)); delete v[0].picSent; delete v[0].picState; localStorage.setItem(k, JSON.stringify(v)); }, R);
await page.reload(); await page.waitForTimeout(8000);
await sheet(page);
await page.locator(".keep-send").click(); await page.locator("#ask-yes").click();
check(await until(() => sql("select count(*) from game.keep_images") === "1", 20), "sent in again");
// A region nobody opens: after 30 days without its source being seen.
sql("insert into game.keep_images (region, keep, id, image, made) select 'region-asleep', sha256('x'), 5, sha256('a'), current_date - 31 union all select 'region-asleep', sha256('y'), 6, sha256('a'), current_date - 29");
check(await until(() => sql("select string_agg(id::text, ',') from game.keep_images where region = 'region-asleep'") === "6", 130), "unseen for 30 days: deleted, 29 days: not yet");
check(sql(`select made = date_trunc('day', made) and made::date = current_date from game.keep_images where region = '${R}'`) === "t", "no time is stored");
sql("delete from game.keep_images where region = 'region-asleep'");
// Deleting one's progress takes it along.
await page.locator("#my-keeps").waitFor();
await page.evaluate(() => document.getElementById("forget").click());
await page.locator("#ask-yes").click();
check(await until(() => sql("select count(*) from game.keep_images") === "0", 15), "progress deleted: the image too");
await page.waitForTimeout(6000);
check(!(await page.evaluate((r) => localStorage.getItem(`elements.perm.${r}`) ?? "", R)).includes("data:image"), "and on the device");
// Once more, for the end of the source.
const again = await open(null, "water", true, own);
await sheet(again);
await again.locator(".keep-pic-own input[type=file]").setInputFiles(PHOTO);
await again.locator(".keep-send").click(); await again.locator("#ask-yes").click();
check(await until(() => sql("select count(*) from game.keep_images") === "1", 70), "a third one");
let got = null;
for (let i = 0; i < 40 && !got?.ok; i++) { b.send({ t: "claim", node: node.id }); got = await b.next("claim"); if (!got.ok) await sleep(2000); }
check(got.ok, "the other side takes the source");
const t0 = Date.now();
check(await until(() => sql("select count(*) from game.keep_images") === "0", 130), `its image is deleted (${Math.round((Date.now() - t0) / 1000)} s)`);
b.ws.close();
await browser.close();
console.log(ok ? "ok" : "FAILED");
process.exit(ok ? 0 : 1);

// Weitblick and links: 120 m from an own linked permanent source (outside the
// claim radius of 80 m, inside Weitblick's 160 m) "Drüben erobern" works once
// Weitblick is armed, in the region and into another one, and uses it up.
// Server with ELEMENTS_ALLOW_SIM=1, ELEMENTS_WEB_DIR, POW 0 and rules/default.toml
// with claim_cooldown_s=1, keep.link_keys=0, supply.enabled=false and [progression] thresholds whose
// first is 0 (level 2 from the start):
//   node e2e/linkreach.mjs <x-slug> <y-slug> http://127.0.0.1:5180 out-
import { chromium } from "playwright";
import { answerPow } from "./pow.mjs";
const [X, Y, BASE = "http://127.0.0.1:5080", out = ""] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (good, text) => { ok &&= !!good; console.log(`${good ? "ok  " : "FAIL"} ${text}`); };
const nodes = async (slug) => {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`${BASE}/api/region?region=${slug}`).catch(() => null);
    if (r?.ok) return (await r.json()).nodes.features.map((f) => ({ id: f.id, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
    await sleep(500);
  }
  throw new Error(`${slug} did not load`);
};
async function player(region, token = null) {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?region=${region}`);
  let waiters = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); waiters = waiters.filter((w) => !w(m)); });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (m) => ws.send(JSON.stringify(m));
  const next = (t, ms = 8000) => new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error(`no ${t}`)), ms);
    waiters.push((m) => (m.t === t ? (clearTimeout(to), res(m), true) : false));
  });
  const ask = (m, t = m.t) => { const p = next(t); send(m); return p; };
  const at = async (lat, lon) => { send({ t: "pos", lat, lon, acc: 5 }); await sleep(400); };
  const hello = { t: "hello", token };
  answerPow(ws, hello);
  const w = await ask(hello, "welcome");
  await sleep(300);
  await ask({ t: "side", faction: "fire" });
  const place = async (n) => {
    await at(n.lat, n.lon);
    const c = await ask({ t: "claim", node: n.id });
    await sleep(1300);
    const k = await ask({ t: "keep", node: n.id });
    if (!k.ticket) throw new Error(`no source at ${n.id}: claim ${JSON.stringify(c)}, keep ${k.reason}`);
    await sleep(1300);
    return { ...n, ticket: k.ticket };
  };
  return { ask, at, place, token: w.token, close: () => ws.close() };
}

const [nx, ny] = [await nodes(X), await nodes(Y)];
// Junctions in the middle of a corner each: A south-west, B north-east.
const pick = (ns, f) => {
  const lat = ns.map((n) => n.lat), lon = ns.map((n) => n.lon);
  const at = (l) => Math.min(...l) + f * (Math.max(...l) - Math.min(...l));
  return [...ns].sort((a, b) => Math.hypot(a.lat - at(lat), a.lon - at(lon)) - Math.hypot(b.lat - at(lat), b.lon - at(lon)))[0];
};
// Two players: one for the raw messages, one for the page.
for (const kind of ["here", "far"]) {
  const p0 = await player(kind === "far" ? Y : X);
  const b = await p0.place(pick(kind === "far" ? ny : nx, 0.75));
  let p = p0;
  if (kind === "far") { p0.close(); p = await player(X, p0.token); }
  const a = await p.place(pick(nx, kind === "far" ? 0.4 : 0.2));
  const far = kind === "far" ? { far: { region: Y, key: b.ticket } } : {};
  if (kind === "here") check((await p.ask({ t: "link", node: a.id, ticket: a.ticket, to: b.id, to_ticket: b.ticket })).ok, "linked in the region");
  // 120 m south of A.
  const spot = [a.lat - 120 / 110_540, a.lon];
  await p.at(...spot);
  const peek = () => p.ask({ t: "peek", via: a.ticket, ...far });
  const claim = () => p.ask({ t: "claim", node: 0, via: a.ticket, ...far });
  check(!(await peek()).node, `${kind}: 120 m away, not offered`);
  check((await claim()).reason === "linkfar", `${kind}: nor taken`);
  const arm = await p.ask({ t: "ability", name: "reach" });
  check(arm.ok && arm.armed, `${kind}: Weitblick armed ${arm.reason ?? ""}`);
  const pk = await peek();
  check(pk.node, `${kind}: armed, offered ${pk.reason ?? pk.node}`);
  if (kind === "here") {
    const used = p.ask({ t: "peek", via: a.ticket }, "ability");
    const c = await claim();
    check(c.ok, `${kind}: taken ${c.reason ?? ""}`);
    check(!(await used).armed, `${kind}: used up`);
    await sleep(1300);
    check((await claim()).reason === "linkfar", `${kind}: not a second time`);
  } else {
    // The real page, as the same player.
    p.close();
    await sleep(500);
    const br = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const pg = await (await br.newContext({ viewport: { width: 360, height: 640 }, locale: "de-DE" })).newPage();
    pg.on("pageerror", (e) => check(false, `page error ${e.message}`));
    await pg.addInitScript(([tok, X, Y, a, b]) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      const set = (k, v) => localStorage.setItem(`elements.${k}`, v);
      set("token", tok); set("intro", "1"); set("joined", "1"); set("news.seen", "9999");
      set(`perm.${X}`, JSON.stringify([{ ticket: a.ticket, node: a.id, ll: [a.lon, a.lat], far: { region: Y, key: b.ticket, name: "Bstadt", ll: [b.lon, b.lat] } }]));
      set(`perm.${Y}`, JSON.stringify([{ ticket: b.ticket, node: b.id, ll: [b.lon, b.lat], far: { region: X, key: a.ticket, name: "Astadt", ll: [a.lon, a.lat] } }]));
    }, [p.token, X, Y, a, b]);
    await pg.goto(`${BASE}/?sim&region=${X}&at=${spot.join(",")}&lang=de`);
    await pg.waitForSelector("#abilities button", { timeout: 20_000 });
    for (let i = 0; i < 3; i++) await pg.getByRole("button", { name: /Weiter|Los geht|Verstanden|Schließen/ }).first().click({ timeout: 800 }).catch(() => {});
    await sleep(1500);
    const shown = () => pg.$eval("#claim-link", (e) => !e.hidden && !e.classList.contains("idle"));
    // Armed on the socket before: the page must know, else a tap switches it off.
    const armed = () => pg.$eval("#abilities button", (e) => e.classList.contains("armed"));
    const tap = async () => { await pg.evaluate(() => document.querySelector("#abilities button").click()); await sleep(1000); };
    check(await armed(), "page: Weitblick still on after reopening");
    await tap();
    check(!(await armed()) && !(await shown()), "page: off, no button at 120 m");
    await tap();
    await pg.waitForFunction(() => { const e = document.getElementById("claim-link"); return !e.hidden && !e.classList.contains("idle"); }, null, { timeout: 5000 }).catch(() => {});
    check(await shown(), "page: Weitblick on, „Drüben erobern“ appears");
    await pg.screenshot({ path: `${out}button.png` });
    await pg.evaluate(() => document.getElementById("claim-link").click());
    await pg.waitForFunction(() => document.getElementById("claim-link").hidden, null, { timeout: 8000 }).catch(() => {});
    check(!(await shown()), "page: claimed, the button is gone again");
    await pg.screenshot({ path: `${out}after.png` });
    await br.close();
  }
  if (kind === "here") p.close();
}
process.exit(ok ? 0 : 1);

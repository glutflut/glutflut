// Indoors (server: indoor.rs, `[indoor]`): no GPS; the player scans a
// junction's code (sheet on the wall, or a screen) and stands there for a
// while. The camera scanner uses BarcodeDetector where it works, else jsQR
// (loaded only then). A phone camera app opens the game link itself
// (`?q=`): that code is sent once the server says the region is indoor.
// Outdoors (`[codes]`) the same codes stand in for GPS a while: sent when
// the location is denied or doesn't come; the phone's own fix ends the hold.
import { t, type Key } from "./i18n";
import { codeFromScan, regionFromScan } from "./indoor-code";
import type { Net } from "./net";
import type { FindVisits } from "./protocol";
import { setProfileIndoor } from "./profile";
import { $, toast } from "./page";
import { listRegions, openRegion } from "./region";
import { join, watching } from "./watch";

// Kept for this tab across the reload that joining makes.
const PENDING = "elements.scan";
const pendingGet = () => {
  try {
    return sessionStorage.getItem(PENDING);
  } catch {
    return null;
  }
};
const pendingSet = (code: string | null) => {
  try {
    if (code) sessionStorage.setItem(PENDING, code);
    else sessionStorage.removeItem(PENDING);
  } catch {}
};

/** Take `?q=` from the address (call once at start; a shared link doesn't pass it on). */
// What a claim reaches from the held junction (the scan's answer): steps
// along the paths, one more with Weitblick armed. `null`: not indoors / no hold.
let reachNear: Set<number> | null = null;
let reachFar: Set<number> | null = null;
/** Indoors with a hold: the junctions a claim reaches now; else null (metres count). */
export const indoorReach = (armed: boolean): Set<number> | null => (armed ? reachFar : reachNear);

/** The welcome card indoors (also while watching): scan instead of walking,
 * no "do you live here". */
export function introIndoor(on: boolean) {
  const intro = document.querySelector<HTMLElement>('#intro [data-i18n^="intro.text"]');
  if (intro) {
    intro.dataset.i18n = on ? "intro.text.indoor" : "intro.text";
    intro.textContent = t(intro.dataset.i18n as Key);
  }
  setProfileIndoor(on);
  // No location to help with.
  for (const e of document.querySelectorAll<HTMLElement>(".intro-loc, .help-item.gps-help-open")) e.hidden = on;
}

export function takeScanCode() {
  const u = new URL(location.href);
  const q = u.searchParams.get("q");
  const code = q && codeFromScan(q);
  if (code) pendingSet(code);
  if (u.searchParams.has("q")) {
    u.searchParams.delete("q");
    history.replaceState(history.state, "", u);
  }
}

/** Forget a code not sent yet (going to another region). */
export const dropPending = () => pendingSet(null);

/** A code came with the link: whoever scans one is there and wants to play. */
export const scanPending = () => pendingGet() !== null;

type Detector = { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> };

async function detector(): Promise<(v: HTMLVideoElement, c: HTMLCanvasElement) => Promise<string | null>> {
  const BD = (window as unknown as { BarcodeDetector?: { new (o: object): Detector; getSupportedFormats(): Promise<string[]> } }).BarcodeDetector;
  // Chromium on Android without Play services lists no formats.
  if (BD && (await BD.getSupportedFormats().catch((): string[] => [])).includes("qr_code")) {
    const d = new BD({ formats: ["qr_code"] });
    return async (v) => (await d.detect(v).catch(() => []))[0]?.rawValue ?? null;
  }
  const jsQR = (await import("jsqr")).default;
  return async (v, c) => {
    const w = Math.min(640, v.videoWidth);
    const h = Math.round((v.videoHeight * w) / Math.max(1, v.videoWidth));
    if (!w || !h) return null;
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(v, 0, 0, w, h);
    return jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "attemptBoth" })?.data ?? null;
  };
}

/** Outdoors: without a fix this long, a code from the link is sent. */
const GPS_WAIT_MS = 8000;

export function setupIndoor(d: {
  net: Net;
  /** The region played here. */
  slug: string;
  /** Placed by the server at a junction, or nowhere (`null`). */
  place: (p: [number, number] | null) => void;
}) {
  let on = false;
  /** Outdoor codes (`[codes]`): only while the location fails. */
  let outdoor = false;
  /** When the phone's own GPS last had a fix (outdoors). */
  let locatedAt = 0;
  const located = () => Date.now() - locatedAt < 30_000;
  let until = 0;
  /** The held junction's name (sheet label), if any. */
  let label = "";
  let timer = 0;
  let stream: MediaStream | null = null;
  let scanning = false;
  /** The last code came from the scanner here: always say what became of it. */
  let byHand = false;
  const box = $("scanner");
  const video = box.querySelector("video") as HTMLVideoElement;
  const canvas = document.createElement("canvas");

  // Watching (not a player yet): a code means "I'm here, let me play".
  const send = (code: string) => {
    if (watching()) {
      pendingSet(code);
      return join();
    }
    d.net.send({ t: "scan", code });
  };
  /** A code from the scanner; of another region (a hall's sheet, scanned in
   * the city): go there with it. */
  const scanned = async (text: string, code: string) => {
    const to = regionFromScan(text);
    if (!to || to === d.slug) {
      byHand = true;
      return send(code);
    }
    const r = (await listRegions().catch(() => [])).find((r) => r.slug === to);
    if (!r) return void toast(t("indoor.unknown"), 5000);
    toast(t("hall.going", { name: r.city }), 5000);
    dropPending();
    void openRegion(r, false, undefined, code);
  };
  const sendPending = () => {
    const code = pendingGet();
    pendingSet(null);
    if (code) send(code);
  };
  /** Outdoors: the code's time is over (or GPS took over). */
  function stop() {
    clearInterval(timer);
    timer = 0;
    until = 0;
    reachNear = reachFar = null;
  }

  function close() {
    scanning = false;
    stream?.getTracks().forEach((tr) => tr.stop());
    stream = null;
    video.srcObject = null;
    box.hidden = true;
  }

  async function open() {
    if (scanning) return;
    if (!navigator.mediaDevices?.getUserMedia) return void toast(t("indoor.nocamera"), 6000);
    $("scanner-hint").textContent = t(outdoor ? "codes.aim" : "indoor.aim");
    box.hidden = false;
    scanning = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    } catch {
      close();
      return void toast(t("indoor.nocamera"), 6000);
    }
    if (!scanning) return close();
    video.srcObject = stream;
    await video.play().catch(() => {});
    const read = await detector();
    while (scanning) {
      const text = await read(video, canvas);
      const code = text && codeFromScan(text);
      if (code) {
        close();
        navigator.vibrate?.(40);
        void scanned(text, code);
        return;
      }
      if (text) $("scanner-hint").textContent = t("indoor.foreign");
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  function tick() {
    const left = Math.round((until - Date.now()) / 1000);
    if (left > 0) {
      const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
      $("gps").textContent = label ? t("indoor.at", { name: label, t: time }) : t(outdoor ? "codes.here" : "indoor.here", { t: time });
      return;
    }
    stop();
    d.place(null);
    $("gps").textContent = t(outdoor ? "codes.over" : "indoor.scan");
  }

  $("scan").onclick = () => void open();
  $("scanner-close").onclick = close;

  return {
    /** From the welcome: indoor or not (a reconnect keeps the server's hold);
     * `codes`: outdoor codes stand in while the location fails. */
    welcome(indoor: boolean, codes = false) {
      on = indoor;
      outdoor = !indoor && codes;
      document.body.classList.toggle("indoor", on);
      $("scan").hidden = !on;
      introIndoor(on);
      $("gps-help-codes").hidden = !outdoor;
      if (outdoor && pendingGet()) setTimeout(() => !located() && sendPending(), GPS_WAIT_MS);
      if (!on) return;
      if (!timer) $("gps").textContent = t("indoor.scan");
      $("gps").onclick = () => void open();
      sendPending();
    },
    /** Outdoors: the phone's own fix; a code's hold ends (the server ends it too). */
    gps() {
      locatedAt = Date.now();
      if (outdoor && until) stop();
    },
    /** Outdoors: the location is denied or fails; a code from the link now.
     * True if one went (then no help card needed). */
    noGps(): boolean {
      if (!outdoor || !pendingGet()) return false;
      sendPending();
      return true;
    },
    /** A code's position, not the phone's (never send it as a fix). */
    holding: () => until > Date.now(),
    /** The scanner, from the location help (outdoors). */
    scan: () => void open(),
    answer(m: { ok: boolean; reason?: string; lat?: number; lon?: number; hold_s: number; label?: string; reach?: number[]; reach_far?: number[]; visits?: FindVisits }) {
      const hand = byHand;
      byHand = false;
      const gpsWorks = () => hand && toast(t("codes.gps"), 6000);
      if (!m.ok || m.lat === undefined || m.lon === undefined) {
        // Located already: play on.
        if (m.reason === "gps") return void gpsWorks();
        const why =
          m.reason === "old" ? "indoor.old" : m.reason === "moving" ? "indoor.moving" : m.reason === "screen" ? "indoor.screen" : m.reason === "again" ? "codes.again" : "indoor.unknown";
        return void toast(t(why), 5000);
      }
      if (outdoor && located()) return void gpsWorks(); // GPS came first meanwhile
      until = Date.now() + m.hold_s * 1000;
      label = m.label ?? "";
      reachNear = m.reach ? new Set(m.reach) : null;
      reachFar = m.reach_far ? new Set(m.reach_far) : reachNear;
      // Which code the camera read (sheets side by side: the neighbour's).
      if (label) toast(label, 2500);
      if (m.visits) toast(t("indoor.visits", { n: m.visits.n, of: m.visits.of, m: m.visits.gap_min }), 7000);
      d.place([m.lon, m.lat]);
      tick();
      timer ||= window.setInterval(tick, 1000);
    },
    active: () => on,
  };
}

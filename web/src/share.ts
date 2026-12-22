// Share sheet: a picture for social media. The city now comes embroidered from
// the server (`/api/share.jpg`, share.rs), the same for everyone; the player's
// own numbers or the ranking are drawn on it here, on the phone. Out through
// the phone's share menu (with the invite link) or as a file.
import { t } from "./i18n";
import type { Faction } from "./net";
import { $, toast } from "./page";
import { withRegion } from "./region";

/** What the ranking shows (board.ts), for the picture. */
export interface ShareState {
  /** The period: today, yesterday, campaign, season; the own one never "yesterday". */
  period: string;
  myPeriod: string;
  /** "As of" for the list. */
  asOf: string;
  rows: { name: string; faction: Faction; points: number; me: boolean }[];
  mine: { name: string | null; points: number; rank: number | null } | null;
  /** Today's points of the sides. */
  duel: [number, number];
}
type What = "me" | "top" | "city";

const W = 1080;
const H = 1350;
const LINEN = "#e9e1d0";
const INK = "#4a3b2a";
/** As in card_stitch.rs. */
const WOOL: Record<Faction, string[]> = { fire: ["#c4480f", "#e2661a", "#f58a3c"], water: ["#1b4a94", "#2a66bd", "#5590dc"] };
const SERIF = 'Georgia, "Times New Roman", serif';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The city's picture; a region just woken needs a moment (503). */
async function cityPicture(): Promise<ImageBitmap> {
  for (let i = 0; ; i++) {
    const res = await fetch(withRegion("/api/share.jpg"));
    if (res.ok) return createImageBitmap(await res.blob());
    if (res.status !== 503 || i >= 4) throw new Error(`share.jpg: ${res.status}`);
    await pause(2000);
  }
}

/** A linen patch sewn on. */
function patch(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.fillStyle = LINEN;
  g.fillRect(x, y, w, h);
  g.strokeStyle = INK;
  g.lineWidth = 4;
  g.setLineDash([13, 8]);
  g.strokeRect(x, y, w, h);
  g.setLineDash([]);
}

/** Text at most `max` wide: smaller if need be. */
function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, max: number, style = "", color = INK, align: CanvasTextAlign = "left") {
  g.font = `${style} ${size}px ${SERIF}`;
  const w = g.measureText(s).width;
  if (w > max) g.font = `${style} ${(size * max) / w}px ${SERIF}`;
  g.fillStyle = color;
  g.textAlign = align;
  g.fillText(s, x, y);
}

/** A row of slanted stitches, the first `share` of it in fire's wool. */
function seam(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, share: number) {
  const step = 11, n = Math.floor(w / step);
  g.lineCap = "round";
  g.lineWidth = 9;
  for (let i = 0; i < n; i++) {
    g.strokeStyle = WOOL[(i + 0.5) / n < share ? "fire" : "water"][(i * 7) % 3];
    g.beginPath();
    g.moveTo(x + i * step + 1, y + h);
    g.lineTo(x + i * step + 9, y);
    g.stroke();
  }
  g.lineCap = "butt";
}

/** A cross-stitch in the side's wool, before a name. */
function mark(g: CanvasRenderingContext2D, x: number, y: number, r: number, side: Faction) {
  g.lineCap = "round";
  g.lineWidth = r * 0.55;
  g.strokeStyle = WOOL[side][1];
  for (const d of [1, -1]) {
    g.beginPath();
    g.moveTo(x - r, y - r * d);
    g.lineTo(x + r, y + r * d);
    g.stroke();
  }
  g.lineCap = "butt";
}

export function drawCard(canvas: HTMLCanvasElement, base: ImageBitmap, what: What, city: string, side: Faction, s: ShareState) {
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d")!;
  g.textBaseline = "alphabetic";
  g.drawImage(base, 0, 0, W, H);

  const day = new Date().toLocaleDateString(document.documentElement.lang || undefined, { day: "numeric", month: "long", year: "numeric" });
  g.font = `64px ${SERIF}`;
  const tw = Math.min(W - 160, Math.max(360, g.measureText(city).width + 90));
  patch(g, (W - tw) / 2, 58, tw, 134);
  text(g, city, W / 2, 124, 64, tw - 60, "", INK, "center");
  text(g, day, W / 2, 170, 30, tw - 60, "italic", INK, "center");

  // The patch at the bottom, from what is in it.
  const [f, w] = s.duel;
  const duel = f + w > 0;
  const rows = what === "top" ? s.rows.slice(0, 10) : [];
  const me = what === "me" ? s.mine : null;
  const ROW = 45, PAD = 34;
  const height = PAD + (me ? (me.name ? 60 : 0) + 78 : 0) + (rows.length ? 52 + rows.length * ROW + 14 : 0) + (duel ? 96 : 0) + 62;
  const x = 80, pw = W - 2 * x, left = x + PAD, right = x + pw - PAD, inner = right - left;
  let y = H - 84 - height;
  patch(g, x, y, pw, height);
  y += PAD;
  if (me) {
    if (me.name) {
      mark(g, left + 14, y + 25, 13, side);
      text(g, me.name, left + 44, y + 40, 42, inner - 44, "bold");
      y += 60;
    }
    const line = me.rank ? t("share.rank", { rank: me.rank, pts: me.points }) : t("share.points", { pts: me.points });
    g.font = `italic 30px ${SERIF}`;
    const pw2 = g.measureText(s.myPeriod).width;
    text(g, line, left, y + 50, 54, inner - pw2 - 24, "bold", WOOL[side][0]);
    text(g, s.myPeriod, right, y + 50, 30, pw2 + 1, "italic", INK, "right");
    y += 78;
  }
  if (rows.length) {
    text(g, `${t("board.title")} · ${s.period}`, left, y + 30, 34, inner * 0.62, "bold");
    if (s.asOf) text(g, s.asOf, right, y + 30, 24, inner * 0.36, "italic", INK, "right");
    y += 52;
    rows.forEach((r, i) => {
      if (r.me) {
        g.fillStyle = "rgba(74, 59, 42, 0.13)";
        g.fillRect(left - 12, y + 3, inner + 24, ROW - 4);
      }
      const b = y + 34, style = r.me ? "bold" : "";
      text(g, `${i + 1}`, left + 34, b, 31, 40, style, INK, "right");
      mark(g, left + 62, b - 11, 9, r.faction);
      text(g, r.name, left + 88, b, 31, inner - 88 - 150, style);
      text(g, String(r.points), right, b, 31, 140, style, INK, "right");
      y += ROW;
    });
    y += 14;
  }
  if (duel) {
    const share = f / (f + w), pc = Math.round(share * 100);
    seam(g, left, y + 4, inner, 26, share);
    text(g, t("board.duel.fire", { share: pc, pts: f }), left, y + 70, 30, inner / 2 - 20, "", WOOL.fire[0]);
    text(g, t("board.duel.water", { share: 100 - pc, pts: w }), right, y + 70, 30, inner / 2 - 20, "", WOOL.water[0], "right");
    y += 96;
  }
  text(g, `Glut & Flut · ${location.host}`, W / 2, y + 32, 34, inner, "bold italic", INK, "center");
}

export function setupShare(d: { city: () => string; side: () => Faction | null; link: () => string; state: () => Promise<ShareState | null> }) {
  const card = $("share");
  const canvas = $("share-pic") as HTMLCanvasElement;
  const go = $("share-go") as HTMLButtonElement;
  const save = $("share-save") as HTMLButtonElement;
  const tabs = [...card.querySelectorAll<HTMLButtonElement>("[data-share]")];
  let base: ImageBitmap | null = null;
  let state: ShareState | null = null;
  let file: File | null = null;
  let what: What = "city";
  /** Only the latest opening or choice counts. */
  let turn = 0;

  const sharing = (f: File) => !!navigator.canShare?.({ files: [f] });

  /** Draws the choice and has the file ready: sharing needs it at the tap. */
  async function draw() {
    if (!base || !state) return;
    const mine = ++turn;
    file = null;
    go.disabled = save.disabled = true;
    for (const b of tabs) b.classList.toggle("on", b.dataset.share === what);
    drawCard(canvas, base, what, d.city(), d.side() ?? "fire", state);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));
    if (mine !== turn || !blob) return;
    file = new File([blob], "glut-und-flut.jpg", { type: "image/jpeg" });
    go.hidden = !sharing(file);
    save.classList.toggle("primary", go.hidden);
    go.disabled = save.disabled = false;
  }
  async function open() {
    const mine = ++turn;
    card.hidden = false;
    card.classList.add("busy");
    file = null;
    go.disabled = save.disabled = true;
    try {
      const [s, b] = await Promise.all([d.state(), cityPicture()]);
      if (mine !== turn) return b.close();
      if (!s) throw new Error("no ranking");
      base?.close();
      [base, state] = [b, s];
      const has: Record<What, boolean> = { me: !!s.mine && s.mine.points > 0, top: s.rows.length > 0, city: true };
      for (const x of tabs) x.hidden = !has[x.dataset.share as What];
      what = has.me ? "me" : has.top ? "top" : "city";
      card.classList.remove("busy");
      await draw();
    } catch {
      if (mine !== turn) return;
      close();
      toast(t("share.failed"), 5000);
    }
  }
  function close() {
    turn++;
    card.hidden = true;
  }
  for (const b of tabs)
    b.onclick = () => {
      what = b.dataset.share as What;
      void draw();
    };
  $("share-open").onclick = () => void open();
  $("share-close").onclick = close;
  addEventListener("popstate", close);
  go.onclick = () => {
    // The link goes into the text: many apps drop `url` next to a file.
    if (file) navigator.share({ files: [file], text: `${t("invite.text")} ${d.link()}` }).catch(() => {});
  };
  save.onclick = () => {
    if (!file) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };
}

// Share sheet: a picture for social media. The city now comes from the server
// (`/api/share.jpg`, share.rs), embroidered, as in the game or as an old map,
// the same for everyone; names, permanent sources (sharemap.ts), the player's
// own numbers or the ranking are drawn on it here, on the phone. Out through
// the phone's share menu (with the invite link) or as a file.
import { t } from "./i18n";
import type { Faction } from "./net";
import { $, toast } from "./page";
import { withRegion } from "./region";
import { drawMarks, keepMarks, nameLayer, rooms, shareFrame, type Frame, type Mark, type Rect } from "./sharemap";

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
const W = 1080;
const H = 1350;
/** About where the texts will be (title, the smallest patch): no names there. */
const PANELS: Rect[] = [[(W - 480) / 2, 50, 480, 150], [80, 1066, W - 160, 210]];
type What = "me" | "top" | "city";

const SERIF = 'Georgia, "Times New Roman", serif';
type G = CanvasRenderingContext2D;

/** How the panels and texts look on each of the server's pictures (card.rs). */
interface Theme {
  font: string;
  ink: string;
  muted: string;
  /** The own line in the ranking. */
  row: string;
  /** Text in a side's colour. */
  side: Record<Faction, string>;
  /** The panel behind texts. */
  panel(g: G, x: number, y: number, w: number, h: number): void;
  /** The sides' bar: fire's `share` of it first. */
  bar(g: G, x: number, y: number, w: number, h: number, share: number): void;
  /** The side's sign before a name. */
  mark(g: G, x: number, y: number, r: number, side: Faction): void;
}

/** Wool, as in card_stitch.rs. */
const WOOL: Record<Faction, string[]> = { fire: ["#c4480f", "#e2661a", "#f58a3c"], water: ["#1b4a94", "#2a66bd", "#5590dc"] };

function dot(g: G, x: number, y: number, r: number, color: string) {
  g.fillStyle = color;
  g.beginPath();
  g.arc(x, y, r, 0, 2 * Math.PI);
  g.fill();
}

const THEMES = {
  /** Linen patches, stitches in wool. */
  stitch: {
    font: SERIF, ink: "#4a3b2a", muted: "#4a3b2a", row: "rgba(74, 59, 42, 0.13)",
    side: { fire: WOOL.fire[0], water: WOOL.water[0] },
    panel(g, x, y, w, h) {
      g.fillStyle = "#e9e1d0";
      g.fillRect(x, y, w, h);
      g.strokeStyle = "#4a3b2a";
      g.lineWidth = 4;
      g.setLineDash([13, 8]);
      g.strokeRect(x, y, w, h);
      g.setLineDash([]);
    },
    bar(g, x, y, w, h, share) {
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
    },
    mark(g, x, y, r, side) {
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
    },
  },
  /** Dark glass, glowing colours (card_game.rs). */
  game: {
    font: 'system-ui, "Noto Sans", sans-serif', ink: "#f1f3f5", muted: "#a9b2c1", row: "rgba(255, 255, 255, 0.11)",
    side: { fire: "#ff9a4d", water: "#62b4ff" },
    panel(g, x, y, w, h) {
      g.beginPath();
      g.roundRect(x, y, w, h, 26);
      g.fillStyle = "rgba(11, 14, 19, 0.86)";
      g.fill();
      g.strokeStyle = "rgba(255, 255, 255, 0.2)";
      g.lineWidth = 2;
      g.stroke();
    },
    bar(g, x, y, w, h, share) {
      g.save();
      g.beginPath();
      g.roundRect(x, y, w, h, h / 2);
      g.fillStyle = "#2f9bff";
      g.fill();
      g.clip();
      g.fillStyle = "#ff7a1a";
      g.fillRect(x, y, w * share, h);
      if (share > 0 && share < 1) {
        g.fillStyle = "#0b0e13";
        g.fillRect(x + w * share - 2, y, 4, h);
      }
      g.restore();
    },
    mark(g, x, y, r, side) {
      g.save();
      g.shadowColor = side === "fire" ? "#ff7a1a" : "#2f9bff";
      g.shadowBlur = r * 1.6;
      dot(g, x, y, r * 0.85, g.shadowColor);
      g.restore();
      dot(g, x, y, r * 0.36, side === "fire" ? "#ffe0b3" : "#c9e8ff");
    },
  },
  /** Ink on paper (card.rs). */
  plan: {
    font: SERIF, ink: "#4a3b2a", muted: "#6b5a44", row: "rgba(74, 59, 42, 0.13)",
    side: { fire: "#a03318", water: "#24508f" },
    panel(g, x, y, w, h) {
      g.fillStyle = "rgba(238, 226, 197, 0.95)";
      g.fillRect(x, y, w, h);
      g.strokeStyle = "#4a3b2a";
      g.lineWidth = 3;
      g.strokeRect(x, y, w, h);
      g.lineWidth = 1.2;
      g.strokeRect(x + 8, y + 8, w - 16, h - 16);
    },
    bar(g, x, y, w, h, share) {
      g.fillStyle = "#b23a1e";
      g.fillRect(x, y, w * share, h);
      g.fillStyle = "#24508f";
      g.fillRect(x + w * share, y, w * (1 - share), h);
      g.strokeStyle = "#4a3b2a";
      g.lineWidth = 2.2;
      g.strokeRect(x, y, w, h);
    },
    mark(g, x, y, r, side) {
      dot(g, x, y, r * 0.85, side === "fire" ? "#b23a1e" : "#24508f");
    },
  },
} satisfies Record<string, Theme>;
type Look = keyof typeof THEMES;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The city's picture; a region just woken needs a moment (503). */
async function cityPicture(look: Look): Promise<ImageBitmap> {
  for (let i = 0; ; i++) {
    const res = await fetch(withRegion(`/api/share.jpg?look=${look}`));
    if (res.ok) return createImageBitmap(await res.blob());
    if (res.status !== 503 || i >= 4) throw new Error(`share.jpg: ${res.status}`);
    await pause(2000);
  }
}

export function drawCard(canvas: HTMLCanvasElement, base: ImageBitmap, what: What, city: string, side: Faction, s: ShareState, look: Look, names: ImageBitmap | null = null, marks: Mark[] = []) {
  const th: Theme = THEMES[look], { ink, muted, font } = th;
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d")!;
  g.textBaseline = "alphabetic";
  g.drawImage(base, 0, 0, W, H);
  /** Text at most `max` wide: smaller if need be. */
  const text = (s: string, x: number, y: number, size: number, max: number, style = "", color = ink, align: CanvasTextAlign = "left") => {
    g.font = `${style} ${size}px ${font}`;
    const w = g.measureText(s).width;
    if (w > max) g.font = `${style} ${(size * max) / w}px ${font}`;
    g.fillStyle = color;
    g.textAlign = align;
    g.fillText(s, x, y);
  };

  const day = new Date().toLocaleDateString(document.documentElement.lang || undefined, { day: "numeric", month: "long", year: "numeric" });
  g.font = `64px ${font}`;
  const tw = Math.min(W - 160, Math.max(360, g.measureText(city).width + 90));
  const title: Rect = [(W - tw) / 2, 58, tw, 134];

  // The patch at the bottom, from what is in it.
  const [f, w] = s.duel;
  const duel = f + w > 0;
  const rows = what === "top" ? s.rows.slice(0, 10) : [];
  const me = what === "me" ? s.mine : null;
  const ROW = 45, PAD = 34;
  const height = PAD + (me ? (me.name ? 60 : 0) + 78 : 0) + (rows.length ? 52 + rows.length * ROW + 14 : 0) + (duel ? 96 : 0) + 62;
  const x = 80, pw = W - 2 * x, left = x + PAD, right = x + pw - PAD, inner = right - left;
  let y = H - 84 - height;

  drawMarks(g, marks, look, [title, [x, y, pw, height]]);
  if (names) g.drawImage(names, 0, 0, W, H);

  th.panel(g, ...title);
  text(city, W / 2, 124, 64, tw - 60, "", ink, "center");
  text(day, W / 2, 170, 30, tw - 60, "italic", muted, "center");
  th.panel(g, x, y, pw, height);
  y += PAD;
  if (me) {
    if (me.name) {
      th.mark(g, left + 14, y + 25, 13, side);
      text(me.name, left + 44, y + 40, 42, inner - 44, "bold");
      y += 60;
    }
    const line = me.rank ? t("share.rank", { rank: me.rank, pts: me.points }) : t("share.points", { pts: me.points });
    g.font = `italic 30px ${font}`;
    const pw2 = g.measureText(s.myPeriod).width;
    text(line, left, y + 50, 54, inner - pw2 - 24, "bold", th.side[side]);
    text(s.myPeriod, right, y + 50, 30, pw2 + 1, "italic", muted, "right");
    y += 78;
  }
  if (rows.length) {
    text(`${t("board.title")} · ${s.period}`, left, y + 30, 34, inner * 0.62, "bold");
    if (s.asOf) text(s.asOf, right, y + 30, 24, inner * 0.36, "italic", muted, "right");
    y += 52;
    rows.forEach((r, i) => {
      if (r.me) {
        g.fillStyle = th.row;
        g.fillRect(left - 12, y + 3, inner + 24, ROW - 4);
      }
      const b = y + 34, style = r.me ? "bold" : "";
      text(`${i + 1}`, left + 34, b, 31, 40, style, ink, "right");
      th.mark(g, left + 62, b - 11, 9, r.faction);
      text(r.name, left + 88, b, 31, inner - 88 - 150, style);
      text(String(r.points), right, b, 31, 140, style, ink, "right");
      y += ROW;
    });
    y += 14;
  }
  if (duel) {
    const share = f / (f + w), pc = Math.round(share * 100);
    th.bar(g, left, y + 4, inner, 26, share);
    text(t("board.duel.fire", { share: pc, pts: f }), left, y + 70, 30, inner / 2 - 20, "", th.side.fire);
    text(t("board.duel.water", { share: 100 - pc, pts: w }), right, y + 70, 30, inner / 2 - 20, "", th.side.water, "right");
    y += 96;
  }
  text(`Glut & Flut · ${location.host}`, W / 2, y + 32, 34, inner, "bold italic", ink, "center");
}

export function setupShare(d: { city: () => string; side: () => Faction | null; link: () => string; state: () => Promise<ShareState | null> }) {
  const card = $("share");
  const canvas = $("share-pic") as HTMLCanvasElement;
  const go = $("share-go") as HTMLButtonElement;
  const save = $("share-save") as HTMLButtonElement;
  const tabs = [...card.querySelectorAll<HTMLButtonElement>("[data-share]")];
  const looks = [...card.querySelectorAll<HTMLButtonElement>("[data-look]")];
  const keeps = $("share-keeps") as HTMLInputElement;
  const keepsRow = $("share-keeps-row");
  /** The city and its names in the looks seen since the sheet opened. */
  const bases = new Map<Look, { city: ImageBitmap; names: ImageBitmap | null }>();
  let frame: Frame | null = null;
  let marks: Mark[] = [];
  let look: Look = "game";
  let state: ShareState | null = null;
  let file: File | null = null;
  let what: What = "city";
  /** Only the latest opening or choice counts. */
  let turn = 0;

  const sharing = (f: File) => !!navigator.canShare?.({ files: [f] });

  /** The city in a look, with its names. */
  async function picture(l: Look) {
    const [city, names] = await Promise.all([cityPicture(l), frame ? nameLayer(frame, l, d.city(), [...PANELS, ...rooms(marks)]) : null]);
    return { city, names };
  }
  const drop = (b?: { city: ImageBitmap; names: ImageBitmap | null } | null) => {
    b?.city.close();
    b?.names?.close();
  };

  /** Draws the choice and has the file ready: sharing needs it at the tap. */
  async function draw() {
    const base = bases.get(look);
    if (!base || !state) return;
    const mine = ++turn;
    file = null;
    go.disabled = save.disabled = true;
    for (const b of tabs) b.classList.toggle("on", b.dataset.share === what);
    for (const b of looks) b.classList.toggle("on", b.dataset.look === look);
    drawCard(canvas, base.city, what, d.city(), d.side() ?? "fire", state, look, base.names, keeps.checked ? marks : []);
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
      const f = await shareFrame();
      if (mine !== turn) return;
      frame = f;
      marks = f ? await keepMarks(f) : [];
      const [s, b] = await Promise.all([d.state(), picture(look)]);
      if (mine !== turn) return drop(b);
      if (!s) throw new Error("no ranking");
      keepsRow.hidden = !marks.length;
      for (const old of bases.values()) drop(old);
      bases.clear();
      bases.set(look, b);
      state = s;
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
  /** Another look: fetched once per opening; the old one stays if it fails. */
  async function show(next: Look) {
    if (next === look) return;
    const mine = ++turn;
    if (!bases.has(next)) {
      card.classList.add("drawing");
      go.disabled = save.disabled = true;
      const b = await picture(next).catch(() => null);
      // Closed meanwhile, or another choice.
      if (mine !== turn) return drop(b);
      card.classList.remove("drawing");
      if (!b) {
        toast(t("share.failed"), 5000);
        return draw();
      }
      bases.set(next, b);
    }
    look = next;
    await draw();
  }
  function close() {
    turn++;
    card.classList.remove("drawing");
    card.hidden = true;
  }
  for (const b of tabs)
    b.onclick = () => {
      what = b.dataset.share as What;
      card.classList.remove("drawing");
      void draw();
    };
  for (const b of looks) b.onclick = () => void show(b.dataset.look as Look);
  keeps.onchange = () => {
    card.classList.remove("drawing");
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

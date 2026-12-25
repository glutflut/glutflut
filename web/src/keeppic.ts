// Own images of permanent sources (server `[keep] images`, keep_images.rs):
// made small on the device, shown only there until sent in and approved.
import { ask } from "./ask";
import { t } from "./i18n";
import type { Faction } from "./protocol";
import { withRegion } from "./region";
import { $, toast } from "./page";
import { keysOf, loadJson, saveJson } from "./store";

const SIDE = 160;
/** A message holds 16 KB. */
const MAX_CHARS = 14_000;

/** A square JPEG (data URL) of the middle of a photo. Drawn anew: where and
 *  with what it was taken stays out. `null`: not a picture. */
export async function shrink(file: Blob): Promise<string | null> {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) return null;
  const c = document.createElement("canvas");
  c.width = c.height = SIDE;
  const g = c.getContext("2d");
  if (!g) return null;
  const s = Math.min(img.width, img.height);
  g.fillStyle = "#fff";
  g.fillRect(0, 0, SIDE, SIDE);
  g.imageSmoothingQuality = "high";
  g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, SIDE, SIDE);
  img.close();
  for (const q of [0.85, 0.75, 0.6, 0.45, 0.3]) {
    const url = c.toDataURL("image/jpeg", q);
    if (url.length <= MAX_CHARS) return url;
  }
  return null;
}

/** Only what `shrink` makes, or an image of the server: it goes into markup. */
export const isPic = (u: unknown): u is string => typeof u === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(u);
export const picUrl = (name: string | null | undefined) => (name && /^[0-9a-f]{16}$/.test(name) ? withRegion(`/api/keep-image/${name}`) : undefined);

/** "Spielstand löschen": the images of own sources go too, here and on the
 *  server, which can't tell by itself whose they are. */
export function dropPics() {
  const sent: string[] = [];
  for (const key of keysOf("elements.perm.")) {
    const v = loadJson<Pic | Pic[]>(key);
    const list = (Array.isArray(v) ? v : [v]).filter((x): x is Pic => !!x);
    if (!list.some((x) => x.pic)) continue;
    for (const x of list) {
      if (x.picSent) sent.push(x.ticket);
      delete x.pic;
      delete x.picSent;
      delete x.picState;
    }
    saveJson(key, list);
  }
  // `keepalive`: the page reloads right after.
  return sent.length ? fetch(withRegion("/api/keep-image/remove"), { method: "POST", body: JSON.stringify(sent), keepalive: true }).catch(() => null) : null;
}
type Pic = { ticket: string; pic?: string; picSent?: number; picState?: string };

/** The image large, whole (the map cuts it round); with `foreign` (its name)
 *  a button to report it. */
export function viewPic(url: string, side: Faction, motto: string, foreign: string | null) {
  const d = $("pic-view") as HTMLDialogElement;
  const img = $("pic-view-img") as HTMLImageElement;
  d.className = side;
  d.setAttribute("aria-label", t("perm.pic.view"));
  // Withdrawn or reported meanwhile.
  img.onerror = () => {
    if (!d.open) return;
    d.close();
    toast(t("perm.pic.bad"));
  };
  img.src = url;
  $("pic-view-motto").textContent = motto;
  $("pic-view-motto").hidden = !motto;
  const report = $("pic-view-report");
  report.hidden = !foreign;
  report.onclick = () => {
    // The question is a card of the page: under an open dialog.
    d.close();
    if (foreign) void reportPic(foreign);
  };
  const close = $("pic-view-close");
  close.onclick = () => d.close();
  // Beside the card: the backdrop.
  d.onclick = (e) => e.target === d && d.close();
  d.showModal();
  close.focus();
}

/** Someone else's image: report it after a question. */
async function reportPic(name: string) {
  if (!(await ask(t("perm.pic.report")))) return;
  const res = await fetch(withRegion(`/api/keep-image/${name}/report`), { method: "POST" }).catch(() => null);
  toast(t(res?.ok ? "perm.pic.reported" : "perm.failed"), 6000);
}

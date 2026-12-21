// Instagram, Threads and Facebook open links in a browser of their own with
// its own storage: who plays in the real browser would be a new player there.
// Before joining, and once to players there, a card offers the way out. The links are undocumented, so
// the app's menu and copying the address are the fallback.
import { isIos } from "./gpshelp";
import { t } from "./i18n";
import { arrivalInvite } from "./invite";
import { $, toast } from "./page";
import { region } from "./region";
import { KEYS, load, save } from "./store";

const ua = navigator.userAgent;
const app = /Barcelona/.test(ua) ? "threads" : /Instagram/.test(ua) ? "ig" : /FBA[NV]\/|FB_IAB/.test(ua) ? "fb" : null;
export const inApp = app !== null;

function here(): string {
  const u = new URL(location.href);
  u.searchParams.delete("watch");
  if (region) u.searchParams.set("region", region);
  const invite = arrivalInvite();
  u.hash = invite ? `i=${invite}` : "";
  return u.toString();
}

function wayOut(url: string): string {
  const bare = url.replace(/^https?:\/\//, "");
  if (!isIos()) return `intent://${bare}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end`;
  if (app === "fb") return `x-safari-https://${bare}`;
  return `${app === "ig" ? "instagram" : "barcelona"}://extbrowser/?url=${encodeURIComponent(url)}`;
}

let asked = false;

/** Once per visit in such a browser: the card first, `next` if they stay. */
export function offerBrowser(next: () => void, step: (name: "leave" | "stay") => void) {
  if (!app || asked) return next();
  open("inapp.text", next, step);
}

/** A player in such a browser: the card once per device; true if it shows. */
export function offerPlayer(): boolean {
  if (!app || asked || load(KEYS.inapp)) return false;
  open("inapp.text.player");
  return true;
}

function open(text: "inapp.text" | "inapp.text.player", next = () => {}, step: (name: "leave" | "stay") => void = () => {}) {
  $("inapp-text").dataset.i18n = text;
  $("inapp-text").textContent = t(text);
  const box = $("inapp");
  const url = here();
  const go = $<HTMLAnchorElement>("inapp-go");
  go.href = wayOut(url);
  go.onclick = () => {
    step("leave");
    save(KEYS.inapp, "1");
    setTimeout(() => ($("inapp-help").hidden = false), 1500);
  };
  $("inapp-copy").onclick = () => {
    const shown = () => ($("inapp-url").textContent = url);
    if (!navigator.clipboard) return void shown();
    navigator.clipboard.writeText(url).then(() => toast(t("invite.copied")), shown);
  };
  $("inapp-stay").onclick = () => {
    asked = true;
    save(KEYS.inapp, "1");
    box.hidden = true;
    step("stay");
    next();
  };
  box.hidden = false;
}

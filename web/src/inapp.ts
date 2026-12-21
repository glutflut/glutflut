// Instagram, Threads and Facebook open links in a browser of their own with
// its own storage: who plays in the real browser would be a new player there.
// Before joining, a card offers the way out. The links are undocumented, so
// the app's menu and copying the address are the fallback.
import { isIos } from "./gpshelp";
import { t } from "./i18n";
import { arrivalInvite } from "./invite";
import { $, toast } from "./page";
import { region } from "./region";

const ua = navigator.userAgent;
const app = /Barcelona/.test(ua) ? "threads" : /Instagram/.test(ua) ? "ig" : /FBA[NV]\/|FB_IAB/.test(ua) ? "fb" : null;

function here(): string {
  const u = new URL(location.href);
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
  const box = $("inapp");
  const url = here();
  const go = $<HTMLAnchorElement>("inapp-go");
  go.href = wayOut(url);
  go.onclick = () => {
    step("leave");
    setTimeout(() => ($("inapp-help").hidden = false), 1500);
  };
  $("inapp-copy").onclick = () => {
    const shown = () => ($("inapp-url").textContent = url);
    if (!navigator.clipboard) return void shown();
    navigator.clipboard.writeText(url).then(() => toast(t("invite.copied")), shown);
  };
  $("inapp-stay").onclick = () => {
    asked = true;
    box.hidden = true;
    step("stay");
    next();
  };
  box.hidden = false;
}

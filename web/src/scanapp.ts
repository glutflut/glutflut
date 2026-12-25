// iPhone: a scanned sheet always opens in the browser, never in the game on
// the home screen, whose storage is its own: joining here would make a second
// player. So without a player here, ask first.
import { isIos } from "./gpshelp";
import { t } from "./i18n";
import { inApp } from "./inapp";
import { dropPending } from "./indoor";
import { $, toast } from "./page";
import { KEYS, load } from "./store";
import { join } from "./watch";

const standalone = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** A code came with the link: join, or true if the question shows (go on watching). */
export function askScanApp(): boolean {
  if (!isIos() || standalone() || inApp || load(KEYS.token)) {
    join();
    return false;
  }
  const box = $("scanapp");
  $("intro").hidden = true;
  $("scanapp-here").onclick = join;
  $("scanapp-app").onclick = () => {
    box.hidden = true;
    dropPending();
    toast(t("scanapp.go"), 8000);
  };
  box.hidden = false;
  return true;
}

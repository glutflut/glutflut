// How to allow the location (iPhone, Android): a card opened from the
// welcome, the help tab, the GPS status and the page without a location.
import { $ } from "./page";

export const isIos = () =>
  /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function setupGpsHelp(): () => void {
  const box = $("gps-help");
  const ios = box.querySelector<HTMLDetailsElement>('details[data-os="ios"]')!;
  const android = box.querySelector<HTMLDetailsElement>('details[data-os="android"]')!;
  // This device's steps first and open.
  const mine = isIos() ? ios : android;
  mine.open = true;
  mine.parentElement!.insertBefore(mine, mine.parentElement!.querySelector("details"));
  $("gps-help-close").onclick = () => (box.hidden = true);
  $("gps-help-reload").onclick = () => location.reload();
  return () => {
    box.hidden = false;
  };
}

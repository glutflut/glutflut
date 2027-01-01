// Top of the screen: the player bar (#hud) folds to a small pill; below it the
// junction counts (#score, left) and the chapter bar, which is one line unless opened (both go with a folded header).
// Kept per device. The map buttons follow whatever is left.
import { $ } from "./page";
import { KEYS, load, save } from "./store";

/** Counts and chapter bar below the header, map buttons below header and chapter (via `--card-top`,
 *  which counts from the safe-area inset). */
export function layoutTop() {
  const hud = $("hud");
  const r = hud.getBoundingClientRect();
  // The header sits at the inset plus its margin.
  const inset = r.top - parseFloat(getComputedStyle(hud).marginTop);
  let bottom = r.bottom;
  const score = $("score");
  let left = bottom;
  if (score.getClientRects().length) {
    score.style.setProperty("--card-top", `${bottom + 6 - inset}px`);
    left = score.getBoundingClientRect().bottom;
  }
  const bar = $("chapter");
  // Hidden or gone with the folded header.
  if (!bar.hidden && bar.getClientRects().length) {
    bar.style.setProperty("--card-top", `${left + 6 - inset}px`);
    bottom = left = bar.getBoundingClientRect().bottom;
  }
  const net = $("network");
  if (!net.hidden && net.getClientRects().length) {
    net.style.setProperty("--card-top", `${left + 6 - inset}px`);
    bottom = net.getBoundingClientRect().bottom;
  }
  $("nav").style.setProperty("--card-top", `${bottom + 10 - inset}px`);
}

export function setupTop(label: (key: "top.fold" | "top.unfold") => string) {
  const hud = $("hud");
  const btn = $("fold");
  const set = (on: boolean) => {
    hud.classList.toggle("folded", on);
    btn.setAttribute("aria-expanded", `${!on}`);
    btn.title = label(on ? "top.unfold" : "top.fold");
    btn.setAttribute("aria-label", btn.title);
    layoutTop();
  };
  set(load(KEYS.topFolded) === "1");
  btn.onclick = () => {
    const on = !hud.classList.contains("folded");
    save(KEYS.topFolded, on ? "1" : "0");
    set(on);
  };
  const ro = new ResizeObserver(() => layoutTop());
  ro.observe(hud);
  ro.observe($("chapter"));
  ro.observe($("network"));
  addEventListener("resize", layoutTop);
}

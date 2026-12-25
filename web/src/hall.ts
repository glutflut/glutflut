// A hall (`indoor` in /api/regions) and the city around it: one tap from one
// to the other, and the scanner at hand in the city. A listed hall is offered
// to whoever stands near it, an unlisted one (tests) only on devices that
// were in it once. The position is compared here, it goes nowhere.
import { t } from "./i18n";
import { dropPending } from "./indoor";
import { $ } from "./page";
import { openRegion, regionAt, type RegionInfo } from "./region";
import { KEYS, load, save } from "./store";
import { watching } from "./watch";

const NEAR_M = 300;

const centre = (r: RegionInfo): [number, number] => [(r.bounds[0] + r.bounds[2]) / 2, (r.bounds[1] + r.bounds[3]) / 2];

/** Metres from [lon, lat] to the region's bounds (0 inside). */
function metresTo(r: RegionInfo, [x, y]: [number, number]): number {
  const dx = Math.max(r.bounds[0] - x, 0, x - r.bounds[2]) * Math.cos((y * Math.PI) / 180);
  const dy = Math.max(r.bounds[1] - y, 0, y - r.bounds[3]);
  return Math.hypot(dx, dy) * 111_320;
}

let update = (_: [number, number] | null) => {};
/** A new position of the player outdoors. */
export const hallNear = (p: [number, number]) => update(p);

export function setupHall(slug: string, regions: () => RegionInfo[], scan: () => void) {
  const here = regions().find((r) => r.slug === slug);
  if (!here) return;
  if (here.indoor) save(KEYS.hall, slug);
  const halls = here.indoor ? [] : regions().filter((r) => r.indoor && regionAt(regions(), centre(r))?.slug === slug);
  $("hall-scan").onclick = scan;
  const show = (r: RegionInfo | undefined) => {
    $("hall-bar").hidden = !r;
    if (!r) return;
    $("hall-name").textContent = t(here.indoor ? "hall.out" : "hall.in", { name: r.city });
    $("hall-go").onclick = () => {
      // A code meant for the place one leaves.
      dropPending();
      void openRegion(r, watching());
    };
  };
  update = (p) => {
    if (here.indoor) return show(regionAt(regions(), centre(here)));
    const been = load(KEYS.hall);
    const dist = (r: RegionInfo) => (p ? metresTo(r, p) : Infinity);
    show(
      halls
        .filter((r) => r.slug === been || (r.listed !== false && dist(r) <= NEAR_M))
        .sort((a, b) => dist(a) - dist(b) || Number(b.slug === been) - Number(a.slug === been))[0],
    );
  };
  update(null);
}

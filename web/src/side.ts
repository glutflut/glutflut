// Choosing the side: the server suggests one (a friend's, from an invite link,
// else usually the weaker one); free to change until the first claim, on the
// first card, in the welcome or in the settings.
import { t } from "./i18n";
import type { ClientMsg, Faction } from "./protocol";

const SIDES: Faction[] = ["fire", "water"];

export function setupSide(send: (m: ClientMsg) => void) {
  let side: Faction = "fire";
  let friend: Faction | null = null;
  let open = false;
  /** Every picker on the page; redrawn when the server confirms. */
  const drawn: (() => void)[] = [];
  const draw = () => {
    for (const d of drawn) d();
  };
  return {
    welcome(faction: Faction, pick: boolean, by: Faction | null) {
      side = faction;
      open = pick;
      friend = by;
      draw();
    },
    /** The server's word. */
    set(faction: Faction) {
      side = faction;
      draw();
    },
    /** The first claim: the side stays. */
    close() {
      open = false;
      draw();
    },
    open: () => open,
    /** The two buttons, a hint, and with `text` what the chosen side does. */
    picker(text: boolean): HTMLElement {
      const box = document.createElement("div");
      box.className = "side-pick";
      const row = document.createElement("div");
      row.className = "side-pick-row";
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", t("side.pick.title"));
      const buttons = SIDES.map((f) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = f;
        b.textContent = t(`side.${f}`);
        b.onclick = () => {
          if (open && f !== side) send({ t: "side", faction: f });
        };
        row.append(b);
        return b;
      });
      const invited = document.createElement("p");
      const about = document.createElement("div");
      const hint = document.createElement("p");
      hint.className = "side-pick-hint";
      hint.textContent = t("side.pick.hint");
      box.append(invited, row, about, hint);
      const render = () => {
        SIDES.forEach((f, i) => {
          buttons[i].setAttribute("aria-pressed", String(f === side));
          buttons[i].disabled = !open;
        });
        invited.hidden = !friend;
        invited.textContent = friend ? t("side.pick.friend", { side: t(`side.${friend}`) }) : "";
        hint.hidden = !open;
        about.replaceChildren(
          ...(text ? t(side === "fire" ? "side.card.fire" : "side.card.water").split(/\n\s*\n/) : []).map((x) =>
            Object.assign(document.createElement("p"), { textContent: x }),
          ),
        );
        // The card around it takes the side's colour.
        const card = box.closest(".story");
        card?.classList.toggle("fire", side === "fire");
        card?.classList.toggle("water", side === "water");
      };
      render();
      drawn.push(render);
      return box;
    },
  };
}

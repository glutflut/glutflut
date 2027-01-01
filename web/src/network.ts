// The campaign of many regions (server: network.rs): a slim line below the
// chapter's bar, as both run side by side. A tap opens the card with its text
// and this city's race; the story as with chapters (campaign.ts).
import { chapterName, duration, keepNames, tell } from "./campaign";
import { lang, t, type Key } from "./i18n";
import type { Media } from "./media";
import type { NetworkMsg } from "./net";
import { $ } from "./page";
import { withRegion } from "./region";
import { calendarUrl } from "./remind";
import { showStory } from "./story";
import { layoutTop } from "./top";

export function setupNetwork(notice: (cls: string, kicker: string, name: string, line: string, media?: [Media["kind"], string]) => void, fresh: () => boolean) {
  let last: NetworkMsg | null = null;
  let at = 0;
  let announced = "";
  const left = (m: NetworkMsg) => {
    const gone = (Date.now() - at) / 1000;
    return { starts: m.starts_in - gone, ends: m.ends_in - gone };
  };
  const when = (s: number) => new Date(Math.round((Date.now() + s * 1000) / 60_000) * 60_000).toLocaleString(lang, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const time = (m: NetworkMsg) => {
    const { starts, ends } = left(m);
    if (starts > 0) return t("campaign.starts", { when: when(starts) });
    return m.winner ? t(`campaign.won.${m.winner}` as Key) : t("campaign.ends", { time: duration(ends) });
  };

  function render() {
    const bar = $("network");
    const { starts, ends } = last ? left(last) : { starts: 0, ends: 0 };
    // Coming up: only in the last week before.
    bar.hidden = !last || ends <= 0 || starts > 7 * 86400;
    if (last && !bar.hidden) {
      bar.classList.toggle("soon", starts > 0);
      $("network-title").textContent = chapterName(last).title;
      $("network-time").textContent = time(last);
      for (const f of ["fire", "water"] as const) $(`network-${f}`).style.width = `${Math.min(100, (100 * last[f]) / last.target)}%`;
    }
    layoutTop();
  }
  setInterval(render, 30_000);

  $("network").onclick = () => {
    const m = last;
    if (!m) return;
    const name = chapterName(m);
    const n = (v: number) => v.toLocaleString(lang);
    const soon = left(m).starts > 0;
    const goal = t("campaign.goal", { target: n(m.target), goal: t(`campaign.goal.${m.goal}` as Key) });
    const race = soon ? time(m) : `🔥 ${n(m.fire)} : ${n(m.water)} 💧 · ${time(m)}`;
    showStory({
      cls: "badge",
      kicker: t("network.kicker"),
      title: name.title,
      text: [name.text, `${goal}\n${race}`, t("network.both")].join("\n\n"),
      url: soon ? calendarUrl(m.key) : withRegion("/chronik.html"),
      urlLabel: t(soon ? "remind.go" : "chapter.chronicle"),
    });
  };

  return {
    onNetwork(m: NetworkMsg) {
      keepNames(m);
      const before = last?.key === m.key ? last.winner : undefined;
      last = m;
      at = Date.now();
      render();
      const title = chapterName(m).title;
      if (m.winner && !before && announced !== m.key && m.starts_in <= 0 && !(fresh() && m.ends_in <= 0)) {
        announced = m.key;
        notice(m.winner, t("network.kicker"), t(`campaign.won.${m.winner}` as Key), title);
      }
      if (m.starts_in <= 0 && m.ends_in > 0) tell(m.key, title, m.story, "intro", null);
      if (m.ends_in <= 0) tell(m.key, title, m.story, "end", m.winner ?? null, "", m);
    },
    gone() {
      last = null;
      render();
    },
  };
}

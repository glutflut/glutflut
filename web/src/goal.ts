// A chapter's goal in words: who gets where first, and a side's count with
// its unit (bar and cards: campaign.ts, network.ts; chronicle.ts).
import { lang, t, type Key } from "./i18n";

type Goal = { goal: string; target: number; target_water: number; thread_m?: number | null };
const num = (n: number) => n.toLocaleString(lang);

export function duration(s: number): string {
  const m = Math.round(s / 60);
  if (m < 60) return t("time.min", { m });
  const h = Math.floor(m / 60);
  return h < 48 ? t("time.hmin", { h, m: m % 60 }) : t("time.days", { d: Math.round(h / 24) });
}

/** `end`: the time of day it ends (hold). */
export function goalText(c: Goal, end: string): string {
  if (c.goal === "hold") return t("campaign.hold", { n: c.target, time: end });
  if (c.goal === "thread") return t("campaign.thread", { m: num(c.target) });
  if (c.goal === "threadtime") return t("campaign.threadtime", { m: num(c.thread_m ?? 0), time: duration(c.target * 60) });
  const goal = t(`campaign.goal.${c.goal}` as Key);
  return c.target === c.target_water
    ? t("campaign.goal", { target: num(c.target), goal })
    : t("campaign.goal.sides", { fire: num(c.target), water: num(c.target_water), goal });
}

/** A side's count: metres and minutes with their unit. */
export function goalCount(c: Goal, n: number): string {
  return c.goal === "thread" ? `${num(n)} m` : c.goal === "threadtime" ? duration(n * 60) : num(n);
}

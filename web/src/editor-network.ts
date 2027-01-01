// Redaktion: campaigns of many regions (server: network.rs) that reach this
// city, below its own chapters. They come from the operator and run beside the
// city's; its editors can only leave one, or join again.
import { t } from "./editor-i18n";
import { ask, errorOf, fmtDate, toast } from "./editor-ui";

type Item = { id: number; names: Record<string, { title: string; text: string }>; goal: "claims" | "points" | "thread" | "threadtime"; target: number; thread_m: number | null; starts: number; ends: number; out: boolean };
type Api = (path: string, init?: RequestInit) => Promise<Response>;

const $ = (id: string) => document.getElementById(id)!;

export async function loadNetwork(api: Api, region: string, primary: string) {
  const path = `/api/ops/network/region?region=${encodeURIComponent(region)}`;
  const res = await api(path).catch(() => null);
  const items: Item[] = res?.ok ? (await res.json()).items : [];
  $("network").hidden = !items.length;
  const tbl = document.createElement("table");
  tbl.className = "ed-table";
  for (const x of items) {
    const tr = tbl.insertRow();
    const cell = (main: string, small = "") => {
      const td = tr.insertCell();
      td.append(main);
      if (small) td.append(document.createElement("br"), Object.assign(document.createElement("small"), { textContent: small }));
    };
    const n = x.names[document.documentElement.lang] ?? x.names[primary] ?? x.names.en;
    cell(n.title, n.text);
    cell(fmtDate(x.starts), t("ch.until", { date: fmtDate(x.ends) }));
    cell(`${x.target.toLocaleString(document.documentElement.lang || "de")} ${t(`goal.n.${x.goal}`)}`, x.goal === "threadtime" ? `≥ ${x.thread_m} m` : "");
    const live = x.starts <= Date.now() / 1000;
    tr.insertCell().append(Object.assign(document.createElement("span"), { className: `st ${x.out ? "warn" : live ? "live" : ""}`, textContent: t(x.out ? "nw.out" : live ? "st.live" : "st.planned") }));
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: t(x.out ? "nw.join" : "nw.leave") });
    b.onclick = async () => {
      if (!x.out && !(await ask(t("nw.leave.ask", { name: n.title }), t("nw.leave"), true))) return;
      const res = await api(path, { method: "POST", body: JSON.stringify({ id: x.id, out: !x.out }) }).catch(() => null);
      if (res?.ok) toast(t("nw.saved"));
      else toast(await errorOf(res, t("ui.savefail")), "error");
      await loadNetwork(api, region, primary);
    };
    tr.insertCell().append(b);
  }
  $("network-list").replaceChildren(tbl);
}

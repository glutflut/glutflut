// Generated from crates/server/src/protocol.rs by ts-rs; do not edit.
// Regenerate: UPDATE_PROTOCOL=1 cargo test -p elements-server protocol

/**
 * What the server sends.
 */
export type ServerMsg = { "t": "presence", ok: boolean, reason?: string, n?: number, }
  | { "t": "scan", ok: boolean, reason?: string, node?: number, lat?: number, lon?: number, hold_s: number, label?: string, reach?: Array<number>, reach_far?: Array<number>, visits?: FindVisits, }
  | { "t": "pong" }
  | { "t": "busy" }
  | { "t": "recover", ok: boolean, reason: "unknown" | "wait", }
  | { "t": "pow", c: string, bits: number, }
  | { "t": "welcome", token: string, faction: Faction, pick: boolean, friend?: Faction, sim: boolean, levels: boolean, abilities: boolean, reach_m: number, supply: boolean, anchor_gap_m: number, reinforce: boolean, keep: boolean, keep_used: number, keep_base: number, keep_per_level: number, keep_gap_m: number, keep_points_h: number, keep_paid: number, keep_link: boolean, keep_link_keys: number, mottos: Array<MottoItem>, looks?: LookKit, images: boolean, hotspot_m: number, version: string, invite: string, invite_points: number, watch: boolean, indoor: boolean, codes: boolean, claim_m: number, fool: boolean, }
  | { "t": "state", nodes: Array<[number, number, number]>, }
  | { "t": "overview", tiles: Array<[number, number, number, number, number, number]>, full: boolean, }
  | { "t": "totals", fire: number, water: number, front: number, }
  | { "t": "cheers", fire: number, water: number, burst: [number, number], }
  | { "t": "claim", node: number, ok: boolean, reason?: "range" | "cooldown" | "unknown" | "moving" | "own" | "strong" | "supplied" | "worn" | "linked" | "linkfar" | "linkdown" | "nokey" | "gone", bonus: boolean, points: number, wait: number, build: number, doused?: boolean, anchor?: boolean, far?: [number, number], near?: Array<[number, number, number, number]>, streets?: Array<[number, number]>, from?: [number, number], place?: boolean, }
  | { "t": "rate", ok: boolean, reason?: string, points: number, }
  | { "t": "hotspots", items: Array<HotspotInfo>, }
  | { "t": "score" } & Mine
  | { "t": "finds", collect: boolean, items: Array<FindItem>, totals: Record<string, number>, }
  | { "t": "notices", items: Array<Notice>, }
  | { "t": "questions", items: Array<Question>, }
  | { "t": "find", n: number, of: number, stored: boolean, together?: number, id: number, c: string, name: string, lat: number, lon: number, text?: Record<string, string>, }
  | { "t": "revealed", name: string, c: string, n: number, }
  | { "t": "near", c: string, m: number, }
  | { "t": "tunnel", node: number, lat: number, lon: number, kind: "peak" | "sink", m: number, secs: number, }
  | { "t": "badge", badge: string, }
  | { "t": "ringbroken", points: number, }
  | { "t": "invited", points: number, }
  | { "t": "areas", player: Array<number>, mine: Array<number>, }
  | { "t": "encircled", points: number, side: Faction, }
  | { "t": "chapter", starts_in: number, ends_in: number, fire: number, water: number, winner?: Faction, resets?: boolean, key: string, campaign: string, names: Record<string, { title: string; text: string }>, goal: ChapterGoal, target: number, target_water: number, thread_m?: number, kind?: string, nodes?: number[], at?: Array<[number, number]>, story?: Record<string, { intro?: string; fire?: string; water?: string; tie?: string }>, }
  | { "t": "network", starts_in: number, ends_in: number, fire: number, water: number, winner?: Faction, key: string, campaign: string, names: Record<string, { title: string; text: string }>, goal: ChapterGoal, target: number, target_water: number, thread_m?: number, kind?: string, nodes?: number[], at?: Array<[number, number]>, story?: Record<string, { intro?: string; fire?: string; water?: string; tie?: string }>, }
  | { "t": "networkgone" }
  | { "t": "forgotten" }
  | { "t": "weather" } & WeatherShown
  | { "t": "tide" } & TideShown
  | { "t": "wisp" } & WispShown
  | { "t": "carry", load: CarryView | null, }
  | { "t": "carrydone", what: string, filled?: number, need: number, }
  | { "t": "carryfail", reason: string, }
  | { "t": "loads", lying: Array<LyingLoad>, site: SiteView | null, }
  | { "t": "builds", items: Array<BuiltView>, }
  | { "t": "built", side: Faction, lat: number, lon: number, names: Array<string>, when: number, }
  | { "t": "dream" } & DreamShown
  | { "t": "rings", items: Array<RingView>, }
  | { "t": "threads", items: Array<ThreadView>, }
  | { "t": "ringclosed", side: Faction, nodes: number, }
  | { "t": "fog", ids: Array<number>, see_m: number, }
  | { "t": "wind" } & WindShown
  | { "t": "side", faction: Faction, }
  | { "t": "code", code: string, }
  | { "t": "recovered", token: string, }
  | { "t": "challenge" } & ChallengeView
  | { "t": "challengedone", kind: ChallengeKind, xp: number, }
  | { "t": "challengepaused" }
  | { "t": "ability", name: AbilityName, ok: boolean, reason?: "level" | "cooldown" | "nothing", armed: boolean, ready_in: number, }
  | { "t": "sources", items: Array<SourceRow>, }
  | { "t": "sourcesdiff", set: Array<SourceRow>, gone: Array<number>, }
  | { "t": "keep", node: number, ok: boolean, reason?: string, ticket?: string, topup: boolean, wait: number, keys?: Array<string>, }
  | { "t": "kept", ticket: string, state: "standing" | "fallen" | "gone", node?: number, points: number, look?: KeepLook, emblem?: string, image?: string, by?: number, }
  | { "t": "released", ok: boolean, }
  | { "t": "motto", node: number, ok: boolean, reason?: string, }
  | { "t": "look", node: number, ok: boolean, reason?: string, }
  | { "t": "image", node: number, ok: boolean, reason?: string, }
  | { "t": "peek", via: string, node?: number, reason?: "linked" | "nokey" | "gone" | "linkfar" | "linkdown" | "asleep", lon?: number, lat?: number, }
  | { "t": "found", origin: "ember" | "bottle", region: string, name: string, key: string, }
  | { "t": "gift", node: number, ok: boolean, key?: string, reason?: "off" | "notyours" | "soon", }
  | { "t": "link", node: number, ok: boolean, reason?: string, }
  | { "t": "emblem", find: number, faction?: Faction, days?: number, }
  | { "t": "info", node: number, fire: number, water: number, source?: NodeSource, take: "ok" | "own" | "mine" | "anchor" | "strong" | "range" | "watch", wait?: number, dist: number, reach: number, carry: number, elev: number, terrain: "peak" | "sink" | "slope" | "flat", dh: number, lean: "" | Faction, rain?: number, rain_at?: string, }
  | { "t": "rise", node: number, lat: number, lon: number, state: "wait" | "done" | "left" | "strong", secs: number, took: number, }
  | { "t": "spark", node: number, lat: number, lon: number, m: number, }
  | { "t": "beam", from: [number, number], to: [number, number], side: Faction, };

/**
 * What the app sends.
 */
export type ClientMsg = { "t": "hello", token: string | null, bot?: boolean, tiles?: boolean, passport?: string | null, pow?: PowSolution | null, watch?: boolean, invite?: string | null, }
  | { "t": "view", tiles: Array<[number, number]>, }
  | { "t": "overview", on: boolean, }
  | { "t": "pos", lat: number, lon: number, spd?: number | null, acc?: number | null, }
  | { "t": "claim", node: number, via?: string | null, far?: Far | null, }
  | { "t": "keep", node: number, ticket?: string | null, }
  | { "t": "redeem", ticket: string, }
  | { "t": "emblem", find: number, }
  | { "t": "release", tickets: Array<string>, }
  | { "t": "info", node: number, }
  | { "t": "rate", node: number, cat: string, more?: Array<string>, }
  | { "t": "rename" }
  | { "t": "hide", on: boolean, }
  | { "t": "forget" }
  | { "t": "profile", age?: Age | null, local?: boolean | null, }
  | { "t": "code" }
  | { "t": "ping" }
  | { "t": "ability", name: AbilityName, tickets?: Array<string>, }
  | { "t": "recover", code: string, }
  | { "t": "side", faction: Faction, }
  | { "t": "take" }
  | { "t": "lay", fill: number, }
  | { "t": "cheer", side: Faction, }
  | { "t": "level", level: number, }
  | { "t": "motto", node: number, ticket: string, motto?: string | null, }
  | { "t": "look", node: number, ticket: string, look: number, }
  | { "t": "image", node: number, ticket: string, image?: string | null, }
  | { "t": "peek", via: string, far?: Far | null, }
  | { "t": "gift", node: number, ticket: string, }
  | { "t": "link", node: number, ticket: string, to?: number | null, to_ticket?: string | null, key?: string | null, }
  | { "t": "collect", on: boolean, }
  | { "t": "stats", on: boolean, }
  | { "t": "presence", code: string, }
  | { "t": "scan", code: string, };

/**
 * The far end of a link in another region: the region and a key to the
 * permanent source there (its ticket); the server passes the key on, never stores it.
 */
export type Far = { region: string, key: string, };

/**
 * `Faction::as_str`.
 */
export type Faction = "fire" | "water";

/**
 * Abilities by name (`web/handlers/ability.rs`).
 */
export type AbilityName = "reach" | "nourish" | "boost" | "double";

/**
 * `web::source_kind`; "" is a plain claim.
 */
export type SourceKind = "" | "spark" | "anchor" | "cut" | "keep";

/**
 * What `SourceItem` serializes to (TS only).
 */
export type SourceRow = [number, Faction, number, number, boolean, number, number, number, number, SourceKind, boolean, string | null, boolean, boolean, number, [number, string | null] | null];

/**
 * Visits to a hidden find so far, needed, and minutes before the next counts.
 */
export type FindVisits = { n: number, of: number, gap_min: number, };

/**
 * A tag line (`elements_shared::mottos`): its key, side, the level it
 * needs and a badge it needs (prefix), if any. The city's campaign phrases
 * (`c-<n>`) bring their texts.
 */
export type MottoItem = { key: string, side: Faction, level: number, badge?: string, names?: Record<string, string>, };

/**
 * A part of the kit for permanent sources (`elements_shared::looks`): the
 * level it needs, or a badge (prefix).
 */
export type LookPart = { key: string, level: number, badge?: string, };

/**
 * The kit: a look is form + tint * 16 + sign * 256 (places in these lists).
 */
export type LookKit = { forms: Array<LookPart>, tints: Array<LookPart>, signs: Array<LookPart>, };

/**
 * Age group in `profile`.
 */
export type Age = "u30" | "30_59" | "60p";

export type PowSolution = { c: string, n: string, };

/**
 * What a player sees about their own standing.
 */
export type Mine = { name: string, xp: number, level: number, next: number | null, today: number, total: number, campaign: number, rank_today: number | null, rank_total: number | null, rank_campaign: number | null, hidden: boolean, badges: Array<string>, title: boolean, streak: StreakView | null, };

/**
 * The streak as the app shows it.
 */
export type StreakView = { weeks: number, days: number, need: number, spare: number, counts: boolean, };

/**
 * An own source as its owner sees it (`kept`): shares of its full strength,
 * and how long it lasts from now at today's pace.
 */
export type KeepLook = { now: number, low: number, low_in: number, mark?: number, safe?: number, sieged: boolean, };

export type FindItem = { id: number, c: string, name: string, lat: number, lon: number, text?: Record<string, string>, };

export type HotspotInfo = { node: number, ends_in: number, manual: boolean, ll: [number, number], };

export type ChapterGoal = "claims" | "fronts" | "finds" | "points" | "area" | "hold" | "moods" | "thread" | "threadtime";

/**
 * A news flash of the region (`game.notices`) or of the operator for many
 * (`game.broadcasts`), shown while it runs.
 */
export type Notice = { id: number, names: Record<string, { title: string; text: string }>, url?: string, };

/**
 * A question of the city (`game.questions`), asked while it runs.
 */
export type Question = { id: number, names: Record<string, string>, answers: Record<string, string>[], at?: [number, number], radius_m: number, };

/**
 * What the app shows: today's main effect (`None`: calm) and the day.
 */
export type WeatherShown = { effect: "rain" | "heat" | "frost" | null, side: Faction | null, level: number, tmax: number, tmin: number, precip_mm: number, };

/**
 * What the app shows (`ServerMsg::Tide`): off, or the phase and its direction.
 */
export type TideShown = { on: boolean, phase: number, rising: boolean, level_m: number, next_high: number | null, next_low: number | null, hilo_estimated: boolean, };

/**
 * What the app gets (`ServerMsg::Wind`).
 */
export type WindShown = { from_deg: number, speed: number, gusts: number, at: number, };

/**
 * What the app gets (`ServerMsg::Rings`).
 */
export type RingView = { side: Faction, line: Array<[number, number]>, until: number, };

/**
 * What the app gets of a thread (`ServerMsg::Threads`).
 */
export type ThreadView = { side: Faction, m: number, counts: number, nodes: number[], line: Array<[number, number]>, };

/**
 * What the app gets (`ServerMsg::Dream`).
 */
export type DreamShown = { on: boolean, dreamt: number, came_true: number, dawn: number, };

/**
 * What the app gets (`ServerMsg::Wisp`).
 */
export type WispShown = { lon: number, lat: number, lean: number, };

/**
 * One's own load (`ServerMsg::Carry`).
 */
export type CarryView = { side: Faction, fill: number, left: number, hands: number, };

export type LyingLoad = { lat: number, lon: number, left: number, fill: number, hands: number, };

export type SiteView = { lat: number, lon: number, filled: number, need: number, left: number, };

export type LoadsView = { lying: Array<LyingLoad>, site: SiteView | null, };

export type BuiltView = { side: Faction, lat: number, lon: number, names: Array<string>, when: number, };

/**
 * What the player sees.
 */
export type ChallengeView = { kind: ChallengeKind, goal: number, progress: number, ends_in: number, done: boolean, hint?: string, wait?: boolean, };

/**
 * The source on a junction as the card shows it.
 */
export type NodeSource = { kind: "natural" | "built" | "claim" | "anchor" | "spark" | "keep", faction: Faction, left?: number, gone?: number, build: number, yours: boolean, why?: "food" | "shore" | "poi" | "fountain" | "bath", aether?: number, shut?: number, };

/**
 * Challenges the game proposes (no choice), unlocked by level.
 */
export type ChallengeKind = "claim3" | "discover" | "front" | "quiet" | "hold" | "retake" | "team" | "feel";

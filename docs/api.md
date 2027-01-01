# HTTP API

All routes live in `crates/server/src/gateway.rs` (the route table in `serve`); there is no OpenAPI spec. Responses are JSON unless noted. The game itself talks over `/ws` (messages in `protocol.rs`, mirrored in `web/src/protocol.ts`).

Common conventions:

- `?region=<slug>` picks the region; without it the server's default (`ELEMENTS_REGION`). Unknown slug: 404. A region on another shard: 421 `{url}` with that shard's address (`AppState::region`).
- `503` with `Retry-After: 2` and body `region loading`: the region is starting, ask again.
- **Token**: `Authorization: Bearer <token>`, never in the URL. `ELEMENTS_OPS_TOKEN` opens every region; city tokens (`elements-server token add`, `ops.tokens`) open their regions with a role (`read`, `editor`, `admin`). Without a token, a login through the proxy counts the same way (`ELEMENTS_AUTH_*`, `docs/deploy.md`, Logins; only from the same site). Without either: 401.
- Rate limits per client (`limits.rs`): 429 with `Retry-After`.

## Public

| Route | What |
| --- | --- |
| `GET /api/health` | `{ok, db, region, version}`; 200 or 503. For monitoring; never wakes a region or the database. |
| `GET /api/version` | `{version, shard, cell, weather?}`, plus `region, city, city_in, demo_label, demo_day, language` for the region. |
| `GET /api/regions[?v=2]` | All active regions of all shards; `v=2` packs the outlines. Halls (`[indoor]`) carry `indoor: true`. ETag, `max-age=300`. |
| `GET /api/region/meta` | Region settings and the tile index. |
| `GET /api/region` | The whole street graph as GeoJSON (large). |
| `GET /{s,k,m,t,ig,h,p,plan,tv}` | Short links (sticker, card, mystery card, play-day flyer, Instagram, lecture hall, press, ARG, kiosk screen): 302 to `/`, counts one hit per day and code in `analytics.link_day` (no cookie; bots and repeats from one client within 10 minutes left out). |
| `GET /a/<city>/<ad>` | Ad links, e.g. `/a/konstanz/a` (`region-<city>`, one letter or digit per ad): 302 to `/?region=region-<city>&c=<city>.<ad>`. Loads and steps with this mark are also counted as `open:ad:<city>.<ad>` and `step:<step>:ad:<city>.<ad>`. Unknown: 302 to `/`. `tools/ads.sh` shows them. |
| `POST /api/step {step, ad?}` | A step from watching to playing (`ask`, `nopos`, `away`, `ready`, `join`; from an in-app browser `leave` for the real one or `stay`; `nopos` comes with its reason: `denied`, `dismissed`, `timeout`, `unavail`, or `mute` for a question never answered), one more for today in `analytics.link_day` as `step:<step>`, in the Instagram or Facebook browser with `:ig`/`:fb`. Loads of `/` count there as `open`, `open:ig`, `open:fb`, `open:press`, `open:search` or `open:other`. No cookie, no id; bots left out. |
| `GET /api/calendar.ics?region=&key=&lang=` | Calendar file of a campaign chapter: its start, once it runs its last hour. 404 once it is over. |
| `GET /api/tile/{x}/{y}` | One z15 graph tile `{n, e}` (gzip). |
| `GET /api/overview[&peek]` | Territory per tile `{z, t}` for the zoomed-out map; `peek`: 204 unless the region is loaded already. |
| `GET /api/leaderboard` | See below. `max-age=10`; 503 `no scores yet`. |
| `GET /api/share.jpg` | The city now as a picture (JPEG, 1080×1350; `look`: `stitch` embroidered, the default, `game` or `plan`, an old map), without texts or names, for the share sheet. Drawn at most every 5 minutes per region and look; 503 while a region just woken settles. |
| `GET /api/share.json` | The frame of `share.jpg` and the permanent sources in it: `{lat, lon, width_m, keeps: [[lon, lat, 1 fire \| 2 water, look, crest]]}`. The frame is the city's centre (`hotspot_lat`/`_lon`, else the densest streets), wherever the game happens. The app draws names and sources on the picture from it; no owners, no owners' images. |
| `GET /api/media`, `/api/media/{id}` | Approved images (finds, zones, chapters). |
| `GET /api/chronicle` | The campaigns' chronicle: published chapters grouped by campaign (newest first) with titles, story, dates, goal, progress, `state` (`over`, `live`, `soon`) and `winner`. `max-age=120`. Page: `/chronik.html`. |
| `GET /api/mood` | Mood map: shares of the "Wie ist es hier?" answers per named place or area, from `analytics.rating` (at least 3 different persons per row, pooled hour, day, week), in steps of 10 %, complete days before today. `spans`: `1` (last day), `7`, `28` days (with a pooled week that ended in them), `0` everything; only those with data. `ring`: a circle at the place (60 to 150 m, no overlap with the next place), not the reach of its ratings (`radius_m`, else 400 m). With `area: true`: places with too few persons in a week, and ratings near none, together in an H3 cell (resolution 7, about 2.5 km; `place` `area:<cell>`), under the same rule; `ring` is the cell, `name` the place nearest to its centre. Real players; `&demo=1` shows the synthetic ones of the region's demo day under `1` (`elements-server demo`; app: `?mooddemo`). `{day, k, places: [{name, area?, ring, spans: {days: {category: percent}}}]}`. `max-age=600`. |
| `GET /api/marble/manifest.json`, `shards.json`, `{slug}/{file}` | Globe files (`docs/data-files.md`). |
| `GET /api/world[?scope=shard]`, `GET /api/marble/world.json` | World ranking: season points of the best players over all regions and shards (`world.rs`; `scope=shard` is one shard's part, what the shards exchange). `max-age=300`, CORS as for the globe files. |
| `GET /api/maintenance?region=` | `{maintenance: false, window, tz}`: the next planned maintenance window of this shard within 48 h (`{id, starts, ends, note}`, Unix seconds; `note`: `move`, `update`, `database` or null) or null, and the region's time zone. `max-age=60`. While the maintenance page is on, the proxy answers instead: 503 `{maintenance: true, until}`. |
| `POST /api/wish` `{lat, lon}` | "I want to play here"; counts the H3 res-6 cell. 204. |
| `POST /api/feedback` | Feedback from the app. 204. |
| `POST /api/session` | Body: the 32-hex token; sets the token cookie (empty body deletes it). Same origin only. |
| `GET /ws` | The game socket. Same origin only. |
| `POST /api/passport`, `/api/shard/event`, `/api/shard/recover` | Between shards (signed); not for tools. |
| `POST /api/cell/far?region=` | Between cells of a shard (signed): link messages for a region of that cell. |
| `POST <relay>/far?shard=&region=` | Sent, not served: link messages for a region of another shard to the relay (`ELEMENTS_FAR_RELAY`), same body and signature as `/api/cell/far`. |

`/api/leaderboard`:

```json
{
  "today":  [{"name": "…", "faction": "fire", "points": 120, "title": true, "streak": 3}],
  "season": [ … ],
  "at":     [1797807600, 1797807600],
  "yesterday": false,
  "fire":   {"node_minutes": 0, "points": 0, "wins": 0},
  "water":  { … },
  "titles": ["name or null", "name or null"],
  "city":   {"days": 4, "today": true, "missing": 0, "need": 5}
}
```

`today` and `season` are the top 10 only (hidden and shadowed players left out). Names never carry live points, as these next to the live map would tell who is where: every 15 minutes each side shows its standing of 15 minutes ago if at least `ELEMENTS_K` (5) of its players claimed in the last three hours, of an hour ago with 3 or 4, else of three hours ago; `at` says of when (fire, water; unix s). `yesterday`: `today` is yesterday's list, until today's first points are out. After a restart: the standing of last midnight; today's points follow as late as above, counting everyone who played today as claiming at the restart. The sides' own numbers (`fire`, `water`) are live. `/api/world` is always as of each region's last midnight. `city` is the city streak: `today` is true once at least `need` (k) players scored today; below that, `need - missing` is today's count.

## With a token

| Route | Role | What |
| --- | --- | --- |
| `GET /api/access` | any | `{all, regions, role, roles}`: what the token or login opens (`roles`: `[{region, role}]`, region `null` = all). A login adds `user` and, if set, `logout`; a login without any of the groups gets 200 with no regions. |
| `GET /api/analytics` | read | k-anonymous summary (dwell per edge, `hourly` `[hour, persons, dwell s]`, …); the last n days include a pooled week that ended in them. Query: `days` (1–365, default 7) or `day=YYYY-MM-DD`; `data=synthetic\|all`. Real data appears the day after. With real data `perception` also counts answers from before V42 (zones with at least 3; their last day in `perception_old`), never exported. `day=demo&data=synthetic` is public. Also `growth` (per day: seen, new, on 2+ days, last 30 days; today included), `peak` (most persons in a quarter hour) and `links` (short-link hits, all regions), and for real data `perception_old` (`{from, to, values: [[zone, category, answers]]}`: ratings from before V42, one total per zone from 3 answers on, whatever the period; `null` if none). |
| `GET /api/slices` | read | The dashboard's map per time slice. `by=period\|week\|day\|hour\|quarter`, `layer=streets\|8\|9\|10\|11\|ratings` (H3 level; hexagons are never finer than an hour, level 11 (25 m) never finer than a day); days as for analytics, or `week=YYYY-MM-DD` (seven days from there). `values` `[index into ids, slot, dwell s, of which at hotspots s]`: published at the slice or finer. `coarse` `[index, hour or -1, span s, first day (offset from `from`), rows, dwell s]`: only known for something coarser. Both together are the same total at every slice. `from`/`to` local days (end excluded). Slots: days or weeks since `from`, hour, quarter hour of the day; `dropped`: slots (for quarters: hours) in which something stayed below k. `layer=ratings`, per zone, persons per category: `values` `[place, slot, category, n]`, `coarse` `[place, -1, span s, first day, rows, category, n]`. |
| `GET /api/ops/live` | read | Live view: last closed 15-minute window, `{k, window_start, span_s, age_s, zones: {id: persons}}`, zones at or above `k` only, rounded to fives. `k` is `null` when off (`ELEMENTS_LIVE_K`). Query: `data=synthetic`. One row per region (`analytics.live_zones`), replaced by the next window; survives a restart. |
| `GET /api/export/{name}` | read | `dwell.csv`, `flows.csv`, `perception.geojson`, `crowdflow.json`; same query as analytics. Streets by the hour (quarter hours summed, `persons` distinct over the hour), pooled days and weeks as they are; ratings per zone and span (areas of places with too few persons are not in it), with `persons` (different people, at least 3) and `count` per category (a person counts once an hour, so in a pooled day or week it can exceed `persons`). |
| `GET /api/report` | read | Before/after report per focus place (`report.rs`). |
| `GET /api/areas` | read | Held areas (`areas.rs`). |
| `GET /api/feedback`, `GET /api/wishes` | ops token | Latest 500 feedback entries (with `id`, `done_at`, `done_by`); wish cells. |
| `GET/POST/DELETE /api/ops/chapters`, `GET /api/ops/chapters/suggest` | editor | Chapter editor (`editor.rs`). Goals: `claims`, `fronts`, `finds`, `points`, `area`, `hold`, `moods`, `thread` (a side's longest thread, m) and `threadtime` (minutes in all in which its longest has at least `thread_m`). For both the metres that count (`[thread] cap_m` per player), and only where threads are on by the start. |
| `GET/POST/DELETE /api/ops/mottos`, `GET/POST /api/ops/places` | editor | Campaign phrases, places (finds may carry a `text` per language and a `campaign`). |
| `GET/POST/DELETE /api/ops/notices` | editor | News flashes (`editor_notices.rs`): `{id?, names: {lang: {title, text}}, url, starts, ends}`; the app shows running ones. |
| `GET/POST/DELETE /api/ops/posts` | editor | Posts from the game (`posts.rs`): `{id?, title, trigger: at\|chapter_start\|chapter_end\|manual, at?, chapter?, offset_min, texts: {any\|fire\|water\|tie: {text, instagram?, mastodon?, alt}}, card?: {lat?, lon?, width_m, title, note, layers?: [3d, flow, sources, natural, areas, clouds, radar, labels]}, pictures?: [{map: <look>} \| {id, alt, fit: crop\|frame}], channels, tags, location?: {id, name}}` (`fire`/`water`/`tie`: at a chapter's end who won, while it runs who is ahead by the share of each side's target, before its start only `any`; `location`: Instagram's place, a Facebook page id; `text` for all channels, a channel's own text wins; `tags` without "#", at most 30, appended to each channel's text). GET also gives the drafts of the last 60 days. When due (main cell, every minute) a draft with the outcome's texts (`{fire}` `{water}` `{chapter}` filled in, hashtags appended) and the pictures in order: one map per look in `pictures` (each look once, all in the `card` frame; GET lists the looks in `looks`), and the own uploads. |
| `POST /api/ops/posts/draft?id=` | editor | A draft of the post now. |
| `POST /api/ops/posts/run?id=` | editor | `{state: sent\|discarded\|draft, texts?}`: what became of a draft (posted by hand). |
| `GET /api/ops/posts/run.jpg?id=&n=` | editor | A draft's `n`-th picture (from 0; default: its first map). |
| `POST /api/ops/posts/send?id=&channel=` | editor | `{texts?}`: sends a draft to a channel (`mastodon`, `instagram`; accounts per region in the environment, see `configuration.md`, Posts). Marks the channel `{sending}` first; a second send waits 10 minutes. Stores `{url}` or `{error}` under `results`; sent once every channel of the post has its URL. `GET /api/ops/posts` lists the ready channels as `ready` and the Instagram account as `instagram` (`{username, expires, error}`). |
| `POST /api/ops/posts/tags` | editor | `{tag, preset}`: a hashtag of the region's list (`preset`: ticked in new posts). `GET /api/ops/posts` lists them as `hashtags`. |
| `DELETE /api/ops/posts/tags?tag=` | editor | Off the region's list (posts keep theirs). |
| `GET /api/ops/posts/place?q=` | editor | `q`: a page id, a Facebook link to a page, or a name: then `/pages/search` (needs Page Public Metadata Access), `{results: [{id, name, city, street, km}]}` with a place only, nearest to the region first, at most 15. For an id or link: With the region's Instagram token: first the page itself (`checked: "page"`, needs page rights), else a number is tried as `location_id` on an unpublished container with a blank picture (`checked: "container"`, name empty). `{id, name, city, has_place, checked}`; 422 when Instagram refuses the id (final), 502 with Meta's message otherwise. Sending: if Instagram refuses the place, the post goes out without it and the result gets a `note`. |
| `POST /api/ops/posts/run.jpg?id=&layers=&look=` | editor | A draft's map as the app draws it (`photo.html`, taken in the editor for the `game` look, the default), in place of the server's map of that look: JPEG body, at most 2 MB, 320–1440 px wide, 4:5 to 1.91:1; adds the look to `results.photos`, `layers` (comma list) become the draft's own (`results.card.layers`). A draft keeps the filled-in frame in `results.card` `{lat, lon, width_m, title, note, layers, chapter}` for this. |
| `GET /api/ops/card.jpg` | editor | The game state as a picture (1080×1350 JPEG): `look=plan` an old map (`card.rs`, default), `look=stitch` embroidered on linen (`card_stitch.rs`: streets with both ends of one side in wool) or `look=game` as in the app (`card_game.rs`: strength, sources, water from `osm_<cc>.osm_water`, V29); `chapter=` (its end; sides only, no strength) or now, `lat`, `lon` (default: middle of the junctions with a side), `width_m`, `title`, `note`. |
| `GET/POST/DELETE /api/ops/media`, `POST /api/ops/media/commons`, `/decide` | editor | Images. |
| `POST /api/ops/hotspot` `{node, minutes}` | admin | Start a hotspot. 202. |
| `GET /api/ops/nodes` | editor | `{t, fire, water, front}`: junction ids per side now. 503 + `Retry-After` until the region has built it (only on request). For pictures of the game state (posts, posters). |
| `GET /api/ops/indoor` | admin | Indoor regions (`[indoor]`) only, else 409: `{region, base, window_s, hold_s, outdoor, nodes: [{id, lat, lon, label, screen, code?, secret?, distance_m}]}`; sheets get their fixed `code`, screens their `secret` (hex) for `/knoten.html`. With `at=lat,lon;…` (at most 100 poster spots; indoor or `[codes]` regions): the nearest junction to each, in that order, sheets only, `distance_m` from the spot. Contains secrets: admins only. Page: `/indoor.html`. |
| `GET /api/ops/regions` | admin, all regions | Every region of this shard, also inactive and unlisted: `{shard, regions: [{slug, name, active, listed, rules, cell, language, indoor, loaded, players_today, players_7d, feedback_30d, tags}], peers: [{shard, base}]}` (`ELEMENTS_ADMIN_PEERS`). Page: `/admin.html` (with feedback, approvals, wishes, indoor sheets). |
| `GET /api/ops/pending` | admin, all regions | What waits for approval in this shard's regions: `{media: [{id, region, region_name, kind, target, target_name, url, width, height, author, licence_label, licence_url, source_url, alt, by, created, bytes, replaces}], mottos: [{region, region_name, language, num, campaign, side, names, by}]}`. The admin page approves with `POST /api/ops/media/decide` and `POST /api/ops/mottos` (both read a text/plain body as JSON, for other shards' admin page). |
| `POST /api/ops/feedback/{id}` | admin, all regions | Body `{done: bool}` (read as JSON whatever its content type, so another shard's admin page can send a simple request): mark a feedback entry done (time and who: login or token label) or open again. 204, 404 unknown id. |
| `GET/POST /api/ops/maintenance` | admin, all regions | Maintenance windows of this shard (`ops.maintenance`): GET `{shard, items: [{id, starts, ends, note, by, cancelled, cancelled_by}]}` (open ones, then the last 20 past or cancelled); POST (text body read as JSON) `{starts, minutes, note?}` adds one (5–720 min, up to 60 days ahead), `{cancel: id}` cancels one; `{id}`, 404 unknown or over. Audit log. |
| `GET/POST /api/ops/broadcasts` | admin, all regions | Notices for many regions (`game.broadcasts`, `broadcasts.rs`), shown like the cities' notices: GET `{shard, items: [{id, scope, regions, tags, names, url, starts, ends, by}]}` (not older than a month); POST (text body read as JSON) `{id, scope: all\|shard\|regions\|tags, regions?, tags?, names: {lang: {title, text}}, url?, starts, ends}` writes one (German and English required, other languages fall back to English; at most 60 days, 10 open per shard), `{delete: id}` removes it. `id`: random, 2^40 to 2^53, the same on every shard, so the app shows it once. A shard only knows its own regions: `all` is written to each. Audit log. |
| `GET/POST /api/ops/network` | admin, all regions | Campaigns of many regions (`game.network_campaigns`, `network.rs`), in a slot of their own beside each region's chapter: a claim counts for both, neither ends the other, levels and permanent sources stay. GET `{shard, items: [{id, scope, regions, tags, names, story, goal, target, starts, ends, status, by, played, fire, water, out}]}`; POST (text body read as JSON) `{id, scope, regions?, tags?, names, story?, goal: claims\|points\|thread\|threadtime, target, thread_m?, starts, ends, publish}` writes one (German and English required; at most 31 days; one at a time per region; once started only the texts change), `{delete: id}` removes it with its results. `target` is the least per side, a busy region gets a fifth more than it usually does in that time, fixed at the start (`threadtime`: the same everywhere). Halls and regions with the tag `own-campaigns` only when listed (halls also by the tag `indoor`). Ids as for broadcasts. Audit log. |
| `GET/POST /api/ops/network/region` | editor | Those that reach the region, coming up or running; `{id, out}` leaves one or joins again. |
| `POST /api/ops/region-tags` | admin, all regions | `{regions, tag, on}` (text body read as JSON): gives or takes a tag (`ops.region_tags`; 1–30 of a–z, 0–9, `-`); `{changed}`. The tag `indoor` is automatic (rule set with `[indoor]`) and can't be set. Audit log. |
| `GET/POST /api/ops/updates`, `GET /api/ops/updates/{id}` | admin, all regions | OSM update queue (`ops.update_jobs`, `ops.region_updates`; run by an updater with `db/import/update-region.sh`): GET `{shard, regions: [{region, name, active, rhythm, auto, last_check, last_write}], jobs: [{id, region, kind, status, by, created, started, finished, summary, error}]}` (last 50 jobs; `summary` is the dry run's `<report>.json`); POST (text body read as JSON) `{region, rhythm}` (`off`, `monthly`, `quarterly`) or `{region, run: true}` (a dry run at the next tick; 409 while one is open), `{approve: id, now?}` (a `waiting` job writes: the next night 02–05 local, or at the next tick with `now`) or `{discard: id}` (drops an open job; 409 if not open); `/{id}`: `{id, region, report}` (Markdown). Audit log. |
| `POST /api/ops/reload` | admin | Unload and reload the region from the database. 202 `{region, was_loaded}`. |

Example:

```sh
curl -H "Authorization: Bearer $ELEMENTS_OPS_TOKEN" "https://<host>/api/analytics?region=<slug>&days=7"
```

## Player counts

No route reports players connected right now: positions and sockets exist only in memory (privacy by construction, `docs/architecture.md`). What there is:

- **Scored today**: `/api/leaderboard` → `city`; exact only below k (`need - missing`), above that only "at least k". The `today` list shows at most 10.
- **Seen today per region**: the database, role `elements_read`. Rows are written in batches by the scores writer, so a few minutes behind; `day`/`last_seen` are the region's local day.

  ```sql
  SELECT region, count(*) AS seen_today,
         count(*) FILTER (WHERE day = last_seen AND points_day > 0) AS scored_today
  FROM game.player_region
  WHERE last_seen = current_date
  GROUP BY region ORDER BY 2 DESC;
  ```

- **Persons per hour** (past days, k-anonymous, noised): `/api/analytics` → hourly.

A live count of open sockets per region would be a small addition (the region app knows its clients); expose it as a number only, behind a token.

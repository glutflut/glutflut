# Changelog

All notable changes to Glut & Flut. Versions follow
[Semantic Versioning](https://semver.org/); the format is loosely
[Keep a Changelog](https://keepachangelog.com/).

## Unreleased

### Added

- Mini-game on trial, only on devices that opened the app with `?mini` (`?mini=0`
  ends it): from a junction's card, turn the gates of the real streets around it
  until water runs downhill (fire uphill) to the goal. Made on the device, no
  points, nothing sent or stored.
- A find's card says whether its emblem is free, or which side has it and for how
  many days (messages `emblem`; migration V54, `game.keeps.emblem_day`: run it
  before the deploy).
- `ELEMENTS_STEER_OFF` leaves the "Entdecken" challenge on.
- Less head start for long-time players, on in `default.toml`: more than two
  permanent sources share the income of two (`[keep] paid`, `welcome` has
  `keep_paid`), the daily cap is the same for every level
  (`[score] points_day_per_level = 0`), and Rückenwind lasts a player's first
  three play days of a campaign instead of one (`[progression] newcomer_days`,
  migration V53: run it before the deploy).
- `default.toml`: natural sources at 0.65 of their former strength, so more ground
  stays neutral until someone claims it.
- Rules, on in `default.toml`: `[field] relief_pct` makes slopes count more in flat
  regions; `[hours]` weakens natural sources while their places are closed
  (table `geo.node_hours`, migration V50), and the junction card says when they open.
- New players choose their side: the first card suggests one (that of whoever
  invited them, else usually the weaker one), and it can be changed until the
  first claim, also in the settings. `welcome` has `pick` and `friend`.
- App: the junction counts (fire, front, water), weather and tide sit in a small pill below
  the top bar, so the player's name has room.
- Fix: no forced wait right after the first GPS fix. Phones often start with a
  coarse or old position; correcting it within 45 s no longer counts as a jump
  (until the first action), a jump to a fix worse than 100 m is ignored, and a
  bus or train ride with the app closed for 5 min or more is fine. Locks are
  logged with distance and time, no position (`ELEMENTS_CHEAT`: `gap_s`,
  `settle_s`, `poor_m`, `away_min_s`, `away_ms`).
- Finds in halls open on the third visit, not with the first claim: scan nearby, go
  elsewhere, come back 20 min later or more; the app counts along
  (`[finds] visits`, `visit_gap_s`). In memory only, for a day at most.
- No weather in halls: no day's race, rain, sun or tide, no radar and clouds
  (`[weather] days`).
- Weather days: the app says why the two goals differ (who did more in the last
  weeks gets the higher one), and the side the weather helps needs up to 15 % less
  (`[weather] race`).
- Halls and the city around them: a bar switches between the two and scans. The
  scanner follows a code of another region (a hall's sheet scanned in the city was
  "unknown"), and is in the "…" menu outdoors. A listed hall is offered nearby, an
  unlisted one only where it was opened before. GPS never picks a hall;
  `/api/regions` marks them `indoor`.
- Fix: in a hall the location button goes to the scanned junction, or opens the
  scanner (it waited for GPS); a tap on a junction opens its card there; no
  location help.
- Fix: a new player who went to another region within half a minute became
  someone else there (their row was not written yet).
- Halls: permanent sources fade within an hour (others can take one after about
  48 min) and are gone after 6 h without a top-up.
- Halls start neutral: no natural sources there (`[indoor] natural`, off). Without
  marked ones the server made up to 20 of the points sources by elevation, in a
  small hall all of them.
- No personal challenges in halls ("hold 20 junctions" has no room there).
- A tap on the picture of a permanent source shows it large, also while watching;
  reporting is a button there.
- Fix: with Weitblick armed, "Drüben erobern" also works at an own linked source
  within its longer reach (the claim radius counted there); the nearest one counts.
- Fix: an armed ability shows as armed after the app is reopened (the first tap
  switched it off).
- Notices for many regions at once (admin page, "Meldungen"): all, one shard's, a
  chosen list, or those with a tag; shown like the cities' notices, once per
  player's device. Regions can carry tags (`indoor` is automatic). Migration V49.
- Rule `[thread] cap_m` (off): only so many metres of a thread count from one
  player, for ageing and points; longer takes several. The app says so.
- Links (https) in letters and chapter stories can be tapped.
- Indoor import: `num` fixes a junction's id, so printed sheets stay good when the
  graph changes; much faster on a big database.
- Fix: the share picture shows the city's centre, not wherever most junctions are
  held (Konstanz got a picture of its neighbour town). Wider, with visible water
  and names, and with the permanent sources in their looks (a switch turns them
  off). `GET /api/share.json`. Post pictures have the visible water too.
- The share picture in three styles: as in the game (first), embroidered, old map.
- Fix: a restart no longer empties the day's list for up to three hours: the
  published standing is kept (`game.player_region.board`, migration V48), and
  ties no longer swap places (and the title) at a restart.
- Rule `[keep] boost` (off): Verstärken also gives a teammate's permanent source
  back a share of its strength, once a day per source; the owner still has to come.
- Share a picture (below the ranking): the city embroidered, with the own points,
  the top 10 or neither, through the phone's share menu or saved as a file.
  `GET /api/share.jpg` draws the city, the phone the rest.
- Rule set `threads`: the default with `[thread]` on, for a single region. The help
  explains threads.
- Threads: a tap beside one counts too (within a finger's width), and a
  junction on a thread says so in its card.
- Joining waits while the browser asks for the location (it gave up after 11 s),
  tries once more by GPS, says why there is none and opens the help where it is
  not allowed. The reasons are counted per day.
- "Wie ist es hier?" asks a little more often: after the second claim of a visit,
  then every fourth, at least 10 minutes apart, up to six times.
- The dashboard opens on the real players once logged in; without access it
  still shows the demo day.
- Rule `[thread]` (off): sources of a side that follow each other along the
  streets make a thread; they age slower, and a new longest of the day pays.
  The map draws threads as a twisted cord, the player's own thicker and with their
  length; a word when one starts or tears. Points go by the side's usual length
  (V47, `game.thread_day`).
- The mood map shows named places instead of 170 m cells, from three different
  people on, and the player picks the period: last day, 7 days, 4 weeks, all.
  It reads the dashboard's ratings; the daily counters per cell are gone.
- Ratings of places with fewer than three people in a week count together for the
  area around them (H3 cell, about 2.5 km), on the mood map and the dashboard.
- Posts during a chapter pick their Fire, Water or tie text by who is ahead;
  the editor shows those tabs only where they apply.
- Rule `[junction]` (on in `rules/default.toml`): only real junctions can be claimed, where at least
  `min_streets` streets meet; lonely points stay claimable.
- New visitors see the mood map without asking for it, where there is one. Its
  colours lie under the streets now, and a legend names the signs.
- A third look for the map in posts, embroidered: streets with both ends of one
  side in orange or blue wool on linen, contested junctions as crosses.
- In the built-in browsers of Instagram, Threads and Facebook a card before
  joining offers to open the game in the real browser, where a player may
  already exist; city and invite come along. Counted as steps `leave` and `stay`.
  Who already plays there sees it once. No install hint in these browsers.
  Also on the page without a location.
- Ad links `/a/<city>/<ad>`: open the city at once, and page loads and steps to
  playing are counted per ad and day (`tools/ads.sh`), without cookie or id.
- The next date for the calendar: after the third claim a card offers the next
  chapter's start (while it runs its end) as a calendar file, also in the
  chapter bar. No account, nothing stored.
- Page loads and the steps from watching to playing, counted per day without
  cookie or id, next to the short links (`analytics.link_day`).
- Privacy: the ranking no longer shows other players' points live, as a name's
  points rising while claims appear on the map told who is where. They appear
  every 15 minutes once at least 5 players (`ELEMENTS_K`) of that side claimed,
  otherwise at midnight; the world ranking always at midnight. Own points and
  the sides stay live.
- Looks for permanent sources: form, colour and sign from a kit, chosen on the
  source's page, seen by everyone on the map. More parts with each level; a
  ribbon for taking part in a campaign chapter, a cup for winning one, a compass
  for a full collection. For show only. `[keep] looks`, on in `rules/default.toml`.
  **Needs migration V44 before the new server** (`game.keeps.look`).
- Emblems of finds: a permanent source near a find its owner has uncovered
  carries that find's emblem, each once. Whoever takes the source and keeps it
  gets the emblem. A crest on the map, the name only for the holder.
  `[keep] emblem_m`, 150 m in `rules/default.toml`; off for a
  single region with the rule set `no-emblems`.
  **Needs migration V45** (`game.keeps.emblem`).
- Own pictures for permanent sources: made small on the device and seen only
  there until sent in (from 16) and approved on the admin page. Others can
  report one. Deleted with the source. `[keep] images`, on in
  `rules/default.toml`.
  **Needs migration V46 before the new server** (`game.keep_images`).
- Permanent sources in the profile: a card each, weakest first, with strength,
  how long it is safe and where it can be taken; a tap opens its page (map, link,
  key, tag line, a name only this device knows). When one falls, its owner reads
  that the other side took it and at which level, until then it had "gone out".
  `[keep] outlook` / `ELEMENTS_STEER_OFF`: only the strength, no countdown.
  **Needs migration V43 before the new server** (`game.keep_pot.by_level`).
- The look of a permanent source is chosen in one place, all open: what everyone
  sees now, form, colour, sign and the own picture. A picture sits in a frame of
  the chosen colour with form and sign around it instead of replacing them.
- Fix: strong permanent sources that stay at a chapter's start or end
  (`[keep] survive`) keep their link keys and own picture; the save right after
  the reset left them out, which deleted both.
- Fix: without a readable `game.keeps` at the start, permanent sources are off
  until the next load; before, the next save deleted the stored ones.
- Fix: points a permanent source collected are paid in full when it is moved
  (like at a visit; they counted for the chapter and the hourly cap).
- Fix: points a permanent source collected earlier (10 an hour, paid out at once
  when its owner opens the game) no longer count for a running "points" chapter,
  and no longer use up the hourly cap; what exceeded the cap was lost. They still
  count for the player and the side. The app's note says what they are for.
- Editor: the target of a running chapter can change while no side has reached
  it (above what both have now). The server takes it over within 5 minutes.
- Dashboard: the tile for short visits names the playing time set with
  `ELEMENTS_ESTABLISH_S` instead of a fixed 10 minutes.
- Ratings of the same person in different hours count each time, also where
  hours are pooled into the day or week (there they counted once). Still only
  from three different persons on. `analytics.rating.count` is now ratings, not
  persons; no migration.
- The open day and week counters are saved every 5 minutes and in the same
  transaction as every result, not only at a clean stop: a crash costs at most
  the last minutes and counts nobody twice. The saved row stays in
  `analytics.pending_week` (keep it out of backups and test copies).
- Fix: analytics rows are tried again when the database connection was lost
  (they were dropped).
- Fix: a stop (deploy, unload) no longer splits the day. Segments, hexagons,
  focus places, ratings and the day's players go on counting after the restart,
  each person once: the open day is saved in `analytics.pending_week` like the
  week (per-place hashes, no time of day; no migration). A quarter hour or hour
  still running at the stop is no longer written as a part that the next part
  overwrote; it counts for the day.
- "Wie ist es hier?" asks by itself only near a zone (`place` in the claim
  reply), elsewhere only a city question set for that spot. There a little more
  often: every 5th claim, 15 min apart, 4 a visit (was 6th, 20 min, 3). The
  button works everywhere.
- Ratings are stored per zone (the nearest one around the junction, as for flows),
  not per junction: persons per category, from three different persons on,
  leftovers pooled hour, day, week (`analytics.rating`, migration V42). Before,
  one person's card with three answers passed the threshold. Ratings outside
  every zone only feed the mood map, which has its own counters per
  170 m cell now (`analytics.mood_day`, deleted after 8 days; they also hold
  the city's questions). `analytics.perception` is no longer
  written; the dashboard puts its ratings to the nearest zone and counts them
  with the new ones (answers instead of persons, said in the caption), from three
  answers on; not exported.
- Streets: a value in which one person makes up more than half of the time is
  not stored, but pooled like one below k.
- Exports `dwell.csv` and `crowdflow.json` are by the hour, not the quarter
  hour, with distinct persons per hour (`analytics.dwell_persons`).
- Hexagons of the finest level (H3 11, 25 m) are only counted by the local day,
  in the server already: no hour of them is stored or published.
- Dashboard map by time slice: whole period, week, day, hour and (streets)
  quarter hour, hours also of a single week or day. Solid is what is known at
  the slice or finer, pale what is only known for something coarser, with the
  day or week in the tooltip. Coloured by dwell time, which adds up over all
  spans; persons don't. `GET /api/slices`; the map fields left `/api/analytics`
  (`hexes`, `hourly_edges`, `day_only_edges`, `perception_hourly`).
- `elements-server demo --weeks … --write`: simulated weeks into a test database.
- Fix: "last 7 days" showed a pooled week on Mondays only; now every week that
  ended in the period counts, also in the exports. Pooled days and weeks at a
  clock change end at local midnight.
- `ELEMENTS_STEER_OFF` (region slugs): no hints to finds, no "Entdecken"
  challenge and no race for finds there, so movement can be measured with
  little steering.
- Carrying and building are off in the default rules: sites and loads steer
  where people walk. `[carry] enabled = true` brings them back.
- Room for a rush of visitors: 500 open sockets per IPv4 address or IPv6 /64
  (was 100), new ones 200 at once, then 10 a second (was 60, then 2); region
  loads 20 at once, then one every 10 s (was 6, then one a minute).
- Week leftovers: what stays below k in its day goes on to the local week of
  its place (segments, hexagons, focus places; rows with span 604800,
  migrations V40 and V41). The week counts people by a weekly pseudonym,
  hashed again per place, so it links no places. Over a stop (deploy, unload)
  the open week buckets are saved in `analytics.pending_week` (app role only)
  and taken back, deleted, at the next start. A single-day view only takes
  rows that lie inside the day.
- Steering experiment, push half: zones can be marked "often crowded" in the
  editor (migration V39). Per crowded zone and hotspot slot the server counts
  who was inside and left, and who was just outside and came in, with or
  without a random hotspot nearby (`analytics.crowd_visits`); the dashboard
  shows the share who left, with and without a hotspot.
- OSM updates of running regions: `db/import/update-region.sh --dry-run|--write`
  rebuilds a region in a local database (`db/local/db.sh`: PostGIS, pgRouting,
  H3 in a container) from fresh extracts, reports what changes, checks limits
  (3 % junctions, 5 % natural sources) and writes only changed rows. Junctions
  that disappear get a successor within 50 m (`geo.node_moves`, migration V21);
  the server moves permanent sources, their keys and saved claims onto it when
  it loads the region.
- Admin page `/admin.html` for the operator: regions of the shard (state,
  rule set, players, reload), feedback from all regions, "play here" wishes
  with their region, indoor QR sheets; ops token or a login with admin for all
  regions. New `GET /api/ops/regions`. Feedback can be marked done
  (`POST /api/ops/feedback/{id}`, migration V17: `done_at`, `done_by`); the
  page shows open ones by default. All shards on one page: the page asks
  the other shards' admin sites itself (`ELEMENTS_ADMIN_PEERS` here,
  `ELEMENTS_ADMIN_ORIGINS` there, CORS for the admin endpoints only); wishes
  summed over shards, filtered to cells outside any region by default, the
  region marked listed or not. A login counts there for requests from those
  origins (the same-origin rule of logins otherwise refused them).
- Indoors (`[indoor]`, `rules/indoor.toml`): in halls without GPS a scanned
  code places the player at a junction for three minutes. Sheets on the
  wall carry a fixed code, screens (`/knoten.html`, offline, also e-ink) a code
  that changes every 30 s; a camera app opens the game link and the code
  counts too. In the app a "Scan" button with the camera (BarcodeDetector,
  else jsQR). Graph from a hand-drawn GeoJSON (`db/import/indoor-region.sh`),
  sheets and screen links on `/indoor.html` (admin, `GET /api/ops/indoor`),
  key `ELEMENTS_INDOOR_KEY`. The answer names the junction (its label);
  no automatic hotspots and no "Wie ist es hier?" card indoors; the welcome card says to scan a code
  instead of walking and leaves out "do you live here" (not sent indoors).
  A claim reaches along the paths instead of a radius: the held junction
  and its neighbours (`[indoor] reach_hops`, Weitblick one step more); the
  scan answer names them, no range circle indoors.

### Fixed

- Fix: the claim button no longer sticks to a natural source of the own side on
  contested ground ("already your side's source" on every tap); it takes the next
  junction.
- Fix: after "no front in reach" the claim button offers reinforcing there again
  after 30 s or a claim, not only after a reload.
- Watchers see the looks of permanent sources and the city's phrases on them,
  also on the maps for posts; until now only players did.
- Hexagon seconds get their own fixed offset (−10 to +10 min per row), so a
  parent minus its published children no longer gives the hidden cells'
  seconds; also in the place report's hour curve.
- The keep button and the link check used a fixed 80 m instead of the
  region's claim radius (the server refused what the button offered).
- A new connection no longer stands at the region's centre until its first
  position: claims there were possible without any GPS fix.

### Changed

- Ranking: others' points always appear, 15 minutes, 1 hour or 3 hours late by
  how many of their side play (was: only with 5 of a side, else at midnight);
  a restart no longer empties the day's list.
- Website: other cities are "playable"; the game is trialled with a city
  only in Konstanz.
- Map buttons: sound, rain radar, clouds, time-lapse and whole city fold away
  behind "…" and open as a row to its left (dragging the map folds them in
  again), so the column never reaches down behind the claim buttons. The hotspot and invite buttons are gold again
  (a more general rule had overridden their colour).
- Inviting is at hand: a gold button in the map buttons opens a card with the
  QR code already showing, share and copy; the profile keeps a button to it.
  After the third claim of a day the button pulses once (once a day).
- A tunnel claim returns the map to the player afterwards (also when the
  tunnel is closed or runs out), as a claim through a link does; before, it
  only did when the map had been following the player.
- Search engines: description, canonical links, link preview (Open Graph,
  `og.jpg`) and structured data (schema.org `VideoGame`) on the start page;
  `robots.txt` and `sitemap.xml` (before, both answered with the app); editor
  and dashboard `noindex`.

- Campaign start, not end, sets the levels back; whoever had reached
  `[progression] carry_from_level` (3) starts at `carry_to_level` (2)
  instead of 1. Permanent sources at least `[keep] survive` (0.6) strong
  stay on the map at a campaign boundary; links survive only with both ends.

### Added

- Invite friends (profile): share the link (the phone's share sheet where the
  browser has one), copy it or show it as a QR code. A new player who joins
  through it and plays again on a later day with at least
  `[score] invite_claims` (5) claims earns the inviter `invite` (200) points,
  at most `invite_max` (10) invites per 30 days. Migration V10.
- Claims, new permanent sources and other players' claims burst along the
  streets over the terrain (fire runs uphill, water downhill); sources glow
  by the life they have left; permanent sources carry a flame or a crystal.
- The album lists past campaign finds and reopens every find's card; the
  chronicle shows a finished campaign's letters.
- `[rise]` (on in `rules/default.toml`): wait a minute at a sink (water) or a
  peak (fire) and a source of your element rises there, with the hollow /
  hilltop around it, up to 8 junctions within 80 m (lab rounds 28, 28b).
- A claim through a link picks its target afresh when the app's one turned
  own; `ELEMENTS_RULES_OVERRIDE` drops surrounding quotes and a bad one is
  logged and ignored instead of keeping the region from loading.
- What's new entry and help paragraph for all of it.

- Ranking tab "Kampagne": points since the campaign start (migration V7),
  next to "Heute" and "Saison".
- World ranking: season points of the best players over all regions and
  shards (`GET /api/world`, merged by the shard asked from the others'
  `?scope=shard` parts, cached five minutes); shown on the globe page, and
  written to the globe's bucket as `glutflut/world.json` for Weathermarble.

- Side reveal card: the first time a browser plays, a card says which side
  it got, what to do first ("Erobern", "Nächste Front") and that the side
  stays. Once per device; the side is only a bias towards the weaker one, so
  the card does not claim that.
- Time to the first claim (migration V5): `analytics.daily` counts per day
  how many new identities joined and how many of them claimed within five
  minutes; the dashboard shows the share as "Erste fünf Minuten".
- The first tip: with nothing to take in range, the claim button itself
  points to the nearest front ("Nächste Front: 40 m ↗"); a tap with no
  junction in reach says so instead of "alles deins".
- The day's first challenge at level 1 is always "claim 3 junctions".
- Before the first find, the hint reaches `[finds] first_hint_m` (400 m)
  instead of 150 m, and every hint says how far ("noch etwa 120 m").
- Linked permanent sources (`[keep] link`, on in the default set; migration V6): a player links two of their own Glut/Eis in
  the player sheet; standing at one, the claim button reaches the junctions
  around the other (both ways, any distance) at `link_factor` of the
  strength, never the partner itself. Others see a dotted ring on a linked
  source, not its partner; the owner sees their links as dashed lines on the
  map and links or unlinks from the junction card of an own source too. At a
  linked source a second button "Drüben erobern" appears when something is
  to take around the partner (the app asks the server, `peek`); after the
  claim the camera shows the spot for a moment and comes back.

## 0.2.0 – 2026-10-24: story campaigns and the chronicle

### Added

- Story-driven campaigns (migration V3): a chapter may carry a story (an
  intro shown once when it starts, an ending per outcome shown when it is
  over), finds may carry a text per language (a letter, a diary page, shown
  when found and kept in the album) and belong to a campaign (found only
  while it runs). A public chronicle (`/chronik.html`, `GET /api/chronicle`)
  tells what happened; whoever missed a chapter's end sees it on the next
  visit. All of it is written in the editor.
- The chronicle tells the past first: finished and running chapters; chapters
  still to come are folded to their dates, and a campaign that hasn't
  started goes last. It is linked where people look: in the chapter bar, at
  the top of "Neuigkeiten" and in the footer, not only under Hilfe.
- News flashes per region (`game.notices`, editor tab "Aktuelles"): a title,
  a text, a link and a period; the app shows a running one once as a card
  and keeps it under "what's new".
- Finds can have a period (migration V4, `starts`/`ends`, either end open):
  they play only within it. A find of a campaign needs both, the campaign
  running and the period fitting, so a letter can wait for its reveal in the
  story and a seasonal find can come and go. Editor: "Spielbar ab / bis" at
  the find, the period in the list.
- Live claims, anchors and sparks survive a restart or an idle unload
  (`game.live_sources`, migration V2): saved anonymously when the region
  stops, put back aged by the pause.
- The first chapter of a campaign (where levels are on) says that everyone
  starts again at level 1: in the chapter bar, the intro card and the
  chapter's card (`resets` on the chapter message). The help page says so
  in its chapter bullet too.
- Editor: the chosen city survives a reload (URL and device); zones, hotspot
  sites and finds are sorted by name as the city reads it, with a search
  field at each list (one search, kept in step). Finds can be filtered by
  campaign (all, the ones that always play, or one campaign). "Brief hier
  hinzulegen" on an existing find opens a new find at the same spot, bound
  to the newest campaign, for a letter. A draft chapter due within a week is
  marked in red: drafts don't play.
- The city list has a search field; from the globe, "Zu mir" takes a player
  straight back to where they stand (watchers still go back to the city).

### Changed

- The album of finds moved from a folded box in the profile to the ranking
  page: one row per collection with a progress bar, the count and the names,
  letters still open on tap. When collecting is off, the row says so with a
  button to switch it on. The collect switch itself stays in the profile under
  privacy; the player's permanent sources with their inscriptions moved from
  the ranking page to the profile.

### Fixed

- The chapter bar's "ab Di 17:59": the relative seconds arrive a moment after
  the server computed them and the time formatter cuts the seconds, so a
  chapter set for 18:00 read 17:59. Start and end times now round to the
  minute.
- The junction card's "weak enough in about …" was rounded up to 30-second
  steps on the server while the card asked again every second, so it sat at
  "1 min" and flickered against the card's own countdown instead of falling.
  The server now answers to the second.
- A region that woke up between UTC midnight and its local midnight took the
  day's side totals from the wrong day: Europe carried yesterday's into the
  new day, the Americas started at zero under tomorrow's date. Scores now load
  by the region's local day from the start.
- A moved permanent source lost its tag line; it takes it along now.
- Editor: a find added or deleted under Orte appears in the targets of the
  Medien tab at once, no reload needed.

## 0.1.0 – first public version

The game as it runs today, published under the GNU AGPL v3 or later.

### Game

- Fire against water on the real street graph of a city: walk to a junction
  and claim it with the phone's GPS; claims spread along the streets by a
  field simulation that follows the terrain (fire runs uphill, water downhill).
- Sources that grow, age and fall; takeovers, reinforcing at the front,
  encirclement of permanent sources, and areas (blocks of the street graph)
  held by one side.
- Hinterland sparks and supply, permanent sources with tag lines, finds
  (named places worth visiting), hotspots, the day's weather, live rain and
  sun from published weather files, and tides at the waterfront.
- Points, levels and abilities, weekly streaks for players and cities,
  badges, and campaigns: chapters with goals such as claims, fronts, finds,
  points or holding a set of junctions at a given time.
- Watching without playing: anyone can follow a city live, cheer for a side,
  see a time-lapse, and run a kiosk view.

### Privacy

- No accounts and no stored positions: players are random identities with a
  recovery code; analytics are k-anonymous aggregates.
- Proof of work for new identities, per-client limits, position plausibility
  checks.

### Platform

- One Rust server (Bevy ECS, axum) for many cities: each region loads on first
  use and unloads when idle; shards per continent with signed events between
  them.
- Web app (TypeScript, Vite, MapLibre GL) as an installable PWA in seven
  languages (de, en, fr, es, pl, it, pt), self-hosted basemap without
  third-party requests.
- Editor for cities: chapters, inscriptions, places, finds and images, with a
  second person approving new images; a dashboard with aggregate numbers.
  Access by token or by login through a forward-auth proxy (Authelia,
  authentik, …), with roles per city from the login's groups.
- PostGIS schema as one Flyway migration (`V1__init.sql`); import of a region from OpenStreetMap
  (imposm) and Copernicus GLO-30 terrain; rule sets as TOML (`rules/`).
- Container image (`deploy/Dockerfile`).

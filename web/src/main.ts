// The game page: loads the city, builds the map, wires the modules together
// and routes each server message (net.ts `ServerMsg`) to the one it concerns.
import * as maplibregl from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "./version";
import { applyStatic, citySlug, langChosen, langSwitch, lang, loadCity, t, type Key } from "./i18n";

// Bundled worker; MapLibre's own lookup breaks once everything is one chunk.
maplibregl.setWorkerUrl(workerUrl);
import { Net, clearToken, saveToken, type Faction, type ServerMsg } from "./net";
import { TileLayer, loadMeta, type Meta } from "./tiles";
import { FlowLayer } from "./flow";
import { BurstLayer, fx, riseWait, spotBurst, type BurstKind } from "./burst";
import { chooseRegion, knownRegions, openCities, setupCities } from "./outside";
import { setupWeather } from "./weather";
import { setupNews } from "./news";
import { onNotices } from "./notices";
import { markStorySeen, showStory, storySeen } from "./story";
import { offerPlayer } from "./inapp";
import { checkInstall } from "./install";
import { remindClaimed } from "./remind";
import { setupRadar } from "./radar";
import { setupFinds } from "./finds";
import { setupPerm, type PermMsg } from "./perm";
import { setupUpdate } from "./update";
import { setupChannel } from "./channel";
import { setupNodeCard } from "./nodecard";
import { setupFeedback } from "./feedback";
import { Sound } from "./sound";
import { isCounted } from "./consent";
import { presenceAnswer, takePresenceCode } from "./presence";
import { setupHall } from "./hall";
import { indoorReach, introIndoor, scanPending, setupIndoor, takeScanCode } from "./indoor";
import { freshPlayer, isFresh, setupCampaign } from "./campaign";
import { setupNetwork } from "./network";
import { setupTunnel } from "./tunnel";
import { setupTop } from "./top";
import { setupPages } from "./pages";
import { autoGfx, calm, gfxChoice, setGfx, watchFrames, type GfxChoice } from "./gfx";
import { createMap } from "./layers";
import { setupWorld } from "./world";
import { setupOverview } from "./overview";
import { setupSources, type SourceItems } from "./sources";
import { setupProgress } from "./progress";
import { setupClaim } from "./claim";
import { claimNotes } from "./melody";
import { setupFog } from "./fog";
import { FOOL, foolFromServer, startFool } from "./fool";
import { setupRings } from "./ring";
import { setupThreads } from "./thread";
import { setupDream } from "./dream";
import { setupWisp } from "./wisp";
import { setupCarry } from "./carry";
import type { Wind } from "./spill";
import { setupRate } from "./rate";
import { setupHotspots } from "./hotspots";
import { setupPlayer } from "./player";
import { setupCheer } from "./cheer";
import { setupFloaters } from "./floaters";
import { setupGps } from "./gps";
import { setupGpsHelp } from "./gpshelp";
import { setupArBridge } from "./arbridge";
import { setupVideo } from "./video";
import { setupBoard } from "./board";
import { dropPics } from "./keeppic";
import { setupInvite } from "./invite";
import { setupShare } from "./share";
import { addGift } from "./gift";
import { setupBeam } from "./beam";
import { setupInset } from "./inset";
import { setupNavMore } from "./navmore";
import { setupRecovery } from "./recovery";
import { askScanApp } from "./scanapp";
import { onProfile, profileClaimed, renderProfiles, sendProfile } from "./profile";
import { COLORS, distM, owner } from "./geo";
import { $, params, toast } from "./page";
import { KEYS, blocked, load, save } from "./store";
import { joinFree, joinGate, kiosk, wantJoin, watching } from "./watch";
import { freshSources, setupLive, startKiosk } from "./live";
import { setupTimelapse } from "./timelapse";
import { setKit } from "./looks";
import { setupMood } from "./mood";
import { setMottos } from "./mottos";
import { lookFromHash, setupGlobe } from "./globe";
import { openRegion } from "./region";
import { setupMaintenance } from "./maintenance";
import { setupSide } from "./side";

// No token yet when the page loaded: the first `welcome` as a player makes
// this browser a new player (the side reveal card below).
const newcomer = !load(KEYS.token);
if (newcomer) freshPlayer();
// New here: after the first claim a card explains the rest (the welcome stays short).
if (newcomer) markStorySeen("first-due");

// Graphics level per browser (see gfx.ts): game view unless "map"; tilt,
// 3D buildings and moving elements only at "full".
const choice = gfxChoice();
const gfx = choice === "auto" ? autoGfx() : choice;
const gameView = gfx !== "map";
const animOn = gfx === "full" && !calm;

takePresenceCode();
takeScanCode();
// From the weather globe: dark until the map stands (style.css `arrive`).
if (/(?:^#|&)look=/.test(location.hash)) document.documentElement.classList.add("arrive");

type Handlers = { [K in ServerMsg["t"]]: (m: Extract<ServerMsg, { t: K }>) => void };

async function main() {
  startFool();
  const meta: Meta = await loadMeta(() => ($("me-label").textContent = t("region.waking")));
  const map = await createMap(meta, gameView, gfx === "full");

  let flow: FlowLayer | null = null;
  const world = setupWorld(map, () => flow, meta.area ?? null);
  const { state, edgeState } = world;
  let lastView: [number, number][] = [];
  const tiles = new TileLayer(
    map,
    meta,
    () => {},
    (gone) => {
      world.drop(gone);
      sources.forget(gone);
    },
    (view) => {
      lastView = view;
      net.send({ t: "view", tiles: view });
    },
  );
  tiles.onBlocks = (ids) => world.blocks(ids, tiles);
  tiles.blockProps = world.blockProps;
  const nodePos = tiles.nodePos;
  flow = animOn ? new FlowLayer(tiles) : null;
  if (flow) {
    map.addLayer(flow, "nodes");
    // Automatic level: a device that can't keep up gets the still view.
    if (choice === "auto")
      watchFrames(() => {
        map.removeLayer("flow");
        flow = null;
        map.easeTo({ pitch: 0 });
        toast(t("gfx.slow"));
      });
  }

  // Fog at the front (fog.ts), above the streets.
  const rings = setupRings(map);
  const dream = setupDream(map, tiles);
  const wisp = setupWisp(map, () => toast(t("wisp.hint")));
  const fog = setupFog(map, nodePos, () => player.me(), meta.region.centroid[1]);

  // The moment of a claim or a new permanent source (burst.ts); off for "reduce motion".
  const burstLayer = gameView && !calm ? new BurstLayer(tiles) : null;
  if (burstLayer) map.addLayer(burstLayer, "nodes");
  const burst = (node: number, side: Faction, kind: BurstKind): boolean => {
    const ll = nodePos.get(node);
    if (!burstLayer || !ll) return false;
    // Someone else's claim only where it can be seen.
    if (kind === "other" && !map.getBounds().contains(ll)) return false;
    if (!burstLayer.fire(node, side, kind)) return false;
    spotBurst(map, ll, side, kind);
    // A slight bow of the camera for a new permanent source.
    if (kind === "keep" && gfx === "full") {
      const pitch = map.getPitch();
      map.easeTo({ pitch: Math.min(55, pitch + 12), duration: 900 });
      setTimeout(() => map.easeTo({ pitch, duration: 1400 }), 2200);
    }
    return true;
  };
  // A claim far away (through a link): once the camera is there and the
  // streets around it are loaded (tries for 3 s).
  const burstThere = (node: number, side: Faction, kind: BurstKind, tries = 8) => {
    const ll = nodePos.get(node);
    if (ll && map.getBounds().contains(ll)) return void burst(node, side, kind);
    if (tries > 0) setTimeout(() => burstThere(node, side, kind, tries - 1), 400);
  };
  // While playing, other players' claims in view too; own ones had theirs (claim handler).
  const fresh = freshSources();
  const ownBurst = new Map<number, number>();
  const othersBurst = (items: Parameters<typeof fresh>[0]) => {
    if (live || !burstLayer) return;
    const now = Date.now();
    for (const f of fresh(items)) if (now - (ownBurst.get(f.node) ?? 0) > 15_000) burst(f.node, f.side, "other");
  };
  // Try the bursts on a test server (`sim` in welcome): ?fx shows buttons that
  // fire at the map centre; ?fx=4 in slow motion.
  const fxParam = new URLSearchParams(location.search).get("fx");
  let fxShown = false;
  const fxOn = (sim: boolean) => {
    if (fxParam === null || !sim || fxShown) return;
    fxShown = true;
    fx.slow = Math.max(1, Number(fxParam) || 1);
    fxDemo(map, nodePos, burst);
  };

  const overview = setupOverview(map, tiles, (on) => net.send({ t: "overview", on }));
  const sources = setupSources(map);
  const threads = setupThreads(map, {
    mine: () => new Set(sources.all().filter((s) => s.mine).map((s) => s.node)),
    side: () => faction,
  });
  const onMove = () => tiles.refresh().then(overview.show);
  map.on("moveend", () => {
    onMove();
    sources.draw();
  });
  onMove();

  let faction: Faction | null = null;
  /** Wind now at the region's centre, once the server sent it. */
  let wind: Wind | null = null;

  // Side colours everywhere; the switch in the settings until the first claim
  // (test servers: always).
  const pick = setupSide((m) => net.send(m));
  let testServer = false;
  const sideBtn = $("side-switch") as HTMLButtonElement;
  function applyFaction(f: Faction) {
    faction = f;
    const color = COLORS[f];
    $("me-dot").style.background = color;
    $("me-label").textContent = t(f === "fire" ? "you.fire" : "you.water");
    (player.marker.getElement() as HTMLElement).style.background = color;
    (player.marker.getElement() as HTMLElement).style.setProperty("--me", color);
    $("claim").className = f;
    document.body.dataset.side = f;
    map.setPaintProperty("range", "fill-color", color);
    map.setPaintProperty("range-line", "line-color", color);
    const other: Faction = f === "fire" ? "water" : "fire";
    sideBtn.hidden = !(testServer || pick.open());
    sideBtn.textContent = t(pick.open() ? "side.change" : "side.switch", { side: t(`side.${other}`) });
    sideBtn.onclick = () => net.send({ t: "side", faction: other });
  }

  const sound = new Sound();
  setupNavMore(map);
  const soundBtn = $("nav-sound");
  const drawSoundBtn = () => soundBtn.classList.toggle("off", !sound.on);
  drawSoundBtn();
  soundBtn.onclick = () => {
    sound.setOn(!sound.on);
    drawSoundBtn();
  };
  const ambientBox = $("ambient-on") as HTMLInputElement;
  ambientBox.checked = sound.ambientOn;
  ambientBox.onchange = () => sound.setAmbient(ambientBox.checked);
  const notesBox = $("notes-on") as HTMLInputElement;
  notesBox.checked = sound.notesOn;
  notesBox.onchange = () => sound.setNotes(notesBox.checked);
  // Ambient layer: fire and water of the junction under the player.
  setInterval(() => {
    const me = player.me();
    if (!me) return;
    let best: [number, number] | null = null;
    for (const [id, c] of nodePos) {
      const d = distM(me, c);
      if (d <= 60 && (!best || d < best[1])) best = [id, d];
    }
    const [f, w] = best ? (state.get(best[0]) ?? [0, 0]) : [0, 0];
    sound.ground(f, w);
  }, 1000);

  // Messages arrive only after main() has set everything up, so `on` (below)
  // is complete by then.
  const maint = setupMaintenance(() => meta.region.slug, toast);
  const net = new Net(
    (m: ServerMsg) => (on[m.t] as (m: ServerMsg) => void)(m),
    (connected) => {
      maint.onStatus(connected);
      if (!connected)
        $("me-label").textContent = FREE_WIFI.has(meta.region.slug)
          ? `${t("connection.lost")} ${t("connection.wifi")}`
          : t("connection.lost");
    },
  );
  onProfile((p) => net.send({ t: "profile", ...p }));

  const board = setupBoard(net);
  const perm = setupPerm(
    net,
    toast,
    distM,
    () => progress.baseRadius(),
    (node, at) => {
      const ll = sources.all().find((x) => x.node === node)?.ll ?? nodePos.get(node) ?? at;
      if (!ll) return;
      player.setFollow(false);
      map.flyTo({ center: ll, zoom: Math.max(map.getZoom(), 17) });
    },
    () => progress.mine()?.level ?? 1,
    () => progress.mine()?.badges ?? [],
    map,
  );
  sources.ownPics(perm.pic);
  setupFeedback(toast);
  const news = setupNews((k) => t(k));
  const carry = setupCarry(map, net, sound, () => player.me(), () => faction, (cls, kicker, name, line) => finds.notice(cls, kicker, name, line), () => newcomer);
  const mini = setupChannel(tiles, () => faction, () => player.me(), sound);
  const card = setupNodeCard(map, net, (node) => claim.send(node), () => faction, () => perm.nodes(), owner, () => claim.wait(), () => player.me(), perm.linkControl, carry, mini.button);
  // The junction nearest a tap, within 28 px (the dots are small).
  const pickNode = (p: maplibregl.Point): number | null => {
    let best: [number, number] | null = null;
    for (const [id, c] of nodePos) {
      const q = map.project(c);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d <= 28 && (!best || d < best[1]) && (!tiles.closed.has(id) || sources.all().some((s) => s.node === id))) best = [id, d];
    }
    return best?.[0] ?? null;
  };
  // Layout checks (`?sim`): open a junction's card directly.
  if (params.has("sim")) Object.assign(window, { __card: (id: number) => nodePos.has(id) && card.open(id, nodePos.get(id)!) });
  const tapCard = (p: maplibregl.Point) => {
    const id = pickNode(p);
    const q = id === null ? null : map.project(nodePos.get(id)!);
    // A junction on a thread says so in its card; else the nearer of the two.
    const on = q && threads.at(q, 6);
    const thread = on ? null : threads.at(p);
    if (thread && !(q && Math.hypot(q.x - p.x, q.y - p.y) < thread.px)) {
      card.close();
      return toast(thread.text, 4000);
    }
    if (id === null) return card.close();
    card.open(id, nodePos.get(id)!, on?.text);
  };
  const update = setupUpdate(() => ["sheet", "tunnel", "find-card", "node-card", "story"].some((id) => !$(id).hidden));
  const finds = setupFinds(map, net, toast);
  // Rain and clouds once the server says it isn't a hall.
  let sky = false;
  const startSky = () => {
    if (!sky) void setupRadar(map, toast);
    sky = true;
  };
  setupTop((k) => t(k));
  setupPages();
  const campaign = setupCampaign(map, finds.notice);
  const network = setupNetwork(finds.notice, isFresh);
  const weather = setupWeather(finds.notice);
  // The tunnel shows its far end, then always back to the player (as a claim
  // through a link does, `look` below).
  const tunnel = setupTunnel(
    map,
    () => player.me(),
    (node) => claim.send(node),
    (on) => {
      if (on) player.setFollow(false);
      else player.home();
    },
    toast,
  );
  const recovery = setupRecovery(net);
  const invite = setupInvite();
  setupShare({
    city: () => knownRegions().find((r) => r.slug === meta.region.slug)?.city ?? meta.region.name,
    side: () => faction,
    link: invite.link,
    state: board.shareState,
  });
  const inset = setupInset(gameView);
  const beams = setupBeam(map, gameView);
  const progress = setupProgress(net, sound, () => faction, () => player.drawRange(), () => perm.tickets());
  const rate = setupRate({ net, nodePos, me: () => player.me() });
  const claim = setupClaim({
    net,
    sound,
    nodePos,
    closed: tiles.closed,
    state,
    sources: sources.all,
    faction: () => faction,
    reachIds: () => indoorReach(progress.reachArmed()),
    me: () => player.me(),
    claimRadius: progress.claimRadius,
    supply: progress.supply,
    reinforce: progress.reinforce,
    perm,
    links: perm.links,
    // A claim through a link: the camera goes there for a moment, then back.
    look: (ll) => {
      player.setFollow(false);
      map.flyTo({ center: ll, zoom: Math.max(map.getZoom(), 16.5), duration: 1500, essential: true });
      setTimeout(() => player.home(), 4000);
    },
    farShown: (region, name, at, near, streets, from) => void inset.show(region, name, at, near, streets, from),
    // Own source A glows; here the spark runs on to B (the server's beam goes on from B).
    fired: (a, b) => (b ? beams.beam(a, b, faction ?? "fire") : beams.glow(a, faction ?? "fire")),
    tunnel,
    card,
    claimed: () => {
      pick.close();
      if (faction) applyFaction(faction);
      invite.claimed();
      firstClaimCard();
      void remindClaimed();
    },
    notes: (node, f) => claimNotes(tiles, state, node, f),
    rate: {
      onClaimed(at: [number, number] | null, place: boolean) {
        rate.onClaimed(at, place);
        profileClaimed();
      },
    },
  });
  if (newcomer) perm.quietFirstVisit();
  const lapse = setupTimelapse(map, () => meta.region.slug);
  setupMood(map, () => meta.region.slug, newcomer && !kiosk);
  // Far out the globe, for players too; another city opens for watching there.
  // From the globe: players back to where they stand, watchers to the city.
  setupGlobe(map, knownRegions, meta.region.slug, (r) => void openRegion(r, true), () => !document.body.classList.contains("watching") && player.home());
  // Back from the weather globe (`#look=`): start up there and fly in.
  const look = lookFromHash();
  if (look) {
    map.jumpTo(look);
    map.once("idle", () =>
      map.flyTo({ center: meta.hotspot ?? meta.region.centroid, zoom: 15, duration: 6000, essential: true }),
    );
  }
  const root = document.documentElement;
  if (root.classList.contains("arrive")) {
    let lifted = false;
    const lift = () => {
      if (lifted) return;
      lifted = true;
      root.classList.add("arrived");
      setTimeout(() => root.classList.remove("arrive", "arrived"), 1000);
    };
    map.once("idle", lift);
    setTimeout(lift, 2500);
  }
  const hotspots = setupHotspots(map, () => player.me(), (on) => player.setFollow(on));
  const player = setupPlayer({
    map,
    meta,
    net,
    tiles,
    claimRadius: progress.claimRadius,
    rangeHidden: () => indoorReach(false) !== null,
    moved: () => {
      tunnel.moved();
      claim.update();
      card.refresh();
      hotspots.hint();
    },
  });
  // Came from the other end of a link (`openRegion` with `look`): start at that source.
  const keepAt = /[#&]keep=(-?[\d.]+),(-?[\d.]+)/.exec(location.hash);
  if (keepAt) {
    player.holdView();
    map.jumpTo({ center: [+keepAt[1], +keepAt[2]], zoom: 17 });
    history.replaceState(null, "", location.pathname + location.search);
  }
  const indoor = setupIndoor({ net, slug: meta.region.slug, place: player.place });
  $("nav-scan").onclick = indoor.scan;
  if (!kiosk) setupHall(meta.region.slug, knownRegions, indoor.scan);
  const gps = setupGps(
    map,
    (p, acc, spd) => {
      indoor.gps();
      player.setMe(p, acc, spd);
    },
    tapCard,
    openGpsHelp,
    () => void indoor.noGps(),
  );
  $("gps-help-scan").onclick = () => {
    $("gps-help").hidden = true;
    indoor.scan();
  };
  // Recordings only (video.ts): staged claims keep their rings through the server's lists.
  const staged: SourceItems = [];
  setupVideo({
    map,
    me: () => player.me(),
    faction: () => faction,
    setMe: (ll) => player.setMe(ll),
    hotspots: hotspots.at,
    lastClaim: claim.lastClaim,
    state,
    nodePos,
    burst,
    stage: (node, side) => {
      const ll = nodePos.get(node);
      if (!ll) return;
      const item: SourceItems[number] = [node, side, 540, 540, false, ll[0], ll[1], 0, 0, "", false, null, false, false, 0, null];
      staged.push(item);
      sources.apply([item], [], perm.nodes());
    },
  });
  setupArBridge({ me: () => player.me(), tiles, edgeState, sources: sources.all, flow: () => flow });
  const floaters = setupFloaters(map, () => player.me(), () => faction);
  const cheer = setupCheer(map, nodePos, (m) => net.send(m), !kiosk);

  const onKeep = (m: PermMsg) => {
    if (faction && m.t === "keep" && m.ok) m.topup ? sound.topup(faction) : sound.keep(faction);
    if (faction && m.t === "keep" && m.ok) burst(m.node, faction, m.topup ? "claim" : "keep");
    if (faction && m.t === "kept" && m.state === "fallen") sound.lost(faction);
    if (m.t === "kept" && m.points) floaters.earned(m.points, m.node ? nodePos.get(m.node) : null);
    perm.onMsg(m);
    claim.update();
    sources.draw();
  };
  // Map changes come in bursts: the claim button looks once per frame.
  let updating = 0;
  const laterUpdate = () => {
    updating ||= requestAnimationFrame(() => {
      updating = 0;
      claim.update();
    });
  };
  // Watching only (watch.ts): flashes of fresh claims, the kiosk tour.
  let watchTap = false;
  let stopRise: (() => void) | null = null;
  let live: ReturnType<typeof setupLive> | null = null;
  const on: Handlers = {
    welcome(m) {
      if (foolFromServer(m.fool)) return;
      if (FOOL.on && load(KEYS.foolSeen) !== new Date().toLocaleDateString("sv")) {
        save(KEYS.foolSeen, new Date().toLocaleDateString("sv"));
        toast(t("fool.hint"));
      }
      // Only watching (watch.ts): the map and the live game, no side, no position.
      if (m.watch) {
        // How others' sources look and what they say (players: perm.onWelcome).
        setKit(m.looks ?? null);
        setMottos(m.mottos ?? []);
        // Without a position: into the centre once, close enough to see streets.
        if (!look && !document.body.classList.contains("watching"))
          map.jumpTo({ center: meta.hotspot ?? meta.region.centroid, zoom: Math.max(map.getZoom(), 15) });
        document.body.classList.add("watching");
        // The top bar picks the city: "Zwettl ▾", below "Du schaust zu".
        const city = knownRegions().find((r) => r.slug === meta.region.slug)?.city ?? meta.region.name;
        $("me-label").textContent = kiosk ? city : `${city} ▾`;
        $("me-sub").textContent = t("watch.label");
        $("me").onclick = openCities;
        // A tap on a junction opens its card, as when playing (read-only).
        if (!kiosk && !watchTap) {
          watchTap = true;
          map.on("click", (e) => tapCard(e.point));
          // Watching: the ranking from the map buttons (the name opens the cities).
          $("nav-rank").hidden = false;
          $("nav-rank").onclick = board.openRank;
        }
        introIndoor(m.indoor);
        if (!m.indoor) startSky();
        // Indoors no GPS check: a scanned code is being there.
        if (!kiosk && m.indoor) {
          if (scanPending() && !askScanApp()) return;
          joinFree();
        } else if (!kiosk) {
          // A place code from a poster: here and wants to play, GPS or not.
          if (m.codes && scanPending() && !askScanApp()) return;
          void joinGate(meta.region.slug, knownRegions);
        }
        $("gps-help-codes").hidden = !m.codes;
        $("nav-scan").hidden = kiosk || !(m.codes || m.indoor);
        if (!live) {
          live = setupLive(map, () => t("watch.label"), (node, side) => burst(node, side, "other"));
          if (kiosk) startKiosk(map, meta.hotspot ?? meta.region.centroid, live, hotspots.at, lapse, board);
        }
        if (!update.onServerVersion(m.version) && !kiosk) news.check();
        if (lastView.length) net.send({ t: "view", tiles: lastView });
        if (overview.on()) net.send({ t: "overview", on: true });
        return;
      }
      if (!isCounted()) net.send({ t: "stats", on: false });
      sendProfile();
      // Indoors codes place the player, not GPS (test servers: taps too).
      indoor.welcome(m.indoor, m.codes);
      if (!m.indoor) startSky();
      $("nav-scan").hidden = m.indoor || !m.codes;
      if (!m.indoor || (params.has("sim") && m.sim)) gps.start(params.has("sim") && m.sim);
      else {
        player.onLost(indoor.scan);
        // Junction cards: outdoors gps.ts listens.
        if (!watchTap) map.on("click", (e) => tapCard(e.point));
        watchTap = true;
      }
      document.body.classList.toggle("test", m.sim); // test server: dev data, sim allowed
      fxOn(m.sim);
      testServer = m.sim;
      pick.welcome(m.faction, m.pick, m.friend ?? null);
      applyFaction(m.faction);
      // Test servers with levels: jump to a level (abilities, challenges).
      $("level-test").hidden = !(m.sim && m.levels);
      ($("level-test-pick") as HTMLSelectElement).onchange = (e) =>
        net.send({ t: "level", level: Number((e.target as HTMLSelectElement).value) });
      // Test servers: `?side=fire|water` picks the side (bookmarks, scripts).
      const want = params.get("side");
      if (m.sim && (want === "fire" || want === "water") && want !== m.faction) net.send({ t: "side", faction: want });
      progress.welcome(m);
      invite.welcome(m.invite, m.invite_points);
      hotspots.setRadius(m.hotspot_m);
      perm.onWelcome(m, m.faction);
      // What's new: in the app of the new version, not just before it reloads.
      if (!update.onServerVersion(m.version)) {
        if (!offerPlayer()) news.check();
        checkInstall();
        void campaign.catchUp();
      }
      const me = player.me();
      if (me && !m.indoor && !indoor.holding()) net.send({ t: "pos", lat: me[1], lon: me[0] });
      // New connection: the server knows no tiles yet.
      if (lastView.length) net.send({ t: "view", tiles: lastView });
      if (overview.on()) net.send({ t: "overview", on: true });
      claim.update();
      card.refresh();
      progress.show();
      perm.drawList();
      // First time as a player: choose the side (one is suggested) and what to
      // do first. Only a bias suggests it (server `join_side`), so the card
      // says nothing about weaker or stronger.
      if (newcomer && !storySeen("side") && !(m.sim && want && want !== m.faction)) {
        markStorySeen("side");
        // Welcome still open: the choice goes into it (one card, not two).
        if (!$("intro").hidden) {
          $("intro-side").replaceChildren(pick.picker(false));
          $("intro-side").hidden = false;
        } else showStory({ cls: m.faction, kicker: t("side.card.kicker"), title: t("side.pick.title"), text: "", extra: pick.picker(true) });
      }
    },
    side(m) {
      const same = m.faction === faction;
      pick.set(m.faction);
      // Too late (claimed on another device): the switch goes.
      if (same) pick.close();
      applyFaction(m.faction);
      if (same) return;
      claim.update();
      card.refresh();
      progress.show();
      toast(t("side.switched", { side: t(`side.${m.faction}`) }));
    },
    state(m) {
      world.apply(m.nodes, tiles);
      card.changed(m.nodes.map((n) => n[0]));
      laterUpdate();
    },
    areas: (m) => world.areas(m.player, m.mine, tiles),
    overview: (m) => overview.rows(m.tiles, m.full),
    totals(m) {
      $("n-fire").textContent = `${m.fire}`;
      $("n-front").textContent = `${m.front}`;
      $("n-water").textContent = `${m.water}`;
    },
    cheers: (m) => cheer.onMsg(m),
    hotspots: (m) => hotspots.show(m.items),
    finds: (m) => finds.onFinds(m),
    emblem: (m) => finds.onEmblem(m),
    find(m) {
      finds.onFind(m);
      sound.chime();
    },
    revealed(m) {
      finds.onRevealed(m);
      sound.chime();
    },
    near: (m) => hotspots.nearFind(finds.nearText(m.c, m.m)),
    beam: (m) => beams.beam(m.from, m.to, m.side),
    badge(m) {
      finds.onBadge(m.badge);
      sound.motif();
    },
    rise(m) {
      // `[rise]`: stay at a sink (water) or a peak (fire), and a source rises.
      stopRise?.();
      stopRise = null;
      if (!faction) return;
      if (m.state === "wait") {
        toast(t(`rise.wait.${faction}`, { s: m.secs }));
        const ring = riseWait(map, [m.lon, m.lat], faction, m.secs);
        // A device standing still may send no fix: tell the server once the time is up.
        const due = setTimeout(() => {
          const me = player.me();
          if (me && !indoor.holding()) net.send({ t: "pos", lat: me[1], lon: me[0] });
        }, (m.secs + 1) * 1000);
        stopRise = () => {
          ring();
          clearTimeout(due);
        };
      } else if (m.state === "done") {
        toast(m.took > 1 ? t(`rise.fill.${faction}`, { n: m.took }) : t(`rise.done.${faction}`));
        sound.keep(faction);
        burst(m.node, faction, "rise");
      } else toast(t(m.state === "strong" ? "rise.strong" : "rise.left"));
    },
    spark(m) {
      // A spark of the other element in your ground.
      toast(t(faction === "fire" ? "spark.water" : "spark.fire", { m: Math.round(m.m / 10) * 10 }));
      sound.spark(faction === "fire" ? "water" : "fire");
    },
    tunnel(m) {
      tunnel.onTunnel(m);
      sound.rumble();
    },
    chapter: (m) => campaign.onChapter(m),
    network: (m) => network.onNetwork(m),
    networkgone: () => network.gone(),
    notices: (m) => onNotices(m.items),
    questions: (m) => rate.onQuestions(m.items),
    weather: (m) => weather.onWeather(m),
    tide: (m) => weather.onTide(m),
    rings: (m) => rings.set(m.items),
    threads: (m) => threads.set(m.items),
    carry: (m) => carry.onCarry(m),
    carrydone: (m) => carry.onDone(m),
    carryfail: (m) => carry.onFail(m),
    loads: (m) => carry.onLoads(m),
    builds: (m) => carry.onBuilds(m),
    built: (m) => carry.onBuilt(m),
    wisp: (m) => {
      // New players: the wisp's hint waits for the next visit.
      if (wisp.set(m) && !newcomer && load(KEYS.wispSeen) !== "1") {
        save(KEYS.wispSeen, "1");
        toast(t("wisp.hint"));
      }
    },
    dream: (m) => {
      const day = new Date().toLocaleDateString("sv");
      if (dream.set(m.on) && load(KEYS.dreamSeen) !== day) {
        save(KEYS.dreamSeen, day);
        toast(t("dream.night"), 9000, 6000);
      }
      // The morning after: how many dreams came true (once per dawn, within 12 h).
      if (!m.on && m.dreamt > 0 && Date.now() / 1000 - m.dawn < 12 * 3600 && load(KEYS.dawnSeen) !== String(m.dawn)) {
        save(KEYS.dawnSeen, String(m.dawn));
        toast(t("dream.dawn", { n: m.came_true, of: m.dreamt }), 8000, 5000);
      }
    },
    ringclosed: (m) => {
      sound.ring(m.side);
      toast(t(m.side === "fire" ? "ring.fire" : "ring.water", { n: m.nodes }));
    },
    fog: (m) => {
      if (fog.set(m.ids, m.see_m) && load(KEYS.fogSeen) !== "1") {
        save(KEYS.fogSeen, "1");
        toast(t("fog.hint"));
      }
    },
    // Wind now (wind.rs), kept for carrying (spill.ts).
    wind: (m) => {
      wind = { fromDeg: m.from_deg, speed: m.speed };
    },
    info: (m) => card.onInfo(m),
    keep: onKeep,
    kept: onKeep,
    released: onKeep,
    motto: onKeep,
    look: onKeep,
    image: onKeep,
    link: onKeep,
    gift: onKeep,
    found(m) {
      // Funkenflug / Flaschenpost: a key to a source of the own side elsewhere.
      addGift({ region: m.region, key: m.key, at: Date.now(), origin: m.origin });
      toast(t(m.origin === "ember" ? "found.ember" : "found.bottle", { region: m.name }), 10_000);
      if (faction) sound.keep(faction);
    },
    peek: claim.onPeek,
    sources(m) {
      live?.rows(m.items);
      othersBurst(m.items);
      const now = Date.now();
      // An own source gone long before its time: taken over.
      if (faction) {
        const still = new Set(m.items.filter((i) => i[1] === faction).map((i) => i[0]));
        if (sources.all().some((s) => s.mine && s.faction === faction && s.kind !== "keep" && s.until - now > 5000 && !still.has(s.node))) sound.lost(faction);
      }
      sources.set(m.items, perm.nodes());
      if (staged.length) sources.apply(staged, [], perm.nodes());
      claim.update();
      card.refresh();
    },
    sourcesdiff(m) {
      live?.rows(m.set);
      othersBurst(m.set);
      const now = Date.now();
      // An own source gone or taken long before its time.
      if (faction) {
        const taken = new Set([...m.gone, ...m.set.filter((i) => i[1] !== faction).map((i) => i[0])]);
        if (sources.all().some((s) => s.mine && s.faction === faction && s.kind !== "keep" && s.until - now > 5000 && taken.has(s.node))) sound.lost(faction);
      }
      sources.apply(m.set, m.gone, perm.nodes());
      claim.update();
      card.changed([...m.set.map((i) => i[0]), ...m.gone]);
    },
    score(m) {
      progress.setMine(m);
      card.refresh(); // the level sets the claim's strength
      floaters.score(m.today);
      board.mine(m);
    },
    scan: (m) => indoor.answer(m),
    presence(m) {
      const r = presenceAnswer(m.ok, m.reason);
      if (r === "ok") toast(t("presence.ok"), 5000);
      else if (r === "retry" && m.reason === "far") toast(t("presence.far"), 4000);
    },
    busy: () => toast(t("net.busy"), 8000),
    async forgotten() {
      clearToken();
      await dropPics();
      location.reload();
    },
    ability: (m) => {
      progress.onAbility(m);
      claim.update();
      card.refresh();
    },
    challenge: (m) => progress.onChallenge(m),
    challengedone: (m) => progress.onChallengeDone(m),
    challengepaused: () => progress.onChallengePaused(),
    ringbroken(m) {
      toast(t("ring.broken", { n: m.points }), 5000);
      floaters.earned(m.points, null, "big");
    },
    invited(m) {
      invite.paid(m.points);
      if (m.points > 0) floaters.earned(m.points, null, "big");
    },
    encircled(m) {
      toast(t(`siege.points.${m.side}` as Key, { n: m.points }), 5000);
      floaters.earned(m.points, null, "big");
    },
    code: (m) => recovery.show(m.code),
    recovered(m) {
      saveToken(m.token);
      location.reload();
    },
    recover: (m) => toast(t(m.reason === "wait" ? "keep.redeem.wait" : "keep.redeem.unknown")),
    rate(m) {
      rate.onRate(m);
      if (m.ok) floaters.earned(m.points);
    },
    claim(m) {
      claim.onClaim(m);
      if (m.ok) floaters.earned(m.points, nodePos.get(m.node));
      if (m.ok && faction) {
        const first = !load(KEYS.firstBurst);
        if (first) save(KEYS.firstBurst, "1");
        ownBurst.set(m.node, Date.now());
        burstThere(m.node, faction, first ? "first" : "claim");
      }
    },
    // Answered in net.ts.
    pong() {},
    pow() {},
  };
}

// Ask the browser not to clear our storage (mainly Android/Chrome).
navigator.storage?.persist?.().catch(() => {});

renderProfiles();
applyStatic();
langSwitch();
document.body.classList.toggle("game", gameView);
const gfxSel = $("gfx") as HTMLSelectElement;
gfxSel.value = choice;
// Show what "automatic" picked on this device (again after each text refresh).
const gfxAutoLabel = () => (gfxSel.options[0].text = `${t("gfx.auto")} (${t(`gfx.${autoGfx()}` as Key)})`);
gfxAutoLabel();
gfxSel.onchange = () => {
  setGfx(gfxSel.value as GfxChoice);
  location.reload();
};
const cityKnown = () => {
  // City known, and maybe the region's language instead of German.
  applyStatic();
  gfxAutoLabel();
  langSwitch();
  renderProfiles();
  document.title = t("title");
};
// Links to the rules and legal pages keep an explicitly chosen language.
if (langChosen) for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href$=".html"]')) a.href = `${a.getAttribute("href")}?lang=${lang}`;

// First visit: short intro card with a link to the rules.
const introSeen = () => {
  $("intro").hidden = true;
  save(KEYS.intro, "1");
};
$("intro-ok").onclick = () => {
  introSeen();
  // Watching: the same way as "Mitspielen" (only with a position here).
  if (watching()) wantJoin();
};
$("intro-watch").onclick = introSeen;
$("intro-watch").hidden = !watching();
for (const a of $("intro").querySelectorAll("a")) a.addEventListener("click", introSeen);

// Location help: from the welcome, the help tab, the GPS status and the page without a location.
const openGpsHelp = setupGpsHelp();
for (const b of document.querySelectorAll<HTMLButtonElement>(".gps-help-open"))
  b.onclick = () => {
    ($("board-close") as HTMLButtonElement).click();
    openGpsHelp();
  };

/** After a new player's first claim, once: how it goes on, privacy and, in a
 * pilot city, what the city does with the figures. */
function firstClaimCard() {
  if (!storySeen("first-due") || storySeen("first")) return;
  markStorySeen("first");
  const pilot = PILOT.has(citySlug);
  const q = langChosen ? `?lang=${lang}` : "";
  showStory({
    cls: "notice",
    kicker: t("first.kicker"),
    title: t("first.title"),
    text: pilot ? `${t("first.text")}\n\n${t("intro.pilot")}` : t("first.text"),
    url: pilot ? `/info.html${q}#kn-next` : `/info.html${q}`,
    urlLabel: t(pilot ? "intro.pilot.more" : "help"),
  });
}

/** Regions where the city runs Glut & Flut as a pilot (the first-claim card says so). */
const PILOT = new Set(["region-konstanz"]);

/** Cities whose centre has free public Wi-Fi (the hint when the connection drops). */
const FREE_WIFI = new Set(["region-konstanz"]);

// Where to play first (or the page for places without Elements), then the game.
chooseRegion()
  .then((play) => {
    if (!play) return;
    setupCities();
    loadCity(cityKnown);
    // Storage blocked: skip the intro (it would come every visit).
    if (!blocked && !kiosk && !load(KEYS.intro)) $("intro").hidden = false;
    return main();
  })
  .catch((e) => {
    $("me-label").textContent = t("load.error");
    console.error(e);
  });

/** Buttons for trying the bursts without playing (`?fx`): nearest junction to the map centre. */
function fxDemo(map: maplibregl.Map, nodePos: Map<number, [number, number]>, burst: (node: number, side: Faction, kind: BurstKind) => void) {
  const bar = document.createElement("div");
  bar.className = "fx-demo";
  const fire = (side: Faction, kind: BurstKind) => {
    const c = map.getCenter();
    const k = Math.cos((c.lat * Math.PI) / 180);
    let best = 0;
    let bd = Infinity;
    for (const [id, [lon, lat]] of nodePos) {
      const d = ((lon - c.lng) * k) ** 2 + (lat - c.lat) ** 2;
      if (d < bd) [best, bd] = [id, d];
    }
    if (best) burst(best, side, kind);
  };
  const add = (label: string, side: Faction, kind: BurstKind) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => fire(side, kind);
    bar.append(b);
  };
  add("🔥", "fire", "claim");
  add("💧", "water", "claim");
  add("🔥 erste", "fire", "first");
  add("🔥 Glut", "fire", "keep");
  add("❄ Eis", "water", "keep");
  document.body.append(bar);
}

//! A browser's connection: hello, the tiles it holds, positions, goodbye.

use std::collections::HashSet;

use bevy::prelude::*;

use elements_shared::prelude::*;

use crate::actions::AttackCooldown;
use crate::analytics::{Profile, Tracked};
use crate::gateway::Outbox;
use crate::motion::{Fix, Motion};
use crate::score::{Global, ScoreSlot};
use crate::tiles::TileKey;
use crate::web::{
    chapter_msg, network_msg, q, send, send_finds, source_item, source_list, totals, uncover_near,
    ServerMsg, WebConn,
};
use crate::NextPlayerId;

use super::{Abilities, Ctx, Game};

/// Shadow ban after a made-up track (`plausible.rs`). Anti-cheat, not game
/// balance, so not a rule a rule file could weaken.
const SHADOW_BAN_S: f64 = 86_400.0;

/// How long a find hint keeps its distance current (web `hotspots.ts`
/// `NEAR_MS` shows it that long after the last update).
const HINT_UPDATE_S: f64 = 60.0;

pub(super) fn hello(
    game: &mut Game,
    c: &Ctx,
    conn: u64,
    token: Option<String>,
    global: Option<Global>,
    bot: bool,
    by_tiles: bool,
    pow_ok: bool,
    watch: bool,
    invite: Box<crate::score::InviteHello>,
    out: Outbox,
) {
    let (now, rules) = (c.now, c.rules);
    // One player per socket: a second hello would leave the first
    // entity behind and replay the whole state.
    if game.clients.0.contains_key(&conn) {
        debug!(conn, "hello again, ignored");
        return;
    }
    // Bots (synthetic, no points) only on test servers.
    let bot = bot && game.allow_sim.0;
    // A watcher: an entity for the socket, but no token, row or count.
    let token = token.filter(|_| !watch);
    // Played on an earlier day: counts in the analytics at once.
    let today = game.scores.clock.day(now);
    let returning = global
        .as_ref()
        .is_some_and(|g| g.xp_prev > 0.0 || (g.xp_day < today && g.claims > 0));
    // Bots stay in memory; players keep a score row (see score.rs),
    // as stored if they played before (here or elsewhere).
    let known = match (token.as_deref(), global) {
        (Some(t), Some(g)) if !bot => Some(game.scores.adopt(t, g)),
        (t, _) => t.and_then(|t| game.scores.find(t)),
    };
    let fresh = !token
        .as_deref()
        .is_some_and(|t| known.is_some() || game.sessions.knows(t));
    // A new identity costs a proof of work first (pow.rs); the
    // client solves it and says hello again.
    if fresh && !bot && !watch && !pow_ok {
        send(
            &out,
            &ServerMsg::Pow {
                c: &crate::pow::challenge(),
                bits: crate::pow::bits(),
            },
        );
        return;
    }
    let token = token
        .filter(|t| known.is_some() || game.sessions.knows(t))
        .unwrap_or_else(|| format!("{:032x}", rand::random::<u128>()));
    let faction = match (
        known.and_then(|s| game.scores.get(s)),
        game.sessions.0.get(&token).map(|(f, _)| f),
    ) {
        (Some(r), _) => r.faction,
        (None, Some(&f)) => f,
        // From someone's link: their side, so friends start together.
        (None, None) if invite.by_side.is_some() => invite.by_side.unwrap_or(Faction::Fire),
        (None, None) => {
            let land = game.sim.as_deref().map(|sim| match totals(sim) {
                ServerMsg::Totals { fire, water, .. } => [fire, water],
                _ => [0, 0],
            });
            join_side(
                game.scores.active_today(),
                land.unwrap_or([0, 0]),
                rules.join_weaker,
                rand::random::<f32>(),
            )
        }
    };
    if !watch {
        game.sessions.remember(token.clone(), faction, now);
    }
    let slot =
        (!bot && !watch).then(|| known.unwrap_or_else(|| game.scores.create(&token, faction)));
    let tracked = Tracked {
        pseudo: game.agg.pseudonym(&token, now),
        synthetic: bot || watch,
        counted: !watch && !slot.is_some_and(|s| game.scores.shadowed(s, now)),
        last_rate: 0.0,
        profile: Profile::default(),
    };
    if (returning || slot.is_some_and(|s| game.scores.presence(s) > 0)) && !bot {
        game.agg.standing.establish(tracked.pseudo, now);
    }
    // A brand-new identity: time to its first claim (analytics `joined`/`quick`).
    if known.is_none() && slot.is_some() {
        game.agg.joined(tracked.pseudo, now);
    }
    // Full strength at once for returning players, those confirmed
    // on site, and on test servers.
    let trusted =
        returning || slot.is_some_and(|s| game.scores.presence(s) > 0) || game.allow_sim.0;
    let state = game.parked.resume(slot, now, trusted);
    let armed = state.2.armed_now();
    let entity = spawn_player(
        &mut game.commands,
        &mut game.next_id,
        faction,
        conn,
        tracked,
        state,
    );
    if let Some(slot) = slot {
        game.scores.touch(slot);
        if let Some(key) = game.scores.owner_key(slot) {
            super::far::adopt(game, &key, slot, faction);
        }
        game.commands.entity(entity).insert(ScoreSlot(slot));
        // A brand-new identity from someone's link; or a known player's invites.
        match invite.by {
            Some(by) if known.is_none() => game.scores.invited(slot, by),
            _ => game.scores.invite_hello(slot, &invite),
        }
        if known.is_none() {
            game.scores.flush_slot(slot);
        }
    }
    send(
        &out,
        &ServerMsg::Welcome {
            token: if watch { "" } else { &token },
            faction: faction.as_str(),
            pick: slot.is_some_and(|s| game.scores.unplayed(s)),
            friend: invite
                .by_side
                .filter(|_| known.is_none() && !watch)
                .map(|f| f.as_str()),
            sim: game.allow_sim.0,
            levels: rules.progression.enabled,
            abilities: rules.progression.enabled && rules.progression.abilities,
            reach_m: rules.progression.reach_m,
            supply: rules.supply.enabled,
            anchor_gap_m: rules.supply.anchor_gap_m,
            reinforce: rules.supply.enabled && rules.reinforce.enabled,
            keep: game.keeps.enabled(),
            keep_used: slot
                .and_then(|s| game.scores.get(s))
                .map_or(0, |r| game.keeps.slots(&r.id).len() as u32),
            keep_base: rules.keep.per_player,
            keep_per_level: if rules.progression.enabled {
                rules.keep.per_level
            } else {
                0
            },
            keep_gap_m: rules.keep.gap_m,
            keep_points_h: rules.keep.points_per_h,
            keep_paid: rules.keep.paid,
            keep_link: rules.keep.link,
            keep_link_keys: if rules.keep.link {
                rules.keep.link_keys
            } else {
                0
            },
            mottos: crate::protocol::MottoItem::all(&game.campaign.mottos),
            looks: (rules.keep.enabled && rules.keep.looks).then(crate::protocol::LookKit::all),
            images: rules.keep.enabled && rules.keep.images,
            hotspot_m: rules.hotspot_radius_m,
            version: crate::gateway::version(),
            invite: if watch {
                String::new()
            } else {
                crate::score::invite_code(&crate::score::token_id(&token))
            },
            invite_points: rules.score.invite,
            watch,
            indoor: rules.indoor.enabled,
            codes: rules.codes.enabled && !rules.indoor.enabled,
            claim_m: rules.claim_radius_m,
            fool: rules.field.upside_down,
        },
    );
    // Still armed from before (reconnect, app reloaded): the button shows it,
    // else the first tap would switch it off.
    for name in armed {
        send(
            &out,
            &ServerMsg::Ability {
                name,
                ok: true,
                reason: None,
                armed: true,
                ready_in: 0,
            },
        );
    }
    // By tiles: state follows with the first `view`.
    if by_tiles && game.tiles.is_some() {
        game.views.0.insert(conn, Some(HashSet::new()));
    } else {
        game.views.0.insert(conn, None);
        let snapshot = game
            .nodes
            .iter()
            .map(|(g, s)| (g.id, q(s.fire), q(s.water)))
            .collect();
        send(&out, &ServerMsg::State { nodes: snapshot });
    }
    if let Some(t) = game.sim.as_deref().map(totals) {
        send(&out, &t);
    }
    send(
        &out,
        &ServerMsg::Hotspots {
            items: game.hotspots.list(now),
        },
    );
    if let Some(mine) = slot.and_then(|s| game.scores.mine(s)) {
        send(&out, &ServerMsg::Score(mine));
    }
    if let (Some(f), Some(s)) = (game.finds.as_deref(), slot) {
        let running = game.campaign.running(now);
        send_finds(&out, f, &game.scores, s, &running, now);
    }
    if let Some(s) = slot {
        game.scores.catch_up(s, &game.campaign.past);
    }
    if let Some(m) = chapter_msg(&game.campaign, now, rules.progression.enabled) {
        send(&out, &m);
    }
    if let Some(m) = network_msg(&game.campaign, now) {
        send(&out, &m);
    }
    if !game.campaign.notices.is_empty() {
        send(
            &out,
            &ServerMsg::Notices {
                items: &game.campaign.notices,
            },
        );
    }
    if !game.campaign.questions.is_empty() {
        send(
            &out,
            &ServerMsg::Questions {
                items: &game.campaign.questions,
            },
        );
    }
    let live = game.live_rain.as_ref().is_some_and(|l| l.on);
    let sun = game.live_sun.as_ref().is_some_and(|l| l.on);
    if let Some(w) = crate::weather::shown(rules, game.campaign.weather, live, sun) {
        send(&out, &ServerMsg::Weather(w));
    }
    if let Some(t) = game.tide.as_ref().and_then(|t| t.shown()) {
        send(&out, &ServerMsg::Tide(t));
    }
    if let Some(w) = game.wisp.shown {
        send(&out, &ServerMsg::Wisp(w));
    }
    let id = slot.and_then(|s| game.scores.get(s)).map(|r| r.id);
    super::carry::hello(game, c, &out, id, faction);
    if game.dreams.shown.on || game.dreams.shown.dawn > 0 {
        send(&out, &ServerMsg::Dream(game.dreams.shown));
    }
    // Also none: the app says a word only about what changes after this.
    if rules.thread.enabled {
        send(
            &out,
            &ServerMsg::Threads {
                items: game.threads.views.clone(),
            },
        );
    }
    if !game.rings.active.is_empty() {
        send(
            &out,
            &ServerMsg::Rings {
                items: game.rings.views(),
            },
        );
    }
    if !game.fog.ids.is_empty() {
        send(
            &out,
            &ServerMsg::Fog {
                ids: &game.fog.ids,
                see_m: rules.fog.see_m,
            },
        );
    }
    if let Some(w) = game.wind.as_ref().and_then(|w| w.shown()) {
        send(&out, &ServerMsg::Wind(w));
    }
    // By tiles: the sources follow with each `view`, like the state.
    if !(by_tiles && game.tiles.is_some()) {
        send(
            &out,
            &ServerMsg::Sources {
                items: source_list(game.sources.iter(), slot, rules, game.sim.as_deref()),
            },
        );
    }
    crate::cheer::greet(&game.cheers, &out);
    game.clients.0.insert(conn, (entity, out));
    info!(conn, ?faction, bot, watch, "web player connected");
}

pub(super) fn overview(game: &mut Game, conn: u64, on: bool) {
    let Some((_, out)) = game.clients.0.get(&conn) else {
        return;
    };
    if !on {
        game.overview.subs.remove(&conn);
    } else if game.overview.subs.insert(conn) && !game.overview.rows.is_empty() {
        let tiles = game.overview.rows.clone();
        send(out, &ServerMsg::Overview { tiles, full: true });
    }
}

pub(super) fn view(game: &mut Game, c: &Ctx, conn: u64, keys: Vec<TileKey>) {
    let (Some(&(e, ref out)), Some(tiles)) = (game.clients.0.get(&conn), game.tiles.as_deref())
    else {
        return;
    };
    let Some(Some(view)) = game.views.0.get_mut(&conn) else {
        return;
    };
    let keys: HashSet<TileKey> = keys.into_iter().collect();
    // State for the nodes of newly held tiles; the rest follows as it changes.
    let mut ids: Vec<i64> = keys
        .difference(view)
        .filter_map(|k| tiles.0.tiles.get(k))
        .flat_map(|t| t.nodes.iter().copied())
        .collect();
    ids.sort_unstable();
    ids.dedup();
    let state: Vec<_> = ids
        .iter()
        .filter_map(|id| game.node_by_id.get(id))
        .filter_map(|&e| game.nodes.get(e).ok())
        .map(|(g, s)| (g.id, q(s.fire), q(s.water)))
        .collect();
    *view = keys;
    if !state.is_empty() {
        send(out, &ServerMsg::State { nodes: state });
    }
    // And their claimed sources (the app drops those of tiles it let go).
    let me = game.players.get(e).ok().and_then(|p| p.4).map(|s| s.0);
    let set: Vec<_> = game
        .sources
        .iter()
        .filter(|(g, _)| ids.binary_search(&g.id).is_ok())
        .filter_map(|(g, s)| source_item(g, s, me, c.rules, game.sim.as_deref()))
        .collect();
    if !set.is_empty() {
        send(
            out,
            &ServerMsg::Sourcesdiff {
                set,
                gone: Vec::new(),
            },
        );
    }
}

/// How often the speed survey is logged.
const SPEED_LOG_S: f64 = 600.0;
/// Players with fewer good moving fixes than this aren't counted.
const SPEED_MIN_FIXES: u32 = 20;

/// Survey: do moving players' devices report a speed? Totals only, no ids
/// (would a "no speed while moving" signal for plausible.rs hit real phones?).
fn log_speed_seen(game: &Game) {
    let (mut players, mut never, mut partly, mut fixes, mut with) = (0u32, 0u32, 0u32, 0u64, 0u64);
    for (.., motion) in game.players.iter() {
        let s = motion.track.speed;
        if s.moving < SPEED_MIN_FIXES {
            continue;
        }
        players += 1;
        never += (s.with_speed == 0) as u32;
        partly += (s.with_speed > 0 && s.with_speed * 2 < s.moving) as u32;
        fixes += u64::from(s.moving);
        with += u64::from(s.with_speed);
    }
    if players > 0 {
        info!(
            players,
            never,
            partly,
            fixes,
            with_speed = with,
            "speed while moving (connected players, good fixes)"
        );
    }
}

pub(super) fn pos(
    game: &mut Game,
    c: &Ctx,
    conn: u64,
    lat: f64,
    lon: f64,
    speed: Option<f32>,
    acc: Option<f32>,
) {
    let now = c.now;
    if now >= *game.speed_log_at {
        if *game.speed_log_at > 0.0 {
            log_speed_seen(game);
        }
        *game.speed_log_at = now + SPEED_LOG_S;
    }
    let Some(&(e, _)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((&faction, mut pos, _, mut tracked, slot, mut motion)) = game.players.get_mut(e) else {
        return;
    };
    let slot = slot.map(|s| s.0);
    // Indoors only scans place a player (test servers: taps too).
    if c.rules.indoor.enabled && !game.allow_sim.0 {
        return;
    }
    let p = project_enu(lat, lon, c.region.centroid_lat, c.region.centroid_lon);
    let fix = if game.allow_sim.0 {
        Fix::Ok
    } else {
        motion.gps(p, now, speed, acc)
    };
    if fix == Fix::Ignored {
        return; // a coarse outlier: they stay where they were
    }
    // Outdoors the phone's own GPS ends a code's hold.
    // (A jump from the code's junction locks as usual.)
    motion.held = None;
    pos.0 = p;
    if !game.allow_sim.0 && (fix == Fix::Locked || motion.locked(now)) {
        return; // implausible: no analytics while locked
    }
    motion.last_fix = Some((pos.0, now));
    motion.gps_at = Some(now);
    if c.rules.ring.enabled {
        let p = Vec2::new(pos.0.x, pos.0.z);
        if let Some(l) = game.rings.walk(conn, &c.rules.ring, p, now) {
            let origin = (c.region.centroid_lat, c.region.centroid_lon);
            let near = c.rules.ring.near_m;
            let nodes: std::collections::HashSet<i64> = game
                .nodes
                .iter()
                .filter_map(|(g, _)| {
                    let w = project_enu(g.lat, g.lon, origin.0, origin.1);
                    let q = Vec2::new(w.x, w.z);
                    (l.contains(q) || l.distance(q) <= near).then_some(g.id)
                })
                .collect();
            if nodes.len() >= 3 {
                let n = nodes.len() as u32;
                game.rings.add(
                    faction,
                    nodes,
                    &l,
                    origin,
                    now + f64::from(c.rules.ring.hold_s),
                );
                if let Some((_, out)) = game.clients.0.get(&conn) {
                    send(
                        out,
                        &ServerMsg::RingClosed {
                            side: faction.as_str(),
                            nodes: n,
                        },
                    );
                }
                info!(nodes = n, area = l.area_m2 as u32, "ring closed");
            }
        }
    }
    // A made-up track at walking speed: shadow ban for a day (memory).
    if !game.allow_sim.0 {
        let axis = game.agg.street_distance(pos.0);
        let sig = motion.track.fix(pos.0, acc, axis).filter(|s| s.flag());
        motion.track.speed.fix(pos.0, acc, speed);
        if let (Some(sig), Some(s)) = (sig, slot) {
            if !game.scores.shadowed(s, now) {
                game.scores.shadow(s, now + SHADOW_BAN_S);
                info!(conn, ?sig, "implausible track: shadow ban for a day");
            }
        }
    }
    if let Some(t) = tracked.as_mut().filter(|t| t.counted) {
        if slot.is_some_and(|s| game.scores.shadowed(s, now)) {
            game.agg.flagged(t.pseudo, now);
            game.agg.withdraw(t.pseudo);
            game.hotspots.withdraw(t.pseudo);
            t.counted = false;
        }
    }
    if let Some(t) = tracked.filter(|t| t.counted) {
        game.agg.observe(
            &t,
            pos.0,
            now,
            game.hotspots.bonus(pos.0, c.rules.hotspot_radius_m),
        );
        game.hotspots.observe(&t, pos.0);
    }
    // A hint for the nearest find not known yet, once per find and `hint_every_s`;
    // for `HINT_UPDATE_S` after it the distance follows the player (the app
    // shows the hint about that long).
    if let (Some(f), Some(slot), Some((_, out))) =
        (game.finds.as_deref(), slot, game.clients.0.get(&conn))
    {
        let known = game.scores.finds(slot).map(|k| k.1).unwrap_or_default();
        let p = Vec2::new(pos.0.x, pos.0.z);
        let running = game.campaign.running(now);
        // Nothing found yet: a wider hint, so the first find is in reach.
        let r = if known.is_empty() {
            c.rules.finds.first_hint_m.max(c.rules.finds.hint_m)
        } else {
            c.rules.finds.hint_m
        };
        if let Some(near) = f
            .near(p, r, &running, now)
            .into_iter()
            .find(|x| r > 0.0 && !known.contains(&x.id))
        {
            let m = ((near.p.distance(p) / 10.0).round() as u32) * 10;
            let last = game.hinted.get(&conn).copied();
            let fresh = last.is_none_or(|(id, at, _)| {
                id != near.id || now - at > c.rules.finds.hint_every_s as f64
            });
            let update = last.is_some_and(|(id, at, was)| {
                id == near.id && now - at <= HINT_UPDATE_S && was != m
            });
            if fresh || update {
                let at = if fresh {
                    now
                } else {
                    last.map_or(now, |l| l.1)
                };
                game.hinted.insert(conn, (near.id, at, m));
                send(
                    out,
                    &ServerMsg::Near {
                        c: &near.collection,
                        m,
                    },
                );
            }
        }
        // Being there uncovers too, also where all is one's own:
        // `dwell_s` near a find not known yet (not when flagged).
        let here = f
            .near(p, c.rules.finds.uncover_m, &running, now)
            .into_iter()
            .find(|x| !known.contains(&x.id))
            .map(|x| x.id)
            .filter(|_| !(c.rules.indoor.enabled && c.rules.finds.visits > 0))
            .filter(|_| !game.scores.shadowed(slot, now));
        match (here, motion.at_find) {
            (Some(id), Some((was, since))) if id == was => {
                if now - since >= c.rules.finds.dwell_s as f64 {
                    motion.at_find = None;
                    uncover_near(
                        f,
                        c.rules.finds.uncover_m,
                        p,
                        slot,
                        faction,
                        &mut game.scores,
                        &mut game.campaign,
                        out,
                        now,
                    );
                }
            }
            (here, _) => motion.at_find = here.map(|id| (id, now)),
        }
    }
    // Shared finds: a trusted player staying near counts, silently.
    let mut seek = None;
    if let (Some(f), Some(slot), true) = (game.finds.as_deref(), slot, motion.trusted) {
        let id = game.scores.get(slot).map(|r| r.id);
        let p = Vec2::new(pos.0.x, pos.0.z);
        let running = game.campaign.running(now);
        let here = id
            .filter(|_| !game.scores.shadowed(slot, now))
            .and_then(|id| f.seekable(p, c.rules.finds.shared_m, &id, &running, now));
        match (here, motion.at_shared) {
            (Some(fid), Some((was, since))) if fid == was => {
                if now - since >= c.rules.finds.shared_dwell_s as f64 {
                    motion.at_shared = None;
                    seek = id.map(|id| (fid, id));
                }
            }
            (here, _) => motion.at_shared = here.map(|fid| (fid, now)),
        }
    }
    if let Some((fid, id)) = seek {
        count_seeker(game, c, fid, id, faction);
    }
    super::rise::on_fix(game, c, conn, e);
}

/// Count `id` for shared find `fid`; reveal it if that makes the quorum.
pub(super) fn count_seeker(game: &mut Game, c: &Ctx, fid: i64, id: [u8; 32], faction: Faction) {
    let Some(f) = game.finds.as_deref_mut() else {
        return;
    };
    let s = crate::finds::Seeker {
        id,
        faction,
        day: game.scores.clock.day(c.now),
    };
    let rules = &c.rules.finds;
    if let Some(r) = f.seek(fid, s, rules.shared_days, rules.shared_both) {
        reveal(game, c, r);
    }
}

/// A shared find is revealed: those who helped get it (album, badge; a card
/// if online), everyone else online hears of it and can find it from now on.
fn reveal(game: &mut Game, c: &Ctx, r: crate::finds::Revealed) {
    let now = c.now;
    let Some(f) = game.finds.as_deref() else {
        return;
    };
    let Some(find) = f.get(r.find) else {
        return;
    };
    let n = r.seekers.len() as u32;
    let running = game.campaign.running(now);
    let of = f
        .totals(&running, now)
        .get(&find.collection)
        .copied()
        .unwrap_or(0);
    let mut helped: std::collections::HashMap<u32, (u32, bool)> = Default::default();
    for s in &r.seekers {
        let Some(slot) = game.scores.slot_of_key(&s.id) else {
            continue;
        };
        let stored = game.scores.uncover(slot, find.id);
        if stored.is_some() {
            if let Some(key) = game
                .campaign
                .add(s.faction, crate::campaign::Goal::Finds, 1, now)
            {
                game.scores.grant(slot, &format!("chapter:{key}"));
            }
        }
        game.scores.grant(slot, &format!("together:{}", find.id));
        let known = game.scores.finds(slot).map(|k| k.1).unwrap_or_default();
        let k = f.count(&find.collection, known.iter().copied(), &running, now);
        if stored == Some(true) && k == of {
            game.scores.completed(slot, &find.collection);
        }
        helped.insert(slot, (k, stored == Some(true)));
    }
    for (e, out) in game.clients.0.values() {
        let slot = game
            .players
            .get(*e)
            .ok()
            .and_then(|(_, _, _, _, s, _)| s.map(|s| s.0));
        match slot.and_then(|s| helped.get(&s)) {
            Some(&(k, stored)) => send(
                out,
                &ServerMsg::Find {
                    find,
                    n: k,
                    of,
                    stored,
                    together: Some(n),
                },
            ),
            None => send(
                out,
                &ServerMsg::Revealed {
                    name: &find.name,
                    c: &find.collection,
                    n,
                },
            ),
        }
    }
}

pub(super) fn bye(game: &mut Game, c: &Ctx, conn: u64) {
    game.views.0.remove(&conn);
    game.hinted.remove(&conn);
    game.tunnels.open.remove(&conn);
    game.overview.subs.remove(&conn);
    if let Some(ch) = game.challenges.as_deref_mut() {
        ch.forget(conn);
    }
    if let Some((e, _)) = game.clients.0.remove(&conn) {
        if let Ok((_, _, cd, t, slot, mut motion)) = game.players.get_mut(e) {
            if let Some(t) = t {
                game.agg.forget(t.pseudo);
            }
            if let Some(slot) = slot {
                game.scores.flush_slot(slot.0);
                let ab = game
                    .abilities
                    .get_mut(e)
                    .map(|mut a| std::mem::take(&mut *a));
                game.parked.park(
                    slot.0,
                    c.now,
                    std::mem::take(&mut *motion),
                    cd.0,
                    ab.unwrap_or_default(),
                );
            }
        }
        game.commands.entity(e).despawn();
        info!(conn, "web player left");
    }
}

fn spawn_player(
    commands: &mut Commands,
    next_id: &mut NextPlayerId,
    faction: Faction,
    conn: u64,
    tracked: Tracked,
    (motion, cooldown, abilities): (Motion, AttackCooldown, Abilities),
) -> Entity {
    commands
        .spawn((
            Name::new(format!("Web player {conn}")),
            Player,
            PlayerId(next_id.take()),
            faction,
            cooldown,
            Position(crate::motion::NOWHERE),
            WebConn,
            tracked,
            motion,
            abilities,
        ))
        .id()
}

/// The side suggested to a new player (free to change until the first claim,
/// `account::side`): the weaker one (fewer players today; on a
/// tie, fewer junctions) with chance `weaker`, else the other; a full tie is
/// a coin. `u` is a uniform draw in [0, 1). Friends who start together can
/// end up on the same side, and the balance still leans the right way.
fn join_side(players: [u32; 2], land: [u32; 2], weaker: f32, u: f32) -> Faction {
    let [fire, water] = if players[0] == players[1] {
        land
    } else {
        players
    };
    let (weak, strong) = match fire.cmp(&water) {
        std::cmp::Ordering::Less => (Faction::Fire, Faction::Water),
        std::cmp::Ordering::Greater => (Faction::Water, Faction::Fire),
        std::cmp::Ordering::Equal if u < 0.5 => return Faction::Fire,
        std::cmp::Ordering::Equal => return Faction::Water,
    };
    if u < weaker.clamp(0.0, 1.0) {
        weak
    } else {
        strong
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weaker_side_is_likelier_not_certain() {
        // Always weaker: the old rule.
        assert_eq!(join_side([3, 5], [900, 100], 1.0, 0.99), Faction::Fire);
        assert_eq!(join_side([5, 3], [100, 900], 1.0, 0.99), Faction::Water);
        // Same number of players: less land is the weaker side.
        assert_eq!(join_side([0, 0], [900, 100], 1.0, 0.99), Faction::Water);
        assert_eq!(join_side([2, 2], [100, 900], 1.0, 0.99), Faction::Fire);
        // With a bias the stronger side still gets some.
        assert_eq!(join_side([3, 5], [0, 0], 0.67, 0.5), Faction::Fire);
        assert_eq!(join_side([3, 5], [0, 0], 0.67, 0.8), Faction::Water);
        let fire = (0..1000)
            .filter(|i| join_side([3, 5], [0, 0], 0.67, *i as f32 / 1000.0) == Faction::Fire)
            .count();
        assert_eq!(fire, 670);
        // A full tie is a coin.
        assert_eq!(join_side([0, 0], [0, 0], 0.67, 0.2), Faction::Fire);
        assert_eq!(join_side([0, 0], [0, 0], 0.67, 0.7), Faction::Water);
    }
}

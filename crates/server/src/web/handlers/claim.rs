//! A claim: strength, tunnels, points, finds, armed abilities, the challenge.

use std::collections::HashMap;

use bevy::prelude::*;

use elements_shared::prelude::*;

use crate::actions;
use crate::challenge::ClaimInfo;
use crate::sim::SourceKind;
use crate::web::{send, send_challenge, uncover_near, ServerMsg};

use super::ability::{Abilities, ABILITIES, DOUBLE, REACH};
use super::{Ctx, Game};

/// Open tunnels by connection (far node, open until) and when each score
/// slot last got one.
#[derive(Default)]
pub struct Tunnels {
    /// By player (`tunnel_key`): survives a reconnect (phones drop sockets).
    pub(super) open: HashMap<u64, (i64, f64)>,
    last: HashMap<u32, f64>,
}

/// Open tunnels by score slot, else (bots) by connection.
fn tunnel_key(conn: u64, slot: Option<u32>) -> u64 {
    slot.map_or(conn, |s| (1 << 48) | u64::from(s))
}

/// A street neighbour of `node` isn't `faction`'s (`[reinforce]`).
pub(super) fn at_front(
    by_id: &crate::sim::NodeById,
    sim: Option<&crate::sim::ElementSim>,
    nodes: &Query<(&GeoNode, &mut ElementState), Without<Player>>,
    node: i64,
    faction: Faction,
) -> bool {
    by_id
        .index(node)
        .zip(sim)
        .map(|(t, sim)| sim.neighbours(t))
        .unwrap_or_default()
        .into_iter()
        .any(|n| {
            nodes
                .get(n)
                .is_ok_and(|(_, st)| st.owner() != Some(faction))
        })
}

/// Where a claim on own ground at `node` would be refused (anchor too
/// close, not at the front): the nearest own junction without a source at
/// the front within the claim radius, along the streets. `None`: keep `node`.
#[allow(clippy::too_many_arguments)]
fn front_spot(
    by_id: &crate::sim::NodeById,
    sim: Option<&crate::sim::ElementSim>,
    nodes: &Query<(&GeoNode, &mut ElementState), Without<Player>>,
    sources: &Query<(&GeoNode, &mut crate::sim::ElementSource)>,
    supply: &crate::hinterland::Supply,
    rules: &elements_shared::rules::Rules,
    region: &RegionInfo,
    pos: Vec3,
    faction: Faction,
    node: i64,
) -> Option<i64> {
    let sim = sim?;
    let mine = |e: Entity| {
        nodes
            .get(e)
            .is_ok_and(|(_, st)| st.owner() == Some(faction))
    };
    let free = |e: Entity| sources.get(e).is_err();
    let start = *by_id.get(&node)?;
    let idx = by_id.index(node)?;
    let needs = mine(start)
        && free(start)
        && supply.at(faction, Some(idx)) <= rules.supply.anchor_gap_m
        && !at_front(by_id, Some(sim), nodes, node, faction);
    if !needs {
        return None;
    }
    let near = |e: Entity| {
        nodes.get(e).is_ok_and(|(g, _)| {
            let p = project_enu(g.lat, g.lon, region.centroid_lat, region.centroid_lon);
            Vec2::new(pos.x, pos.z).distance(Vec2::new(p.x, p.z)) <= rules.claim_radius_m
        })
    };
    let mut seen = std::collections::HashSet::from([start]);
    let mut looked = 0usize;
    let mut queue = std::collections::VecDeque::from([(start, idx)]);
    while let Some((_, i)) = queue.pop_front() {
        if seen.len() > 2000 {
            break;
        }
        for n in sim.neighbours(i) {
            if !seen.insert(n) || !near(n) {
                continue;
            }
            let Ok((g, _)) = nodes.get(n) else { continue };
            let Some(ni) = by_id.index(g.id) else {
                continue;
            };
            looked += 1;
            if mine(n)
                && free(n)
                && !sim.closed(g.id)
                && at_front(by_id, Some(sim), nodes, g.id, faction)
            {
                return Some(g.id);
            }
            queue.push_back((n, ni));
        }
    }
    debug!(looked, "reinforce: no front in reach");
    None
}

/// How far a claim reaches: the claim radius, more with Weitblick armed.
pub(super) fn reach_of(
    abilities: &Query<&mut Abilities>,
    rules: &elements_shared::rules::Rules,
    e: Entity,
) -> f32 {
    if rules.progression.enabled && abilities.get(e).is_ok_and(|a| a.armed[REACH]) {
        rules.progression.reach_m
    } else {
        rules.claim_radius_m
    }
}

/// The far end of a link (`[keep] link`): standing within `reach_m` (Weitblick
/// counts) of own permanent source A (its ticket `via`), its partner B as (position, node).
fn link_partner(
    keep_info: &Query<(Entity, &mut crate::keep::KeepInfo)>,
    sources: &Query<(&GeoNode, &mut crate::sim::ElementSource)>,
    region: &RegionInfo,
    reach_m: f32,
    here: Vec2,
    via: &str,
) -> Option<(Vec2, i64)> {
    let (ha, _) = crate::keep::hashes(via)?;
    let at = |g: &GeoNode| {
        let w = project_enu(g.lat, g.lon, region.centroid_lat, region.centroid_lon);
        Vec2::new(w.x, w.z)
    };
    let (ea, ka) = keep_info.iter().find(|(_, k)| k.ticket == ha)?;
    let (ga, _) = sources.get(ea).ok()?;
    if at(ga).distance(here) > reach_m {
        return None;
    }
    let hb = ka.link?;
    let (eb, _) = keep_info.iter().find(|(_, k)| k.ticket == hb)?;
    let (gb, sb) = sources.get(eb).ok()?;
    (sb.kind == SourceKind::Keep).then(|| (at(gb), gb.id))
}

/// A claim's strength and reach for this player: level, first day, armed
/// reach, weaker while the identity is new.
pub(super) fn power_of(
    scores: &crate::score::Scores,
    abilities: &Query<&mut Abilities>,
    rules: &elements_shared::rules::Rules,
    e: Entity,
    slot: Option<u32>,
    full_strength: bool,
) -> actions::Power {
    let power = match slot.filter(|_| rules.progression.enabled) {
        Some(s) => actions::Power {
            mult: rules.progression.strength_factor(scores.xp(s).1),
            newcomer: scores.newcomer(s),
            plain: false,
            reach_m: reach_of(abilities, rules, e),
        },
        None => actions::Power::plain(rules),
    };
    if full_strength {
        power
    } else {
        actions::Power {
            mult: power.mult * crate::motion::NEW_STRENGTH,
            ..power
        }
    }
}

/// `power` through a link: `link_factor` of it.
pub(super) fn link_power(
    power: actions::Power,
    rules: &elements_shared::rules::Rules,
) -> actions::Power {
    actions::Power {
        mult: power.mult * rules.keep.link_factor,
        ..power
    }
}

/// The junction within `power`'s reach of B (Weitblick counts) a claim
/// through the link takes (never B itself, nor `faction`'s): the nearest one
/// `power` can take, else the nearest permanent source it wears down.
/// (id, lon, lat).
#[allow(clippy::too_many_arguments)]
pub(super) fn link_target(
    nodes: &Query<(&GeoNode, &mut ElementState), Without<Player>>,
    sources: &Query<(&GeoNode, &mut crate::sim::ElementSource)>,
    node_by_id: &crate::sim::NodeById,
    sim: Option<&crate::sim::ElementSim>,
    region: &RegionInfo,
    rules: &elements_shared::rules::Rules,
    power: actions::Power,
    b: Vec2,
    b_node: i64,
    faction: Faction,
) -> Option<(i64, f64, f64)> {
    // 0 takes, 1 wears down, None refused (own source, too strong).
    let rank = |id: i64| -> Option<u8> {
        let Some((_, ex)) = node_by_id.get(&id).and_then(|&e| sources.get(e).ok()) else {
            return (!sim.is_some_and(|s| s.closed(id))).then_some(0);
        };
        if ex.faction == faction {
            None
        } else if !actions::holds(ex, rules, power) {
            Some(0)
        } else if ex.kind == SourceKind::Keep && rules.keep.hit > 0.0 {
            Some(1)
        } else {
            None
        }
    };
    nodes
        .iter()
        .filter(|(g, _)| g.id != b_node)
        .filter(|(_, s)| s.owner() != Some(faction))
        .filter_map(|(g, _)| {
            let w = project_enu(g.lat, g.lon, region.centroid_lat, region.centroid_lon);
            let d = Vec2::new(w.x, w.z).distance(b);
            (d <= power.reach_m).then_some((g, d))
        })
        .filter_map(|(g, d)| rank(g.id).map(|r| (g, r, d)))
        .min_by(|a, b| a.1.cmp(&b.1).then(a.2.total_cmp(&b.2)))
        .map(|(g, ..)| (g.id, g.lon, g.lat))
}

/// What a claim through the link of `via` would take right now (the app's
/// second button and its camera move): the target around the partner, if any.
pub(super) fn peek(game: &mut Game, c: &Ctx, conn: u64, via: &str) {
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((&faction, pos, _, _, slot, motion)) = game.players.get(*e) else {
        return;
    };
    let power = link_power(
        power_of(
            &game.scores,
            &game.abilities,
            c.rules,
            *e,
            slot.map(|s| s.0),
            motion.full_strength(),
        ),
        c.rules,
    );
    let partner = c.rules.keep.link.then_some(()).and_then(|_| {
        link_partner(
            &game.keep_info,
            &game.sources,
            c.region,
            power.reach_m,
            Vec2::new(pos.0.x, pos.0.z),
            via,
        )
    });
    let target = partner.and_then(|(b, b_node)| {
        link_target(
            &game.nodes,
            &game.sources,
            &game.node_by_id,
            game.sim.as_deref(),
            c.region,
            c.rules,
            power,
            b,
            b_node,
            faction,
        )
    });
    send(
        out,
        &ServerMsg::Peek {
            via,
            node: target.map(|t| t.0),
            reason: (partner.is_some() && target.is_none()).then_some("linked"),
            lon: target.map(|t| t.1),
            lat: target.map(|t| t.2),
        },
    );
}

pub(super) fn claim(game: &mut Game, c: &Ctx, conn: u64, node: i64, via: Option<&str>) {
    let (now, region, rules) = (c.now, c.region, c.rules);
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((&faction, pos, mut cd, tracked, slot, motion)) = game.players.get_mut(*e) else {
        return;
    };
    let pseudo = tracked.as_ref().map(|t| t.pseudo);
    let held = motion.held.map(|h| h.node);
    if motion.locked(now) {
        send(
            out,
            &ServerMsg::Claim {
                node,
                ok: false,
                reason: Some("moving"),
                bonus: false,
                points: 0,
                wait: motion.lock_left(now),
                build: 0.0,
                doused: false,
                anchor: false,
                far: None,
                near: None,
                streets: None,
                from: None,
                place: false,
            },
        );
        return;
    }
    let slot = slot.map(|s| s.0);
    let mut power = power_of(
        &game.scores,
        &game.abilities,
        rules,
        *e,
        slot,
        motion.full_strength(),
    );
    // Inside another side's walked ring (`ring.rs`): weaker.
    if rules.ring.enabled {
        power.mult *= game.rings.factor(node, faction, now, rules.ring.weaken);
    }
    let refuse = |reason: &'static str| {
        send(
            out,
            &ServerMsg::Claim {
                node,
                ok: false,
                reason: Some(reason),
                bonus: false,
                points: 0,
                wait: 0.0,
                build: 0.0,
                doused: false,
                anchor: false,
                far: None,
                near: None,
                streets: None,
                from: None,
                place: false,
            },
        );
    };
    // Through a link (`[keep] link`): standing at own permanent source A
    // (its ticket in `via`), the claim reaches around its partner B: the
    // range counts from B, the strength is `link_factor` of it. Not at A
    // (any more): `linkfar`, never an ordinary claim far away.
    let link = match via.filter(|_| rules.keep.link) {
        Some(v) => match link_partner(
            &game.keep_info,
            &game.sources,
            region,
            power.reach_m,
            Vec2::new(pos.0.x, pos.0.z),
            v,
        ) {
            Some(l) => Some(l),
            None => return refuse("linkfar"),
        },
        None => None,
    };
    // The server always picks the junction around B (the app's is up to a
    // peek old and may not be in its view). Nothing there: `linked`.
    let node = match link {
        Some((b, b_node)) => match link_target(
            &game.nodes,
            &game.sources,
            &game.node_by_id,
            game.sim.as_deref(),
            region,
            rules,
            link_power(power, rules),
            b,
            b_node,
            faction,
        ) {
            Some((id, _, _)) => id,
            None => return refuse("linked"),
        },
        None => node,
    };
    let link_b = link.map(|(_, n)| n);
    let link = link.map(|(b, _)| b);
    // Reinforcing: own ground where no anchor fits but not at the front goes
    // to the nearest own junction without a source at the front, in reach.
    let node = if link.is_none() && rules.reinforce.enabled && rules.supply.enabled {
        front_spot(
            &game.node_by_id,
            game.sim.as_deref(),
            &game.nodes,
            &game.sources,
            &game.supply,
            rules,
            region,
            pos.0,
            faction,
            node,
        )
        .unwrap_or(node)
    } else {
        node
    };
    let prior = game
        .node_by_id
        .get(&node)
        .and_then(|&e| game.nodes.get(e).ok())
        .map(|(_, s)| ElementState {
            fire: s.fire,
            water: s.water,
        });
    let existing = game
        .node_by_id
        .get(&node)
        .and_then(|&e| game.sources.get(e).ok())
        .map(|(_, s)| *s);
    let bonus = game.hotspots.bonus(pos.0, rules.hotspot_radius_m);
    // Through an open tunnel: any distance, no cooldown.
    let tunnel = game
        .tunnels
        .open
        .get(&tunnel_key(conn, slot))
        .is_some_and(|&(n, until)| n == node && now < until);
    // Indoors, and outdoors while a code holds, the reach counts in steps
    // along the paths from the held junction (Weitblick: one more), not in metres.
    let hops = if rules.indoor.enabled {
        rules.indoor.reach_hops
    } else {
        rules.codes.reach_hops
    };
    let by_steps = rules.indoor.enabled || held.is_some();
    let indoor_ok = (by_steps && !tunnel && link.is_none()).then(|| {
        let far = game.abilities.get(*e).is_ok_and(|a| a.armed[REACH]);
        held.is_some_and(|h| {
            crate::indoor::reach(
                &game.node_by_id,
                game.sim.as_deref(),
                h,
                hops + u32::from(far),
            )
            .contains(&node)
        })
    });
    if indoor_ok == Some(false) {
        return refuse("range");
    }
    // No junction (`[junction]`); the app offers none. A code or a tunnel names
    // the spot itself.
    if indoor_ok.is_none()
        && !tunnel
        && existing.is_none()
        && game.sim.as_deref().is_some_and(|s| s.closed(node))
    {
        return refuse("junction");
    }
    let power = if tunnel || indoor_ok == Some(true) {
        actions::Power {
            reach_m: f32::MAX,
            ..power
        }
    } else if link.is_some() {
        link_power(power, rules)
    } else {
        power
    };
    let from = link.map_or(pos.0, |b| Vec3::new(b.x, pos.0.y, b.y));
    let saved_cd = cd.0;
    if tunnel {
        cd.0 = 0.0;
    }
    let ttl = rules.claim_ttl_s
        * if bonus { rules.hotspot_ttl_factor } else { 1.0 }
        * if power.newcomer {
            rules.progression.newcomer_ttl_factor
        } else {
            1.0
        };
    let front = rules.reinforce.enabled
        && at_front(
            &game.node_by_id,
            game.sim.as_deref(),
            &game.nodes,
            node,
            faction,
        );
    let res = actions::claim(
        &mut game.commands,
        &game.node_by_id,
        &mut game.nodes,
        region,
        from,
        faction,
        &mut cd,
        node,
        rules,
        ttl,
        slot,
        existing,
        power,
        game.supply.at(faction, game.node_by_id.index(node)),
        front,
    );
    // Too strong to take: a permanent source still wears down.
    let res = match (res, existing) {
        (Err(actions::Reject::Strong), Some(ex))
            if ex.kind == SourceKind::Keep && rules.keep.hit > 0.0 && cd.0 <= 0.0 =>
        {
            if let Some(mut k) = game
                .node_by_id
                .get(&node)
                .and_then(|&n| game.keep_info.get_mut(n).ok())
            {
                k.1.wear += rules.keep.hit;
                cd.0 = rules.claim_cooldown_s;
            }
            Err(actions::Reject::Worn)
        }
        (r, _) => r,
    };
    // At night a claim also plants a dream (`dream.rs`).
    if res.is_ok() && rules.dream.enabled {
        game.dreams.plant(node, faction);
    }
    // Near the will-o'-the-wisp a claim feeds it (`wisp.rs`).
    if res.is_ok() && rules.wisp.enabled {
        if let Some((g, _)) = game
            .node_by_id
            .get(&node)
            .and_then(|&e| game.nodes.get(e).ok())
        {
            let at = (g.lat, g.lon);
            game.wisp.feed(&rules.wisp, faction, at);
        }
    }
    if tunnel {
        if res.is_ok() {
            game.tunnels.open.remove(&tunnel_key(conn, slot));
        } else {
            cd.0 = saved_cd;
        }
    }
    let points = match (res, slot, prior) {
        (Ok(c), Some(s), Some(p)) => {
            // Hinterland: putting out a spark, placing an anchor.
            let pts = rules.score.claim_points(p, faction, bonus)
                + if c.doused { rules.sparks.points } else { 0 }
                + if c.anchor {
                    rules.supply.anchor_points
                } else {
                    0
                };
            let pts = game.scores.award(s, pts);
            game.scores.claimed(s);
            game.marble.add(now, node, s);
            // Campaign: claims, and those taken from the other side.
            let front = p.contested() || p.owner().is_some_and(|o| o != faction);
            let a = game
                .campaign
                .add(faction, crate::campaign::Goal::Claims, 1, now);
            let b = game.campaign.add(
                faction,
                crate::campaign::Goal::Fronts,
                i64::from(front),
                now,
            );
            let c = game.campaign.hold_claim(node, now);
            let net = game
                .campaign
                .net_add(faction, crate::campaign::Goal::Claims, 1, now);
            if let Some(key) = net {
                game.scores.grant(s, &format!("chapter:{key}"));
            }
            if let Some(key) = a.or(b).or(c) {
                game.scores.grant(s, &format!("chapter:{key}"));
            }
            pts
        }
        _ => 0,
    };
    // Finds near the claimed junction; not through a tunnel or a link (the
    // player has to be there).
    let at = game
        .node_by_id
        .get(&node)
        .and_then(|&n| game.nodes.get(n).ok())
        .map(|(g, _)| {
            let p = project_enu(g.lat, g.lon, region.centroid_lat, region.centroid_lon);
            Vec2::new(p.x, p.z)
        });
    // Halls: by coming back instead (`presence.rs::scan`).
    let by_visits = rules.indoor.enabled && rules.finds.visits > 0;
    if let (true, false, Some(s), Some(at), Some(f)) = (
        res.is_ok() && !by_visits,
        tunnel || link.is_some(),
        slot,
        at,
        game.finds.as_deref(),
    ) {
        uncover_near(
            f,
            rules.finds.uncover_m,
            at,
            s,
            faction,
            &mut game.scores,
            &mut game.campaign,
            out,
            now,
        );
    }
    // A claim near a shared find counts its trusted player at once.
    let seek = match (
        res.is_ok(),
        tunnel || link.is_some(),
        slot,
        at,
        game.finds.as_deref(),
    ) {
        (true, false, Some(s), Some(at), Some(f))
            if motion.trusted && !game.scores.shadowed(s, now) =>
        {
            game.scores.get(s).map(|r| r.id).and_then(|id| {
                let running = game.campaign.running(now);
                f.seekable(at, rules.finds.shared_m, &id, &running, now)
                    .map(|fid| (fid, id))
            })
        }
        _ => None,
    };
    // Rarely a tunnel opens (not from a tunnel or link claim).
    if let (true, false, Some(s), Some(sim)) = (
        res.is_ok(),
        tunnel || link.is_some(),
        slot,
        game.sim.as_deref(),
    ) {
        let t = &rules.tunnel;
        let last = game.tunnels.last.get(&s).copied();
        if t.chance > 0.0
            && last.is_none_or(|l| now - l > t.cooldown_s as f64)
            && rand::random::<f32>() < t.chance
        {
            let enemy = match faction {
                Faction::Fire => Faction::Water,
                Faction::Water => Faction::Fire,
            };
            let me = Vec2::new(pos.0.x, pos.0.z);
            let far: Vec<(i64, f64, f64, f32)> = sim
                .gathers(enemy)
                .filter_map(|e| {
                    let (g, st) = game.nodes.get(e).ok()?;
                    // The enemy's field there must be weaker than the claim
                    // will be, or it never turns (sinks near the shore).
                    let held = match enemy {
                        Faction::Fire => st.fire,
                        Faction::Water => st.water,
                    };
                    // Its peak: full once built up, but fading meanwhile.
                    let peak = rules
                        .source_strength(rules.claim_ramp(held), rules.claim_ttl_s)
                        .unwrap_or(0.0)
                        * power.mult;
                    if st.owner() != Some(enemy)
                        || held >= t.enemy_below * peak
                        || game
                            .sources
                            .get(e)
                            .is_ok_and(|(_, ex)| actions::holds(ex, rules, power))
                    {
                        return None;
                    }
                    let p = project_enu(g.lat, g.lon, region.centroid_lat, region.centroid_lon);
                    let d = me.distance(Vec2::new(p.x, p.z));
                    (t.min_m..=t.max_m)
                        .contains(&d)
                        .then_some((g.id, g.lat, g.lon, d))
                })
                .collect();
            if !far.is_empty() {
                let (id, lat, lon, d) = far[rand::random_range(0..far.len())];
                game.tunnels.last.insert(s, now);
                game.tunnels.open.retain(|_, v| v.1 > now);
                game.tunnels
                    .open
                    .insert(tunnel_key(conn, Some(s)), (id, now + t.window_s as f64));
                debug!(node = id, m = d as u32, ?faction, "tunnel opened");
                send(
                    out,
                    &ServerMsg::Tunnel {
                        node: id,
                        lat,
                        lon,
                        kind: if enemy == Faction::Fire {
                            "peak"
                        } else {
                            "sink"
                        },
                        m: d as u32,
                        secs: t.window_s as u32,
                    },
                );
            }
        }
    }
    if let (true, Some(p)) = (res.is_ok(), pseudo) {
        game.agg.claimed(p, now);
    }
    // Armed abilities take effect with a successful claim.
    if res.is_ok() && !tunnel {
        if let Ok(mut ab) = game.abilities.get_mut(*e) {
            let used = |ab: &Abilities, i: usize| ServerMsg::Ability {
                name: ABILITIES[i].0,
                ok: true,
                reason: None,
                armed: false,
                ready_in: (ab.ready[i] - now).max(0.0) as u32,
            };
            if ab.armed[REACH] {
                ab.use_up(REACH, now, &rules.progression);
                send(out, &used(&ab, REACH));
            }
            if ab.armed[DOUBLE] {
                ab.use_up(DOUBLE, now, &rules.progression);
                send(out, &used(&ab, DOUBLE));
                // Funkenflug / Welle: a neighbouring junction too.
                let target = game.node_by_id.index(node);
                let next = target
                    .zip(game.sim.as_deref())
                    .map(|(t, sim)| sim.neighbours(t))
                    .unwrap_or_default();
                let saved = cd.0;
                for n in next {
                    let Ok((g, _)) = game.nodes.get(n) else {
                        continue;
                    };
                    let id = g.id;
                    let ex = game.sources.get(n).ok().map(|(_, s)| *s);
                    cd.0 = 0.0;
                    let r = actions::claim(
                        &mut game.commands,
                        &game.node_by_id,
                        &mut game.nodes,
                        region,
                        pos.0,
                        faction,
                        &mut cd,
                        id,
                        rules,
                        ttl,
                        slot,
                        ex,
                        actions::Power {
                            reach_m: f32::MAX,
                            ..power
                        },
                        f32::INFINITY,
                        false,
                    );
                    if r.is_ok() {
                        break;
                    }
                }
                cd.0 = saved;
            }
        }
    }
    // XP and the personal challenge (rule sets with progression).
    if let (true, Some(s), Some(ch)) = (
        res.is_ok() && rules.progression.enabled,
        slot,
        game.challenges.as_deref_mut(),
    ) {
        let info = ClaimInfo {
            pos: pos.0,
            front: prior.is_some_and(|p| p.contested()),
            retake: existing.is_some_and(|ex| ex.faction != faction),
        };
        for ev in ch.on_claim(conn, s, info, now, &rules.progression, &mut game.scores) {
            send_challenge(out, ev);
        }
    }
    let from = link_b
        .filter(|_| res.is_ok())
        .and_then(|b| game.node_by_id.get(&b))
        .and_then(|&e| game.nodes.get(e).ok())
        .map(|(g, _)| [g.lon, g.lat]);
    send(
        out,
        &ServerMsg::Claim {
            node,
            ok: res.is_ok(),
            reason: res.as_ref().err().map(|r| r.as_str()),
            bonus: bonus && res.is_ok(),
            points,
            wait: cd.0,
            build: res.map_or(0.0, |c| c.ramp),
            doused: res.is_ok_and(|c| c.doused),
            anchor: res.is_ok_and(|c| c.anchor),
            far: None,
            near: None,
            streets: None,
            from,
            place: res.is_ok() && game.agg.near_zone(Vec2::new(pos.0.x, pos.0.z)),
        },
    );
    if let (true, Some(b)) = (res.is_ok(), link_b) {
        super::far::beam(game, b, node, faction);
    }
    // Rarely a key flies or drifts to another region (not through a link or tunnel).
    if res.is_ok() && link.is_none() && !tunnel {
        super::far::found(game, c, conn, slot, node, faction);
    }
    if let Some((fid, id)) = seek {
        super::session::count_seeker(game, c, fid, id, faction);
    }
}

//! Being there and being counted: presence codes, place ratings, the
//! analytics objection, the voluntary profile.

use bevy::prelude::*;

use elements_shared::prelude::*;

use crate::analytics::{Profile, Tracked};
use crate::protocol::FindVisits;
use crate::score::ScoreSlot;
use crate::sim::NodeById;
use crate::web::{
    send, send_challenge, uncover_these, ServerMsg, CATEGORIES, RATE_COOLDOWN_S, RATE_RADIUS_M,
};

use super::{Ctx, Game};

pub(super) fn presence(
    game: &mut Game,
    c: &Ctx,
    conn: u64,
    code: String,
    lat: f64,
    lon: f64,
    radius_m: f32,
) {
    let (now, region) = (c.now, c.region);
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((_, _, _, tracked, slot, mut motion)) = game.players.get_mut(*e) else {
        return;
    };
    let Some(slot) = slot.map(|s| s.0) else {
        return;
    };
    let at = project_enu(lat, lon, region.centroid_lat, region.centroid_lon);
    // On site now: a fix of the last minute within the radius,
    // not locked by the speed check, not flagged.
    let reason = match motion.last_fix {
        _ if game.scores.shadowed(slot, now) => Some("flagged"),
        _ if motion.locked(now) => Some("stale"),
        Some((p, t)) if now - t <= 60.0 => {
            let d = Vec2::new(p.x, p.z).distance(Vec2::new(at.x, at.z));
            (d > radius_m).then_some("far")
        }
        _ => Some("stale"),
    };
    if reason.is_none() {
        if game.scores.confirm_presence(slot, &code).is_some() {
            info!(conn, "presence confirmed");
        }
        // Trusted from now on: full strength, counted at once.
        motion.trusted = true;
        if let Some(t) = tracked {
            game.agg.standing.establish(t.pseudo, now);
        }
    }
    send(
        out,
        &ServerMsg::Presence {
            ok: reason.is_none(),
            reason,
            n: Some(game.scores.presence(slot)),
        },
    );
}

/// A scanned junction code: indoors the player stands there for `hold_s`;
/// outdoors (`[codes]`) likewise, but only without a fresh GPS fix, and not
/// again at the same junction for `again_s`.
pub(super) fn scan(game: &mut Game, c: &Ctx, conn: u64, code: &str) {
    let (now, region, rules) = (c.now, c.region, c.rules);
    let indoor = rules.indoor.enabled;
    let outdoor = !indoor && rules.codes.enabled;
    let nodes = &game.nodes;
    let by_id = &game.node_by_id;
    let looked = crate::indoor::check(
        &region.slug,
        code,
        now,
        indoor || outdoor,
        rules.indoor.window_s,
        |n| {
            let (g, _) = nodes.get(*by_id.get(&n)?).ok()?;
            Some(g.node_type == "screen")
        },
    );
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let refuse = |reason: &'static str| {
        send(
            out,
            &ServerMsg::Scan {
                ok: false,
                reason: Some(reason),
                node: None,
                lat: None,
                lon: None,
                hold_s: 0.0,
                label: None,
                reach: None,
                reach_far: None,
                visits: None,
            },
        )
    };
    let node = match looked {
        Ok(n) => n,
        Err(r) => return refuse(r),
    };
    let Some((g, _)) = by_id.get(&node).and_then(|&n| nodes.get(n).ok()) else {
        return refuse("unknown");
    };
    let (lat, lon) = (g.lat, g.lon);
    let label = game.labels.as_ref().and_then(|l| l.0.get(&node).cloned());
    let Ok((&faction, mut pos, _, tracked, slot, mut motion)) = game.players.get_mut(*e) else {
        return;
    };
    let at = project_enu(lat, lon, region.centroid_lat, region.centroid_lon);
    // Codes far apart in too short a time (photos passed around): locked
    // like a GPS jump. The same junction again only extends the hold.
    let again = motion.held.is_some_and(|h| h.node == node);
    if outdoor {
        let gps = motion.gps_at;
        let last = motion.last_scan.map(|(n, _, t)| (n, t));
        // Held here already: the same hold, not a longer one.
        if !again {
            if let Some(r) =
                crate::indoor::outdoor_refusal(gps, last, node, now, rules.codes.again_s)
            {
                return refuse(r);
            }
        }
    }
    if motion.locked(now)
        || !crate::indoor::walkable(motion.last_scan, node, at, now)
        || (!again && !motion.fix(at, now, None))
    {
        return refuse("moving");
    }
    let (hold_s, hops) = if outdoor {
        (rules.codes.hold_s, rules.codes.reach_hops)
    } else {
        (rules.indoor.hold_s, rules.indoor.reach_hops)
    };
    let held_until = motion.held.filter(|_| outdoor && again).map(|h| h.until);
    if !(outdoor && again) {
        motion.last_scan = Some((node, at, now));
    }
    pos.0 = at;
    motion.last_fix = Some((at, now));
    let until = held_until.unwrap_or(now + f64::from(hold_s));
    motion.held = Some(crate::indoor::Held {
        node,
        at,
        until,
        next_stay: now + 5.0,
    });
    let shadowed = slot.is_some_and(|s| game.scores.shadowed(s.0, now));
    if let Some(t) = tracked.filter(|t| t.counted && !shadowed) {
        game.agg
            .observe(&t, at, now, game.hotspots.bonus(at, rules.hotspot_radius_m));
        game.hotspots.observe(&t, at);
    }
    let reach_far = crate::indoor::reach(&game.node_by_id, game.sim.as_deref(), node, hops + 1);
    let near: std::collections::HashSet<i64> =
        crate::indoor::reach(&game.node_by_id, game.sim.as_deref(), node, hops)
            .into_iter()
            .collect();
    let reach: Vec<i64> = reach_far
        .iter()
        .copied()
        .filter(|n| near.contains(n))
        .collect();
    // Finds in halls open by coming back (`[finds] visits`).
    let (mut visits, mut ripe) = (None, Vec::new());
    let of = rules.finds.visits;
    if let (true, false, Some(f), Some(s)) = (
        indoor && of > 0,
        shadowed,
        game.finds.as_deref(),
        slot.map(|s| s.0),
    ) {
        let known = game.scores.finds(s).map(|k| k.1).unwrap_or_default();
        let running = game.campaign.running(now);
        let near: Vec<i64> = f
            .near(Vec2::new(at.x, at.z), rules.finds.uncover_m, &running, now)
            .into_iter()
            .map(|x| x.id)
            .filter(|id| !known.contains(id))
            .collect();
        let gap = rules.finds.visit_gap_s;
        for (id, n) in game.scores.visit(s, &near, f64::from(gap), now) {
            if n >= of {
                ripe.push(id);
            } else if visits.is_none_or(|v: FindVisits| v.n < n) {
                visits = Some(FindVisits {
                    n,
                    of,
                    gap_min: (gap / 60.0).ceil() as u32,
                });
            }
        }
    }
    info!(conn, node, outdoor, "code scan");
    send(
        out,
        &ServerMsg::Scan {
            ok: true,
            reason: None,
            node: Some(node),
            lat: Some(lat),
            lon: Some(lon),
            hold_s: (until - now) as f32,
            label,
            reach: Some(reach),
            reach_far: Some(reach_far),
            visits: visits.filter(|v| v.n < v.of),
        },
    );
    // The last visit: the find's card after the scan's answer.
    if let (Some(f), Some(ScoreSlot(s)), false) = (game.finds.as_deref(), slot, ripe.is_empty()) {
        let finds = ripe.iter().filter_map(|&id| f.get(id)).collect();
        uncover_these(
            f,
            finds,
            *s,
            faction,
            &mut game.scores,
            &mut game.campaign,
            out,
            now,
        );
    }
}

pub(super) fn rate(game: &mut Game, c: &Ctx, conn: u64, node: i64, cats: &[String]) {
    let (now, rules) = (c.now, c.rules);
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((&faction, pos, _, Some(mut t), slot, motion)) = game.players.get_mut(*e) else {
        return;
    };
    if motion.locked(now) {
        send(
            out,
            &ServerMsg::Rate {
                ok: false,
                reason: Some("moving"),
                points: 0,
            },
        );
        return;
    }
    let reason = rate_check(
        cats,
        node,
        pos.0,
        &t,
        now,
        &game.node_by_id,
        &game.nodes,
        c.region,
        &game.campaign.questions,
    );
    let mut points = 0;
    if let Ok((categories, cell, at)) = &reason {
        t.last_rate = now;
        if t.counted {
            for category in categories {
                game.agg.rate(*at, category, t.pseudo, t.synthetic, now);
            }
        }
        if let Some(s) = slot {
            points = game.scores.rated(s.0);
            if rules.progression.enabled && points > 0 {
                game.scores
                    .add_xp(s.0, elements_shared::progression::Goal::Rating);
            }
            if let Some(ch) = game.challenges.as_deref_mut() {
                for ev in ch.on_rate(conn, *cell, now, &rules.progression, &mut game.scores) {
                    send_challenge(out, ev);
                }
            }
        }
        // A chapter that asks for moods: one per card, the chapter's badge too.
        let key = game
            .campaign
            .add(faction, crate::campaign::Goal::Moods, 1, now);
        if let (Some(key), Some(s)) = (key, slot) {
            game.scores.grant(s.0, &format!("chapter:{key}"));
        }
    }
    send(
        out,
        &ServerMsg::Rate {
            ok: reason.is_ok(),
            reason: reason.err(),
            points,
        },
    );
}

/// `q<id>.<n>`: answer `n` of the running question `id`, as an analytics
/// category, with where the question is asked (lon, lat, radius).
fn question_answer(
    cat: &str,
    questions: &[crate::campaign::Question],
) -> Option<(&'static str, Option<[f64; 2]>, f32)> {
    let (id, n) = cat.strip_prefix('q')?.split_once('.')?;
    let (id, n): (i64, usize) = (id.parse().ok()?, n.parse().ok()?);
    let q = questions.iter().find(|q| q.id == id)?;
    (n < q.answers.as_array()?.len())
        .then(|| (crate::analytics::intern(cat), q.at, q.radius_m as f32))
}

/// At most this many answers in one card (three pairs, the tags, the city's question).
const ANSWERS_MAX: usize = 9;

/// One card's answers: each a known category or an answer to a running city
/// question (one per question), the player near the junction (and in the
/// question's area), not too soon after the last card.
#[allow(clippy::too_many_arguments)]
fn rate_check(
    cats: &[String],
    node: i64,
    pos: Vec3,
    t: &Tracked,
    now: f64,
    node_by_id: &NodeById,
    nodes: &Query<(&GeoNode, &mut ElementState), Without<Player>>,
    region: &RegionInfo,
    questions: &[crate::campaign::Question],
) -> Result<(Vec<&'static str>, u64, Vec2), &'static str> {
    if cats.is_empty() || cats.len() > ANSWERS_MAX {
        return Err("category");
    }
    let mut out: Vec<&'static str> = Vec::new();
    let mut asked: Vec<Option<[f64; 2]>> = Vec::new();
    let mut seen_q: Vec<&str> = Vec::new();
    for cat in cats {
        let category = match CATEGORIES.iter().find(|c| **c == cat) {
            Some(c) => *c,
            None => {
                let (c, at, r) = question_answer(cat, questions).ok_or("category")?;
                // One answer per question.
                let q = cat.split_once('.').map_or("", |(q, _)| q);
                if seen_q.contains(&q) {
                    return Err("category");
                }
                seen_q.push(q);
                if let Some([lon, lat]) = at {
                    let p = project_enu(lat, lon, region.centroid_lat, region.centroid_lon);
                    if p.distance(pos) > r {
                        return Err("range");
                    }
                }
                asked.push(at);
                c
            }
        };
        if !out.contains(&category) {
            out.push(category);
        }
    }
    if now - t.last_rate < RATE_COOLDOWN_S {
        return Err("cooldown");
    }
    let (g, _) = node_by_id
        .get(&node)
        .and_then(|&e| nodes.get(e).ok())
        .ok_or("unknown")?;
    let p = project_enu(g.lat, g.lon, region.centroid_lat, region.centroid_lon);
    if p.distance(pos) > RATE_RADIUS_M {
        return Err("range");
    }
    Ok((
        out,
        crate::analytics::mood_cell(g.lat, g.lon),
        Vec2::new(p.x, p.z),
    ))
}

/// Count in the analytics for the city, or not (objection, Art. 21 GDPR).
pub(super) fn stats(game: &mut Game, c: &Ctx, conn: u64, on: bool) {
    let Some(&(e, _)) = game.clients.0.get(&conn) else {
        return;
    };
    if let Ok((.., Some(mut t), slot, _)) = game.players.get_mut(e) {
        if t.counted && !on {
            game.agg.withdraw(t.pseudo);
            game.hotspots.withdraw(t.pseudo);
        }
        // Flagged players stay out (shadow ban).
        t.counted = on && !slot.is_some_and(|s| game.scores.shadowed(s.0, c.now));
    }
}

pub(super) fn profile(game: &mut Game, conn: u64, age: Option<String>, local: Option<bool>) {
    let Some(&(e, _)) = game.clients.0.get(&conn) else {
        return;
    };
    if let Ok((.., Some(mut t), _, _)) = game.players.get_mut(e) {
        t.profile = Profile::parse(age.as_deref(), local);
    }
}

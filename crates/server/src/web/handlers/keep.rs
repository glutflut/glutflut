//! Permanent sources (`keep.rs`): place, move or top up, redeem a ticket,
//! free slots without their tickets.

use bevy::prelude::*;

use elements_shared::prelude::*;
use elements_shared::rules::Rules;

use crate::sim::{ElementSource, SourceKind};
use crate::web::{send, ServerMsg};

use super::{Ctx, Game};

pub(super) fn keep(game: &mut Game, c: &Ctx, conn: u64, node: i64, ticket: Option<String>) {
    let (now, region, rules) = (c.now, c.region, c.rules);
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((&faction, pos, mut cd, _, slot, motion)) = game.players.get_mut(*e) else {
        return;
    };
    let reply = |ok: bool, reason: Option<&'static str>, ticket, topup, wait, keys: Vec<String>| {
        send(
            out,
            &ServerMsg::Keep {
                node,
                ok,
                reason,
                ticket,
                topup,
                wait,
                keys: (!keys.is_empty()).then_some(keys),
            },
        )
    };
    let player = slot
        .and_then(|s| game.scores.get(s.0))
        .map(|r| r.id)
        .filter(|_| game.keeps.enabled());
    let Some(player) = player else {
        reply(false, Some("off"), None, false, 0.0, Vec::new());
        return;
    };
    // The player's strength now (level; new identities half): placing
    // and topping up set it, not the claim it came from.
    let mult = slot.filter(|_| rules.progression.enabled).map_or(1.0, |s| {
        rules.progression.strength_factor(game.scores.xp(s.0).1)
    }) * if motion.full_strength() {
        1.0
    } else {
        crate::motion::NEW_STRENGTH
    };
    if motion.locked(now) {
        reply(
            false,
            Some("moving"),
            None,
            false,
            motion.lock_left(now),
            Vec::new(),
        );
        return;
    }
    let at = |g: &GeoNode| {
        let w = project_enu(g.lat, g.lon, region.centroid_lat, region.centroid_lon);
        Vec2::new(w.x, w.z)
    };
    let Some(&ent) = game.node_by_id.get(&node) else {
        reply(false, Some("unknown"), None, false, 0.0, Vec::new());
        return;
    };
    let Ok((g, src)) = game.sources.get(ent) else {
        reply(false, Some("notclaim"), None, false, 0.0, Vec::new());
        return;
    };
    let here = at(g);
    let finds = game.finds.as_deref();
    let emblem_at = |slot, won, sources: &_, scores: &_, campaign: &crate::campaign::Campaign| {
        let near = finds.map_or_else(Vec::new, |f| {
            f.near(here, rules.keep.emblem_m, &campaign.running(now), now)
        });
        free_emblem(rules, &near, slot, node, won, sources, scores)
    };
    if here.distance(Vec2::new(pos.0.x, pos.0.z)) > rules.claim_radius_m {
        reply(false, Some("range"), None, false, 0.0, Vec::new());
        return;
    }
    let hashes = ticket.as_deref().and_then(crate::keep::hashes);
    if src.kind == SourceKind::Keep {
        // Top-up: only with this source's ticket.
        let Some(mut k) = game
            .keep_info
            .get_mut(ent)
            .ok()
            .filter(|k| hashes.is_some_and(|h| h.0 == k.1.ticket))
        else {
            reply(false, Some("notyours"), None, false, 0.0, Vec::new());
            return;
        };
        if cd.0 > 0.0 {
            reply(false, Some("cooldown"), None, false, cd.0, Vec::new());
            return;
        }
        k.1.wear = 0.0;
        let kh = k.1.ticket;
        let had = k.1.emblem;
        // Without one: a free emblem near here.
        let emblem = match slot {
            Some(s) if had == 0 => emblem_at(s.0, 0, &game.sources, &game.scores, &game.campaign),
            _ => had,
        };
        if let Ok((_, mut k)) = game.keep_info.get_mut(ent) {
            k.emblem = emblem;
            if had == 0 && emblem != 0 {
                k.emblem_day = Some(game.keeps.today(now));
            }
        }
        if let Ok((_, mut s)) = game.sources.get_mut(ent) {
            s.top_up(mult);
            s.emblem = emblem;
        }
        cd.0 = rules.claim_cooldown_s;
        game.keeps.dirty = true;
        // A link key, at most one per `link_key_every_s` and up to `link_keys` unused.
        let lk = &rules.keep;
        let keys = if lk.link
            && lk.link_keys > 0
            && game.keeps.open_link_keys(&kh, now) < lk.link_keys as usize
            && !game
                .keeps
                .made_since(&kh, "link", now - f64::from(lk.link_key_every_s))
        {
            game.keeps.mint_link_keys(&kh, 1, now, lk.link_key_days)
        } else {
            Vec::new()
        };
        reply(true, None, None, true, cd.0, keys);
        return;
    }
    // Placing: the player's own claim, of their side, not natural.
    if src.kind != SourceKind::Claim
        || src.life.is_none()
        || src.faction != faction
        || src.by != slot.map(|s| s.0)
        || game.naturals.contains(ent)
    {
        reply(false, Some("notclaim"), None, false, 0.0, Vec::new());
        return;
    }
    let gap = rules.keep.gap_m;
    // Natural sources count even while claimed.
    let crowded = game.naturals.iter().any(|ng| at(ng).distance(here) < gap)
        || game.sources.iter().any(|(og, os)| {
            og.id != node && os.kind == SourceKind::Keep && at(og).distance(here) < gap
        });
    if crowded {
        reply(false, Some("near"), None, false, 0.0, Vec::new());
        return;
    }
    // Moving: give up the source of the ticket sent (one of the player's).
    // Placing: only with a free slot (more by level).
    let level = slot
        .filter(|_| rules.progression.enabled)
        .map_or(1, |s| game.scores.xp(s.0).1);
    let mine = game.keeps.slots(&player);
    let moving = hashes.filter(|h| mine.contains(&h.1));
    if moving.is_none() && mine.len() as u32 >= rules.keep.allowed(level) {
        reply(false, Some("slot"), None, false, 0.0, Vec::new());
        return;
    }
    let share = rules.keep.paid_share(game.keeps.used(&player));
    // Moving takes the tag line and the look along.
    let (mut motto, mut look) = (0u16, 0u16);
    if let Some((h1, h2)) = moving {
        let old = game
            .keep_info
            .iter()
            .find(|(_, k)| k.ticket == h1)
            .map(|(oe, k)| (oe, *k));
        let pts = match old {
            Some((oe, k)) => {
                (motto, look) = game
                    .sources
                    .get(oe)
                    .map_or((0, 0), |(_, s)| (s.motto, s.look));
                if let Some(p) = k.link {
                    unlink(&mut game.keep_info, &mut game.sources, &mut game.keeps, &p);
                }
                game.commands
                    .entity(oe)
                    .remove::<crate::keep::KeepInfo>()
                    .remove::<ElementSource>();
                crate::keep::pays(k.points, share).0
            }
            None => game
                .keeps
                .pot_take(&h1)
                .map_or(0, |f| crate::keep::pays(f.points as f32, share).0),
        };
        if pts > 0 {
            if let Some(s) = slot {
                game.scores.pay_out(s.0, pts);
            }
        }
        game.keeps.clear_slot_if(&player, &h2);
    }
    let won = game.sources.get(ent).map_or(0, |(_, s)| s.emblem);
    let emblem = slot.map_or(0, |s| {
        emblem_at(s.0, won, &game.sources, &game.scores, &game.campaign)
    });
    let (t, h1, h2) = crate::keep::new_ticket();
    if let Some((from, _)) = moving {
        game.keeps.image_moved(&from, h1);
    }
    if let Ok((_, mut s)) = game.sources.get_mut(ent) {
        // Still building up: the rest of it, then full from now on.
        let rest = (s.ramp - s.built).max(0.0);
        s.kind = SourceKind::Keep;
        s.life = Some(f32::INFINITY);
        s.by = None;
        s.newcomer = false;
        s.mult = mult;
        s.age = 0.0;
        s.ramp = rest;
        s.built = 0.0;
        s.motto = motto;
        s.look = look;
        s.emblem = emblem;
    }
    game.commands.entity(ent).insert(crate::keep::KeepInfo {
        ticket: h1,
        wear: 0.0,
        points: 0.0,
        emblem,
        emblem_day: (emblem != 0).then(|| game.keeps.today(now)),
        link: None,
        boosted: 0.0,
    });
    game.keeps.add_slot(player, h2);
    // Link keys it comes with (one, a second by chance and level).
    let keys = if rules.keep.link {
        let n = rules.keep.start_keys(level, rand::random::<f32>());
        game.keeps
            .mint_link_keys(&h1, n, now, rules.keep.link_key_days)
    } else {
        Vec::new()
    };
    // Debug only: a permanent source is a place (log privacy).
    debug!(node, ?faction, "permanent source placed");
    reply(true, None, Some(t), false, cd.0, keys);
}

/// The emblem for a permanent source at `at` (`[keep] emblem_m`): the one won
/// with the claim, else of the nearest find there the player has uncovered.
/// Each is carried once: none that another source has.
fn free_emblem(
    rules: &Rules,
    near: &[&crate::finds::Find],
    slot: u32,
    node: i64,
    won: i64,
    sources: &Query<(&GeoNode, &mut ElementSource)>,
    scores: &crate::score::Scores,
) -> i64 {
    if rules.keep.emblem_m <= 0.0 {
        return 0;
    }
    let free = |id: i64| {
        !sources
            .iter()
            .any(|(g, s)| g.id != node && s.kind == SourceKind::Keep && s.emblem == id)
    };
    if won != 0 && free(won) {
        return won;
    }
    let known = scores.finds(slot).map(|k| k.1).unwrap_or_default();
    near.iter()
        .map(|f| f.id)
        .find(|id| known.contains(id) && free(*id))
        .unwrap_or(0)
}

/// Clear the link of the source with ticket hash `h` (its partner went).
fn unlink(
    keep_info: &mut Query<(Entity, &mut crate::keep::KeepInfo)>,
    sources: &mut Query<(&GeoNode, &mut ElementSource)>,
    keeps: &mut crate::keep::Keeps,
    h: &crate::keep::Hash,
) {
    if let Some((e, mut k)) = keep_info.iter_mut().find(|(_, k)| k.ticket == *h) {
        k.link = None;
        if let Ok((_, mut s)) = sources.get_mut(e) {
            s.linked = false;
        }
        keeps.dirty = true;
    }
}

/// Link two own permanent sources (`[keep] link`), or unlink one (`to`
/// none). Both tickets prove ownership; a source has one partner at most.
/// With link keys (`[keep] link_keys`) a link needs the player at `node`
/// and takes `key`, an unused link key of `to`; unlinking is free.
#[allow(clippy::too_many_arguments)]
pub(super) fn link(
    game: &mut Game,
    c: &Ctx,
    conn: u64,
    node: i64,
    ticket: &str,
    to: Option<i64>,
    to_ticket: Option<&str>,
    key: Option<&str>,
) {
    let Some((pe, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let (pe, out) = (*pe, out.clone());
    let reply = |ok: bool, reason: Option<&'static str>| {
        send(&out, &ServerMsg::Link { node, ok, reason });
    };
    if !game.keeps.enabled() || !c.rules.keep.link {
        return reply(false, Some("off"));
    }
    // An own permanent source: its ticket's hash on the node's KeepInfo.
    let own = |game: &Game, node: i64, ticket: &str| -> Option<(Entity, crate::keep::Hash)> {
        let h = crate::keep::hashes(ticket)?.0;
        let &e = game.node_by_id.get(&node)?;
        let (_, k) = game.keep_info.get(e).ok()?;
        (k.ticket == h
            && game
                .sources
                .get(e)
                .is_ok_and(|(_, s)| s.kind == SourceKind::Keep))
        .then_some((e, h))
    };
    let Some((a, ha)) = own(game, node, ticket) else {
        return reply(false, Some("notyours"));
    };
    let Some(to) = to else {
        // Unlink: both ends.
        let partner = game.keep_info.get(a).ok().and_then(|(_, k)| k.link);
        if let Some(p) = partner {
            unlink(&mut game.keep_info, &mut game.sources, &mut game.keeps, &p);
        }
        unlink(&mut game.keep_info, &mut game.sources, &mut game.keeps, &ha);
        return reply(true, None);
    };
    if to == node {
        return reply(false, Some("same"));
    }
    let Some((b, hb)) = to_ticket.and_then(|t| own(game, to, t)) else {
        return reply(false, Some("notyours"));
    };
    if c.rules.keep.link_keys > 0 {
        // Standing at `node`, with a key of `to`.
        let here = game.players.get(pe).ok().map(|p| p.1 .0);
        let at_a = game
            .sources
            .get(a)
            .ok()
            .zip(here)
            .is_some_and(|((g, _), pos)| {
                let w = project_enu(g.lat, g.lon, c.region.centroid_lat, c.region.centroid_lon);
                Vec2::new(w.x, w.z).distance(Vec2::new(pos.x, pos.z)) <= c.rules.claim_radius_m
            });
        if !at_a {
            return reply(false, Some("range"));
        }
        let kh = key.and_then(crate::keep::hashes).map(|h| h.0);
        if !kh.is_some_and(|kh| game.keeps.take_link_key(&kh, &hb, c.now)) {
            return reply(false, Some("nokey"));
        }
    }
    // Earlier partners of either end lose their link.
    for e in [a, b] {
        if let Some(p) = game.keep_info.get(e).ok().and_then(|(_, k)| k.link) {
            if p != ha && p != hb {
                unlink(&mut game.keep_info, &mut game.sources, &mut game.keeps, &p);
            }
        }
    }
    for (e, other) in [(a, hb), (b, ha)] {
        if let Ok((_, mut k)) = game.keep_info.get_mut(e) {
            k.link = Some(other);
        }
        if let Ok((_, mut s)) = game.sources.get_mut(e) {
            s.linked = true;
        }
    }
    game.keeps.dirty = true;
    reply(true, None);
}

/// A key to the own permanent source at `node` for someone else (`[keep]
/// gift_*`): one per source and `gift_every_days`; only its hash is kept.
pub(super) fn gift(game: &mut Game, c: &Ctx, conn: u64, node: i64, ticket: &str) {
    let Some((_, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let out = out.clone();
    let reply = |ok: bool, key: Option<String>, reason: Option<&'static str>| {
        send(
            &out,
            &ServerMsg::Gift {
                node,
                ok,
                key,
                reason,
            },
        );
    };
    let r = &c.rules.keep;
    if !game.keeps.enabled() || !r.link || r.gift_uses == 0 {
        return reply(false, None, Some("off"));
    }
    let own = crate::keep::hashes(ticket).and_then(|(h, _)| {
        let &e = game.node_by_id.get(&node)?;
        let (_, k) = game.keep_info.get(e).ok()?;
        (k.ticket == h
            && game
                .sources
                .get(e)
                .is_ok_and(|(_, s)| s.kind == SourceKind::Keep))
        .then_some(h)
    });
    let Some(h) = own else {
        return reply(false, None, Some("notyours"));
    };
    if game
        .keeps
        .made_since(&h, "gift", c.now - f64::from(r.gift_every_days) * 86_400.0)
    {
        return reply(false, None, Some("soon"));
    }
    let (key, kh, _) = crate::keep::new_ticket();
    game.keeps.add_key(
        kh,
        crate::keep::Key {
            keep: h,
            origin: "gift",
            uses: r.gift_uses,
            made: c.now,
            expires: c.now + f64::from(r.gift_days) * 86_400.0,
            ..Default::default()
        },
    );
    reply(true, Some(key), None);
}

pub(super) fn redeem(game: &mut Game, c: &Ctx, conn: u64, ticket: &str) {
    let now = c.now;
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let slot = game
        .players
        .get(*e)
        .ok()
        .and_then(|(.., s, _)| s.map(|s| s.0));
    let (Some(slot), Some((h1, h2))) = (slot, crate::keep::hashes(ticket)) else {
        return;
    };
    let Some(player) = game.scores.get(slot).map(|r| r.id) else {
        return;
    };
    if !game.keeps.enabled() || !game.keeps.redeem_ok(player, now) {
        return;
    }
    let (mut look, mut by, mut emblem) = (None, None, None);
    // Many sources share the income of a few (`[keep] paid`).
    let share = c.rules.keep.paid_share(game.keeps.used(&player));
    let image = game.keeps.image_state(&h1).filter(|_| c.rules.keep.images);
    let (state, node, pts) = if let Some(p) = game.keeps.pot_take(&h1) {
        game.keeps.clear_slot_if(&player, &h2);
        by = p.by;
        ("fallen", None, crate::keep::pays(p.points as f32, share).0)
    } else if let Some((ke, mut k)) = game.keep_info.iter_mut().find(|(_, k)| k.ticket == h1) {
        let (p, spent) = crate::keep::pays(k.points, share);
        k.points -= spent;
        let src = game.sources.get(ke).ok();
        look = src
            .filter(|(_, s)| s.kind == SourceKind::Keep)
            .map(|(g, s)| crate::keep::look(c.rules, s, k.wear, g.affinity));
        if c.rules.keep.emblem_m > 0.0 {
            emblem = src
                .and_then(|(_, s)| game.finds.as_ref()?.get(s.emblem))
                .map(|f| f.name.clone());
        }
        let id = src.map(|(g, _)| g.id);
        ("standing", id, p)
    } else {
        game.keeps.clear_slot_if(&player, &h2);
        ("gone", None, 0)
    };
    let points = game.scores.pay_out(slot, pts);
    send(
        out,
        &ServerMsg::Kept {
            ticket: ticket.to_string(),
            state,
            node,
            points,
            look,
            emblem,
            image,
            by,
        },
    );
}

/// Who carries the emblem of a find this player has uncovered: the side and
/// for how many days, not where. No answer where there are no emblems.
pub(super) fn emblem(game: &Game, c: &Ctx, conn: u64, find: i64) {
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    if c.rules.keep.emblem_m <= 0.0 || !game.keeps.enabled() {
        return;
    }
    let known = game
        .players
        .get(*e)
        .ok()
        .and_then(|(.., s, _)| s.and_then(|s| game.scores.finds(s.0)))
        .is_some_and(|(_, f)| f.contains(&find));
    let Some(f) = game
        .finds
        .as_ref()
        .and_then(|f| f.get(find))
        .filter(|_| known)
    else {
        return;
    };
    let held = game
        .sources
        .iter()
        .find(|(_, s)| s.kind == SourceKind::Keep && s.emblem == find);
    // Not playing now: nobody can get it, so it isn't "free".
    if held.is_none() && !f.on(&game.campaign.running(c.now), c.now) {
        return;
    }
    let days = held
        .and_then(|(g, _)| game.node_by_id.get(&g.id))
        .and_then(|e| game.keep_info.get(*e).ok())
        .and_then(|(_, k)| k.emblem_day)
        .map(|d| (game.keeps.today(c.now) - d).max(0) as u32);
    send(
        out,
        &ServerMsg::Emblem {
            find,
            faction: held.map(|(_, s)| s.faction.as_str()),
            days,
        },
    );
}

pub(super) fn release(game: &mut Game, c: &Ctx, conn: u64, tickets: &[String]) {
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let slot = game
        .players
        .get(*e)
        .ok()
        .and_then(|(.., s, _)| s.map(|s| s.0));
    let Some(player) = slot.and_then(|s| game.scores.get(s)).map(|r| r.id) else {
        return;
    };
    let known: Vec<crate::keep::Hash> = tickets
        .iter()
        .filter_map(|t| crate::keep::hashes(t).map(|h| h.1))
        .collect();
    let day = game.keeps.clock.day(c.now);
    let ok = game.keeps.enabled() && game.keeps.release(player, day, &known);
    send(out, &ServerMsg::Released { ok });
}

/// The permanent source at `node`, if `ticket` is its.
fn owned(game: &Game, node: i64, ticket: &str) -> Option<Entity> {
    let ent = *game.node_by_id.get(&node)?;
    let h = crate::keep::hashes(ticket)?;
    let (_, k) = game.keep_info.get(ent).ok()?;
    (k.ticket == h.0).then_some(ent)
}

/// A look for an own permanent source (`[keep] looks`), its parts unlocked by
/// the player's level (without levels: those of level 2) and badges.
pub(super) fn look(game: &mut Game, c: &Ctx, conn: u64, node: i64, ticket: &str, look: u16) {
    let rules = c.rules;
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((_, _, _, _, slot, _)) = game.players.get(*e) else {
        return;
    };
    let reply = |ok: bool, reason: Option<&'static str>| {
        send(out, &ServerMsg::Look { node, ok, reason });
    };
    if !game.keeps.enabled() || !rules.keep.looks {
        return reply(false, Some("off"));
    }
    let Some(ent) = owned(game, node, ticket) else {
        return reply(false, Some("notyours"));
    };
    let level = slot
        .filter(|_| rules.progression.enabled)
        .map_or(2, |s| game.scores.xp(s.0).1);
    let badges = slot.and_then(|s| game.scores.get(s.0)).map(|r| &r.badges);
    if !elements_shared::looks::allowed(
        look,
        level,
        badges.into_iter().flatten().map(String::as_str),
    ) {
        return reply(false, Some("locked"));
    }
    match game.sources.get_mut(ent) {
        Ok((_, mut s)) if s.kind == SourceKind::Keep => s.look = look,
        _ => return reply(false, Some("notyours")),
    }
    game.keeps.dirty = true;
    reply(true, None);
}

/// A tag line for an own permanent source (its ticket), unlocked by the
/// player's level (without levels: those of level 2) and badges.
pub(super) fn motto(
    game: &mut Game,
    c: &Ctx,
    conn: u64,
    node: i64,
    ticket: &str,
    motto: Option<&str>,
) {
    let rules = c.rules;
    let Some((e, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let Ok((&faction, _, _, _, slot, _)) = game.players.get(*e) else {
        return;
    };
    let reply = |ok: bool, reason: Option<&'static str>| {
        send(out, &ServerMsg::Motto { node, ok, reason });
    };
    if !game.keeps.enabled() {
        return reply(false, Some("off"));
    }
    let Some(ent) = owned(game, node, ticket) else {
        return reply(false, Some("notyours"));
    };
    let index = match motto {
        None => 0,
        Some(key) if key.starts_with("c-") => {
            // The city's phrases: anyone with a permanent source while the campaign runs.
            let n = elements_shared::mottos::parse(key);
            let ok = n.filter(|&i| {
                game.campaign.mottos.iter().any(|m| {
                    elements_shared::mottos::CITY_BASE + m.num == i
                        && m.side.is_none_or(|s| s == faction)
                })
            });
            let Some(i) = ok else {
                return reply(false, Some("locked"));
            };
            i
        }
        Some(key) => {
            let level = slot
                .filter(|_| rules.progression.enabled)
                .map_or(2, |s| game.scores.xp(s.0).1);
            let badges = slot.and_then(|s| game.scores.get(s.0)).map(|r| &r.badges);
            let ok = elements_shared::mottos::index(key).filter(|&i| {
                elements_shared::mottos::allowed(
                    i,
                    faction,
                    level,
                    badges.into_iter().flatten().map(String::as_str),
                )
            });
            let Some(i) = ok else {
                return reply(false, Some("locked"));
            };
            i
        }
    };
    if let Ok((_, mut s)) = game.sources.get_mut(ent) {
        if s.kind == SourceKind::Keep {
            s.motto = index;
            game.keeps.dirty = true;
            return reply(true, None);
        }
    }
    reply(false, Some("notyours"));
}

/// An image for an own permanent source (its ticket), to be approved before
/// others see it; none: remove it.
pub(super) fn image(
    game: &mut Game,
    c: &Ctx,
    conn: u64,
    node: i64,
    ticket: &str,
    image: Option<String>,
) {
    let Some((_, out)) = game.clients.0.get(&conn) else {
        return;
    };
    let reply = |ok: bool, reason: Option<&'static str>| {
        send(out, &ServerMsg::Image { node, ok, reason });
    };
    if !game.keeps.enabled() || (!c.rules.keep.images && image.is_some()) {
        return reply(false, Some("off"));
    }
    let keep = owned(game, node, ticket).and_then(|e| Some(game.keep_info.get(e).ok()?.1.ticket));
    let Some(keep) = keep else {
        return reply(false, Some("notyours"));
    };
    if game.keeps.set_image(keep, image, c.now) {
        reply(true, None);
    } else {
        reply(false, Some("soon"));
    }
}

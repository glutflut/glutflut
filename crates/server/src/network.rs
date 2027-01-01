//! Campaigns of many regions (`game.network_campaigns`), in a slot of their
//! own beside the region's chapter (`campaign.rs`): a claim counts for both,
//! neither stops the other, and levels and permanent sources don't start
//! again. Each region races for itself. Aimed like the notices
//! (`broadcasts.rs`), written by the admin page to each shard; a region's
//! editors can leave one out. Without the tables (V51) there are none. A child
//! module of the gateway.

use axum::extract::{Extension, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use elements_shared::prelude::Faction;

use super::broadcasts::{check_target, fill, tagged, Scope, IDS};
use super::editor::{
    audit_entity, bad, check_thread, clean_names, clean_story, per_day, threads_on, usual_thread,
    DAYS_MAX,
};
use super::maintenance::admin;
use super::{who, AppState, Client, RegionQ, Role};
use crate::campaign::{decide, Chapter, Goal, Net};

/// Regions with this tag stay out unless listed by name.
const OWN: &str = "own-campaigns";
/// Keys of chapters, badges and calendar entries: `net-<id>`.
const KEY: &str = "net-";
const GOALS: [&str; 4] = ["claims", "points", "thread", "threadtime"];

pub(crate) fn key(id: i64) -> String {
    format!("{KEY}{id}")
}

pub(super) fn id_of(key: &str) -> Option<i64> {
    key.strip_prefix(KEY)?.parse().ok()
}

/// Are the tables there (V51)?
pub(super) fn ready(c: &mut postgres::Client) -> Result<bool, postgres::Error> {
    Ok(
        c.query_one("SELECT to_regclass('game.network_out') IS NOT NULL", &[])?
            .get(0),
    )
}

/// A region, as far as aiming needs it.
struct Place {
    slug: String,
    tags: Vec<String>,
    indoor: bool,
}

/// Active regions of this shard, or only `region`.
fn places(
    c: &mut postgres::Client,
    shard: &str,
    region: Option<&str>,
) -> Result<Vec<Place>, postgres::Error> {
    let mut halls = std::collections::HashMap::new();
    Ok(c.query(
        "SELECT slug, rules, ARRAY(SELECT tag FROM ops.region_tags t WHERE t.region = slug) \
         FROM geo.regions WHERE active AND CASE WHEN $2::text IS NULL THEN shard = $1 ELSE slug = $2 END",
        &[&shard, &region],
    )?
    .iter()
    .map(|r| {
        let rules: Option<String> = r.get(1);
        let indoor = *halls
            .entry(rules.clone())
            .or_insert_with(|| crate::actions::load_rules(rules.as_deref()).indoor.enabled);
        Place {
            slug: r.get(0),
            tags: r.get(2),
            indoor,
        }
    })
    .collect())
}

/// Listed regions always; halls and regions with campaigns of their own
/// (`OWN`) only then, or a hall by a tag.
fn aimed(scope: &str, regions: &[String], tags: &[String], p: &Place) -> bool {
    match scope {
        "regions" => regions.contains(&p.slug),
        _ if p.tags.iter().any(|t| t == OWN) => false,
        "tags" => tagged(tags, &p.tags, || p.indoor),
        _ => !p.indoor,
    }
}

/// A side's target: a fifth more than it does anyway, at least the campaign's.
fn target(
    c: &mut postgres::Client,
    region: &str,
    goal: &str,
    least: i32,
    days: f64,
) -> Result<i32, postgres::Error> {
    let usual = match goal {
        "thread" => usual_thread(c, region)?,
        // Minutes: the same everywhere.
        "threadtime" => 0.0,
        _ => per_day(c, region, goal)? * days,
    };
    let usual = (usual * 1.2).ceil();
    Ok(least.max(usual.min(1e6) as i32))
}

/// The region's campaign running now, else the next one; and the winners of
/// those over.
#[allow(clippy::type_complexity)]
pub(crate) fn load(
    c: &mut postgres::Client,
    region: &str,
) -> Result<(Option<Net>, Vec<(String, Faction)>), postgres::Error> {
    if !ready(c)? {
        return Ok((None, Vec::new()));
    }
    let past = c
        .query(
            "SELECT n.id, p.target, p.fire, p.water, extract(epoch FROM p.fire_at)::float8, \
               extract(epoch FROM p.water_at)::float8 \
             FROM game.network_campaigns n JOIN game.network_progress p USING (id) \
             WHERE p.region = $1 AND n.status = 'published' AND n.ends <= now() \
               AND NOT EXISTS (SELECT 1 FROM game.network_out o WHERE o.id = n.id AND o.region = $1)",
            &[&region],
        )?
        .iter()
        .filter_map(|r| {
            let t = i64::from(r.get::<_, i32>(1));
            let w = decide([r.get(2), r.get(3)], [r.get(4), r.get(5)], [t; 2], true)?;
            Some((key(r.get(0)), w))
        })
        .collect();
    let rows = c.query(
        "SELECT id, scope, regions, tags, names::text, story::text, goal, target, \
           extract(epoch FROM starts)::float8, extract(epoch FROM ends)::float8, starts <= now(), \
           (to_jsonb(n)->>'thread_m')::int \
         FROM game.network_campaigns n WHERE status = 'published' AND mode = 'each' AND ends > now() \
           AND NOT EXISTS (SELECT 1 FROM game.network_out o WHERE o.id = n.id AND o.region = $1) \
         ORDER BY starts, id",
        &[&region],
    )?;
    if rows.is_empty() {
        return Ok((None, past));
    }
    let Some(place) = places(c, "", Some(region))?.pop() else {
        return Ok((None, past));
    };
    let Some(r) = rows.iter().find(|r| {
        aimed(
            r.get(1),
            &r.get::<_, Vec<_>>(2),
            &r.get::<_, Vec<_>>(3),
            &place,
        )
    }) else {
        return Ok((None, past));
    };
    let (id, goal, starts, ends): (i64, &str, f64, f64) = (r.get(0), r.get(6), r.get(8), r.get(9));
    let Some(kind) = Goal::parse(goal) else {
        return Ok((None, past));
    };
    let race = |c: &mut postgres::Client| {
        c.query_opt(
            "SELECT target, fire, water, extract(epoch FROM fire_at)::float8, \
               extract(epoch FROM water_at)::float8 \
             FROM game.network_progress WHERE id = $1 AND region = $2",
            &[&id, &region],
        )
    };
    let mut have = race(c)?;
    let mut goal_at = 0;
    if have.is_none() {
        goal_at = target(c, region, goal, r.get(7), (ends - starts) / 86_400.0)?;
        // Fixed from the start on: what it takes must not move during the race.
        if r.get(10) {
            c.execute(
                "INSERT INTO game.network_progress (id, region, target) VALUES ($1, $2, $3) \
                 ON CONFLICT DO NOTHING",
                &[&id, &region, &goal_at],
            )?;
            have = race(c)?;
        }
    }
    let (mut progress, mut reached) = ([0; 2], [None; 2]);
    if let Some(p) = &have {
        goal_at = p.get(0);
        progress = [p.get(1), p.get(2)];
        reached = [p.get(3), p.get(4)];
    }
    let text = |i: usize| -> Value {
        r.get::<_, Option<&str>>(i)
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or(Value::Null)
    };
    let chapter = Chapter {
        key: key(id),
        campaign: key(id),
        names: fill(text(4)),
        starts,
        ends,
        goal: kind,
        target: i64::from(goal_at),
        target_water: i64::from(goal_at),
        thread_m: r.get(11),
        kind: None,
        nodes: Vec::new(),
        at: Vec::new(),
        story: fill(text(5)),
    };
    Ok((
        Some(Net {
            id,
            chapter,
            progress,
            reached,
        }),
        past,
    ))
}

/// A region's race, as it stands now (never less than stored).
pub(crate) fn save(c: &mut postgres::Client, region: &str, n: &Net) -> Result<(), postgres::Error> {
    // Deleted meanwhile: nothing to count for.
    c.execute(
        "INSERT INTO game.network_progress AS p (id, region, target, fire, water, fire_at, water_at) \
         SELECT id, $2, $3, $4, $5, to_timestamp($6), to_timestamp($7) \
         FROM game.network_campaigns WHERE id = $1 \
         ON CONFLICT (id, region) DO UPDATE SET \
           fire = greatest(p.fire, EXCLUDED.fire), water = greatest(p.water, EXCLUDED.water), \
           fire_at = coalesce(p.fire_at, EXCLUDED.fire_at), \
           water_at = coalesce(p.water_at, EXCLUDED.water_at)",
        &[
            &n.id,
            &region,
            &(n.chapter.target as i32),
            &n.progress[0],
            &n.progress[1],
            &n.reached[0],
            &n.reached[1],
        ],
    )?;
    Ok(())
}

/// For the chronicle: those the region raced in, newest first, and the next one.
pub(super) fn chronicle(
    c: &mut postgres::Client,
    region: &str,
    now: f64,
) -> Result<Vec<Value>, postgres::Error> {
    if !ready(c)? {
        return Ok(Vec::new());
    }
    let (next, _) = load(c, region)?;
    let rows = c.query(
        "SELECT n.id, n.names::text, n.story::text, n.goal, p.target, p.fire, p.water, \
           extract(epoch FROM n.starts)::float8, extract(epoch FROM n.ends)::float8, \
           extract(epoch FROM p.fire_at)::float8, extract(epoch FROM p.water_at)::float8, \
           (to_jsonb(n)->>'thread_m')::int \
         FROM game.network_campaigns n JOIN game.network_progress p USING (id) \
         WHERE p.region = $1 AND n.status = 'published' \
           AND NOT EXISTS (SELECT 1 FROM game.network_out o WHERE o.id = n.id AND o.region = $1) \
         ORDER BY n.starts DESC",
        &[&region],
    )?;
    let entry = |key: String, names: Value, story: Value, goal: Value, race: Value| {
        let mut ch = json!({ "key": key, "names": names, "story": story, "goal": goal });
        ch.as_object_mut()
            .unwrap()
            .extend(race.as_object().unwrap().clone());
        json!({ "campaign": ch["key"], "network": true, "chapters": [ch] })
    };
    let text = |s: Option<&str>| {
        fill(
            s.and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default(),
        )
    };
    let mut out: Vec<Value> = rows
        .iter()
        .map(|r| {
            let (t, progress) = (i64::from(r.get::<_, i32>(4)), [r.get(5), r.get(6)]);
            let (starts, ends): (f64, f64) = (r.get(7), r.get(8));
            let winner = decide(progress, [r.get(9), r.get(10)], [t; 2], now >= ends);
            let race = json!({
                "starts": starts, "ends": ends, "target": t, "target_water": t,
                "fire": progress[0], "water": progress[1],
                "state": if now >= ends { "over" } else { "live" },
                "winner": winner.map(Faction::as_str), "thread_m": r.get::<_, Option<i32>>(11),
            });
            let goal = json!(r.get::<_, &str>(3));
            entry(key(r.get(0)), text(r.get(1)), text(r.get(2)), goal, race)
        })
        .collect();
    if let Some(n) = next.filter(|n| n.chapter.starts > now) {
        let c = n.chapter;
        let race = json!({
            "starts": c.starts, "ends": c.ends, "target": c.target, "target_water": c.target,
            "fire": 0, "water": 0, "state": "soon", "winner": null, "thread_m": c.thread_m,
        });
        out.push(entry(c.key, c.names, c.story, json!(c.goal), race));
    }
    Ok(out)
}

// --- admin page -------------------------------------------------------------

#[derive(Deserialize, Debug)]
struct Put {
    id: i64,
    scope: Scope,
    #[serde(default)]
    regions: Vec<String>,
    #[serde(default)]
    tags: Vec<String>,
    names: Value,
    #[serde(default)]
    story: Value,
    goal: String,
    target: i32,
    #[serde(default)]
    thread_m: Option<i32>,
    starts: f64,
    ends: f64,
    #[serde(default)]
    publish: bool,
}

#[derive(Deserialize, Debug)]
#[serde(untagged)]
enum Change {
    Delete { delete: i64 },
    Put(Box<Put>),
}

/// The stored one with the same id.
struct Old {
    published: bool,
    scope: String,
    regions: Vec<String>,
    tags: Vec<String>,
    goal: String,
    target: i32,
    thread_m: Option<i32>,
    starts: f64,
    ends: f64,
}

/// Checked and cleaned; `old`: as stored here, if it is.
fn check(mut p: Put, old: Option<&Old>, now: f64) -> Result<Put, &'static str> {
    if !IDS.contains(&p.id) {
        return Err("id: 2^40 to 2^53");
    }
    check_target(p.scope, &mut p.regions, &mut p.tags)?;
    p.names = clean_names(&p.names, "de")?;
    if p.names.get("en").is_none() {
        return Err("title and text in English are required");
    }
    p.story = clean_story(&p.story)?;
    if !p.story.is_null() && p.story.get("en").is_none() {
        return Err("a story needs its English text");
    }
    if !GOALS.contains(&p.goal.as_str()) {
        return Err("unknown goal");
    }
    p.thread_m = check_thread(&p.goal, p.thread_m)?;
    if !(1..=1_000_000).contains(&p.target) {
        return Err("target: 1 to 1,000,000");
    }
    if !(p.starts.is_finite() && p.ends.is_finite()) || p.ends <= p.starts {
        return Err("ends before it starts");
    }
    if (p.ends - p.starts) / 86_400.0 > DAYS_MAX {
        return Err("at most 31 days");
    }
    p.publish |= old.is_some_and(|o| o.published);
    match old.filter(|o| o.published && o.starts <= now) {
        Some(o) => {
            let same = o.scope == p.scope.as_str()
                && o.regions == p.regions
                && o.tags == p.tags
                && o.goal == p.goal
                && o.target == p.target
                && o.thread_m == p.thread_m
                && (o.starts - p.starts).abs() < 1.0
                && (o.ends - p.ends).abs() < 1.0;
            if !same {
                return Err("started: only the texts can change");
            }
        }
        None if p.starts < now - 300.0 => return Err("starts in the past"),
        None => {}
    }
    Ok(p)
}

const NO_TABLES: &str = "the database lacks migration V51";

/// `GET /api/ops/network` (admin for all regions): this shard's campaigns of
/// many regions, newest first, with what happened here: `played` regions,
/// totals per side, `out` the regions whose editors left.
pub(super) async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Extension(c): Extension<Client>,
) -> Response {
    if admin(&s, c, &headers).await.is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let st = s.clone();
    let items = tokio::task::spawn_blocking(move || {
        st.with_db(|db| {
            if !ready(db)? {
                return Ok(Vec::new());
            }
            Ok(db
                .query(
                    "SELECT id, scope, regions, tags, names::text, story::text, goal, target, \
                       extract(epoch FROM starts)::float8, extract(epoch FROM ends)::float8, status, created_by, \
                       (SELECT count(*) FROM game.network_progress p WHERE p.id = n.id AND p.fire + p.water > 0), \
                       (SELECT coalesce(sum(fire), 0)::int8 FROM game.network_progress p WHERE p.id = n.id), \
                       (SELECT coalesce(sum(water), 0)::int8 FROM game.network_progress p WHERE p.id = n.id), \
                       ARRAY(SELECT region FROM game.network_out o WHERE o.id = n.id ORDER BY 1), \
                       (to_jsonb(n)->>'thread_m')::int \
                     FROM game.network_campaigns n ORDER BY starts DESC, id DESC LIMIT 100",
                    &[],
                )?
                .iter()
                .map(|r| {
                    let text = |i: usize| {
                        r.get::<_, Option<&str>>(i)
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    };
                    json!({
                        "id": r.get::<_, i64>(0),
                        "scope": r.get::<_, &str>(1),
                        "regions": r.get::<_, Vec<String>>(2),
                        "tags": r.get::<_, Vec<String>>(3),
                        "names": text(4),
                        "story": text(5),
                        "goal": r.get::<_, &str>(6),
                        "target": r.get::<_, i32>(7),
                        "starts": r.get::<_, f64>(8),
                        "ends": r.get::<_, f64>(9),
                        "status": r.get::<_, &str>(10),
                        "by": r.get::<_, &str>(11),
                        "played": r.get::<_, i64>(12),
                        "fire": r.get::<_, i64>(13),
                        "water": r.get::<_, i64>(14),
                        "out": r.get::<_, Vec<String>>(15),
                        "thread_m": r.get::<_, Option<i32>>(16),
                    })
                })
                .collect::<Vec<_>>())
        })
    })
    .await
    .ok()
    .flatten();
    match items {
        Some(items) => Json(json!({ "shard": s.host.shard(), "items": items })).into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

/// `POST /api/ops/network` (admin for all regions), JSON in a text body: one
/// campaign (new or changed; published ones stay so, started ones only change
/// their texts), or `{delete: id}`, which also drops its results.
pub(super) async fn change(
    State(s): State<AppState>,
    headers: HeaderMap,
    Extension(c): Extension<Client>,
    body: String,
) -> Response {
    let Some(by) = admin(&s, c, &headers).await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Ok(ch) = serde_json::from_str::<Change>(&body) else {
        let e = "body: {id, scope, names, goal, target, starts, ends, …} or {delete: id}";
        return (StatusCode::BAD_REQUEST, e).into_response();
    };
    let shard = s.host.shard().to_string();
    let out = tokio::task::spawn_blocking(move || {
        s.with_db(|db| {
            if !ready(db)? {
                return Ok(Err(NO_TABLES));
            }
            let p = match ch {
                Change::Delete { delete } => {
                    let mut t = db.transaction()?;
                    let n = t.execute("DELETE FROM game.network_campaigns WHERE id = $1", &[&delete])?;
                    if n > 0 {
                        audit_entity(&mut t, &format!("network {delete}"), "delete", &by, Value::Null)?;
                    }
                    t.commit()?;
                    return Ok(Ok(delete));
                }
                Change::Put(p) => *p,
            };
            let old = db
                .query_opt(
                    "SELECT status = 'published', scope, regions, tags, goal, target, \
                       extract(epoch FROM starts)::float8, extract(epoch FROM ends)::float8, \
                       (to_jsonb(n)->>'thread_m')::int \
                     FROM game.network_campaigns n WHERE id = $1",
                    &[&p.id],
                )?
                .map(|r| Old {
                    published: r.get(0),
                    scope: r.get(1),
                    regions: r.get(2),
                    tags: r.get(3),
                    goal: r.get(4),
                    target: r.get(5),
                    starts: r.get(6),
                    ends: r.get(7),
                    thread_m: r.get(8),
                });
            let p = match check(p, old.as_ref(), crate::analytics::now_s()) {
                Ok(p) => p,
                Err(e) => return Ok(Err(e)),
            };
            if let Err(e) = threads_on(&p.goal, None, p.starts) {
                return Ok(Err(e));
            }
            // One at a time per region.
            if p.publish {
                let others = db.query(
                    "SELECT scope, regions, tags FROM game.network_campaigns \
                     WHERE status = 'published' AND id <> $1 \
                       AND starts < to_timestamp($3) AND ends > to_timestamp($2)",
                    &[&p.id, &p.starts, &p.ends],
                )?;
                let here = if others.is_empty() {
                    Vec::new()
                } else {
                    places(db, &shard, None)?
                };
                let both = here.iter().any(|x| {
                    aimed(p.scope.as_str(), &p.regions, &p.tags, x)
                        && others.iter().any(|o| {
                            aimed(o.get(0), &o.get::<_, Vec<_>>(1), &o.get::<_, Vec<_>>(2), x)
                        })
                });
                if both {
                    return Ok(Err("overlaps another campaign of many regions"));
                }
            }
            let story = (!p.story.is_null()).then(|| p.story.to_string());
            let status = if p.publish { "published" } else { "draft" };
            let mut t = db.transaction()?;
            t.execute(
                "INSERT INTO game.network_campaigns \
                   (id, scope, regions, tags, names, story, goal, target, starts, ends, status, created_by, thread_m) \
                 VALUES ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, $7, $8, to_timestamp($9), to_timestamp($10), $11, $12, $13) \
                 ON CONFLICT (id) DO UPDATE SET scope = EXCLUDED.scope, regions = EXCLUDED.regions, \
                   tags = EXCLUDED.tags, names = EXCLUDED.names, story = EXCLUDED.story, goal = EXCLUDED.goal, \
                   target = EXCLUDED.target, starts = EXCLUDED.starts, ends = EXCLUDED.ends, status = EXCLUDED.status, thread_m = EXCLUDED.thread_m",
                &[
                    &p.id,
                    &p.scope.as_str(),
                    &p.regions,
                    &p.tags,
                    &p.names.to_string(),
                    &story,
                    &p.goal,
                    &p.target,
                    &p.starts,
                    &p.ends,
                    &status,
                    &by,
                    &p.thread_m,
                ],
            )?;
            let event = if p.publish { "publish" } else { "draft" };
            let what = json!({ "scope": p.scope, "regions": p.regions, "tags": p.tags, "names": p.names,
                "goal": p.goal, "target": p.target, "thread_m": p.thread_m, "starts": p.starts, "ends": p.ends });
            audit_entity(&mut t, &format!("network {}", p.id), event, &by, what)?;
            t.commit()?;
            Ok(Ok(p.id))
        })
    })
    .await
    .ok()
    .flatten();
    match out {
        Some(Ok(id)) => Json(json!({ "id": id })).into_response(),
        Some(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

// --- a region's editors -----------------------------------------------------

/// `GET /api/ops/network/region?region=` (editor): the published ones coming
/// up or running that aim at the region, with its target and whether it is out.
pub(super) async fn of_region(
    State(s): State<AppState>,
    Query(q): Query<RegionQ>,
    headers: HeaderMap,
    Extension(c): Extension<Client>,
) -> Response {
    let slug = match s.slug(q.region.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    if !who(&s, c, &headers).await.may(&slug, Role::Editor) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let items = tokio::task::spawn_blocking(move || {
        s.with_db(|db| {
            let mut out = Vec::new();
            if !ready(db)? {
                return Ok(out);
            }
            let Some(place) = places(db, "", Some(&slug))?.pop() else {
                return Ok(out);
            };
            let rows = db.query(
                "SELECT n.id, scope, regions, tags, names::text, goal, coalesce(p.target, n.target), \
                   extract(epoch FROM starts)::float8, extract(epoch FROM ends)::float8, p.id IS NOT NULL, \
                   EXISTS (SELECT 1 FROM game.network_out o WHERE o.id = n.id AND o.region = $1), \
                   (to_jsonb(n)->>'thread_m')::int \
                 FROM game.network_campaigns n \
                 LEFT JOIN game.network_progress p ON p.id = n.id AND p.region = $1 \
                 WHERE status = 'published' AND ends > now() ORDER BY starts",
                &[&slug],
            )?;
            for r in &rows {
                if !aimed(r.get(1), &r.get::<_, Vec<_>>(2), &r.get::<_, Vec<_>>(3), &place) {
                    continue;
                }
                let (goal, mut t, starts, ends): (&str, i32, f64, f64) =
                    (r.get(5), r.get(6), r.get(7), r.get(8));
                if !r.get::<_, bool>(9) {
                    t = target(db, &slug, goal, t, (ends - starts) / 86_400.0)?;
                }
                out.push(json!({
                    "id": r.get::<_, i64>(0),
                    "names": fill(serde_json::from_str(r.get(4)).unwrap_or_default()),
                    "goal": goal,
                    "target": t,
                    "starts": starts,
                    "ends": ends,
                    "out": r.get::<_, bool>(10),
                    "thread_m": r.get::<_, Option<i32>>(11),
                }));
            }
            Ok(out)
        })
    })
    .await
    .ok()
    .flatten();
    match items {
        Some(items) => Json(json!({ "items": items })).into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[derive(Deserialize)]
pub(super) struct Take {
    id: i64,
    out: bool,
}

/// `POST /api/ops/network/region?region=` (editor), `{id, out}`: the region
/// leaves a campaign or joins again; the server takes it within 5 minutes.
pub(super) async fn take(
    State(s): State<AppState>,
    Query(q): Query<RegionQ>,
    headers: HeaderMap,
    Extension(c): Extension<Client>,
    Json(req): Json<Take>,
) -> Response {
    let slug = match s.slug(q.region.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let w = who(&s, c, &headers).await;
    if !w.may(&slug, Role::Editor) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let by = w.label;
    let done = tokio::task::spawn_blocking(move || {
        s.with_db(|db| {
            if !ready(db)? {
                return Ok(false);
            }
            let mut t = db.transaction()?;
            let open = t.query_opt(
                "SELECT 1 FROM game.network_campaigns WHERE id = $1 AND status = 'published' AND ends > now()",
                &[&req.id],
            )?;
            if open.is_none() {
                return Ok(false);
            }
            let n = if req.out {
                t.execute(
                    "INSERT INTO game.network_out (id, region, created_by) VALUES ($1, $2, $3) \
                     ON CONFLICT DO NOTHING",
                    &[&req.id, &slug, &by],
                )?
            } else {
                t.execute(
                    "DELETE FROM game.network_out WHERE id = $1 AND region = $2",
                    &[&req.id, &slug],
                )?
            };
            if n > 0 {
                let event = if req.out { "leave" } else { "join" };
                audit_entity(&mut t, &format!("network {}", req.id), event, &by, json!({ "region": slug }))?;
            }
            t.commit()?;
            Ok(true)
        })
    })
    .await
    .ok()
    .flatten();
    match done {
        Some(true) => Json(json!({ "ok": true })).into_response(),
        Some(false) => bad("no such campaign, or it is over"),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::super::region_tags::INDOOR;
    use super::*;

    fn place(slug: &str, tags: &[&str], indoor: bool) -> Place {
        Place {
            slug: slug.into(),
            tags: tags.iter().map(|t| t.to_string()).collect(),
            indoor,
        }
    }

    #[test]
    fn who_is_in() {
        let list = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let (town, own, hall) = (
            place("region-a", &["see"], false),
            place("region-b", &["see", OWN], false),
            place("region-c", &[], true),
        );
        for scope in ["all", "shard"] {
            assert!(aimed(scope, &[], &[], &town));
            assert!(!aimed(scope, &[], &[], &own) && !aimed(scope, &[], &[], &hall));
        }
        let see = list(&["see"]);
        assert!(aimed("tags", &[], &see, &town) && !aimed("tags", &[], &see, &own));
        assert!(aimed("tags", &[], &list(&[INDOOR]), &hall));
        let named = list(&["region-b", "region-c"]);
        assert!(aimed("regions", &named, &[], &own) && aimed("regions", &named, &[], &hall));
        assert!(!aimed("regions", &named, &[], &town));
    }

    fn put(v: Value, old: Option<&Old>) -> Result<Put, &'static str> {
        let t = json!({ "title": "Hallo", "text": "Wer zuerst?" });
        let mut b = json!({
            "id": 1i64 << 41, "scope": "all", "goal": "claims", "target": 50,
            "starts": 10_000.0, "ends": 90_000.0, "names": { "de": t, "en": t },
        });
        for (k, x) in v.as_object().unwrap() {
            b[k] = x.clone();
        }
        match serde_json::from_value::<Change>(b).unwrap() {
            Change::Put(p) => check(*p, old, 5_000.0),
            Change::Delete { .. } => panic!("delete"),
        }
    }

    #[test]
    fn what_may_be_written() {
        assert!(!put(json!({}), None).unwrap().publish);
        for bad in [
            json!({ "goal": "hold" }),
            json!({ "goal": "threadtime" }),
            json!({ "goal": "threadtime", "thread_m": 10 }),
            json!({ "target": 0 }),
            json!({ "ends": 9_000.0 }),
            json!({ "starts": 1_000.0 }),
            json!({ "ends": 10_000.0 + 32.0 * 86_400.0 }),
            json!({ "scope": "regions" }),
            json!({ "names": { "de": { "title": "a", "text": "b" } } }),
            json!({ "story": { "de": { "intro": "Es beginnt." } } }),
        ] {
            assert!(put(bad.clone(), None).is_err(), "{bad}");
        }
        // Started: only the texts; published stays so.
        let old = Old {
            published: true,
            scope: "all".into(),
            regions: vec![],
            tags: vec![],
            goal: "claims".into(),
            target: 50,
            thread_m: None,
            starts: 1_000.0,
            ends: 90_000.0,
        };
        let now = put(json!({ "starts": 1_000.0 }), Some(&old)).unwrap();
        assert!(now.publish);
        assert!(put(json!({ "starts": 1_000.0, "target": 60 }), Some(&old)).is_err());
        assert!(put(json!({ "starts": 1_000.0, "scope": "shard" }), Some(&old)).is_err());
    }

    #[test]
    fn keys_go_both_ways() {
        assert_eq!(id_of(&key(1 << 41)), Some(1 << 41));
        assert_eq!(id_of("advent-2026-1"), None);
    }
}

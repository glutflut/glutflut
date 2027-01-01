//! Notices of the operator for many regions (`game.broadcasts`): all of them,
//! one shard's, a list, or those with a tag (`region_tags.rs`). The admin page
//! writes the same row, with the same id, to each shard it concerns
//! (`web/src/admin-broadcasts.ts`); the regions show the ones aimed at them
//! together with the city's own (`campaign.rs`). A child module of the gateway.

use axum::extract::{Extension, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::editor::{audit_entity, LANGS};
use super::editor_notices::{check_period, clean_names, clean_url};
use super::maintenance::admin;
use super::region_tags::{self, INDOOR};
use super::{AppState, Client};
use crate::campaign::Notice;

/// Broadcasts not over yet per shard.
const OPEN_MAX: i64 = 10;
/// Random ids: above any id of `game.notices`, exact in JavaScript.
pub(super) const IDS: std::ops::Range<i64> = (1 << 40)..(1 << 53);

#[derive(Clone, Copy, Deserialize, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Scope {
    All,
    Shard,
    Regions,
    Tags,
}

impl Scope {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Scope::All => "all",
            Scope::Shard => "shard",
            Scope::Regions => "regions",
            Scope::Tags => "tags",
        }
    }
}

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
    url: String,
    starts: f64,
    ends: f64,
}

#[derive(Deserialize, Debug)]
#[serde(untagged)]
enum Change {
    Delete { delete: i64 },
    Put(Put),
}

/// The lists, each only for its own scope, checked.
pub(super) fn check_target(
    scope: Scope,
    regions: &mut Vec<String>,
    tags: &mut Vec<String>,
) -> Result<(), &'static str> {
    if scope != Scope::Regions {
        regions.clear();
    } else if regions.is_empty() || regions.len() > 2000 {
        return Err("regions: 1 to 2000");
    } else if regions.iter().any(|r| {
        r.is_empty()
            || r.len() > 80
            || !r
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    }) {
        return Err("regions: slugs");
    }
    if scope != Scope::Tags {
        tags.clear();
    } else if tags.is_empty() || tags.len() > 20 {
        return Err("tags: 1 to 20");
    } else if !tags.iter().all(|t| region_tags::valid(t)) {
        return Err("tag: 1-30 of a-z, 0-9, -");
    }
    Ok(())
}

/// Checked, with lists only for their own scope; texts and link cleaned.
fn check(mut p: Put) -> Result<(Put, Value, Option<String>), &'static str> {
    if !IDS.contains(&p.id) {
        return Err("id: 2^40 to 2^53");
    }
    check_target(p.scope, &mut p.regions, &mut p.tags)?;
    check_period(p.starts, p.ends)?;
    let names = clean_names(&p.names, "de")?;
    if names.get("en").is_none() {
        return Err("the title in English is required");
    }
    let url = clean_url(&p.url)?;
    Ok((p, names, url))
}

/// Languages without a text of their own show the English one (the app alone
/// would fall back to German).
pub(super) fn fill(mut names: Value) -> Value {
    if let (Some(en), Some(m)) = (names.get("en").cloned(), names.as_object_mut()) {
        for l in LANGS {
            m.entry(l).or_insert_with(|| en.clone());
        }
    }
    names
}

/// Aimed at a region with these tags (`indoor` asked only when needed)?
pub(super) fn tagged(want: &[String], have: &[String], indoor: impl FnOnce() -> bool) -> bool {
    want.iter().any(|t| have.contains(t)) || (want.iter().any(|t| t == INDOOR) && indoor())
}

/// The broadcasts running now for a region, with their start.
pub(crate) fn running(
    c: &mut postgres::Client,
    region: &str,
) -> Result<Vec<(f64, Notice)>, postgres::Error> {
    let rows = c.query(
        "SELECT b.id, b.names::text, b.url, extract(epoch FROM b.starts)::float8, b.scope, b.tags, \
           ARRAY(SELECT tag FROM ops.region_tags WHERE region = $1), \
           (SELECT rules FROM geo.regions WHERE slug = $1) \
         FROM game.broadcasts b WHERE b.starts <= now() AND b.ends > now() \
           AND (b.scope <> 'regions' OR $1 = ANY(b.regions))",
        &[&region],
    )?;
    Ok(rows
        .iter()
        .filter(|r| {
            r.get::<_, &str>(4) != "tags"
                || tagged(
                    &r.get::<_, Vec<String>>(5),
                    &r.get::<_, Vec<String>>(6),
                    || crate::actions::load_rules(r.get(7)).indoor.enabled,
                )
        })
        .map(|r| {
            let n = Notice {
                id: r.get(0),
                names: fill(serde_json::from_str(r.get(1)).unwrap_or_default()),
                url: r.get(2),
            };
            (r.get(3), n)
        })
        .collect())
}

/// `GET /api/ops/broadcasts` (admin for all regions): this shard's, not older
/// than a month, newest first.
pub(super) async fn list(
    State(s): State<AppState>,
    headers: HeaderMap,
    Extension(c): Extension<Client>,
) -> Response {
    if admin(&s, c, &headers).await.is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let st = s.clone();
    let rows = tokio::task::spawn_blocking(move || {
        st.with_db(|db| {
            db.query(
                "SELECT id, scope, regions, tags, names::text, url, extract(epoch FROM starts)::float8, \
                   extract(epoch FROM ends)::float8, created_by \
                 FROM game.broadcasts WHERE ends > now() - interval '30 days' \
                 ORDER BY starts DESC, id DESC",
                &[],
            )
        })
    })
    .await
    .ok()
    .flatten();
    let Some(rows) = rows else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": r.get::<_, i64>(0),
                "scope": r.get::<_, &str>(1),
                "regions": r.get::<_, Vec<String>>(2),
                "tags": r.get::<_, Vec<String>>(3),
                "names": serde_json::from_str::<Value>(r.get(4)).unwrap_or(Value::Null),
                "url": r.get::<_, Option<String>>(5).unwrap_or_default(),
                "starts": r.get::<_, f64>(6),
                "ends": r.get::<_, f64>(7),
                "by": r.get::<_, &str>(8),
            })
        })
        .collect();
    Json(json!({ "shard": s.host.shard(), "items": items })).into_response()
}

/// `POST /api/ops/broadcasts` (admin for all regions), JSON in a text body
/// (simple request from another shard's admin page): `{id, scope, regions?,
/// tags?, names, url?, starts, ends}` writes one (new or changed),
/// `{delete: id}` removes it here.
pub(super) async fn change(
    State(s): State<AppState>,
    headers: HeaderMap,
    Extension(c): Extension<Client>,
    body: String,
) -> Response {
    let Some(by) = admin(&s, c, &headers).await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let refuse = |e: &'static str| (StatusCode::BAD_REQUEST, e).into_response();
    let ch = match serde_json::from_str::<Change>(&body) {
        Ok(ch) => ch,
        Err(_) => return refuse("body: {id, scope, names, starts, ends, …} or {delete: id}"),
    };
    let (id, put) = match ch {
        Change::Delete { delete } => (delete, None),
        Change::Put(p) => match check(p) {
            Ok(v) => (v.0.id, Some(v)),
            Err(e) => return refuse(e),
        },
    };
    let out = tokio::task::spawn_blocking(move || {
        s.with_db(|db| {
            let mut t = db.transaction()?;
            let (event, payload) = match &put {
                None => {
                    let n = t.execute("DELETE FROM game.broadcasts WHERE id = $1", &[&id])?;
                    if n == 0 {
                        return Ok(Ok(false));
                    }
                    ("delete", Value::Null)
                }
                Some((p, names, url)) => {
                    let r = t.query_one(
                        "SELECT EXISTS (SELECT 1 FROM game.broadcasts WHERE id = $1), \
                           (SELECT count(*) FROM game.broadcasts WHERE ends > now() AND id <> $1)",
                        &[&id],
                    )?;
                    let (known, open): (bool, i64) = (r.get(0), r.get(1));
                    if !known && open >= OPEN_MAX {
                        return Ok(Err("at most 10 notices not over yet"));
                    }
                    t.execute(
                        "INSERT INTO game.broadcasts (id, scope, regions, tags, names, url, starts, ends, created_by) \
                         VALUES ($1, $2, $3, $4, $5::text::jsonb, $6, to_timestamp($7), to_timestamp($8), $9) \
                         ON CONFLICT (id) DO UPDATE SET scope = EXCLUDED.scope, regions = EXCLUDED.regions, \
                           tags = EXCLUDED.tags, names = EXCLUDED.names, url = EXCLUDED.url, \
                           starts = EXCLUDED.starts, ends = EXCLUDED.ends",
                        &[
                            &id,
                            &p.scope.as_str(),
                            &p.regions,
                            &p.tags,
                            &names.to_string(),
                            url,
                            &p.starts,
                            &p.ends,
                            &by,
                        ],
                    )?;
                    (
                        if known { "change" } else { "add" },
                        json!({ "scope": p.scope, "regions": p.regions, "tags": p.tags,
                                "names": names, "url": url, "starts": p.starts, "ends": p.ends }),
                    )
                }
            };
            audit_entity(&mut t, &format!("broadcast {id}"), event, &by, payload)?;
            t.commit()?;
            Ok(Ok(true))
        })
    })
    .await
    .ok()
    .flatten();
    match out {
        Some(Ok(true)) => Json(json!({ "id": id })).into_response(),
        Some(Ok(false)) => StatusCode::NOT_FOUND.into_response(),
        Some(Err(e)) => refuse(e),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(v: Value) -> Result<(Put, Value, Option<String>), &'static str> {
        let mut b = json!({
            "id": 1i64 << 41, "scope": "all", "starts": 0.0, "ends": 86_400.0,
            "names": { "de": { "title": "Hallo" }, "en": { "title": "Hello" } },
        });
        for (k, x) in v.as_object().unwrap() {
            b[k] = x.clone();
        }
        match serde_json::from_value::<Change>(b).unwrap() {
            Change::Put(p) => check(p),
            Change::Delete { .. } => panic!("delete"),
        }
    }

    #[test]
    fn scopes_need_their_list() {
        assert!(put(json!({})).is_ok());
        assert!(put(json!({ "scope": "shard" })).is_ok());
        assert!(put(json!({ "scope": "regions" })).is_err());
        assert!(put(json!({ "scope": "tags", "tags": ["No good"] })).is_err());
        let (p, ..) =
            put(json!({ "scope": "tags", "tags": ["indoor"], "regions": ["region-a"] })).unwrap();
        assert!(p.regions.is_empty(), "only the scope's own list");
        assert!(put(json!({ "scope": "regions", "regions": ["region-a"] })).is_ok());
    }

    #[test]
    fn ids_never_meet_the_cities_notices() {
        assert!(put(json!({ "id": 7 })).is_err());
        assert!(put(json!({ "id": 1i64 << 53 })).is_err());
    }

    #[test]
    fn german_and_english_required_the_rest_in_english() {
        assert!(put(json!({ "names": { "de": { "title": "Hallo" } } })).is_err());
        assert!(put(json!({ "names": { "en": { "title": "Hello" } } })).is_err());
        let (_, names, _) = put(json!({})).unwrap();
        let n = fill(names);
        assert_eq!(n["es"]["title"], "Hello");
        assert_eq!(n["de"]["title"], "Hallo");
    }

    #[test]
    fn delete_parses() {
        assert!(matches!(
            serde_json::from_str::<Change>(r#"{"delete": 5}"#),
            Ok(Change::Delete { delete: 5 })
        ));
    }

    #[test]
    fn tags_match_any_and_indoor_is_asked_last() {
        let v = |t: &[&str]| t.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert!(tagged(&v(&["a", "b"]), &v(&["b"]), || panic!("not needed")));
        assert!(!tagged(&v(&["a"]), &v(&["b"]), || panic!("not needed")));
        assert!(tagged(&v(&["indoor"]), &[], || true));
        assert!(!tagged(&v(&["indoor"]), &[], || false));
    }
}

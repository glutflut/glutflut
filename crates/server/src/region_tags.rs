//! Tags of regions (`ops.region_tags`), set on the admin page; notices for
//! many regions aim at them (`broadcasts.rs`). `indoor` is automatic (the rule
//! set) and never stored. A child module of the gateway.

use axum::extract::{Extension, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use super::editor::audit_entity;
use super::maintenance::admin;
use super::{AppState, Client};

/// The automatic tag of regions whose rule set has `[indoor]`.
pub(crate) const INDOOR: &str = "indoor";

/// 1-30 of a-z, 0-9 and "-", not starting with "-".
pub(super) fn valid(tag: &str) -> bool {
    (1..=30).contains(&tag.len())
        && !tag.starts_with('-')
        && tag
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[derive(Deserialize, Debug)]
struct Change {
    regions: Vec<String>,
    tag: String,
    on: bool,
}

fn check(ch: &Change) -> Result<(), &'static str> {
    if !valid(&ch.tag) {
        return Err("tag: 1-30 of a-z, 0-9, -");
    }
    if ch.tag == INDOOR {
        return Err("indoor follows from the rule set");
    }
    if ch.regions.is_empty() || ch.regions.len() > 2000 {
        return Err("regions: 1 to 2000");
    }
    Ok(())
}

/// `POST /api/ops/region-tags` (admin for all regions), JSON in a text body:
/// `{regions, tag, on}` sets or takes a tag; regions unknown here are skipped.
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
        return (StatusCode::BAD_REQUEST, "body: {regions, tag, on}").into_response();
    };
    if let Err(e) = check(&ch) {
        return (StatusCode::BAD_REQUEST, e).into_response();
    }
    let shard = s.host.shard().to_string();
    let out = tokio::task::spawn_blocking(move || {
        s.with_db(|db| {
            let mut t = db.transaction()?;
            let rows = if ch.on {
                t.query(
                    "INSERT INTO ops.region_tags (region, tag, created_by) \
                     SELECT slug, $2, $3 FROM geo.regions WHERE slug = ANY($1) AND shard = $4 \
                     ON CONFLICT DO NOTHING RETURNING region",
                    &[&ch.regions, &ch.tag, &by, &shard],
                )?
            } else {
                t.query(
                    "DELETE FROM ops.region_tags WHERE region = ANY($1) AND tag = $2 RETURNING region",
                    &[&ch.regions, &ch.tag],
                )?
            };
            let changed: Vec<String> = rows.iter().map(|r| r.get(0)).collect();
            if !changed.is_empty() {
                audit_entity(
                    &mut t,
                    &format!("region tag {}", ch.tag),
                    if ch.on { "add" } else { "delete" },
                    &by,
                    json!({ "regions": changed }),
                )?;
            }
            t.commit()?;
            Ok(changed.len())
        })
    })
    .await
    .ok()
    .flatten();
    match out {
        Some(n) => axum::Json(json!({ "changed": n })).into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_are_plain_words() {
        for ok in ["bodensee", "christmas-2026", "a", "40c3"] {
            assert!(valid(ok), "{ok}");
        }
        for bad in ["", "-a", "Bodensee", "zürich", "a b", &"x".repeat(31)] {
            assert!(!valid(bad), "{bad}");
        }
        let ch = |tag: &str, regions: Vec<String>| Change {
            regions,
            tag: tag.into(),
            on: true,
        };
        assert!(check(&ch("bodensee", vec!["region-a".into()])).is_ok());
        assert!(check(&ch(INDOOR, vec!["region-a".into()])).is_err());
        assert!(check(&ch("bodensee", vec![])).is_err());
    }
}

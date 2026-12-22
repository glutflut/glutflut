//! The mood map (`GET /api/mood`, public): how places felt ("Wie ist es
//! hier?"), per named place (`geo.zones`), from the same rows as the
//! dashboard (`analytics.rating`: each from `MIN_RATERS` different persons on,
//! pooled hour -> day -> week). Only shares in steps of 10 %: no counts, no
//! hours, nothing of today. The last day, 7 and 28 days, and everything so
//! far. Real players only, and never the answers from before V42 (they counted
//! answers, not persons); `?demo=1` shows the synthetic ones of the region's
//! demo day instead (`elements-server demo`, as in the dashboard; for the
//! pitch). Answers to the city's questions are the city's, not shown here.

use std::collections::BTreeMap;

use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use super::AppState;
use crate::analytics::{MIN_RATERS, ZONE_R_M};
use crate::db::row_end;

/// Periods in days; 0 = everything so far.
const SPANS: [i32; 4] = [1, 7, 28, 0];
/// Corners of a place's area.
const CORNERS: usize = 48;

#[derive(Deserialize)]
pub(super) struct MoodQ {
    region: Option<String>,
    #[serde(default)]
    demo: Option<u8>,
}

pub(super) async fn mood(State(s): State<AppState>, Query(q): Query<MoodQ>) -> Response {
    let slug = match s.slug(q.region.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let demo = (q.demo == Some(1)).then(|| {
        s.host
            .listing(&slug)
            .and_then(|l| l.demo_day)
            .or_else(|| s.host.demo_day().map(String::from))
            .unwrap_or_else(|| crate::db::DEFAULT_DEMO_DAY.into())
    });
    let st = s.clone();
    let out = tokio::task::spawn_blocking(move || st.with_read(|db| load(db, &slug, demo)))
        .await
        .ok()
        .flatten();
    match out {
        Some(v) => ([(header::CACHE_CONTROL, "public, max-age=600")], Json(v)).into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

struct Zone {
    id: String,
    name: String,
    lat: f64,
    lon: f64,
    r: f64,
}

fn load(
    db: &mut postgres::Client,
    slug: &str,
    demo: Option<String>,
) -> Result<Value, postgres::Error> {
    let mut t = db.build_transaction().read_only(true).start()?;
    // Days are the region's; for this transaction only, the connection is shared.
    t.execute(
        "SELECT set_config('TimeZone', coalesce( \
           (SELECT timezone FROM geo.regions WHERE slug = $1), 'Europe/Berlin'), true)",
        &[&slug],
    )?;
    let end = row_end("start", "span_s");
    // Without a demo day: complete days before today.
    let rows = t.query(
        &format!(
            "WITH d AS (SELECT coalesce($2::text::date + 1, current_date) AS today) \
             SELECT place, category, \
               sum(count) FILTER (WHERE span_s <= 86400 AND start >= (today - 1)::timestamptz)::int8, \
               sum(count) FILTER (WHERE {end} > (today - 7)::timestamptz)::int8, \
               sum(count) FILTER (WHERE {end} > (today - 28)::timestamptz)::int8, \
               sum(count)::int8, (today - 1)::text \
             FROM analytics.rating, d \
             WHERE region = $1 AND synthetic = ($2::text IS NOT NULL) AND {end} <= today::timestamptz \
             GROUP BY place, category, today"
        ),
        &[&slug, &demo],
    )?;
    let day: Option<String> = rows.first().map(|r| r.get(6));
    // place -> per period: category -> ratings
    let mut by: BTreeMap<String, [BTreeMap<String, i64>; SPANS.len()]> = BTreeMap::new();
    for r in &rows {
        let e = by.entry(r.get(0)).or_default();
        // The demo is one day.
        let n = if demo.is_some() { 1 } else { SPANS.len() };
        for (i, m) in e.iter_mut().take(n).enumerate() {
            if let Some(n) = r.get::<_, Option<i64>>(2 + i) {
                m.insert(r.get(1), n);
            }
        }
    }
    let zones: Vec<Zone> = if by.is_empty() {
        Vec::new()
    } else {
        t.query(
            "SELECT id, name, lat, lon, radius_m::float8 FROM geo.zones WHERE region = $1",
            &[&slug],
        )?
        .iter()
        .map(|r| Zone {
            id: r.get(0),
            name: r.get(1),
            lat: r.get(2),
            lon: r.get(3),
            r: r.get::<_, Option<f64>>(4).unwrap_or(f64::from(ZONE_R_M)),
        })
        .collect()
    };
    t.commit()?;
    let places: Vec<Value> = zones
        .iter()
        .enumerate()
        .filter_map(|(i, z)| {
            let spans: serde_json::Map<String, Value> = SPANS
                .iter()
                .zip(by.get(&z.id)?)
                .filter(|(_, m)| !m.is_empty())
                .map(|(d, m)| (d.to_string(), json!(shares(m))))
                .collect();
            (!spans.is_empty())
                .then(|| json!({ "name": z.name, "ring": area(&zones, i), "spans": spans }))
        })
        .collect();
    Ok(json!({ "day": day, "k": MIN_RATERS, "places": places }))
}

/// Shares in steps of 10 %, those that round to 0 left out.
fn shares(m: &BTreeMap<String, i64>) -> BTreeMap<&str, i64> {
    let total = m.values().sum::<i64>().max(1);
    m.iter()
        .map(|(c, n)| (c.as_str(), (n * 100 / total + 5) / 10 * 10))
        .filter(|(_, p)| *p > 0)
        .collect()
}

/// Where ratings count for zone `i`: its circle, up to halfway to the zones
/// around it (a rating counts for the nearest). Closed ring, `[lon, lat]`.
fn area(zones: &[Zone], i: usize) -> Vec<[f64; 2]> {
    const M: f64 = 111_320.0;
    let z = &zones[i];
    let kx = M * z.lat.to_radians().cos().max(0.01);
    let others: Vec<(f64, f64)> = zones
        .iter()
        .map(|o| ((o.lon - z.lon) * kx, (o.lat - z.lat) * M))
        .filter(|(x, y)| {
            let d = x.hypot(*y);
            d > 1.0 && d < 2.0 * z.r
        })
        .collect();
    let round = |v: f64| (v * 1e5).round() / 1e5;
    (0..=CORNERS)
        .map(|n| {
            let (s, c) = ((n % CORNERS) as f64 / CORNERS as f64 * std::f64::consts::TAU).sin_cos();
            let r = others.iter().fold(z.r, |r, (x, y)| {
                let along = x * c + y * s;
                if along > 0.0 {
                    r.min((x * x + y * y) / (2.0 * along))
                } else {
                    r
                }
            });
            [round(z.lon + r * c / kx), round(z.lat + r * s / M)]
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zone(id: &str, lon: f64, r: f64) -> Zone {
        Zone {
            id: id.into(),
            name: id.into(),
            lat: 0.0,
            lon,
            r,
        }
    }

    #[test]
    fn shares_come_in_tens() {
        let m = BTreeMap::from([("a".into(), 2), ("b".into(), 1), ("c".into(), 0)]);
        assert_eq!(shares(&m), BTreeMap::from([("a", 70), ("b", 30)]));
    }

    #[test]
    fn areas_of_neighbours_meet_halfway() {
        // 0.004 degrees at the equator: 445 m apart.
        let z = [zone("a", 0.0, 400.0), zone("b", 0.004, 400.0)];
        let (a, b) = (area(&z, 0), area(&z, 1));
        assert_eq!(a.first(), a.last());
        let max = a.iter().map(|p| p[0]).fold(f64::MIN, f64::max);
        let min = b.iter().map(|p| p[0]).fold(f64::MAX, f64::min);
        assert!((max - 0.002).abs() < 2e-5 && (min - 0.002).abs() < 2e-5);
        // Away from the neighbour: the full radius.
        let west = a.iter().map(|p| p[0]).fold(f64::MAX, f64::min);
        assert!((west + 400.0 / 111_320.0).abs() < 2e-5);
    }
}

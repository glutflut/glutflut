//! The mood map (`GET /api/mood`, public): how places felt ("Wie ist es
//! hier?"), per named place (`geo.zones`), from the same rows as the
//! dashboard (`analytics.rating`: each from `MIN_RATERS` different persons on,
//! pooled hour -> day -> week). Only shares in steps of 10 %: no counts, no
//! hours, nothing of today. The last day, 7 and 28 days, and everything so
//! far. Where places had too few persons in a week, they count together for
//! a hexagon around them (`area`). Real players only, and never the answers from before V42 (they counted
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
use crate::analytics::{area_cell, MIN_RATERS, ZONE_R_M};
use crate::db::row_end;

/// Periods in days; 0 = everything so far.
const SPANS: [i32; 4] = [1, 7, 28, 0];
/// Corners of a place's circle, and its least and largest radius (m).
const CORNERS: usize = 48;
const R_MIN: f64 = 60.0;
const R_MAX: f64 = 150.0;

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
    // Areas first: places lie on top of them.
    let areas = by.iter().filter_map(|(id, m)| {
        let cell = area_cell(id)?;
        let mut ring: Vec<[f64; 2]> = cell.boundary().iter().map(|l| [l.lng(), l.lat()]).collect();
        ring.push(*ring.first()?);
        let ll = h3o::LatLng::from(cell);
        let name = nearest(&zones, ll.lat(), ll.lng())?;
        Some(json!({ "name": name, "area": true, "ring": ring, "spans": spans(m)? }))
    });
    let named = zones.iter().enumerate().filter_map(|(i, z)| {
        Some(json!({ "name": z.name, "ring": circle(&zones, i), "spans": spans(by.get(&z.id)?)? }))
    });
    let places: Vec<Value> = areas.chain(named).collect();
    Ok(json!({ "day": day, "k": MIN_RATERS, "places": places }))
}

/// Shares per period with data; `None` without any.
fn spans(by: &[BTreeMap<String, i64>; SPANS.len()]) -> Option<serde_json::Map<String, Value>> {
    let spans: serde_json::Map<String, Value> = SPANS
        .iter()
        .zip(by)
        .filter(|(_, m)| !m.is_empty())
        .map(|(d, m)| (d.to_string(), json!(shares(m))))
        .collect();
    (!spans.is_empty()).then_some(spans)
}

/// Name of the zone nearest to a point.
fn nearest(zones: &[Zone], lat: f64, lon: f64) -> Option<&str> {
    let kx = lat.to_radians().cos();
    let d = |z: &Zone| ((z.lon - lon) * kx).hypot(z.lat - lat);
    let z = zones.iter().min_by(|a, b| d(a).total_cmp(&d(b)))?;
    Some(&z.name)
}

/// Shares in steps of 10 %, those that round to 0 left out.
fn shares(m: &BTreeMap<String, i64>) -> BTreeMap<&str, i64> {
    let total = m.values().sum::<i64>().max(1);
    m.iter()
        .map(|(c, n)| (c.as_str(), (n * 100 / total + 5) / 10 * 10))
        .filter(|(_, p)| *p > 0)
        .collect()
}

/// The circle drawn for zone `i`: half the way to the nearest zone, so that
/// circles don't overlap, between `R_MIN` and `R_MAX`. A sign for the place, not
/// the reach of its ratings (up to its radius, for the nearest place). Closed
/// ring, `[lon, lat]`.
fn circle(zones: &[Zone], i: usize) -> Vec<[f64; 2]> {
    const M: f64 = 111_320.0;
    let z = &zones[i];
    let kx = M * z.lat.to_radians().cos().max(0.01);
    let r = zones
        .iter()
        .map(|o| ((o.lon - z.lon) * kx).hypot((o.lat - z.lat) * M) / 2.0)
        .filter(|&d| d > 1.0)
        .fold(R_MAX.min(z.r), f64::min)
        .max(R_MIN);
    let round = |v: f64| (v * 1e6).round() / 1e6;
    (0..=CORNERS)
        .map(|n| {
            let (s, c) = ((n % CORNERS) as f64 / CORNERS as f64 * std::f64::consts::TAU).sin_cos();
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
    fn places_are_circles_that_do_not_overlap() {
        // 0.002 degrees at the equator: 223 m apart; the third stands alone.
        let z = [
            zone("a", 0.0, 400.0),
            zone("b", 0.002, 400.0),
            zone("c", 0.1, 400.0),
        ];
        let r = |i: usize| {
            let ring = circle(&z, i);
            assert_eq!(ring.first(), ring.last());
            let d: Vec<f64> = ring
                .iter()
                .map(|p| (p[0] - z[i].lon).hypot(p[1] - z[i].lat) * 111_320.0)
                .collect();
            let (lo, hi) = d
                .iter()
                .fold((f64::MAX, 0.0f64), |(a, b), &x| (a.min(x), b.max(x)));
            assert!(hi - lo < 0.5, "round: {lo} {hi}");
            hi.round()
        };
        assert_eq!((r(0), r(1), r(2)), (111.0, 111.0, 150.0));
    }
}

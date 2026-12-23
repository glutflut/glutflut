//! The city's picture for the share sheet (`web/src/share.ts`): the sides now,
//! in one of the looks of `card.rs`, without texts or names (the phone adds
//! those). The same for everyone, drawn at most every few minutes per region
//! and look, one at a time. The frame is the city's centre, wherever the game
//! happens: a picture of a town should show that town.
//! A child module of the gateway.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Extension, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};

use super::posts::{live_sides, CREDIT};
use super::{AppState, Client};
use crate::card::{self, Look, Spec};
use crate::limits;

/// A picture this young is served as it is.
const FRESH: Duration = Duration::from_secs(300);
/// Older ones leave the memory.
const KEEP: Duration = Duration::from_secs(3600);
/// Width of the frame (m): the old town and what one knows it by, a river,
/// a harbour, a shore.
const WIDTH_M: f64 = 2400.0;

/// The city's centre sits this much of the height above the middle: the phone
/// puts its texts below.
const DOWN: f64 = 0.04;
const M_PER_DEG: f64 = 110_540.0;

/// The densest part (lat, lon): the fullest square of 3 x 3 cells, then the
/// mean of the points around it.
fn densest(at: &[(f64, f64)]) -> Option<(f64, f64)> {
    let kx = 111_320.0 * at.first()?.0.to_radians().cos();
    let m: Vec<(f64, f64)> = at.iter().map(|p| (p.0 * M_PER_DEG, p.1 * kx)).collect();
    let cell = |v: f64| (v / 300.0).floor() as i64;
    let mut n: HashMap<(i64, i64), u32> = HashMap::new();
    for p in &m {
        *n.entry((cell(p.0), cell(p.1))).or_default() += 1;
    }
    let around = |&(y, x): &(i64, i64)| -> u32 {
        (-1..=1)
            .flat_map(|a| (-1..=1).map(move |b| (y + a, x + b)))
            .filter_map(|k| n.get(&k))
            .sum()
    };
    let (y, x) = *n.keys().max_by_key(|k| (around(k), **k))?;
    let mut c = ((y as f64 + 0.5) * 300.0, (x as f64 + 0.5) * 300.0);
    for _ in 0..5 {
        let (mut sum, mut k) = ((0.0, 0.0), 0.0);
        for p in &m {
            if (p.0 - c.0).hypot(p.1 - c.1) < WIDTH_M / 2.0 {
                sum = (sum.0 + p.0, sum.1 + p.1);
                k += 1.0;
            }
        }
        if k == 0.0 {
            break;
        }
        c = (sum.0 / k, sum.1 / k);
    }
    Some((c.0 / M_PER_DEG, c.1 / kx))
}

/// The middle of the picture (lat, lon): the city's centre (where the app
/// opens, `geo.regions.hotspot_*`), without one the densest streets.
fn frame(db: &mut postgres::Client, slug: &str) -> Result<(f64, f64), postgres::Error> {
    let r = db.query_one(
        "SELECT hotspot_lat, hotspot_lon, ST_Y(centroid_geom), ST_X(centroid_geom) \
         FROM geo.regions WHERE slug = $1",
        &[&slug],
    )?;
    let set: Option<(f64, f64)> = r.get::<_, Option<f64>>(0).zip(r.get(1));
    let (lat, lon) = match set {
        Some(c) => c,
        None => {
            let at: Vec<(f64, f64)> = db
                .query(
                    "SELECT n.lat, n.lon FROM geo.nodes n JOIN geo.regions r ON r.id = n.region_id \
                     WHERE r.slug = $1 AND n.is_active",
                    &[&slug],
                )?
                .iter()
                .map(|r| (r.get(0), r.get(1)))
                .collect();
            densest(&at).unwrap_or((r.get(2), r.get(3)))
        }
    };
    Ok((lat - DOWN * WIDTH_M * card::H / card::W / M_PER_DEG, lon))
}

fn spec(look: Look, (lat, lon): (f64, f64)) -> Spec {
    Spec {
        look,
        lat,
        lon,
        width_m: WIDTH_M,
        title: String::new(),
        note: String::new(),
        credit: CREDIT.into(),
    }
}

/// `GET /api/share.json` per region, kept as long as a picture.
static FRAMES: Mutex<Option<HashMap<String, (Instant, String)>>> = Mutex::new(None);

/// `GET /api/share.json?region=` (public): the frame of `share.jpg` and the
/// permanent sources in it, `{lat, lon, width_m, keeps: [[lon, lat, 1 fire |
/// 2 water, look, crest]]}`: the phone draws them on the picture. No owners
/// and no owners' images (those are for the map only).
pub(super) async fn share_json(
    State(s): State<AppState>,
    Query(q): Query<ShareQ>,
    Extension(c): Extension<Client>,
) -> Response {
    let slug = match s.slug(q.region.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    if !limits::SHARES.allow(c) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    let kept = |max: Duration| {
        let g = FRAMES.lock().unwrap();
        let (at, j) = g.as_ref()?.get(&slug)?;
        (at.elapsed() < max).then(|| j.clone())
    };
    if let Some(j) = kept(FRESH) {
        return super::json_response(&j, "max-age=60");
    }
    let sides = match live_sides(&s, &slug).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let (st, sl) = (s.clone(), slug.clone());
    let j = tokio::task::spawn_blocking(move || {
        st.with_db(|db| {
            let at = frame(db, &sl)?;
            let [x0, y0, x1, y1] = spec(Look::Game, at).bbox();
            let ids: Vec<i64> = sides.keeps.iter().map(|k| k.0).collect();
            let pos: HashMap<i64, (f64, f64)> = db
                .query(
                    "SELECT id, lon, lat FROM geo.nodes WHERE id = ANY($1) \
                     AND lon BETWEEN $2 AND $3 AND lat BETWEEN $4 AND $5",
                    &[&ids, &x0, &x1, &y0, &y1],
                )?
                .iter()
                .map(|r| (r.get(0), (r.get(1), r.get(2))))
                .collect();
            let keeps: Vec<(f64, f64, u8, u16, u16)> = sides
                .keeps
                .iter()
                .filter_map(|&(id, side, look, crest)| {
                    let &(lon, lat) = pos.get(&id)?;
                    Some((lon, lat, side, look, crest))
                })
                .collect();
            Ok(serde_json::json!({
                "lat": at.0, "lon": at.1, "width_m": WIDTH_M, "keeps": keeps,
            })
            .to_string())
        })
    })
    .await
    .ok()
    .flatten();
    let Some(j) = j else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let mut g = FRAMES.lock().unwrap();
    let m = g.get_or_insert_with(HashMap::new);
    m.retain(|_, (at, _)| at.elapsed() < KEEP);
    m.insert(slug, (Instant::now(), j.clone()));
    super::json_response(&j, "max-age=60")
}

#[derive(serde::Deserialize)]
pub(super) struct ShareQ {
    region: Option<String>,
    look: Option<String>,
}

/// Per region and look.
type Key = (String, &'static str);
static DONE: Mutex<Option<HashMap<Key, (Instant, Bytes)>>> = Mutex::new(None);
/// Drawing takes a core for a moment: one at a time, the others wait for it.
static DRAWING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn cached(slug: &str, look: Look, max: Duration) -> Option<Bytes> {
    let g = DONE.lock().unwrap();
    let (at, jpg) = g.as_ref()?.get(&(slug.to_string(), look.name()))?;
    (at.elapsed() < max).then(|| jpg.clone())
}

fn store(slug: &str, look: Look, jpg: &Bytes) {
    let mut g = DONE.lock().unwrap();
    let m = g.get_or_insert_with(HashMap::new);
    m.retain(|_, (at, _)| at.elapsed() < KEEP);
    m.insert((slug.into(), look.name()), (Instant::now(), jpg.clone()));
}

fn answer(jpg: Bytes) -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "max-age=60"),
        ],
        jpg,
    )
        .into_response()
}

/// `GET /api/share.jpg?region=&look=` (public): 1080×1350, embroidered unless
/// `look` says `game` or `plan`.
pub(super) async fn share_jpg(
    State(s): State<AppState>,
    Query(q): Query<ShareQ>,
    Extension(c): Extension<Client>,
) -> Response {
    let slug = match s.slug(q.region.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let Some(look) = Look::parse(q.look.as_deref().unwrap_or("stitch")) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if !limits::SHARES.allow(c) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    if let Some(jpg) = cached(&slug, look, FRESH) {
        return answer(jpg);
    }
    let _one = DRAWING.lock().await;
    if let Some(jpg) = cached(&slug, look, FRESH) {
        return answer(jpg);
    }
    match draw(&s, &slug, look).await {
        Ok(jpg) => {
            store(&slug, look, &jpg);
            answer(jpg)
        }
        // Better a somewhat older one than none.
        Err(e) => cached(&slug, look, KEEP).map_or(e, answer),
    }
}

// Err is the ready answer, as axum handlers return it.
#[allow(clippy::result_large_err)]
async fn draw(s: &AppState, slug: &str, look: Look) -> Result<Bytes, Response> {
    let sides = live_sides(s, slug).await?;
    let (st, slug) = (s.clone(), slug.to_string());
    let jpg = tokio::task::spawn_blocking(move || {
        let svg = st.with_db(|db| {
            let spec = spec(look, frame(db, &slug)?);
            let geo = card::load(db, &slug, &spec)?;
            Ok(card::svg(&spec, &geo, &sides))
        })?;
        card::jpeg(&svg).ok()
    })
    .await
    .ok()
    .flatten();
    jpg.map(Bytes::from)
        .ok_or_else(|| StatusCode::SERVICE_UNAVAILABLE.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_centre_the_town_not_the_road() {
        // A town of 25 junctions, a long road of 40 to the south.
        let town = (0..25).map(|i| {
            (
                47.66 + f64::from(i / 5) * 5e-4,
                9.17 + f64::from(i % 5) * 7e-4,
            )
        });
        let road = (0..40).map(|i| (47.64 - f64::from(i) * 2e-3, 9.17));
        let (lat, lon) = densest(&town.chain(road).collect::<Vec<_>>()).unwrap();
        assert!((lat - 47.661).abs() < 1e-3 && (lon - 9.1714).abs() < 1e-3);
        assert!(densest(&[]).is_none());
    }

    #[test]
    fn a_picture_is_kept_per_region_and_look() {
        store("test-a", Look::Stitch, &Bytes::from_static(b"a"));
        assert_eq!(
            cached("test-a", Look::Stitch, FRESH).as_deref(),
            Some(b"a".as_slice()),
            "fresh"
        );
        assert!(
            cached("test-b", Look::Stitch, FRESH).is_none(),
            "another region"
        );
        assert!(
            cached("test-a", Look::Game, FRESH).is_none(),
            "another look"
        );
        assert!(
            cached("test-a", Look::Stitch, Duration::ZERO).is_none(),
            "too old"
        );
    }
}

//! Own images of permanent sources (`[keep] images`): checked and drawn anew
//! small (no metadata), stored by the source's ticket hash, served once an
//! admin approved them, deleted with the source (`keep.rs`). Here: processing,
//! the rows, and the HTTP side (image, report, approval).

use std::io::Cursor;

use axum::extract::{Extension, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use image::{ImageFormat, ImageReader, Limits};
use serde::Deserialize;
use serde_json::{json, Value};

use super::editor::{audit_entity, bad};
use super::{limits, who, AppState, Client, RegionQ, Role};
use crate::keep::Hash;

/// Side of the stored square.
const SIDE: u32 = 160;
/// Largest side the app may send (it sends `SIDE`).
const MAX_SIDE: u32 = 512;
const TARGET_BYTES: usize = 10_000;
/// `made` is the day the source was last seen standing (no time, and not when
/// it was sent): in a region nobody opens, images go after this many days.
const UNSEEN_DAYS: i32 = 30;
/// Waiting for approval per region at most.
const MAX_PENDING: i64 = 200;
/// Others' browsers may keep it this long (so a report acts soon).
const CACHE: &str = "public, max-age=300";

/// Base64 (a `data:` URL is fine) to a small square JPEG without metadata.
pub fn process(b64: &str) -> Option<Vec<u8>> {
    let b64 = b64.split_once("base64,").map_or(b64, |(_, d)| d);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .ok()?;
    let mut r = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    if !matches!(
        r.format(),
        Some(ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP)
    ) {
        return None;
    }
    let mut lim = Limits::default();
    lim.max_image_width = Some(MAX_SIDE);
    lim.max_image_height = Some(MAX_SIDE);
    lim.max_alloc = Some(8 << 20);
    r.limits(lim);
    let img = r.decode().ok()?;
    let img = img.resize_to_fill(SIDE, SIDE, image::imageops::FilterType::Lanczos3);
    crate::media::encode(&img.into_rgb8(), TARGET_BYTES).ok()
}

/// An image of the region: whose source, its id, approved.
pub type Pic = (Hash, i64, bool);

pub fn list(c: &mut postgres::Client, region: &str) -> Result<Vec<Pic>, postgres::Error> {
    Ok(c.query(
        "SELECT keep, id, approved FROM game.keep_images WHERE region = $1",
        &[&region],
    )?
    .into_iter()
    .filter_map(|r| Some((r.get::<_, Vec<u8>>(0).try_into().ok()?, r.get(1), r.get(2))))
    .collect())
}

/// Store an image to be approved, replacing the source's old one.
pub fn store(
    c: &mut postgres::Client,
    region: &str,
    keep: &Hash,
    id: i64,
    jpeg: &[u8],
) -> Result<(), postgres::Error> {
    c.execute(
        "INSERT INTO game.keep_images (region, keep, id, image, made) \
         SELECT $1, $2, $3, $4, current_date WHERE (SELECT count(*) FROM game.keep_images \
           WHERE region = $1 AND NOT approved AND keep <> $2) < $5 \
         ON CONFLICT (region, keep) DO UPDATE SET id = EXCLUDED.id, image = EXCLUDED.image, \
           approved = false, reported = 0, checked = false, made = current_date",
        &[&region, &&keep[..], &id, &jpeg, &MAX_PENDING],
    )
    .map(|_| ())
}

pub fn remove(c: &mut postgres::Client, region: &str, keep: &Hash) -> Result<(), postgres::Error> {
    c.execute(
        "DELETE FROM game.keep_images WHERE region = $1 AND keep = $2",
        &[&region, &&keep[..]],
    )
    .map(|_| ())
}

/// With every save of the region's sources (`keeps`: their ticket hashes):
/// delete the images of sources that are gone, and anywhere those of sources
/// not seen for long.
pub fn purge(
    t: &mut postgres::Transaction,
    region: &str,
    keeps: &[&[u8]],
) -> Result<(), postgres::Error> {
    t.execute(
        "DELETE FROM game.keep_images WHERE region = $1 AND keep <> ALL ($2)",
        &[&region, &keeps],
    )?;
    t.execute(
        "UPDATE game.keep_images SET made = current_date WHERE region = $1 AND made < current_date",
        &[&region],
    )?;
    t.execute(
        "DELETE FROM game.keep_images WHERE made < current_date - $1::int",
        &[&UNSEEN_DAYS],
    )
    .map(|_| ())
}

/// The source moved: its image goes along under the new ticket.
pub fn rename(
    c: &mut postgres::Client,
    region: &str,
    from: &Hash,
    to: &Hash,
) -> Result<(), postgres::Error> {
    c.execute(
        "UPDATE game.keep_images SET keep = $3 WHERE region = $1 AND keep = $2",
        &[&region, &&from[..], &&to[..]],
    )
    .map(|_| ())
}

/// An image's address from its id, and back.
pub fn name(id: i64) -> String {
    format!("{id:016x}")
}

fn parse(name: &str) -> Option<i64> {
    (name.len() == 16)
        .then(|| i64::from_str_radix(name, 16).ok())
        .flatten()
}

/// `GET /api/keep-image/{name}`: an approved image.
pub(super) async fn file(State(s): State<AppState>, Path(n): Path<String>) -> Response {
    let Some(id) = parse(&n) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let row = tokio::task::spawn_blocking(move || {
        s.with_db(|c| {
            Ok(c.query_opt(
                "SELECT image FROM game.keep_images WHERE id = $1 AND approved",
                &[&id],
            )?
            .map(|r| r.get::<_, Vec<u8>>(0)))
        })
    })
    .await
    .ok()
    .flatten();
    match row {
        Some(Some(jpeg)) => (
            [
                (header::CONTENT_TYPE, "image/jpeg"),
                (header::CACHE_CONTROL, CACHE),
            ],
            jpeg,
        )
            .into_response(),
        Some(None) => StatusCode::NOT_FOUND.into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

/// `POST /api/keep-image/{name}/report`: hides it until checked again.
pub(super) async fn report(
    State(s): State<AppState>,
    Extension(c): Extension<Client>,
    Path(n): Path<String>,
) -> Response {
    if !limits::REPORTS.allow(c) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    let Some(id) = parse(&n) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let ok = tokio::task::spawn_blocking(move || {
        s.with_db(|c| {
            c.execute(
                "UPDATE game.keep_images SET reported = reported + 1, approved = checked \
                 WHERE id = $1 AND approved",
                &[&id],
            )
        })
    })
    .await
    .ok()
    .flatten();
    match ok {
        Some(_) => StatusCode::NO_CONTENT.into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

/// `POST /api/keep-image/remove?region=`: the images of the sources with these
/// tickets (JSON list), when the player deletes their progress: the server
/// itself can't tell which sources are theirs.
pub(super) async fn remove_own(State(s): State<AppState>, body: String) -> Response {
    let Ok(tickets) = serde_json::from_str::<Vec<String>>(&body) else {
        return bad("body: a list of tickets");
    };
    let keeps: Vec<Vec<u8>> = tickets
        .iter()
        .take(50)
        .filter_map(|t| crate::keep::hashes(t).map(|h| h.0.to_vec()))
        .collect();
    let ok = tokio::task::spawn_blocking(move || {
        s.with_db(|c| {
            c.execute(
                "DELETE FROM game.keep_images WHERE keep = ANY ($1)",
                &[&keeps],
            )
        })
    })
    .await
    .ok()
    .flatten();
    match ok {
        Some(_) => StatusCode::NO_CONTENT.into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

/// Waiting for approval, or reported, in this shard's regions (admin page).
pub(super) fn pending(
    db: &mut postgres::Client,
    shard: &str,
) -> Result<Vec<Value>, postgres::Error> {
    Ok(db
        .query(
            "SELECT k.id, k.region, r.name, k.approved, k.reported, \
               k.image \
             FROM game.keep_images k JOIN geo.regions r ON r.slug = k.region \
             WHERE r.shard = $1 AND (NOT k.approved OR k.reported > 0) \
             ORDER BY k.reported DESC, k.id LIMIT 100",
            &[&shard],
        )?
        .iter()
        .map(|r| {
            let b64 = base64::engine::general_purpose::STANDARD.encode(r.get::<_, &[u8]>(5));
            json!({
                "id": name(r.get(0)),
                "region": r.get::<_, String>(1),
                "region_name": r.get::<_, String>(2),
                "approved": r.get::<_, bool>(3),
                "reported": r.get::<_, i32>(4),
                "image": format!("data:image/jpeg;base64,{b64}"),
            })
        })
        .collect())
}

#[derive(Deserialize)]
struct DecideIn {
    id: String,
    approve: bool,
}

/// `POST /api/ops/keep-images/decide?region=` (admin): approve, or refuse,
/// which deletes it.
pub(super) async fn decide(
    State(s): State<AppState>,
    Query(q): Query<RegionQ>,
    headers: HeaderMap,
    Extension(c): Extension<Client>,
    body: String,
) -> Response {
    let Some((id, approve)) = serde_json::from_str::<DecideIn>(&body)
        .ok()
        .and_then(|d| Some((parse(&d.id)?, d.approve)))
    else {
        return bad("body: {\"id\": \"…\", \"approve\": true|false}");
    };
    let slug = match s.slug(q.region.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let w = who(&s, c, &headers).await;
    if !w.may(&slug, Role::Admin) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let by = w.label;
    let n = tokio::task::spawn_blocking(move || {
        s.with_db(|db| {
            let mut t = db.transaction()?;
            let n = t.execute(
                if approve {
                    "UPDATE game.keep_images SET approved = true, checked = checked OR reported > 0, \
                     reported = 0 WHERE region = $1 AND id = $2"
                } else {
                    "DELETE FROM game.keep_images WHERE region = $1 AND id = $2"
                },
                &[&slug, &id],
            )?;
            if n > 0 {
                // No id: the log outlives the image.
                audit_entity(
                    &mut t,
                    &format!("keep-image {slug}"),
                    if approve { "approve" } else { "reject" },
                    &by,
                    json!({}),
                )?;
            }
            t.commit()?;
            Ok(n)
        })
    })
    .await
    .ok()
    .flatten();
    match n {
        Some(0) => (
            StatusCode::CONFLICT,
            "gone: the source fell, or there is a new image",
        )
            .into_response(),
        Some(_) => StatusCode::NO_CONTENT.into_response(),
        None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64(img: image::RgbImage, f: ImageFormat) -> String {
        let mut v = Cursor::new(Vec::new());
        img.write_to(&mut v, f).unwrap();
        base64::engine::general_purpose::STANDARD.encode(v.into_inner())
    }

    #[test]
    fn images_come_out_small_square_and_plain() {
        let img = image::RgbImage::from_fn(300, 200, |x, y| image::Rgb([x as u8, y as u8, 9]));
        let data = format!("data:image/png;base64,{}", b64(img, ImageFormat::Png));
        let out = process(&data).unwrap();
        let back = image::load_from_memory(&out).unwrap();
        assert_eq!((back.width(), back.height()), (SIDE, SIDE));
        assert!(!out.windows(4).any(|w| w == b"Exif"), "no metadata");
        let big = image::RgbImage::new(MAX_SIDE + 1, 10);
        assert!(process(&b64(big, ImageFormat::Png)).is_none(), "too large");
        assert!(process("bm90IGFuIGltYWdl").is_none(), "no image");
        assert!(process("%%%").is_none());
    }

    #[test]
    fn names_round_trip() {
        for id in [1, 0x7fff_ffff_ffff_ffff] {
            assert_eq!(parse(&name(id)), Some(id));
        }
        assert_eq!(parse("../../etc/passwd"), None);
        assert_eq!(parse("ffffffffffffffff"), None);
    }
}

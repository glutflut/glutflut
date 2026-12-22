//! How many open the game and how far they get until they play: hits per day
//! in `analytics.link_day`, next to the short links. No cookie, no id, no
//! address stored; the in-app browsers of Instagram and Facebook apart, as
//! the location often fails there.
//!
//! Codes: `open[:from]` (the page itself), `step:<step>[:app]`; for visits
//! through an ad link `/a/<city>/<ad>` also `open:ad:<city>.<ad>` and
//! `step:<step>:ad:<city>.<ad>`.

use axum::extract::{Extension, Path, Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;

use super::AppState;
use crate::limits::{self, Client};

/// On the way from watching to playing (web/src/watch.ts).
/// `nopos` comes with its reason, one of the last five.
const STEPS: [&str; 12] = [
    "ask",
    "nopos",
    "away",
    "ready",
    "join",
    "leave",
    "stay",
    "denied",
    "dismissed",
    "timeout",
    "unavail",
    "mute",
];

fn text(h: &HeaderMap, k: &str) -> String {
    h.get(k)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub(super) fn bot(h: &HeaderMap) -> bool {
    let ua = text(h, "user-agent");
    ua.is_empty()
        || [
            "bot",
            "crawl",
            "spider",
            "preview",
            "headless",
            "facebookexternalhit",
            "curl",
            "wget",
            "python",
        ]
        .iter()
        .any(|b| ua.contains(b))
}

/// The app whose built-in browser this is.
fn app(h: &HeaderMap) -> Option<&'static str> {
    let ua = text(h, "user-agent");
    if ua.contains("instagram") {
        Some("ig")
    } else if ua.contains("fban/") || ua.contains("fbav/") {
        Some("fb")
    } else {
        None
    }
}

/// Where a page load came from, as a code; `None`: not counted.
fn opened(h: &HeaderMap) -> Option<&'static str> {
    let dest = text(h, "sec-fetch-dest");
    if bot(h) || !(dest.is_empty() || dest == "document") {
        return None;
    }
    // Another city, a page of ours: the same visit.
    if text(h, "sec-fetch-site") == "same-origin" {
        return None;
    }
    let from = text(h, "referer");
    let host = from
        .split_once("://")
        .map_or("", |(_, r)| r.split(['/', ':', '?']).next().unwrap_or(""));
    let of = |d: &str| host == d || host.ends_with(&format!(".{d}"));
    Some(match app(h) {
        Some("ig") => "open:ig",
        Some(_) => "open:fb",
        None if of("instagram.com") => "open:ig",
        None if of("facebook.com") => "open:fb",
        None if of("suedkurier.de") => "open:press",
        None if ["google", "bing", "duckduckgo", "ecosia", "startpage"]
            .iter()
            .any(|s| host.split('.').any(|p| p == *s)) =>
        {
            "open:search"
        }
        None if host.is_empty() => "open",
        None => "open:other",
    })
}

/// One more hit today; never waits for the database.
pub(super) fn count(s: &AppState, code: String) {
    let s = s.clone();
    tokio::task::spawn_blocking(move || {
        s.with_db(|c| {
            c.execute(
                "INSERT INTO analytics.link_day (day, code, hits) VALUES (current_date, $1, 1) \
                 ON CONFLICT (day, code) DO UPDATE SET hits = analytics.link_day.hits + 1",
                &[&code],
            )
        })
    });
}

/// An ad link's mark `<city>.<ad>`: a region of ours and one letter or digit,
/// so nobody can fill the table with codes.
pub(super) fn ad_ok(mark: &str, known: impl Fn(&str) -> bool) -> bool {
    mark.split_once('.').is_some_and(|(city, ad)| {
        matches!(ad.as_bytes(), [b'a'..=b'z' | b'0'..=b'9']) && known(&format!("region-{city}"))
    })
}

/// The mark in the page's address (`c=`, set by the ad link).
fn ad_in(query: &str) -> Option<&str> {
    query.split('&').find_map(|p| p.strip_prefix("c="))
}

/// `GET /a/<city>/<ad>`: the game in that city, marked for the counts.
/// Unknown: just the game.
pub(super) async fn ad_link(
    State(s): State<AppState>,
    Path((city, ad)): Path<(String, String)>,
) -> Response {
    let mark = format!("{city}.{ad}").to_ascii_lowercase();
    let to = if ad_ok(&mark, |r| s.host.listing(r).is_some()) {
        let city = mark.split('.').next().unwrap_or("");
        format!("/?region=region-{city}&c={mark}")
    } else {
        "/".into()
    };
    (
        StatusCode::FOUND,
        [
            (header::LOCATION, to),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
    )
        .into_response()
}

/// Counts loads of the game's page.
pub(super) async fn layer(State(s): State<AppState>, req: Request, next: Next) -> Response {
    if req.method() == Method::GET
        && req.uri().path() == "/"
        && !req.uri().query().is_some_and(|q| q.contains("kiosk"))
    {
        if let Some(code) = opened(req.headers()) {
            let known = req.extensions().get::<Client>().copied();
            if known.is_none_or(|c| limits::OPENS.allow(c)) {
                count(&s, code.into());
                if let Some(ad) = req.uri().query().and_then(ad_in) {
                    if ad_ok(ad, |r| s.host.listing(r).is_some()) {
                        count(&s, format!("open:ad:{ad}"));
                    }
                }
            }
        }
    }
    next.run(req).await
}

#[derive(Deserialize)]
pub(super) struct Step {
    step: String,
    /// The ad link's mark, if the visit came through one.
    #[serde(default)]
    ad: Option<String>,
}

/// `POST /api/step {step}`: a step towards playing, counted for today.
pub(super) async fn step(
    State(s): State<AppState>,
    Extension(c): Extension<Client>,
    headers: HeaderMap,
    Json(b): Json<Step>,
) -> Response {
    if !STEPS.contains(&b.step.as_str()) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if !bot(&headers) && limits::STEPS.allow(c) {
        let of = app(&headers).map_or(String::new(), |a| format!(":{a}"));
        count(&s, format!("step:{}{of}", b.step));
        if let Some(ad) = b.ad.filter(|a| ad_ok(a, |r| s.host.listing(r).is_some())) {
            count(&s, format!("step:{}:ad:{ad}", b.step));
        }
    }
    (
        StatusCode::NO_CONTENT,
        [(header::CACHE_CONTROL, "no-store")],
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(list: &[(&'static str, &str)]) -> HeaderMap {
        list.iter()
            .map(|(k, v)| (header::HeaderName::from_static(k), v.parse().unwrap()))
            .collect()
    }

    #[test]
    fn opens_by_origin() {
        let ua = ("user-agent", "Mozilla/5.0 (iPhone)");
        let from = |r| opened(&h(&[ua, ("sec-fetch-dest", "document"), ("referer", r)]));
        assert_eq!(opened(&h(&[ua])), Some("open"));
        assert_eq!(from("https://l.instagram.com/"), Some("open:ig"));
        assert_eq!(from("https://www.suedkurier.de/x"), Some("open:press"));
        assert_eq!(from("https://www.google.com/"), Some("open:search"));
        assert_eq!(from("https://notinstagram.com/"), Some("open:other"));
        assert_eq!(
            opened(&h(&[("user-agent", "Mozilla/5.0 Instagram 300.0")])),
            Some("open:ig")
        );
    }

    #[test]
    fn ad_marks() {
        let known = |r: &str| r == "region-konstanz";
        assert!(ad_ok("konstanz.a", known) && ad_ok("konstanz.1", known));
        for bad in [
            "konstanz",
            "konstanz.",
            "konstanz.ab",
            "konstanz.A",
            "nope.a",
            ".a",
        ] {
            assert!(!ad_ok(bad, known), "{bad}");
        }
        assert_eq!(ad_in("region=x&c=konstanz.a&fbclid=y"), Some("konstanz.a"));
        assert_eq!(ad_in("region=x&abc=1"), None);
    }

    #[test]
    fn bots_parts_and_own_pages_do_not_count() {
        let ua = ("user-agent", "Mozilla/5.0");
        assert_eq!(opened(&h(&[])), None);
        assert_eq!(opened(&h(&[("user-agent", "Googlebot/2.1")])), None);
        assert_eq!(opened(&h(&[ua, ("sec-fetch-dest", "image")])), None);
        assert_eq!(opened(&h(&[ua, ("sec-fetch-site", "same-origin")])), None);
    }
}

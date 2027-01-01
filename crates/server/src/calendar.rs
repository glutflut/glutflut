//! `GET /api/calendar.ics?region=&key=`: the next date of a campaign chapter
//! for the player's calendar: its start, once it runs its last hour. Read from
//! the database; nothing about who asks is kept.

use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::Value;

use super::{network, AppState};

#[derive(Deserialize)]
pub(super) struct Q {
    region: Option<String>,
    key: String,
    lang: Option<String>,
}

struct Chapter {
    starts: f64,
    ends: f64,
    names: Value,
}

pub(super) async fn ics(State(s): State<AppState>, Query(q): Query<Q>) -> Response {
    let slug = match s.slug(q.region.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let (st, region, key) = (s.clone(), slug.clone(), q.key.clone());
    let row = tokio::task::spawn_blocking(move || {
        st.with_db(|db| {
            // A campaign of many regions (`network.rs`).
            if let Some(id) = network::id_of(&key) {
                if !network::ready(db)? {
                    return Ok(None);
                }
                return db.query_opt(
                    "SELECT extract(epoch FROM starts)::float8, extract(epoch FROM ends)::float8, names::text \
                     FROM game.network_campaigns WHERE id = $1 AND status = 'published' AND ends > now()",
                    &[&id],
                );
            }
            db.query_opt(
                "SELECT extract(epoch FROM starts)::float8, extract(epoch FROM ends)::float8, names::text \
                 FROM game.chapters WHERE region = $1 AND key = $2 AND kind IS NULL \
                   AND status = 'published' AND ends > now()",
                &[&region, &key],
            )
        })
    })
    .await
    .ok()
    .flatten();
    let Some(row) = row else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Some(r) = row else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let ch = Chapter {
        starts: r.get(0),
        ends: r.get(1),
        names: serde_json::from_str(r.get(2)).unwrap_or(Value::Null),
    };
    let lang = q.lang.as_deref().unwrap_or("de");
    let body = render(&slug, &q.key, &ch, lang, crate::analytics::now_s());
    (
        [
            (header::CONTENT_TYPE, "text/calendar; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "inline; filename=\"glut-und-flut.ics\"",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

/// Unix seconds as `20261220T200000Z`.
fn stamp(t: f64) -> String {
    let t = t.round() as i64;
    let (days, s) = (t.div_euclid(86_400), t.rem_euclid(86_400));
    // Civil date from days since 1970 (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}{m:02}{d:02}T{:02}{:02}{:02}Z",
        s / 3600,
        s / 60 % 60,
        s % 60
    )
}

fn esc(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace("\r\n", "\\n")
        .replace(['\n', '\r'], "\\n")
}

/// Lines of at most 75 bytes, the rest on lines that start with a space.
fn fold(line: &str, out: &mut String) {
    let mut n = 0;
    for c in line.chars() {
        if n + c.len_utf8() > 73 {
            out.push_str("\r\n ");
            n = 1;
        }
        out.push(c);
        n += c.len_utf8();
    }
    out.push_str("\r\n");
}

fn render(slug: &str, key: &str, ch: &Chapter, lang: &str, now: f64) -> String {
    let name = [lang, "de", "en"]
        .iter()
        .find_map(|l| ch.names.get(*l))
        .or_else(|| ch.names.as_object().and_then(|o| o.values().next()));
    let get = |k| {
        name.and_then(|n| n.get(k))
            .and_then(Value::as_str)
            .unwrap_or("")
    };
    let title = match get("title") {
        "" => "Glut & Flut".to_string(),
        t => format!("Glut & Flut: {t}"),
    };
    let (from, to) = if ch.starts > now {
        (ch.starts, ch.ends.min(ch.starts + 3600.0))
    } else {
        (ch.starts.max(ch.ends - 3600.0), ch.ends)
    };
    let url = format!("https://glutflut.com/?region={slug}");
    let mut out = String::new();
    for l in [
        "BEGIN:VCALENDAR".into(),
        "VERSION:2.0".into(),
        "PRODID:-//Glut & Flut//glutflut.com//DE".into(),
        "BEGIN:VEVENT".into(),
        format!("UID:{slug}-{key}@glutflut.com"),
        format!("DTSTAMP:{}", stamp(now)),
        format!("DTSTART:{}", stamp(from)),
        format!("DTEND:{}", stamp(to)),
        format!("SUMMARY:{}", esc(&title)),
        format!(
            "DESCRIPTION:{}",
            esc(format!("{}\n\n{url}", get("text")).trim_start())
        ),
        format!("URL:{url}"),
        "BEGIN:VALARM".into(),
        "ACTION:DISPLAY".into(),
        format!("DESCRIPTION:{}", esc(&title)),
        "TRIGGER:-PT2H".into(),
        "END:VALARM".into(),
        "END:VEVENT".into(),
        "END:VCALENDAR".into(),
    ] {
        let l: String = l;
        fold(&l, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamps() {
        assert_eq!(stamp(0.0), "19700101T000000Z");
        assert_eq!(stamp(1_797_796_800.0), "20261220T200000Z");
        assert_eq!(stamp(1_709_210_096.0), "20240229T123456Z");
    }

    #[test]
    fn start_first_then_the_last_hour() {
        let ch = Chapter {
            starts: 100_000.0,
            ends: 200_000.0,
            names: serde_json::json!({"de": {"title": "Glut, Glatteis", "text": "Zeile\nzwei ".repeat(20)}}),
        };
        let a = render("region-x", "k", &ch, "pl", 0.0);
        assert!(a.contains(&format!("DTSTART:{}\r\n", stamp(100_000.0))));
        assert!(a.contains("SUMMARY:Glut & Flut: Glut\\, Glatteis\r\n"));
        assert!(a.split("\r\n").all(|l| l.len() <= 75 && !l.contains('\n')));
        let b = render("region-x", "k", &ch, "de", 150_000.0);
        assert!(b.contains(&format!("DTSTART:{}\r\n", stamp(196_400.0))));
        assert!(b.contains(&format!("DTEND:{}\r\n", stamp(200_000.0))));
    }
}

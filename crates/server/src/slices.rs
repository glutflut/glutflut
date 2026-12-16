//! Map data of the dashboard per time slice (`GET /api/slices`): what is
//! published at the slice or finer, summed, and apart from it what is only
//! published for something coarser (leftovers below k, `analytics.rs`).
//! Seconds of dwell add up over all spans; persons don't (a week counts each
//! once), so only seconds go out. Every row summed here has k persons and its
//! noise already.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::error::Error;

use crate::analytics::{hex_daily, HEX_RES};
use crate::db;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    Period,
    Week,
    Day,
    Hour,
    Quarter,
}

impl By {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "period" => Self::Period,
            "week" => Self::Week,
            "day" => Self::Day,
            "hour" => Self::Hour,
            "quarter" => Self::Quarter,
            _ => return None,
        })
    }

    /// Longest span (s) that lies within one slice; `days` = length of the period.
    fn span(self, days: i32) -> i32 {
        match self {
            Self::Period => days.saturating_mul(86_400),
            Self::Week => 7 * 86_400,
            Self::Day => 86_400,
            Self::Hour => 3600,
            Self::Quarter => 900,
        }
    }

    /// Slice of the local time `l` (SQL): days since the first day (`$2`), weeks
    /// since then, or the hour / quarter hour of the day.
    fn slot(self, l: &str) -> String {
        match self {
            Self::Period => "0".into(),
            Self::Week => format!("(({l})::date - $2::text::date) / 7"),
            Self::Day => format!("({l})::date - $2::text::date"),
            Self::Hour => format!("extract(hour FROM {l})::int"),
            Self::Quarter => {
                format!("extract(hour FROM {l})::int * 4 + extract(minute FROM {l})::int / 15")
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layer {
    Streets,
    Hex(u8),
    Ratings,
}

impl Layer {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "streets" => Some(Self::Streets),
            "ratings" => Some(Self::Ratings),
            _ => s
                .parse()
                .ok()
                .filter(|r| HEX_RES.contains(r))
                .map(Self::Hex),
        }
    }
}

/// Whether `layer` goes as fine as `by`: hexagons to the hour, the finest ones
/// to the day.
pub fn allowed(by: By, layer: Layer) -> bool {
    match layer {
        Layer::Streets => true,
        Layer::Hex(r) if hex_daily(r) => !matches!(by, By::Hour | By::Quarter),
        Layer::Hex(_) | Layer::Ratings => by != By::Quarter,
    }
}

/// Local days `[from, to)` of the period and its length. Whole weeks for
/// `By::Week`. Real data (`released`) ends yesterday.
const RANGE: &str = "WITH t AS (SELECT (now() AT TIME ZONE current_setting('TimeZone'))::date AS today), \
     r AS (SELECT CASE WHEN $2::int > 0 THEN today - $2::int ELSE $1::text::date END AS a, \
                  CASE WHEN $2::int > 0 THEN today + 1 ELSE $1::text::date - $2::int END AS b, today FROM t), \
     c AS (SELECT a, CASE WHEN $3::bool THEN least(b, today) ELSE b END AS b FROM r) \
     SELECT (CASE WHEN $4::bool THEN date_trunc('week', a)::date ELSE a END)::text, greatest(a, b)::text FROM c";

/// The days a request covers.
#[derive(Clone, Debug)]
pub enum Range {
    /// The n days before today (simulated data only: and today).
    Last(i32),
    /// n days from this one (`YYYY-MM-DD`, checked).
    From(String, i32),
}

/// What `/api/slices` answers; slots see [`By::slot`]:
/// `values` `[id, slot, dwell s, of which at hotspots s]`,
/// `coarse` `[id, slot (hour; -1 = any), span s, first day as offset, rows, dwell s]`,
/// `dropped` slots (hours for quarters) in which something fell below k.
pub fn slices(
    conn_str: &str,
    region: &str,
    range: &Range,
    synthetic: &[bool],
    by: By,
    layer: Layer,
) -> Result<Value, Box<dyn Error>> {
    let mut c = db::connect(conn_str)?;
    db::set_noise_key(&mut c)?;
    db::set_region_tz(&mut c, region)?;
    let rel = synthetic.contains(&false);
    // `n` > 0: the days before today; < 0: that many days from `day`.
    let (day, n) = match range {
        Range::Last(n) => (None, *n),
        Range::From(d, n) => (Some(d.as_str()), -n),
    };
    let r = c.query_one(RANGE, &[&day, &n, &rel, &(by == By::Week)])?;
    let (from, to): (String, String) = (r.get(0), r.get(1));
    let mut out = match layer {
        Layer::Ratings => ratings(&mut c, region, &from, &to, synthetic, by, n.abs())?,
        _ => dwell(&mut c, region, &from, &to, synthetic, by, layer, n.abs())?,
    };
    out["from"] = from.into();
    out["to"] = to.into();
    out["k"] = crate::analytics::k_min().into();
    Ok(out)
}

const TZ: &str = "current_setting('TimeZone')";

#[allow(clippy::too_many_arguments)]
fn dwell(
    c: &mut postgres::Client,
    region: &str,
    from: &str,
    to: &str,
    synthetic: &[bool],
    by: By,
    layer: Layer,
    days: i32,
) -> Result<Value, Box<dyn Error>> {
    let (table, id, start, res) = match layer {
        Layer::Hex(r) => ("hex_dwell", "cell", "hour_start", r as i16),
        _ => ("dwell", "edge_id", "window_start", 0),
    };
    let (sec, hot) = match layer {
        Layer::Hex(_) => (
            db::hex_seconds("dwell_s"),
            db::hex_seconds("hotspot_dwell_s"),
        ),
        _ => {
            let np = db::noisy("persons", &db::dwell_key(""));
            (
                db::scaled("dwell_s", "persons", &np),
                db::scaled("hotspot_dwell_s", "persons", &np),
            )
        }
    };
    let at_res = if res > 0 {
        "res = $5"
    } else {
        "$5::smallint = 0"
    };
    let local = format!("({start} AT TIME ZONE {TZ})");
    let base = format!(
        "FROM analytics.{table} WHERE region = $1 AND synthetic = ANY($4) AND {at_res} \
         AND {start} < ($3::text::date)::timestamptz AND {} > ($2::text::date)::timestamptz",
        db::row_end(start, "span_s")
    );
    let span = by.span(days);
    let mut seen = Ids::default();

    let p: [&(dyn postgres::types::ToSql + Sync); 6] =
        [&region, &from, &to, &synthetic, &res, &span];
    let values: Vec<Value> = c
        .query(
            &format!(
                "SELECT {id}, {}, greatest(0, round(sum({sec})))::bigint, \
                   greatest(0, round(sum({hot})))::bigint {base} AND span_s <= $6 GROUP BY 1, 2",
                by.slot(&local)
            ),
            &p,
        )?
        .iter()
        .map(|r| {
            json!([
                seen.at(r.get(0)),
                r.get::<_, i32>(1),
                r.get::<_, i64>(2),
                r.get::<_, i64>(3)
            ])
        })
        .collect();
    // Hours of a quarter-hour view keep their hour; days and weeks have none.
    let hour = format!("CASE WHEN span_s < 86400 THEN extract(hour FROM {local})::int ELSE -1 END");
    // Single days only matter where the slices are days.
    let first = if by == By::Day {
        format!("{local}::date - $2::text::date")
    } else {
        "0".into()
    };
    let coarse: Vec<Value> = c
        .query(
            &format!(
                "SELECT {id}, {hour}, span_s, {first}, min({local}::date - $2::text::date), count(*), \
                   greatest(0, round(sum({sec})))::bigint {base} AND span_s > $6 GROUP BY 1, 2, 3, 4"
            ),
            &p,
        )?
        .iter()
        .map(|r| {
            json!([
                seen.at(r.get(0)),
                r.get::<_, i32>(1),
                r.get::<_, i32>(2),
                r.get::<_, i32>(4),
                r.get::<_, i64>(5),
                r.get::<_, i64>(6)
            ])
        })
        .collect();
    // Weeks that began before the period but count in it.
    let early: Vec<i32> = c
        .query(
            &format!(
                "SELECT DISTINCT {local}::date - $2::text::date {base} AND span_s <= $6 \
                   AND {start} < ($2::text::date)::timestamptz ORDER BY 1"
            ),
            &p,
        )?
        .iter()
        .map(|r| r.get(0))
        .collect();

    let (sup, at) = match layer {
        Layer::Hex(_) => ("hex_suppressed", "hour_start"),
        _ => ("suppressed", "window_start"),
    };
    // Only by the hour, also for quarters: "someone was here" stays that coarse.
    let drop_by = if by == By::Quarter { By::Hour } else { by };
    let mut kept = 0i64;
    let mut missed = 0i64;
    let mut dropped: Vec<i32> = Vec::new();
    for r in c.query(
        &format!(
            "SELECT {}, sum(kept)::bigint, sum(dropped)::bigint FROM analytics.{sup} \
             WHERE region = $1 AND synthetic = ANY($4) AND {at_res} \
               AND {at} >= ($2::text::date)::timestamptz AND {at} < ($3::text::date)::timestamptz \
             GROUP BY 1 ORDER BY 1",
            drop_by.slot(&format!("({at} AT TIME ZONE {TZ})"))
        ),
        &p[..5],
    )? {
        kept += r.get::<_, i64>(1);
        missed += r.get::<_, i64>(2);
        if r.get::<_, i64>(2) > 0 {
            dropped.push(r.get(0));
        }
    }
    Ok(json!({
        "values": values, "coarse": coarse, "early": early, "dropped": dropped,
        "kept": kept, "missed": missed,
        // Hexagons: index -> H3 cell (hex string; JS can't hold 64-bit ints). Streets: -> edge id.
        "ids": seen.list.iter().map(|&i| match layer {
            Layer::Hex(_) => h3o::CellIndex::try_from(i as u64).map_or(Value::Null, |c| c.to_string().into()),
            _ => i.into(),
        }).collect::<Vec<Value>>(),
        "rings": match layer {
            Layer::Hex(_) => seen.list.iter().map(|&i| ring(i)).collect(),
            _ => Vec::new(),
        },
    }))
}

/// Database ids in order of appearance; rows carry the index.
#[derive(Default)]
struct Ids {
    list: Vec<i64>,
    at: HashMap<i64, usize>,
}

impl Ids {
    fn at(&mut self, id: i64) -> usize {
        *self.at.entry(id).or_insert_with(|| {
            self.list.push(id);
            self.list.len() - 1
        })
    }
}

/// Closed boundary of an H3 cell, `[[lon, lat], …]`.
fn ring(cell: i64) -> Value {
    let Ok(ci) = h3o::CellIndex::try_from(cell as u64) else {
        return json!([]);
    };
    let mut r: Vec<[f64; 2]> = ci.boundary().iter().map(|l| [l.lng(), l.lat()]).collect();
    r.push(r[0]);
    json!(r)
}

/// Ratings per zone, persons per category: `values` `[place, slot,
/// category, n]`, `coarse` `[place, hour or -1, span s, first day as offset,
/// rows, category, n]`. Every row has `MIN_RATERS` persons; with real data also
/// answers from before V42 (`db::old_ratings`, until the day `old`), coarse where
/// only the whole range has enough.
fn ratings(
    c: &mut postgres::Client,
    region: &str,
    from: &str,
    to: &str,
    synthetic: &[bool],
    by: By,
    days: i32,
) -> Result<Value, Box<dyn Error>> {
    let local = format!("(start AT TIME ZONE {TZ})");
    let base = format!(
        "FROM analytics.rating WHERE region = $1 AND synthetic = ANY($4) \
         AND start < ($3::text::date)::timestamptz AND {} > ($2::text::date)::timestamptz",
        db::row_end("start", "span_s")
    );
    let span = by.span(days);
    let p: [&(dyn postgres::types::ToSql + Sync); 5] = [&region, &from, &to, &synthetic, &span];
    let mut values: Vec<Value> = c
        .query(
            &format!(
                "SELECT place, {}, category, sum(count)::bigint {base} AND span_s <= $5 GROUP BY 1, 2, 3",
                by.slot(&local)
            ),
            &p,
        )?
        .iter()
        .map(|r| {
            json!([
                r.get::<_, String>(0),
                r.get::<_, i32>(1),
                r.get::<_, String>(2),
                r.get::<_, i64>(3)
            ])
        })
        .collect();
    let first = format!("{local}::date - $2::text::date");
    let mut coarse: Vec<Value> = c
        .query(
            &format!(
                "SELECT place, span_s, min({first}), count(DISTINCT start), category, sum(count)::bigint \
                 {base} AND span_s > $5 GROUP BY 1, 2, 5, {}",
                if by == By::Day { first.as_str() } else { "()" }
            ),
            &p,
        )?
        .iter()
        .map(|r| {
            json!([
                r.get::<_, String>(0),
                -1,
                r.get::<_, i32>(1),
                r.get::<_, i32>(2),
                r.get::<_, i64>(3),
                r.get::<_, String>(4),
                r.get::<_, i64>(5)
            ])
        })
        .collect();
    let mut old = None;
    if synthetic.contains(&false) {
        let cond = "day >= $2::text::date AND day < $3::text::date";
        let p: [&(dyn postgres::types::ToSql + Sync); 3] = [&region, &from, &to];
        let (all, until) = db::old_ratings(c, cond, "0", &p)?;
        old = until;
        if by == By::Period {
            values.extend(all.into_iter().map(|(z, _, cat, n)| json!([z, 0, cat, n])));
        } else if old.is_some() {
            let cond = match by {
                By::Hour => format!("{cond} AND hour >= 0"),
                _ => cond.into(),
            };
            let (own, _) = db::old_ratings(c, &cond, &by.slot("l"), &p)?;
            values.extend(own.into_iter().map(|(z, t, cat, n)| json!([z, t, cat, n])));
            let whole = days.saturating_mul(86_400);
            coarse.extend(
                all.into_iter()
                    .map(|(z, _, cat, n)| json!([z, -1, whole, 0, 1, cat, n])),
            );
        }
    }
    Ok(json!({ "values": values, "coarse": coarse, "old": old,
               "min_ratings": crate::analytics::MIN_RATERS }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slices_take_their_own_span_and_finer() {
        assert_eq!(By::Quarter.span(7), 900);
        assert_eq!(By::Day.span(7), 86_400);
        // A week counts in a period of seven days or more, not in one day.
        assert!(By::Period.span(7) >= crate::analytics::WEEK_S);
        assert!(By::Period.span(1) < crate::analytics::WEEK_S);
        assert!(By::Period.span(365) > 0);
    }

    #[test]
    fn finest_hexagons_have_no_hours() {
        assert!(!allowed(By::Hour, Layer::Hex(11)));
        assert!(allowed(By::Day, Layer::Hex(11)));
        assert!(allowed(By::Hour, Layer::Hex(10)));
        assert!(!allowed(By::Quarter, Layer::Hex(10)));
        assert!(allowed(By::Quarter, Layer::Streets));
    }

    #[test]
    fn parses_known_names_only() {
        assert_eq!(By::parse("quarter"), Some(By::Quarter));
        assert_eq!(By::parse("minute"), None);
        assert_eq!(Layer::parse("10"), Some(Layer::Hex(10)));
        assert_eq!(Layer::parse("12"), None);
        assert_eq!(Layer::parse("streets"), Some(Layer::Streets));
    }
}

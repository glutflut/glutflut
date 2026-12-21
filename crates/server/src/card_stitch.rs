//! The embroidered look of the post picture: linen, a street whose two ends
//! belong to one side in satin stitch, the others in running stitch, contested
//! junctions as crosses.

use std::collections::HashMap;
use std::fmt::Write;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};

use crate::card::{escape, px, text_width, Geo, Sides, Spec, H, W};

const LINEN: &str = "#e9e1d0";
const THREAD: &str = "#4a3b2a";
const PLAIN: &str = "#8d8069";
const LAKE: &str = "#c3d3da";
const CROSS: &str = "#7a4a86";
/// Three shades of wool per side.
const WOOL: [[&str; 3]; 2] = [
    ["#c4480f", "#e2661a", "#f58a3c"],
    ["#1b4a94", "#2a66bd", "#5590dc"],
];
/// Cell of the grid that finds neighbouring streets, px.
const CELL: f64 = 3.0;

type Pt = (f64, f64);

/// Half a stitch's length in px: shorter in wide frames.
fn half(width_m: f64) -> f64 {
    (5.6 * (950.0 / width_m).powf(0.6)).clamp(2.0, 7.0)
}

/// Points every `step` along a line, each with the line's direction.
fn walk(line: &[Pt], step: f64) -> Vec<(Pt, Pt)> {
    let mut out = Vec::new();
    let mut at = 0.0;
    for w in line.windows(2) {
        let ((ax, ay), (bx, by)) = (w[0], w[1]);
        let len = (bx - ax).hypot(by - ay);
        if len < 1e-6 {
            continue;
        }
        let d = ((bx - ax) / len, (by - ay) / len);
        while at < len {
            out.push(((ax + d.0 * at, ay + d.1 * at), d));
            at += step;
        }
        at -= len;
    }
    out
}

fn cell(x: f64, y: f64) -> (i32, i32) {
    ((x / CELL).floor() as i32, (y / CELL).floor() as i32)
}

/// Which stitched streets pass a cell, and in which direction.
type Near = HashMap<(i32, i32), Vec<(usize, Pt)>>;

/// Half the gap to a parallel street on either side, at most `h`.
fn room(near: &Near, street: usize, (x, y): Pt, (dx, dy): Pt, h: f64) -> f64 {
    let mut o = CELL;
    while o < 2.0 * h {
        for s in [o, -o] {
            let hit = near.get(&cell(x - dy * s, y + dx * s)).is_some_and(|v| {
                v.iter()
                    .any(|&(i, e)| i != street && (dx * e.0 + dy * e.1).abs() > 0.9)
            });
            if hit {
                return (o / 2.0).max(1.6);
            }
        }
        o += CELL / 2.0;
    }
    h
}

fn stitch(d: &mut String, (x, y): Pt, (ux, uy): Pt) {
    let _ = write!(
        d,
        "M{:.1} {:.1}L{:.1} {:.1}",
        x - ux,
        y - uy,
        x + ux,
        y + uy
    );
}

fn thread(s: &mut String, d: &str, color: &str, width: f64, opacity: f64) {
    if !d.is_empty() {
        let _ = writeln!(
            s,
            r#"<path d="{d}" stroke="{color}" stroke-width="{width:.1}" stroke-opacity="{opacity}"/>"#
        );
    }
}

pub fn svg(spec: &Spec, geo: &Geo, sides: &Sides) -> String {
    let h = half(spec.width_m);
    let m = W * 0.026;
    let (iw, ih) = (W - 2.0 * m, H - 2.4 * m);
    let mut s = String::with_capacity(1 << 20);
    let _ = writeln!(
        s,
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
<defs><clipPath id="frame"><rect x="{m:.1}" y="{m:.1}" width="{iw:.1}" height="{ih:.1}"/></clipPath></defs>
<rect width="{W}" height="{H}" fill="{LINEN}"/>"#
    );

    let mut lake = String::new();
    for ring in geo.water.iter().flatten() {
        for (i, p) in ring.iter().enumerate() {
            let (x, y) = px(spec, p[0], p[1]);
            let _ = write!(lake, "{}{x:.1} {y:.1}", if i == 0 { "M" } else { "L" });
        }
        lake.push('Z');
    }
    if !lake.is_empty() {
        let _ = writeln!(
            s,
            r#"<path clip-path="url(#frame)" d="{lake}" fill="{LAKE}" fill-rule="evenodd"/>"#
        );
    }

    // The weave.
    let (mut weft, mut warp) = (String::new(), String::new());
    for i in 0..(H as i32 / 5) {
        let _ = write!(weft, "M0 {}H{W}", i * 5);
    }
    for i in 0..(W as i32 / 5) {
        let _ = write!(warp, "M{} 0V{H}", i * 5);
    }
    let _ = writeln!(
        s,
        r##"<path d="{weft}" stroke="#b9ab8d" stroke-width="1.3" stroke-opacity="0.5"/><path d="{warp}" stroke="#fffaf0" stroke-width="1.5" stroke-opacity="0.5"/>"##
    );

    // 0 fire, 1 water, 2 contested.
    let side: HashMap<i64, usize> = [(&sides.fire, 0), (&sides.water, 1), (&sides.front, 2)]
        .into_iter()
        .flat_map(|(ids, k)| ids.iter().map(move |&id| (id, k)))
        .collect();
    let wool_of = |i: usize| {
        let (a, b) = geo.ends.get(i)?;
        let k = side.get(a)?;
        (*k < 2 && side.get(b) == Some(k)).then_some(*k)
    };
    let lines: Vec<Vec<Pt>> = geo
        .streets
        .iter()
        .map(|st| st.iter().map(|p| px(spec, p[0], p[1])).collect())
        .collect();
    let mut near = Near::new();
    for (i, line) in lines.iter().enumerate() {
        if wool_of(i).is_some() {
            for ((x, y), d) in walk(line, CELL * 0.7) {
                let v = near.entry(cell(x, y)).or_default();
                if v.last().is_none_or(|l| l.0 != i) {
                    v.push((i, d));
                }
            }
        }
    }

    let mut rng = StdRng::seed_from_u64(3);
    let (mut plain, mut shadow, mut cross) = (String::new(), String::new(), String::new());
    let mut wool: [[String; 3]; 2] = Default::default();
    for (i, line) in lines.iter().enumerate() {
        let Some(k) = wool_of(i) else {
            for ((x, y), (dx, dy)) in walk(line, 1.9 * h) {
                let l = 0.55 * h;
                stitch(
                    &mut plain,
                    (x + dx * l, y + dy * l),
                    (dx * l * 0.9, dy * l * 0.9),
                );
            }
            continue;
        };
        for (p, d) in walk(line, 0.62 * h) {
            let r = room(&near, i, p, d, h) * rng.random_range(0.88..1.12);
            let u = (-d.1 * r + d.0 * r * 0.45, d.0 * r + d.1 * r * 0.45);
            stitch(&mut wool[k][rng.random_range(0..3)], p, u);
            stitch(&mut shadow, (p.0 + 0.35 * h, p.1 + 0.5 * h), u);
        }
    }
    for &(id, lon, lat) in &geo.junctions {
        let (x, y) = px(spec, lon, lat);
        match side.get(&id) {
            Some(&k) if k < 2 => {
                for q in 0..4 {
                    let (sin, cos) = (f64::from(q) * std::f64::consts::FRAC_PI_4).sin_cos();
                    let r = 0.85 * h;
                    stitch(
                        &mut wool[k][rng.random_range(0..3)],
                        (x, y),
                        (r * cos, r * sin),
                    );
                }
            }
            Some(_) => {
                let r = 0.95 * h;
                stitch(&mut cross, (x, y), (r, r));
                stitch(&mut cross, (x, y), (r, -r));
            }
            None => {}
        }
    }
    let _ = writeln!(
        s,
        r#"<g clip-path="url(#frame)" fill="none" stroke-linecap="round">"#
    );
    thread(&mut s, &plain, PLAIN, 0.38 * h, 0.9);
    thread(&mut s, &shadow, "#3a2f20", 0.5 * h, 0.25);
    for (ds, colors) in wool.iter().zip(WOOL) {
        for (d, c) in ds.iter().zip(colors) {
            thread(&mut s, d, c, 0.55 * h, 1.0);
        }
    }
    thread(&mut s, &cross, CROSS, 0.5 * h, 1.0);
    s.push_str("</g>\n");

    let seam = format!(r#"fill="none" stroke="{THREAD}" stroke-width="4" stroke-dasharray="13 8""#);
    let _ = writeln!(
        s,
        r#"<rect x="{m:.1}" y="{m:.1}" width="{iw:.1}" height="{ih:.1}" {seam}/>"#
    );
    let t = spec.title.trim();
    if !t.is_empty() {
        let size = (W * 0.8 / text_width(t, 1.0)).min(64.0);
        let (bw, bh) = (text_width(t, size) + 1.2 * size, 1.55 * size);
        let (x, y) = ((W - bw) / 2.0, H * 0.075 - bh / 2.0);
        let _ = writeln!(
            s,
            r#"<rect x="{x:.1}" y="{y:.1}" width="{bw:.1}" height="{bh:.1}" fill="{LINEN}"/><rect x="{x:.1}" y="{y:.1}" width="{bw:.1}" height="{bh:.1}" {seam}/>
<text x="{:.1}" y="{:.1}" font-size="{size:.1}" fill="{THREAD}" text-anchor="middle">{}</text>"#,
            W / 2.0,
            H * 0.075 + 0.3 * size,
            escape(t)
        );
    }
    let lines: Vec<&str> = spec
        .note
        .split('\n')
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if !lines.is_empty() {
        let widest = lines.iter().map(|l| text_width(l, 1.0)).fold(0.0, f64::max);
        let size = (W * 0.8 / widest).min(34.0);
        let (x, lh) = (W * 0.08, 1.2 * size);
        let top = H * 0.925 - lh * lines.len() as f64;
        let _ = write!(
            s,
            r#"<rect x="{:.1}" y="{:.1}" width="{:.1}" height="{:.1}" fill="{LINEN}"/><text font-size="{size:.1}" font-style="italic" fill="{THREAD}">"#,
            x - 0.5 * size,
            top - 0.3 * size,
            widest * size + size,
            lh * lines.len() as f64 + 0.6 * size,
        );
        for (i, l) in lines.iter().enumerate() {
            let y = top + lh * (i as f64 + 0.8);
            let _ = write!(s, r#"<tspan x="{x:.1}" y="{y:.1}">{}</tspan>"#, escape(l));
        }
        s.push_str("</text>\n");
    }
    if !spec.credit.is_empty() {
        let _ = writeln!(
            s,
            r#"<text x="{:.1}" y="{:.1}" font-size="17" fill="{THREAD}" text-anchor="end">{}</text>"#,
            W - m,
            H - 0.45 * m,
            escape(&spec.credit)
        );
    }
    s.push_str("</svg>\n");
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> Spec {
        Spec {
            look: crate::card::Look::Stitch,
            lat: 47.66,
            lon: 9.176,
            width_m: 900.0,
            title: "Der Faden".into(),
            note: "<Glut> & Flut".into(),
            credit: "© OpenStreetMap-Mitwirkende".into(),
        }
    }

    #[test]
    fn only_streets_of_one_side_are_in_wool() {
        let geo = Geo {
            streets: vec![vec![[9.172, 47.658], [9.18, 47.662]]],
            ends: vec![(1, 2)],
            ..Default::default()
        };
        let wool = |fire: Vec<i64>, water: Vec<i64>| {
            let sides = Sides {
                fire,
                water,
                ..Default::default()
            };
            let v = svg(&spec(), &geo, &sides);
            (v.contains(WOOL[0][1]), v.contains(WOOL[1][1]))
        };
        assert_eq!(wool(vec![1, 2], vec![]), (true, false));
        assert_eq!(wool(vec![], vec![1, 2]), (false, true));
        assert_eq!(wool(vec![1], vec![2]), (false, false));
        assert_eq!(wool(vec![1], vec![]), (false, false));
    }

    #[test]
    fn stitches_leave_room_for_a_parallel_street() {
        let mut near = Near::new();
        near.insert(cell(50.0, 56.0), vec![(1, (1.0, 0.0))]);
        let at = |d| room(&near, 0, (50.0, 50.0), d, 5.6);
        assert!(at((1.0, 0.0)) < 4.0);
        assert_eq!(room(&near, 1, (50.0, 50.0), (1.0, 0.0), 5.6), 5.6, "itself");
        assert!(half(5000.0) < half(900.0));
    }
}

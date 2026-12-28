//! Position plausibility. A fix that implies an impossible speed locks claims,
//! ratings, points and analytics for a while: stops teleport and tap-to-move
//! cheats, and keeps people on a bus out of the dwell counts. Two checks: the
//! jump since the last fix (with slack for GPS noise) and the mean speed over
//! the last 20-60 s, where jitter averages out but sustained speed doesn't.
//! Plus the phone's own (Doppler) speed, which catches city driving with its
//! stops right from the first fix: one fix above ~40 km/h, or two above
//! ~25 km/h within 30 s (a fast cyclist may hit it now and then: 1 min wait).
//!
//! Phones often start with a coarse or old position and correct it by hundreds
//! of metres. So after a start or a gap the GPS settles for a moment: a
//! correction starts over instead of locking, if the last place before the gap
//! allows it and nothing was done yet (else a reconnect would be a teleport).

use std::collections::VecDeque;

use bevy::prelude::*;

/// `ELEMENTS_ALLOW_SIM=1`: `?sim` tap-to-move works and nothing is checked
/// (dev and tests only).
#[derive(Resource, Clone, Copy)]
pub struct AllowSim(pub bool);

impl AllowSim {
    pub fn from_env() -> Self {
        Self(std::env::var("ELEMENTS_ALLOW_SIM").is_ok_and(|v| v == "1"))
    }
}

/// Before the first fix (and indoors after a hold): claims, ratings and
/// presence all fail by distance.
pub const NOWHERE: Vec3 = Vec3::new(1.0e7, 0.0, 1.0e7);

/// What became of a GPS fix.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fix {
    Ok,
    /// Too coarse to believe the jump: the player stays where they were.
    Ignored,
    Locked,
}

/// The GPS is settling: until when, and the last place before the gap.
struct Settle {
    until: f64,
    from: Option<(Vec3, f64)>,
}

#[derive(Component, Default)]
pub struct Motion {
    recent: VecDeque<(Vec3, f64)>,
    /// Times of fixes whose reported speed was above `fast_ms` (cheat.rs).
    fast: VecDeque<f64>,
    locked_until: f64,
    settle: Option<Settle>,
    /// Made-up tracks at walking speed (see plausible.rs).
    pub track: crate::plausible::Track,
    /// Find not known yet within reach, and since when (uncover by being there).
    pub at_find: Option<(i64, f64)>,
    /// Near a shared find (not counted yet) since then (`finds.rs`).
    pub at_shared: Option<(i64, f64)>,
    /// `Rules::rise`: waiting at this junction since then; no new rise before `rise_next`.
    pub at_rise: Option<(i64, f64)>,
    pub rise_next: f64,
    /// The last accepted fix (past the speed check; every one on test servers).
    pub last_fix: Option<(Vec3, f64)>,
    /// Plausible playing time this connection (gaps over 30 s don't count).
    played_s: f64,
    last_ok: Option<f64>,
    /// Full strength from the start: played on an earlier day, confirmed on
    /// site, or a test server.
    pub trusted: bool,
    /// Indoors: the junction scanned last, held for a while (`indoor.rs`).
    pub held: Option<crate::indoor::Held>,
    /// Indoors: where and when the last code was taken (stays after the hold).
    pub last_scan: Option<(i64, Vec3, f64)>,
    /// The last accepted fix from the phone's own GPS (outdoor codes, `indoor.rs`).
    pub gps_at: Option<f64>,
}

/// New identities claim with this share of their strength until they have
/// played `trust_after_s`.
pub const NEW_STRENGTH: f32 = 0.5;

/// `ELEMENTS_TRUST_AFTER_S` (default 600; 0 = full strength at once).
pub fn trust_after_s() -> f64 {
    static T: std::sync::LazyLock<f64> = std::sync::LazyLock::new(|| {
        std::env::var("ELEMENTS_TRUST_AFTER_S")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(600.0)
    });
    *T
}

impl Motion {
    /// Record a fix of the phone's GPS (`speed` in m/s, `acc` in m).
    pub fn gps(&mut self, p: Vec3, now: f64, speed: Option<f32>, acc: Option<f32>) -> Fix {
        let c = crate::cheat::get();
        let last = self.recent.back().copied();
        let gap = last.is_none_or(|(_, t)| now - t > c.gap_s);
        // Reachable from an earlier place, by bus or train if away for long?
        let reach = |(q, t): (Vec3, f64)| {
            let dt = (now - t).max(0.0);
            let v = if dt >= c.away_min_s {
                c.away_ms.max(c.max_speed_ms)
            } else {
                c.max_speed_ms
            };
            p.distance(q) <= v * dt as f32 + c.jump_slack_m
        };
        let far = if gap {
            last.is_some_and(|l| !reach(l))
        } else {
            self.too_fast(p, now)
        };
        if far && acc.is_some_and(|a| a > c.poor_m) {
            return Fix::Ignored;
        }
        if gap {
            self.settle = Some(Settle {
                until: now + c.settle_s,
                from: last,
            });
        }
        let settles = self
            .settle
            .as_ref()
            .is_some_and(|s| now < s.until && s.from.is_none_or(reach));
        if settles && (gap || far) {
            self.recent.clear();
        }
        if self.record(p, now, speed) {
            return Fix::Ok;
        }
        // For tuning: how far and how long, never where.
        info!(
            gap,
            metres = last.map(|(q, _)| p.distance(q) as u32),
            secs = last.map(|(_, t)| (now - t) as u32),
            ?speed,
            ?acc,
            "implausible fix: locked"
        );
        Fix::Locked
    }

    /// The player did something here: no more free corrections.
    pub fn acted(&mut self) {
        self.settle = None;
    }

    /// Record a scanned place, checked strictly; false if it was implausible
    /// (the player is then locked).
    pub fn fix(&mut self, p: Vec3, now: f64, speed: Option<f32>) -> bool {
        self.settle = None;
        self.record(p, now, speed)
    }

    /// Too far from the last fix, or too fast over the window?
    fn too_fast(&self, p: Vec3, now: f64) -> bool {
        let c = crate::cheat::get();
        let too_far = |&(q, t): &(Vec3, f64), slack: f32| {
            p.distance(q) > c.max_speed_ms * (now - t).max(0.0) as f32 + slack
        };
        let jump = self
            .recent
            .back()
            .is_some_and(|f| too_far(f, c.jump_slack_m));
        // oldest fix still inside the window, if it is old enough
        let window = self
            .recent
            .front()
            .filter(|(_, t)| now - t >= c.window_min_s)
            .is_some_and(|f| too_far(f, c.window_slack_m));
        jump || window
    }

    fn record(&mut self, p: Vec3, now: f64, speed: Option<f32>) -> bool {
        let c = crate::cheat::get();
        let too_fast = self.too_fast(p, now);
        while self.fast.front().is_some_and(|t| now - t > c.fast_window_s) {
            self.fast.pop_front();
        }
        let speed = speed.filter(|v| v.is_finite()).unwrap_or(0.0);
        if speed > c.fast_ms {
            self.fast.push_back(now);
        }
        let driving = speed > c.drive_ms || self.fast.len() >= 2;
        let ok = !too_fast && !driving;
        if ok {
            if let Some(dt) = self
                .last_ok
                .map(|l| now - l)
                .filter(|&dt| dt > 0.0 && dt <= 30.0)
            {
                self.played_s += dt;
            }
            self.last_ok = Some(now);
        } else {
            self.last_ok = None;
        }
        if !ok {
            self.locked_until = now + c.lock_s;
            self.recent.clear();
            self.fast.clear();
            self.settle = None;
        }
        self.recent.push_back((p, now));
        while self
            .recent
            .front()
            .is_some_and(|(_, t)| now - t > c.window_max_s)
        {
            self.recent.pop_front();
        }
        ok
    }

    pub fn with_trust(trusted: bool) -> Self {
        Self {
            trusted,
            ..Default::default()
        }
    }

    /// Claims at full strength (see [`NEW_STRENGTH`]).
    pub fn full_strength(&self) -> bool {
        self.trusted || self.played_s >= trust_after_s()
    }

    pub fn locked(&self, now: f64) -> bool {
        now < self.locked_until
    }

    /// Seconds until claims are possible again (0 when not locked).
    pub fn lock_left(&self, now: f64) -> f32 {
        (self.locked_until - now).max(0.0) as f32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn walk(m: &mut Motion, pts: impl Iterator<Item = (f32, f64)>) -> Vec<bool> {
        pts.map(|(x, t)| m.fix(Vec3::new(x, 0.0, 0.0), t, None))
            .collect()
    }

    #[test]
    fn walking_and_jitter_pass() {
        let mut m = Motion::default();
        // 1.4 m/s with +-15 m jitter every other second, 5 minutes
        let pts = (0..300).map(|i| {
            let j = if i % 2 == 0 { 15.0 } else { -15.0 };
            (i as f32 * 1.4 + j, i as f64)
        });
        assert!(walk(&mut m, pts).into_iter().all(|ok| ok));
        assert!(!m.locked(300.0));
    }

    #[test]
    fn strength_grows_with_plausible_play() {
        let mut m = Motion::default();
        assert!(!m.full_strength());
        // 9 minutes walking, then a 5-minute gap that doesn't count
        for i in 0..540 {
            m.fix(Vec3::new(i as f32 * 1.4, 0.0, 0.0), i as f64, None);
        }
        m.fix(Vec3::new(756.0, 0.0, 0.0), 840.0, None);
        assert!(!m.full_strength(), "gap not counted");
        for i in 841..905 {
            m.fix(
                Vec3::new(756.0 + (i - 840) as f32 * 1.4, 0.0, 0.0),
                i as f64,
                None,
            );
        }
        assert!(m.full_strength(), "10 minutes of play");
        let trusted = Motion {
            trusted: true,
            ..Default::default()
        };
        assert!(trusted.full_strength());
    }

    #[test]
    fn teleport_locks_for_a_minute() {
        let mut m = Motion::default();
        assert!(m.fix(Vec3::ZERO, 0.0, None));
        assert!(!m.fix(Vec3::new(300.0, 0.0, 0.0), 1.0, None));
        assert!(m.locked(30.0) && !m.locked(62.0));
    }

    fn at(x: f32) -> Vec3 {
        Vec3::new(x, 0.0, 0.0)
    }

    #[test]
    fn first_fixes_may_be_corrected() {
        // Cell tower, Wi-Fi, GPS.
        let mut m = Motion::default();
        assert_eq!(m.gps(at(1500.0), 0.0, None, Some(1200.0)), Fix::Ok);
        assert_eq!(m.gps(at(200.0), 3.0, None, Some(60.0)), Fix::Ok);
        assert_eq!(m.gps(at(0.0), 8.0, None, Some(8.0)), Fix::Ok);
        assert!(!m.locked(8.0));
        // Settled: a jump locks again.
        assert_eq!(m.gps(at(0.0), 30.0, None, Some(8.0)), Fix::Ok);
        assert_eq!(m.gps(at(900.0), 50.0, None, Some(8.0)), Fix::Locked);
    }

    #[test]
    fn no_correction_after_an_action() {
        let mut m = Motion::default();
        assert_eq!(m.gps(at(0.0), 0.0, None, Some(8.0)), Fix::Ok);
        m.acted();
        assert_eq!(m.gps(at(500.0), 5.0, None, Some(8.0)), Fix::Locked);
    }

    #[test]
    fn a_gap_is_no_teleport() {
        let mut m = Motion::default();
        m.gps(at(0.0), 0.0, None, Some(8.0));
        // A minute later 3 km away: no.
        assert_eq!(m.gps(at(3000.0), 60.0, None, Some(8.0)), Fix::Locked);
        // Nor in two steps, the first one reachable.
        let mut m = Motion::default();
        m.gps(at(0.0), 0.0, None, Some(8.0));
        assert_eq!(m.gps(at(400.0), 60.0, None, Some(8.0)), Fix::Ok);
        assert_eq!(m.gps(at(3000.0), 62.0, None, Some(8.0)), Fix::Locked);
        // An old position first, then back: fine.
        let mut m = Motion::default();
        m.gps(at(0.0), 0.0, None, Some(8.0));
        assert_eq!(m.gps(at(400.0), 60.0, None, Some(8.0)), Fix::Ok);
        assert_eq!(m.gps(at(10.0), 62.0, None, Some(8.0)), Fix::Ok);
    }

    #[test]
    fn a_ride_while_away_passes() {
        let mut m = Motion::default();
        m.gps(at(0.0), 0.0, None, Some(8.0));
        // 12 km in 10 minutes, the app closed.
        assert_eq!(m.gps(at(12_000.0), 600.0, None, Some(8.0)), Fix::Ok);
        let mut m = Motion::default();
        m.gps(at(0.0), 0.0, None, Some(8.0));
        assert_eq!(m.gps(at(100_000.0), 600.0, None, Some(8.0)), Fix::Locked);
    }

    #[test]
    fn a_coarse_jump_is_ignored() {
        let mut m = Motion::default();
        m.gps(at(0.0), 0.0, None, Some(8.0));
        m.acted();
        assert_eq!(m.gps(at(2000.0), 10.0, None, Some(1500.0)), Fix::Ignored);
        assert_eq!(m.gps(at(5.0), 12.0, None, Some(8.0)), Fix::Ok);
        assert!(!m.locked(12.0));
    }

    #[test]
    fn sustained_speed_is_caught() {
        let mut m = Motion::default();
        // 15 m/s (54 km/h): 7 m/s over the limit eats the slack in seconds
        let res = walk(&mut m, (0..30).map(|i| (i as f32 * 15.0, i as f64)));
        assert!(res.iter().any(|ok| !ok));
    }

    #[test]
    fn reported_speed_catches_city_driving() {
        // One fix at 45 km/h, even without any history.
        let mut m = Motion::default();
        assert!(!m.fix(Vec3::ZERO, 0.0, Some(12.5)));
        assert!(m.locked(1.0));
        // Two at 28 km/h within 30 s; stops in between don't help.
        let mut m = Motion::default();
        assert!(m.fix(Vec3::ZERO, 0.0, Some(7.8)));
        assert!(m.fix(Vec3::new(5.0, 0.0, 0.0), 10.0, Some(0.0)));
        assert!(!m.fix(Vec3::new(10.0, 0.0, 0.0), 20.0, Some(7.8)));
    }

    #[test]
    fn cycling_now_and_then_passes() {
        // 25+ km/h once, then again only after the 30 s window.
        let mut m = Motion::default();
        assert!(m.fix(Vec3::ZERO, 0.0, Some(7.5)));
        assert!(m.fix(Vec3::new(150.0, 0.0, 0.0), 40.0, Some(7.5)));
        assert!(!m.locked(41.0));
    }
}

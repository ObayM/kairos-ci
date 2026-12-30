use chrono::{DateTime, TimeZone};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pause {
    HalfHour,
    Hour,
    Tomorrow,
}

impl Pause {
    pub fn until<Tz: TimeZone>(self, now: &DateTime<Tz>) -> Option<f64> {
        match self {
            Pause::HalfHour => Some(now.timestamp() as f64 + 30.0 * 60.0),
            Pause::Hour => Some(now.timestamp() as f64 + 60.0 * 60.0),
            Pause::Tomorrow => next_morning(now),
        }
    }
}

/// Five in the morning, so it means the same at 23:50 and at half past midnight.
fn next_morning<Tz: TimeZone>(now: &DateTime<Tz>) -> Option<f64> {
    let today = now.date_naive();
    [today, today.succ_opt()?]
        .into_iter()
        .filter_map(|day| now.timezone().from_local_datetime(&day.and_hms_opt(5, 0, 0)?).earliest())
        .find(|t| t > now)
        .map(|t| t.timestamp() as f64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use chrono_tz::{America, Tz};

    fn at(tz: Tz, y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Tz> {
        tz.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap()
    }

    fn hours_until(now: &DateTime<Tz>) -> f64 {
        (Pause::Tomorrow.until(now).unwrap() - now.timestamp() as f64) / 3600.0
    }

    #[test]
    fn fixed_durations_add_to_now() {
        let now = Utc.with_ymd_and_hms(2025, 6, 1, 12, 0, 0).unwrap();
        let t = now.timestamp() as f64;
        assert_eq!(Pause::HalfHour.until(&now), Some(t + 1800.0));
        assert_eq!(Pause::Hour.until(&now), Some(t + 3600.0));
    }

    #[test]
    fn tomorrow_is_five_in_the_morning_also_after_midnight() {
        let want = Utc.with_ymd_and_hms(2025, 6, 2, 5, 0, 0).unwrap().timestamp() as f64;
        for (d, h, mi) in [(1, 5, 0), (1, 15, 30), (1, 23, 50), (2, 0, 30), (2, 4, 0)] {
            let now = Utc.with_ymd_and_hms(2025, 6, d, h, mi, 0).unwrap();
            assert_eq!(Pause::Tomorrow.until(&now), Some(want), "{now}");
        }
    }

    #[test]
    fn tomorrow_follows_the_local_clock_through_a_time_change() {
        // New York goes from 02:00 to 03:00 one night and back from 02:00 to 01:00 the other.
        assert_eq!(hours_until(&at(America::New_York, 2024, 3, 10, 0, 30)), 3.5);
        assert_eq!(hours_until(&at(America::New_York, 2024, 11, 3, 0, 30)), 5.5);
    }
}

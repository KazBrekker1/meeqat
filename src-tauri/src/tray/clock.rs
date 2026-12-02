//! Menu-bar countdown title, computed in Rust from the prayer schedule.
//!
//! Driving `tray.setTitle()` from the hidden main webview's `setInterval` freezes
//! whenever macOS throttles or suspends that webview. Keeping a rolling multi-day
//! schedule here lets a Rust background thread update the menu bar on every minute
//! boundary — across prayer boundaries and midnight — even while the main window
//! stays closed for days.

use std::collections::HashSet;
use std::time::Duration;

use serde::Deserialize;

pub const DEFAULT_TITLE: &str = "Meeqat";
const MINUTE_MS: i64 = 60_000;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayPrayer {
    /// Unix epoch milliseconds for this prayer.
    pub at_ms: i64,
    /// Display label, e.g. "Fajr", "Sunrise", "Dhuhr".
    pub label: String,
}

/// Compute the menu-bar title at `now_ms` and how long until it will next change.
///
/// `entries` must be sorted ascending by `at_ms`. When all entries are in the past
/// (e.g. the main window stayed closed past the cached horizon), the last day's
/// entries are shifted forward in 24-hour steps so the title never freezes.
pub fn title_at(entries: &[TrayPrayer], now_ms: i64) -> (String, Option<Duration>) {
    let Some((next_at_ms, label)) = next_prayer(entries, now_ms) else {
        return (DEFAULT_TITLE.to_string(), None);
    };

    let diff_ms = (next_at_ms - now_ms).max(0);
    let total_mins = (diff_ms / 1000) / 60;
    let hours = total_mins / 60;
    let mins = total_mins % 60;
    let title = format!("{label} in {hours:02}:{mins:02}");

    // `total_mins` drops by 1 the millisecond `diff_ms` crosses below `total_mins * 60_000`.
    // During the final minute (`total_mins == 0`), the next change is the prayer boundary.
    let wait_ms = if total_mins > 0 {
        (diff_ms % MINUTE_MS) + 1
    } else {
        diff_ms.max(1)
    };

    (title, Some(Duration::from_millis(wait_ms as u64)))
}

fn next_prayer(entries: &[TrayPrayer], now_ms: i64) -> Option<(i64, &str)> {
    if entries.is_empty() {
        return None;
    }
    if let Some(p) = entries.iter().find(|p| p.at_ms > now_ms) {
        return Some((p.at_ms, p.label.as_str()));
    }

    // Past the cached horizon: take the last day's distinct labels and step forward in whole days.
    let last_at = entries.last()?.at_ms;
    let mut seen: HashSet<&str> = HashSet::new();
    let mut last_day: Vec<&TrayPrayer> = Vec::new();
    for p in entries.iter().rev() {
        if last_at - p.at_ms >= DAY_MS || !seen.insert(p.label.as_str()) {
            break;
        }
        last_day.push(p);
    }
    last_day.reverse();

    let base_days = ((now_ms - last_at) / DAY_MS).max(0) + 1;
    for extra in 0..=1 {
        let shift = (base_days + extra) * DAY_MS;
        if let Some(p) = last_day.iter().find(|p| p.at_ms + shift > now_ms) {
            return Some((p.at_ms + shift, p.label.as_str()));
        }
    }
    let first = last_day.first()?;
    let shift = ((now_ms - first.at_ms) / DAY_MS + 1) * DAY_MS;
    Some((first.at_ms + shift, first.label.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: i64 = 3_600_000;
    const M: i64 = 60_000;
    const S: i64 = 1_000;

    fn p(at_ms: i64, label: &str) -> TrayPrayer {
        TrayPrayer { at_ms, label: label.to_string() }
    }

    fn day(base: i64) -> Vec<TrayPrayer> {
        vec![
            p(base + 4 * H + 30 * M, "Fajr"),
            p(base + 6 * H, "Sunrise"),
            p(base + 12 * H, "Dhuhr"),
            p(base + 15 * H + 15 * M, "Asr"),
            p(base + 18 * H, "Maghrib"),
            p(base + 19 * H + 30 * M, "Isha"),
        ]
    }

    #[test]
    fn empty_schedule_shows_default_title() {
        assert_eq!(title_at(&[], 1_000_000), (DEFAULT_TITLE.to_string(), None));
    }

    #[test]
    fn formats_countdown_and_wakes_at_exact_minute_flip() {
        let base = 1_700_000_000_000;
        let entries = day(base);
        // 2h 14m 30s before Asr (15:15 -> 13:00:30).
        let now = base + 13 * H + 30 * S;
        let (title, wait) = title_at(&entries, now);
        assert_eq!(title, "Asr in 02:14");
        assert_eq!(wait, Some(Duration::from_millis(30_001)));

        // At that wakeup, 2h 13m 59.999s remain -> 02:13.
        let (next_title, _) = title_at(&entries, now + 30_001);
        assert_eq!(next_title, "Asr in 02:13");
    }

    #[test]
    fn advances_right_at_prayer_boundary() {
        let base = 1_700_000_000_000;
        let entries = day(base);
        // 10s before Asr (15:14:50): shows 00:00 and waits 10s.
        let now = base + 15 * H + 14 * M + 50 * S;
        let (title, wait) = title_at(&entries, now);
        assert_eq!(title, "Asr in 00:00");
        assert_eq!(wait, Some(Duration::from_secs(10)));

        // Exactly at Asr (15:15:00): switches to Maghrib (18:00 -> 02:45).
        let (next_title, _) = title_at(&entries, base + 15 * H + 15 * M);
        assert_eq!(next_title, "Maghrib in 02:45");
    }

    #[test]
    fn rolls_over_across_midnight_using_next_days_real_fajr() {
        let base = 1_700_000_000_000;
        let mut entries = day(base);
        // Day 2 Fajr is 2 minutes later (04:32).
        entries.push(p(base + DAY_MS + 4 * H + 32 * M, "Fajr"));
        let now = base + 22 * H; // 22:00 on day 1
        let (title, _) = title_at(&entries, now);
        assert_eq!(title, "Fajr in 06:32");
    }

    #[test]
    fn wraps_last_day_when_past_cached_horizon() {
        let base = 1_700_000_000_000;
        let mut entries = day(base);
        // Day 2 Isha is 1 minute earlier than Day 1 Isha (seasonal drift).
        let mut day2 = day(base + DAY_MS);
        day2.last_mut().unwrap().at_ms -= M;
        entries.extend(day2);

        // Day 3 at 05:00 (past Day 3 Fajr at 04:30, before Sunrise at 06:00).
        let now = base + 2 * DAY_MS + 5 * H;
        let (title, _) = title_at(&entries, now);
        assert_eq!(title, "Sunrise in 01:00");

        // Day 4 at 20:00 (past Isha): counts to Day 5 Fajr (04:30 -> 08:30).
        let now = base + 3 * DAY_MS + 20 * H;
        let (title, _) = title_at(&entries, now);
        assert_eq!(title, "Fajr in 08:30");
    }
}

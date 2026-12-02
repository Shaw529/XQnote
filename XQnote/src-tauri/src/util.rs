//! 共享小工具：月份 key、日期换算、重复策略下一次时间计算。
//! 这里只放纯函数，便于单元测试。

/// todo.date 'YYYY-MM-DD' 前缀取月份作为分片 key；无日期 -> inbox
pub fn month_key(date: &Option<String>) -> String {
    match date {
        Some(d) if d.len() >= 7 => d[..7].to_string(),
        _ => "inbox".to_string(),
    }
}

/// Howard Hinnant civil_from_days：Unix 天数 -> (y, m, d)
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// civil_from_days 的逆运算：(y, m, d) -> Unix 天数
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (if m > 2 { m - 3 } else { m + 9 }) as i64;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// 某年某月的天数
pub fn days_in_month(y: i64, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        _ => 30,
    }
}

pub fn parse_date(s: &str) -> Option<(i64, u32, u32)> {
    let mut it = s.split('-');
    let y = it.next()?.parse::<i64>().ok()?;
    let m = it.next()?.parse::<u32>().ok()?;
    let d = it.next()?.parse::<u32>().ok()?;
    if it.next().is_some() || !(1..=12).contains(&m) || d == 0 || d > days_in_month(y, m) {
        return None;
    }
    Some((y, m, d))
}

pub fn format_date(y: i64, m: u32, d: u32) -> String {
    format!("{y:04}-{m:02}-{d:02}")
}

/// 重复策略触发后的下一次日期。
/// - daily: +1 天
/// - weekly: +7 天
/// - monthly: +1 月，月末 clamp（1/31 -> 2/28，闰年 2/29）
/// - none / 无法解析：原样返回
pub fn next_occurrence(date: &str, repeat: &str) -> String {
    let Some((y, m, d)) = parse_date(date) else {
        return date.to_string();
    };
    match repeat {
        "daily" => {
            let (ny, nm, nd) = civil_from_days(days_from_civil(y, m, d) + 1);
            format_date(ny, nm, nd)
        }
        "weekly" => {
            let (ny, nm, nd) = civil_from_days(days_from_civil(y, m, d) + 7);
            format_date(ny, nm, nd)
        }
        "monthly" => {
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            let nd = d.min(days_in_month(ny, nm));
            format_date(ny, nm, nd)
        }
        _ => date.to_string(),
    }
}

/// UTC epoch 秒 -> UTC+8 HH:mm
pub fn hm_utc8_from_epoch_secs(secs: i64) -> String {
    let hms = (secs + 8 * 3600).rem_euclid(86400);
    format!("{:02}:{:02}", hms / 3600, (hms % 3600) / 60)
}

/// UTC epoch 秒 -> UTC+8 YYYY-MM-DD
pub fn date_utc8_from_epoch_secs(secs: i64) -> String {
    let days = (secs + 8 * 3600).div_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    format_date(y, m, d)
}

// ---------------- 测试辅助 ----------------

#[cfg(test)]
pub struct TestTempDir(pub std::path::PathBuf);

#[cfg(test)]
impl Drop for TestTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
static TEMP_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// 创建互不冲突的临时目录，Drop 时自动清理，避免污染真实数据目录
#[cfg(test)]
pub fn test_temp_dir(tag: &str) -> (std::path::PathBuf, TestTempDir) {
    let seq = TEMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "xqnote-test-{tag}-{}-{seq}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).expect("创建测试临时目录失败");
    (path.clone(), TestTempDir(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_roundtrip() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
        for (y, m, d) in [(1970, 1, 1), (1999, 12, 31), (2024, 2, 29), (2025, 1, 1)] {
            let z = days_from_civil(y, m, d);
            assert_eq!(civil_from_days(z), (y, m, d));
        }
    }

    #[test]
    fn utc8_date_and_hm() {
        assert_eq!(hm_utc8_from_epoch_secs(0), "08:00");
        assert_eq!(date_utc8_from_epoch_secs(0), "1970-01-01");
        // 2025-01-01T00:00:00Z -> 2025-01-01 08:00 (UTC+8)
        let z = days_from_civil(2025, 1, 1) * 86400;
        assert_eq!(date_utc8_from_epoch_secs(z), "2025-01-01");
        assert_eq!(hm_utc8_from_epoch_secs(z), "08:00");
        // 2025-01-01T20:30:00Z -> 2025-01-02 04:30 (UTC+8)
        assert_eq!(date_utc8_from_epoch_secs(z + 20 * 3600 + 30 * 60), "2025-01-02");
        assert_eq!(hm_utc8_from_epoch_secs(z + 20 * 3600 + 30 * 60), "04:30");
    }

    #[test]
    fn repeat_next_occurrence() {
        assert_eq!(next_occurrence("2025-01-31", "daily"), "2025-02-01");
        assert_eq!(next_occurrence("2024-02-28", "daily"), "2024-02-29");
        assert_eq!(next_occurrence("2025-01-28", "weekly"), "2025-02-04");
        assert_eq!(next_occurrence("2025-12-28", "weekly"), "2026-01-04");
        assert_eq!(next_occurrence("2025-01-31", "monthly"), "2025-02-28");
        assert_eq!(next_occurrence("2024-01-31", "monthly"), "2024-02-29");
        assert_eq!(next_occurrence("2025-03-15", "monthly"), "2025-04-15");
        assert_eq!(next_occurrence("2025-12-15", "monthly"), "2026-01-15");
        assert_eq!(next_occurrence("2025-01-31", "none"), "2025-01-31");
        assert_eq!(next_occurrence("bad-date", "daily"), "bad-date");
    }

    #[test]
    fn month_keys() {
        assert_eq!(month_key(&Some("2025-01-31".into())), "2025-01");
        assert_eq!(month_key(&None), "inbox");
        assert_eq!(month_key(&Some(String::new())), "inbox");
    }
}

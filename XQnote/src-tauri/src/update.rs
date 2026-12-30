use std::cmp::Ordering;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

pub const RELEASE_API_URL: &str = "https://api.github.com/repos/Shaw529/XQnote/releases/latest";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub name: String,
    pub download_url: String,
    pub size: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub download_url: Option<String>,
    pub published_at: String,
    pub assets: Vec<UpdateAsset>,
}

/// 去掉 tag 前缀（v / V）与首尾空白
pub fn parse_tag_version(tag: &str) -> String {
    tag.trim().trim_start_matches(['v', 'V']).to_string()
}

/// 语义化版本比较：数字逐段比较，预发布版本低于正式版本
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let parse = |s: &str| -> (Vec<u64>, Option<String>) {
        let s = parse_tag_version(s);
        let (core, pre) = match s.split_once('-') {
            Some((c, p)) => (c, Some(p.to_string())),
            None => (s.as_str(), None),
        };
        let nums = core
            .split('.')
            .map(|part| {
                part.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse::<u64>()
                    .unwrap_or(0)
            })
            .collect::<Vec<_>>();
        (nums, pre)
    };
    let (na, pa) = parse(a);
    let (nb, pb) = parse(b);
    let len = na.len().max(nb.len());
    for i in 0..len {
        let x = na.get(i).copied().unwrap_or(0);
        let y = nb.get(i).copied().unwrap_or(0);
        if x != y {
            return x.cmp(&y);
        }
    }
    match (pa, pb) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => x.cmp(&y),
    }
}

/// 优先选择 NSIS 安装包，其次常见 Windows 安装包
pub fn pick_download_url(assets: &[UpdateAsset]) -> Option<String> {
    let find = |pred: &dyn Fn(&UpdateAsset) -> bool| -> Option<&UpdateAsset> {
        assets.iter().find(|a| pred(a))
    };
    let is = |a: &UpdateAsset, suffix: &str| a.name.to_lowercase().ends_with(suffix);
    find(&|a| is(a, "-setup.exe"))
        .or_else(|| find(&|a| is(a, ".exe")))
        .or_else(|| find(&|a| is(a, ".msi")))
        .map(|a| a.download_url.clone())
}

/// 解析 GitHub Releases API 返回的 JSON 为前端需要的更新信息
pub fn parse_release_value(value: &Value, current_version: &str) -> Result<UpdateInfo, String> {
    let tag = value
        .get("tag_name")
        .and_then(Value::as_str)
        .ok_or_else(|| "update_parse".to_string())?;
    let latest_version = parse_tag_version(tag);
    if latest_version.is_empty() {
        return Err("update_parse".to_string());
    }
    let assets = value
        .get("assets")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|a| {
                    let name = a.get("name")?.as_str()?.to_string();
                    let download_url = a.get("browser_download_url")?.as_str()?.to_string();
                    let size = a.get("size").and_then(Value::as_u64).unwrap_or(0);
                    Some(UpdateAsset { name, download_url, size })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let release_url = value
        .get("html_url")
        .and_then(Value::as_str)
        .unwrap_or("https://github.com/Shaw529/XQnote/releases")
        .to_string();
    let release_name = value
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(tag)
        .to_string();
    let release_notes = value
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let published_at = value
        .get("published_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let has_update = compare_versions(&latest_version, current_version) == Ordering::Greater;
    let download_url = pick_download_url(&assets);
    Ok(UpdateInfo {
        current_version: parse_tag_version(current_version),
        latest_version,
        has_update,
        release_name,
        release_notes,
        release_url,
        download_url,
        published_at,
        assets,
    })
}

fn now_current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
pub fn app_version() -> String {
    now_current_version().to_string()
}

#[tauri::command]
pub async fn check_update() -> Result<UpdateInfo, String> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("XQnote/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "update_network".to_string())?;
    let resp = client
        .get(RELEASE_API_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| "update_network".to_string())?;
    let status = resp.status();
    if !status.is_success() {
        return Err(if status.as_u16() == 403 || status.as_u16() == 429 {
            "update_rate_limited".to_string()
        } else {
            "update_http".to_string()
        });
    }
    let value: Value = resp.json().await.map_err(|_| "update_parse".to_string())?;
    parse_release_value(&value, now_current_version())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compare_versions_handles_numeric_segments() {
        assert_eq!(compare_versions("1.0.10", "1.0.2"), Ordering::Greater);
        assert_eq!(compare_versions("v1.0.2", "1.0.2"), Ordering::Equal);
        assert_eq!(compare_versions("1.2.0", "1.10.0"), Ordering::Less);
        assert_eq!(compare_versions("2.0.0", "2.0.0-beta.1"), Ordering::Greater);
        assert_eq!(compare_versions("2.0.0-beta.1", "2.0.0"), Ordering::Less);
    }

    #[test]
    fn parse_tag_strips_prefix_and_spaces() {
        assert_eq!(parse_tag_version(" v1.2.3 "), "1.2.3");
        assert_eq!(parse_tag_version("V2.0.0"), "2.0.0");
        assert_eq!(parse_tag_version("1.0.0"), "1.0.0");
    }

    #[test]
    fn picks_setup_exe_first() {
        let assets = vec![
            UpdateAsset { name: "notes.zip".into(), download_url: "https://e/notes.zip".into(), size: 1 },
            UpdateAsset { name: "XQnote_1.0.3_x64-setup.exe".into(), download_url: "https://e/setup.exe".into(), size: 2 },
            UpdateAsset { name: "other.exe".into(), download_url: "https://e/other.exe".into(), size: 3 },
        ];
        assert_eq!(pick_download_url(&assets).as_deref(), Some("https://e/setup.exe"));
        assert_eq!(pick_download_url(&[]), None);
    }

    #[test]
    fn parses_release_json_and_detects_update() {
        let payload = json!({
            "tag_name": "v1.2.0",
            "name": "XQnote v1.2.0",
            "body": "更新说明",
            "html_url": "https://github.com/Shaw529/XQnote/releases/tag/v1.2.0",
            "published_at": "2026-12-20T00:00:00Z",
            "assets": [
                { "name": "XQnote_1.2.0_x64-setup.exe", "browser_download_url": "https://e/setup.exe", "size": 123 }
            ]
        });
        let info = parse_release_value(&payload, "1.0.2").unwrap();
        assert!(info.has_update);
        assert_eq!(info.latest_version, "1.2.0");
        assert_eq!(info.current_version, "1.0.2");
        assert_eq!(info.release_notes, "更新说明");
        assert_eq!(info.download_url.as_deref(), Some("https://e/setup.exe"));
        assert_eq!(info.assets.len(), 1);

        let same = parse_release_value(&payload, "1.2.0").unwrap();
        assert!(!same.has_update);
    }

    #[test]
    fn missing_tag_is_parse_error() {
        let payload = json!({ "name": "no tag" });
        assert_eq!(parse_release_value(&payload, "1.0.2"), Err("update_parse".to_string()));
    }
}

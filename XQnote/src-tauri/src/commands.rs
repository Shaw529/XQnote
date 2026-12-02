use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{json, Value};
use futures_util::StreamExt;
use tauri::ipc::Channel;
use tauri::{Manager, State};

use crate::model::{now_ms, Todo};
use crate::state::AppState;
use crate::store::Store;
use crate::util::month_key;

pub use crate::util::civil_from_days;

// ---------------------------------------------------------------------------
// 基础数据命令
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn load_all(state: State<'_, AppState>) -> Result<Value, String> {
    let store = state.store();
    store.ensure_dir()?;
    let todos = load_all_inner(&store)?;
    let settings = store.load_settings();
    Ok(json!({ "todos": todos, "settings": settings }))
}

#[tauri::command]
pub fn save_todo(state: State<'_, AppState>, todo: Todo) -> Result<Todo, String> {
    save_todo_inner(&state, todo)
}

/// 保存前从所有分片（含 inbox）删除同 id 的旧副本；改期时一并迁移子待办。
pub fn save_todo_inner(state: &AppState, todo: Todo) -> Result<Todo, String> {
    let store = state.store();
    store.ensure_dir()?;

    // 找到旧日期，判断是否需要迁移子待办
    let mut old_date: Option<Option<String>> = None;
    for m in store.list_month_keys() {
        let shard = store.load_shard(&m)?;
        if let Some(old) = shard.todos.iter().find(|t| t.id == todo.id) {
            old_date = Some(old.date.clone());
            break;
        }
    }
    let date_changed = match old_date {
        Some(d) => d != todo.date,
        None => false,
    };

    // 清除所有分片里的旧副本（包括历史改期残留），并收集需要迁移的子待办
    let mut children: Vec<Todo> = Vec::new();
    for m in store.list_month_keys() {
        let mut shard = store.load_shard(&m)?;
        if shard.todos.is_empty() {
            continue;
        }
        let before = shard.todos.len();
        shard.todos.retain(|t| {
            if t.id == todo.id {
                false
            } else if date_changed && t.parent_id.as_deref() == Some(todo.id.as_str()) {
                children.push(t.clone());
                false
            } else {
                true
            }
        });
        if shard.todos.len() != before {
            store.save_shard(&m, &shard)?;
        }
    }

    // 写入目标分片：父待办 + 迁移过来的子待办
    let mk = month_key(&todo.date);
    let mut target = store.load_shard(&mk)?;
    for child in &mut children {
        child.date = todo.date.clone();
        child.updated_at = now_ms();
        upsert_todo(&mut target.todos, child.clone());
    }
    upsert_todo(&mut target.todos, todo.clone());
    store.save_shard(&mk, &target)?;
    Ok(todo)
}

static SUB_SEQ: AtomicU64 = AtomicU64::new(0);

/// 子待办专用追加命令：服务端生成唯一 id，仅向分片追加，绝不覆盖已有子项
#[tauri::command]
pub fn add_sub_todo(
    state: State<'_, AppState>,
    parent_id: String,
    title: String,
) -> Result<Todo, String> {
    add_sub_todo_inner(&state, &parent_id, &title)
}

pub fn add_sub_todo_inner(state: &AppState, parent_id: &str, title: &str) -> Result<Todo, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("子待办内容不能为空".to_string());
    }
    let store = state.store();
    store.ensure_dir()?;

    let mut found = false;
    let mut parent_date: Option<String> = None;
    for m in store.list_month_keys() {
        if let Some(parent) = store.load_shard(&m)?.todos.iter().find(|t| t.id == parent_id) {
            found = true;
            parent_date = parent.date.clone();
            break;
        }
    }
    if !found {
        return Err(format!("父待办不存在: {parent_id}"));
    }

    let now = now_ms();
    let id = format!("sub-{}-{:06}", now, SUB_SEQ.fetch_add(1, Ordering::Relaxed));
    let child = Todo {
        id,
        title: title.to_string(),
        date: parent_date,
        parent_id: Some(parent_id.to_string()),
        created_at: now,
        updated_at: now,
        ..Default::default()
    };
    let mk = month_key(&child.date);
    let mut shard = store.load_shard(&mk)?;
    shard.todos.push(child.clone());
    store.save_shard(&mk, &shard)?;
    Ok(child)
}

#[tauri::command]
pub fn delete_todo(
    state: State<'_, AppState>,
    id: String,
    date: Option<String>,
) -> Result<(), String> {
    delete_todo_inner(&state, &id, date)
}

/// 遍历所有分片删除该 id 及其子待办；date 参数仅用于兼容前端契约。
pub fn delete_todo_inner(state: &AppState, id: &str, date: Option<String>) -> Result<(), String> {
    let _ = date;
    let store = state.store();
    for m in store.list_month_keys() {
        let mut shard = store.load_shard(&m)?;
        if shard.todos.is_empty() {
            continue;
        }
        let before = shard.todos.len();
        shard.todos.retain(|t| t.id != id && t.parent_id.as_deref() != Some(id));
        if shard.todos.len() != before {
            store.save_shard(&m, &shard)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: Value) -> Result<(), String> {
    state.store().save_settings(&settings)
}

#[tauri::command]
pub fn data_dir(state: State<'_, AppState>) -> String {
    state.store().dir.display().to_string()
}

#[tauri::command]
pub fn change_data_dir(state: State<'_, AppState>, new_dir: String) -> Result<(), String> {
    change_data_dir_inner(&state, new_dir)
}

/// 迁移现有 json 文件到新目录，并更新 AppState.data_dir
pub fn change_data_dir_inner(state: &AppState, new_dir: String) -> Result<(), String> {
    if new_dir.trim().is_empty() {
        return Err("数据目录不能为空".to_string());
    }
    let target = PathBuf::from(&new_dir);
    let old = state.data_dir.lock().unwrap().clone();
    if old == target {
        return Ok(());
    }
    Store::new(old).migrate_to(&target)?;
    *state.data_dir.lock().unwrap() = target;
    Ok(())
}

#[tauri::command]
pub fn set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    if enabled {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(&title)
        .body(&body)
        .show()
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// 密码箱：Rust 只把前端加密后的密文当作不透明字符串读写，不接触密码/明文
// ---------------------------------------------------------------------------

/// 供浮窗气泡调用：与托盘菜单共用同一套「取消最小化 + 显示 + 聚焦」逻辑
#[tauri::command]
pub fn show_main_window(app: tauri::AppHandle) -> Result<(), String> {
    crate::show_main(&app);
    Ok(())
}

/// 供主窗口标题栏按钮调用：打开/聚焦独立总览窗口
#[tauri::command]
pub fn show_overview_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("overview") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

/// 供标题栏 AI 周报按钮调用：打开/聚焦独立 AI 对话窗口
#[tauri::command]
pub fn show_ai_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("ai") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

/// 供主窗口底部按钮调用：打开/聚焦独立密码箱窗口
#[tauri::command]
pub fn show_vault_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("vault") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub fn vault_load(state: State<'_, AppState>) -> Result<Option<String>, String> {
    state.store().load_vault()
}

#[tauri::command]
pub fn vault_save(state: State<'_, AppState>, content: String) -> Result<(), String> {
    state.store().save_vault(&content)
}

#[tauri::command]
pub fn vault_clear(state: State<'_, AppState>) -> Result<(), String> {
    state.store().clear_vault()
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn export_todos(
    state: State<'_, AppState>,
    fmt: &str,
    from: Option<String>,
    to: Option<String>,
) -> Result<String, String> {
    export_todos_inner(&state, fmt, from, to)
}

pub fn export_todos_inner(
    state: &AppState,
    fmt: &str,
    from: Option<String>,
    to: Option<String>,
) -> Result<String, String> {
    if !matches!(fmt, "md" | "csv" | "html" | "txt") {
        return Err(format!("暂不支持导出格式: {fmt}"));
    }
    let store = state.store();
    let all = load_all_inner(&store)?;
    let selected: Vec<&Todo> = all.iter().filter(|t| in_range(t, &from, &to)).collect();
    let body = match fmt {
        "md" => export_markdown(&selected),
        "csv" => export_csv(&selected),
        "html" => export_html(&selected),
        "txt" => export_txt(&selected),
        _ => unreachable!(),
    };
    let dir = store.dir.join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = format!("xqnote-export-{fmt}-{}.{fmt}", timestamp_compact());
    let path = dir.join(name);
    std::fs::write(&path, body).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// 日期范围过滤；无日期的收集箱仅在未设置任何范围时导出
fn in_range(t: &Todo, from: &Option<String>, to: &Option<String>) -> bool {
    match &t.date {
        Some(d) => {
            if let Some(f) = from {
                if d.as_str() < f.as_str() {
                    return false;
                }
            }
            if let Some(t2) = to {
                if d.as_str() > t2.as_str() {
                    return false;
                }
            }
            true
        }
        None => from.is_none() && to.is_none(),
    }
}

pub fn export_markdown(todos: &[&Todo]) -> String {
    let mut s = String::from("# XQnote 待办导出\n\n");
    for t in todos {
        let box_mark = if t.done { "x" } else { " " };
        let date = t.date.clone().unwrap_or_else(|| "收集箱".into());
        let time = t.time.clone().unwrap_or_default();
        s.push_str(&format!("- [{}] {}（{} {}）\n", box_mark, t.title, date, time));
        if !t.description.is_empty() {
            s.push_str(&format!("  - {}\n", t.description));
        }
    }
    s
}

/// CSV 带 UTF-8 BOM，并按 RFC4180 转义逗号/引号/换行
pub fn export_csv(todos: &[&Todo]) -> String {
    let mut s = String::from("\u{feff}id,title,description,date,time,repeat,color,done,parentId,createdAt,updatedAt\n");
    for t in todos {
        let row = [
            csv_cell(&t.id),
            csv_cell(&t.title),
            csv_cell(&t.description),
            csv_cell(t.date.as_deref().unwrap_or("")),
            csv_cell(t.time.as_deref().unwrap_or("")),
            csv_cell(&t.repeat),
            csv_cell(t.color.as_deref().unwrap_or("")),
            if t.done { "true" } else { "false" }.to_string(),
            csv_cell(t.parent_id.as_deref().unwrap_or("")),
            t.created_at.to_string(),
            t.updated_at.to_string(),
        ];
        s.push_str(&row.join(","));
        s.push('\n');
    }
    s
}

pub fn export_html(todos: &[&Todo]) -> String {
    let mut s = String::from(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>XQnote 待办导出</title></head><body><h1>XQnote 待办导出</h1><table border=\"1\"><thead><tr><th>状态</th><th>标题</th><th>日期</th><th>时间</th><th>描述</th></tr></thead><tbody>\n",
    );
    for t in todos {
        s.push_str(&format!(
            "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>\n",
            if t.done { "已完成" } else { "未完成" },
            html_escape(&t.title),
            html_escape(t.date.as_deref().unwrap_or("收集箱")),
            html_escape(t.time.as_deref().unwrap_or("")),
            html_escape(&t.description),
        ));
    }
    s.push_str("</tbody></table></body></html>\n");
    s
}

pub fn export_txt(todos: &[&Todo]) -> String {
    let mut s = String::from("XQnote 待办导出\n\n");
    for t in todos {
        let mark = if t.done { "[x]" } else { "[ ]" };
        let date = t.date.as_deref().unwrap_or("收集箱");
        let time = t.time.as_deref().unwrap_or("");
        s.push_str(&format!("{mark} {} {} {}\n", t.title, date, time));
        if !t.description.is_empty() {
            s.push_str(&format!("    {}\n", t.description));
        }
    }
    s
}

fn csv_cell(value: &str) -> String {
    if value.contains(',')
        || value.contains('"')
        || value.contains('\n')
        || value.contains('\r')
    {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn html_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

// ---------------------------------------------------------------------------
// AI 周报（OpenAI 兼容 /chat/completions）
// ---------------------------------------------------------------------------

/// 对话消息：Rust 只负责把历史原样转发给 OpenAI 兼容接口
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// 从 SSE 的 `data:` 行里提取 `choices[0].delta.content`；
/// `[DONE]` 与无文本片段返回 None，便于逐字流式输出。
pub fn parse_sse_delta(line: &str) -> Option<String> {
    let data = line.trim().strip_prefix("data:")?.trim();
    if data == "[DONE]" {
        return None;
    }
    let value: Value = serde_json::from_str(data).ok()?;
    value
        .get("choices")?
        .get(0)?
        .get("delta")?
        .get("content")?
        .as_str()
        .map(str::to_string)
}

/// 流式 AI 对话：SSE 每个 delta 通过 Channel 推给前端，前端逐字追加
#[tauri::command]
pub async fn ai_chat_stream(
    base_url: String,
    api_key: String,
    model: String,
    messages: Vec<ChatMessage>,
    on_chunk: Channel<String>,
) -> Result<(), String> {
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;
    let payload = json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    let response = client
        .post(&url)
        .header("Authorization", format!("Bearer {api_key}"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("请求 AI 服务失败: {e}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        let brief: String = text.chars().take(500).collect();
        return Err(format!("AI 服务返回 {status}: {brief}"));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取 AI 流式响应失败: {e}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line: String = buffer.drain(..=pos).collect();
            if let Some(delta) = parse_sse_delta(&line) {
                // 窗口关闭时接收端 drop，send 失败即提前结束，不浪费流量
                if !delta.is_empty() && on_chunk.send(delta).is_err() {
                    return Ok(());
                }
            }
        }
    }
    if let Some(delta) = parse_sse_delta(&buffer) {
        if !delta.is_empty() {
            let _ = on_chunk.send(delta);
        }
    }
    Ok(())
}

/// AI 接口连通性测试：发一条极短请求（max_tokens=1），不生成完整周报
#[tauri::command]
pub async fn ai_test_connection(
    base_url: String,
    api_key: String,
    model: String,
) -> Result<String, String> {
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;
    let payload = json!({
        "model": model,
        "messages": [{ "role": "user", "content": "ping" }],
        "max_tokens": 1,
    });
    let response = client
        .post(&url)
        .header("Authorization", format!("Bearer {api_key}"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("请求失败: {e}"))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;
    if !status.is_success() {
        let brief: String = text.chars().take(200).collect();
        return Err(format!("HTTP {status}: {brief}"));
    }
    let value: Value = serde_json::from_str(&text).map_err(|e| format!("响应不是有效 JSON: {e}"))?;
    let actual = value
        .get("model")
        .and_then(|m| m.as_str())
        .unwrap_or(model.as_str());
    Ok(format!("连接成功：{actual}"))
}

#[tauri::command]
pub async fn ai_report(
    base_url: String,
    api_key: String,
    model: String,
    prompt: String,
) -> Result<String, String> {
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;
    let payload = json!({
        "model": model,
        "messages": [{ "role": "user", "content": prompt }],
    });
    let response = client
        .post(&url)
        .header("Authorization", format!("Bearer {api_key}"))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("请求 AI 服务失败: {e}"))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| format!("读取 AI 响应失败: {e}"))?;
    if !status.is_success() {
        let brief: String = text.chars().take(500).collect();
        return Err(format!("AI 服务返回 {}: {}", status, brief));
    }
    let value: Value = serde_json::from_str(&text).map_err(|e| format!("解析 AI 响应失败: {e}"))?;
    value
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "AI 响应缺少 choices[0].message.content".to_string())
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

pub fn load_all_inner(store: &Store) -> Result<Vec<Todo>, String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for m in store.list_month_keys() {
        for t in store.load_shard(&m)?.todos {
            // 防御历史残留：同 id 只保留第一次出现的记录
            if seen.insert(t.id.clone()) {
                out.push(t);
            }
        }
    }
    Ok(out)
}

fn upsert_todo(list: &mut Vec<Todo>, todo: Todo) {
    if let Some(slot) = list.iter_mut().find(|t| t.id == todo.id) {
        *slot = todo;
    } else {
        list.push(todo);
    }
}

/// 本地时间戳 YYYYMMDD-HHMMSS（UTC+8 简化）
fn timestamp_compact() -> String {
    let ms = now_ms();
    let secs = ms / 1000 + 8 * 3600;
    let days = secs.div_euclid(86400);
    let hms = secs.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    let hh = hms / 3600;
    let mm = (hms % 3600) / 60;
    let ss = hms % 60;
    format!("{y:04}{m:02}{d:02}-{hh:02}{mm:02}{ss:02}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Shard;
    use crate::util::test_temp_dir;
    use std::sync::Mutex;

    fn state_in(dir: &PathBuf) -> AppState {
        AppState {
            data_dir: Mutex::new(dir.clone()),
            fired_reminders: Mutex::new(HashSet::new()),
        }
    }

    fn todo(id: &str, date: Option<&str>, title: &str) -> Todo {
        Todo {
            id: id.to_string(),
            date: date.map(|s| s.to_string()),
            title: title.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn sse_delta_parses_stream_chunks() {
        assert_eq!(
            parse_sse_delta("data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n"),
            Some("你好".to_string())
        );
        assert_eq!(parse_sse_delta("data: [DONE]\n"), None);
        assert_eq!(parse_sse_delta("data: {\"choices\":[{\"delta\":{}}]}\n"), None);
        assert_eq!(parse_sse_delta(": ping\n"), None);
        assert_eq!(
            parse_sse_delta("data:{\"choices\":[{\"delta\":{\"content\":\"a\"}}]}"),
            Some("a".to_string())
        );
    }

    #[test]
    fn save_reschedules_without_duplicates_and_moves_children() {
        let (dir, _guard) = test_temp_dir("cmd-save");
        let state = state_in(&dir);
        let store = state.store();

        let parent = todo("p1", Some("2025-01-15"), "父待办");
        let child = Todo {
            parent_id: Some("p1".to_string()),
            ..todo("c1", Some("2025-01-15"), "子待办")
        };
        save_todo_inner(&state, parent.clone()).unwrap();
        save_todo_inner(&state, child.clone()).unwrap();

        let mut moved = parent.clone();
        moved.date = Some("2025-02-20".to_string());
        save_todo_inner(&state, moved.clone()).unwrap();

        let all = load_all_inner(&store).unwrap();
        assert_eq!(all.len(), 2, "同 id 不应在多个分片残留");
        assert_eq!(all.iter().filter(|t| t.id == "p1").count(), 1);
        assert_eq!(all.iter().filter(|t| t.id == "c1").count(), 1);
        let p = all.iter().find(|t| t.id == "p1").unwrap();
        let c = all.iter().find(|t| t.id == "c1").unwrap();
        assert_eq!(p.date.as_deref(), Some("2025-02-20"));
        assert_eq!(c.date.as_deref(), Some("2025-02-20"), "子待办应随父待办迁移");

        let old = store.load_shard("2025-01").unwrap();
        assert!(old.todos.is_empty(), "旧分片不应残留父/子待办");
    }

    #[test]
    fn add_sub_todo_appends_multiple_children_without_overwrite() {
        let (dir, _guard) = test_temp_dir("cmd-sub");
        let state = state_in(&dir);
        let store = state.store();
        save_todo_inner(&state, todo("p", Some("2025-06-01"), "父")).unwrap();

        let c1 = add_sub_todo_inner(&state, "p", "子项一").unwrap();
        let c2 = add_sub_todo_inner(&state, "p", "子项二").unwrap();
        assert_ne!(c1.id, c2.id, "每个子待办必须有唯一 id");
        assert_eq!(c1.parent_id.as_deref(), Some("p"));
        assert_eq!(c2.parent_id.as_deref(), Some("p"));

        let all = load_all_inner(&store).unwrap();
        let children: Vec<&Todo> = all.iter().filter(|t| t.parent_id.as_deref() == Some("p")).collect();
        assert_eq!(children.len(), 2, "连续添加两个子待办不应互相覆盖");
        assert!(children.iter().any(|t| t.title == "子项一"));
        assert!(children.iter().any(|t| t.title == "子项二"));
    }

    #[test]
    fn delete_removes_id_and_children_from_all_shards() {
        let (dir, _guard) = test_temp_dir("cmd-delete");
        let state = state_in(&dir);
        let store = state.store();
        let parent = todo("p2", Some("2025-03-01"), "旧日期");
        save_todo_inner(&state, parent.clone()).unwrap();
        let child = Todo {
            parent_id: Some("p2".to_string()),
            ..todo("c2", Some("2025-03-01"), "子")
        };
        save_todo_inner(&state, child).unwrap();
        // 改期：父待办与子待办迁移到 4 月
        let mut moved = parent.clone();
        moved.date = Some("2025-04-01".to_string());
        save_todo_inner(&state, moved).unwrap();
        // 模拟历史 bug 残留：3 月分片仍留一份旧父待办
        store.save_shard(
            "2025-03",
            &Shard {
                v: 1,
                todos: vec![parent.clone()],
            },
        )
        .unwrap();

        delete_todo_inner(&state, "p2", Some("2025-04-01".to_string())).unwrap();
        let all = load_all_inner(&store).unwrap();
        assert_eq!(all.len(), 0, "改期残留与子待办都应被删除");
    }

    #[test]
    fn in_range_filters_by_date() {
        let a = todo("a", Some("2025-01-01"), "A");
        let b = todo("b", Some("2025-02-15"), "B");
        let c = todo("c", None, "收集箱");
        assert!(in_range(&a, &None, &None));
        assert!(in_range(&c, &None, &None));
        assert!(!in_range(&c, &Some("2025-01-01".into()), &None));
        assert!(in_range(
            &b,
            &Some("2025-02-01".into()),
            &Some("2025-02-28".into())
        ));
        assert!(!in_range(&a, &Some("2025-02-01".into()), &None));
        assert!(!in_range(&b, &None, &Some("2025-01-31".into())));
    }

    #[test]
    fn markdown_and_csv_export() {
        let mut t = todo("a", Some("2025-01-01"), "标题,含\"逗号\"\n换行");
        t.description = "描述<&>".to_string();
        let list = vec![&t];
        let md = export_markdown(&list);
        assert!(md.starts_with("# XQnote 待办导出"));
        assert!(md.contains("- [ ] 标题,含\"逗号\""));
        assert!(md.contains("描述<&>"));

        let csv = export_csv(&list);
        assert!(csv.starts_with('\u{feff}'), "CSV 必须带 UTF-8 BOM");
        assert!(csv.contains("\"标题,含\"\"逗号\"\"\n换行\""), "CSV 需正确转义: {csv}");
        assert!(csv.contains("描述<&>"));

        let html = export_html(&list);
        assert!(html.contains("&lt;&amp;&gt;"));
        let txt = export_txt(&list);
        assert!(txt.contains("[ ] 标题"));
    }

    #[test]
    fn export_writes_file_and_change_data_dir_migrates() {
        let (dir, _guard) = test_temp_dir("cmd-export");
        let (target, _guard2) = test_temp_dir("cmd-moved");
        let state = state_in(&dir);
        save_todo_inner(&state, todo("x", Some("2025-05-01"), "X")).unwrap();

        let path = export_todos_inner(&state, "csv", None, None).unwrap();
        let p = PathBuf::from(&path);
        assert!(p.exists());
        assert_eq!(p.extension().unwrap(), "csv");
        let content = std::fs::read_to_string(&p).unwrap();
        assert!(content.starts_with('\u{feff}'));

        let target_str = target.to_string_lossy().into_owned();
        change_data_dir_inner(&state, target_str.clone()).unwrap();
        assert_eq!(state.data_dir.lock().unwrap().display().to_string(), target_str);
        assert!(target.join("todos-2025-05.json").exists());
        assert!(!dir.join("todos-2025-05.json").exists());
    }
}

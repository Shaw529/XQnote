use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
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
/// 串行化子待办追加的“读分片-追加-写分片”，避免并发提交时后写覆盖先写
static SUB_LOCK: Mutex<()> = Mutex::new(());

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
    let _guard = SUB_LOCK.lock().unwrap_or_else(|e| e.into_inner());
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

/// 一次 AI 规划确认最多创建的条目数（父 + 子）
const MAX_PLAN_TODOS: usize = 50;
/// 串行化 AI 规划批量写入，避免并发确认时读改写互相覆盖
static PLAN_LOCK: Mutex<()> = Mutex::new(());

fn strict_ymd(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    if !b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit()) {
        return false;
    }
    crate::util::parse_date(value).is_some()
}

fn strict_hm(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && b[0].is_ascii_digit()
        && b[1].is_ascii_digit()
        && b[3].is_ascii_digit()
        && b[4].is_ascii_digit()
        && (b[0] - b'0') * 10 + (b[1] - b'0') <= 23
        && (b[3] - b'0') * 10 + (b[4] - b'0') <= 59
}

/// AI 规划确认：整批校验后按月份分片追加写入；任何分片写入失败则回滚已写分片。
#[tauri::command]
pub fn create_plan_todos(
    state: State<'_, AppState>,
    todos: Vec<Todo>,
) -> Result<Vec<Todo>, String> {
    create_plan_todos_inner(&state, todos)
}

pub fn create_plan_todos_inner(state: &AppState, todos: Vec<Todo>) -> Result<Vec<Todo>, String> {
    if todos.is_empty() {
        return Err("计划中没有待办".to_string());
    }
    if todos.len() > MAX_PLAN_TODOS {
        return Err(format!("一次最多创建 {MAX_PLAN_TODOS} 条计划待办"));
    }

    // id 必须非空且批内唯一，避免覆盖已有条目
    let mut batch_ids = HashSet::new();
    for t in &todos {
        if t.id.trim().is_empty() {
            return Err("计划中存在空的待办 ID".to_string());
        }
        if !batch_ids.insert(t.id.clone()) {
            return Err(format!("计划中存在重复的待办 ID: {}", t.id));
        }
    }

    // 顶层父项先收集，子项只能指向本批父项且日期继承父项
    let mut parent_dates: BTreeMap<String, String> = BTreeMap::new();
    for t in &todos {
        if t.parent_id.is_none() {
            let date = t
                .date
                .as_deref()
                .ok_or_else(|| format!("待办「{}」缺少日期", t.title))?;
            if !strict_ymd(date) {
                return Err(format!("待办「{}」的日期格式无效: {date}", t.title));
            }
            parent_dates.insert(t.id.clone(), date.to_string());
        }
    }

    let base = now_ms();
    let mut prepared: Vec<Todo> = Vec::with_capacity(todos.len());
    for (i, t) in todos.into_iter().enumerate() {
        let title = t.title.trim().to_string();
        if title.is_empty() {
            return Err("计划中存在空的待办标题".to_string());
        }
        let date = t
            .date
            .clone()
            .ok_or_else(|| format!("待办「{title}」缺少日期"))?;
        if !strict_ymd(&date) {
            return Err(format!("待办「{title}」的日期格式无效: {date}"));
        }
        if let Some(time) = &t.time {
            if !strict_hm(time) {
                return Err(format!("待办「{title}」的时间格式无效: {time}"));
            }
        }
        if let Some(pid) = &t.parent_id {
            let Some(parent_date) = parent_dates.get(pid) else {
                return Err(format!("子待办「{title}」的父项不在本次计划中"));
            };
            if parent_date != &date {
                return Err(format!("子待办「{title}」的日期必须与父待办一致"));
            }
        }
        let stamp = base + i as i64;
        prepared.push(Todo {
            id: t.id,
            title,
            description: t.description.trim().to_string(),
            date: Some(date),
            time: t.time,
            repeat: "none".to_string(),
            color: None,
            done: false,
            parent_id: t.parent_id,
            created_at: stamp,
            updated_at: stamp,
        });
    }

    let _guard = PLAN_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let store = state.store();
    store.ensure_dir()?;

    // 现有任意分片里的 id 都不可复用，避免覆盖旧数据
    let mut existing = HashSet::new();
    for m in store.list_month_keys() {
        for t in store.load_shard(&m)?.todos {
            existing.insert(t.id);
        }
    }
    for t in &prepared {
        if existing.contains(&t.id) {
            return Err(format!("待办 ID 已存在: {}", t.id));
        }
    }

    let mut grouped: BTreeMap<String, Vec<Todo>> = BTreeMap::new();
    for t in prepared {
        let mk = month_key(&t.date);
        grouped.entry(mk).or_default().push(t);
    }

    // 预先读取受影响分片，写入中途失败时恢复
    let mut originals: BTreeMap<String, crate::model::Shard> = BTreeMap::new();
    for mk in grouped.keys() {
        originals.insert(mk.clone(), store.load_shard(mk)?);
    }
    let mut applied: Vec<String> = Vec::new();
    for (mk, items) in &grouped {
        let mut shard = store.load_shard(mk)?;
        shard.todos.extend(items.iter().cloned());
        if let Err(err) = store.save_shard(mk, &shard) {
            for done in &applied {
                if let Some(orig) = originals.get(done) {
                    let _ = store.save_shard(done, orig);
                }
            }
            return Err(err);
        }
        applied.push(mk.clone());
    }

    let mut created = Vec::new();
    for (_, mut items) in grouped {
        created.append(&mut items);
    }
    Ok(created)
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

/// 悬浮球右键菜单：原生菜单可以超出 96×96 的透明浮窗边界，
/// 当前样式/置顶/透明度以勾选状态回显；点击后由 `lib.rs` 的全局菜单事件统一处理。
#[tauri::command]
pub fn show_floating_menu(
    app: tauri::AppHandle,
    style: String,
    on_top: bool,
    opacity: f64,
) -> Result<(), String> {
    use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};

    let win = app
        .get_webview_window("floating")
        .ok_or_else(|| "floating window not found".to_string())?;
    let current_style = match style.as_str() {
        "dynamic" | "rings" | "widget" | "orbit" | "glyph" | "pixel" => style.as_str(),
        _ => "dynamic",
    };
    let map_err = |e: tauri::Error| e.to_string();

    let open = MenuItem::with_id(&app, "fm-open", "打开主面板", true, None::<&str>).map_err(map_err)?;
    let quick_add =
        MenuItem::with_id(&app, "fm-quick-add", "快速添加待办", true, None::<&str>).map_err(map_err)?;
    let overview =
        MenuItem::with_id(&app, "fm-overview", "今日总览", true, None::<&str>).map_err(map_err)?;
    let settings =
        MenuItem::with_id(&app, "fm-settings", "打开设置", true, None::<&str>).map_err(map_err)?;

    let style_options = [
        ("dynamic", "灵动胶囊"),
        ("rings", "活动圆环"),
        ("widget", "桌面小组件"),
        ("orbit", "星轨"),
        ("glyph", "点阵徽章"),
        ("pixel", "像素搭子"),
    ];
    let mut style_items = Vec::with_capacity(style_options.len());
    for (id, label) in style_options {
        style_items.push(
            CheckMenuItem::with_id(
                &app,
                format!("fm-style-{id}"),
                label,
                true,
                current_style == id,
                None::<&str>,
            )
            .map_err(map_err)?,
        );
    }
    let style_refs: Vec<&dyn IsMenuItem<tauri::Wry>> =
        style_items.iter().map(|item| item as _).collect();
    let style_menu =
        Submenu::with_items(&app, "悬浮窗样式", true, &style_refs).map_err(map_err)?;

    let on_top_item = CheckMenuItem::with_id(
        &app,
        "fm-on-top",
        "置顶显示",
        true,
        on_top,
        None::<&str>,
    )
    .map_err(map_err)?;

    let opacity_options = [(30, 0.3), (50, 0.5), (75, 0.75), (90, 0.9), (100, 1.0)];
    let mut opacity_items = Vec::with_capacity(opacity_options.len());
    for (percent, value) in opacity_options {
        opacity_items.push(
            CheckMenuItem::with_id(
                &app,
                format!("fm-opacity-{percent}"),
                format!("{percent}%"),
                true,
                (opacity - value).abs() < 0.02,
                None::<&str>,
            )
            .map_err(map_err)?,
        );
    }
    let opacity_refs: Vec<&dyn IsMenuItem<tauri::Wry>> =
        opacity_items.iter().map(|item| item as _).collect();
    let opacity_menu =
        Submenu::with_items(&app, "透明度", true, &opacity_refs).map_err(map_err)?;

    let sep1 = PredefinedMenuItem::separator(&app).map_err(map_err)?;
    let sep2 = PredefinedMenuItem::separator(&app).map_err(map_err)?;
    let hide = MenuItem::with_id(&app, "fm-hide", "隐藏悬浮球", true, None::<&str>).map_err(map_err)?;
    let quit = MenuItem::with_id(&app, "fm-quit", "退出 XQnote", true, None::<&str>).map_err(map_err)?;

    let items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![
        &open,
        &quick_add,
        &overview,
        &settings,
        &sep1,
        &style_menu,
        &on_top_item,
        &opacity_menu,
        &sep2,
        &hide,
        &quit,
    ];
    let menu = Menu::with_items(&app, &items).map_err(map_err)?;
    win.popup_menu(&menu).map_err(|e| e.to_string())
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
// AI 周报（保留旧版 OpenAI 兼容单次调用，供旧组件使用）
// ---------------------------------------------------------------------------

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
            timer: Mutex::new(crate::timer::TimerEngine::new()),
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
    fn add_sub_todo_concurrent_appends_do_not_overwrite() {
        let (dir, _guard) = test_temp_dir("cmd-sub-concurrent");
        let state = state_in(&dir);
        let store = state.store();
        save_todo_inner(&state, todo("p", Some("2025-06-01"), "父")).unwrap();

        std::thread::scope(|scope| {
            for i in 0..8 {
                let state = &state;
                scope.spawn(move || {
                    add_sub_todo_inner(state, "p", &format!("并发子项-{i}")).unwrap();
                });
            }
        });

        let all = load_all_inner(&store).unwrap();
        let children: Vec<&Todo> = all.iter().filter(|t| t.parent_id.as_deref() == Some("p")).collect();
        assert_eq!(children.len(), 8, "并发添加的子待办也必须全部落盘");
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

    #[test]
    fn create_plan_todos_appends_parent_children_across_months() {
        let (dir, _guard) = test_temp_dir("cmd-plan-batch");
        let state = state_in(&dir);
        let store = state.store();
        save_todo_inner(&state, todo("old", Some("2025-05-01"), "已有待办")).unwrap();

        let p1 = Todo {
            time: Some("09:30".to_string()),
            repeat: "weekly".to_string(),
            color: Some("#ff0000".to_string()),
            done: true,
            ..todo("plan-p1", Some("2025-05-30"), " 写报告 ")
        };
        let c1 = Todo {
            parent_id: Some("plan-p1".to_string()),
            ..todo("plan-c1", Some("2025-05-30"), "列提纲")
        };
        let p2 = Todo {
            description: "  整理数据  ".to_string(),
            ..todo("plan-p2", Some("2025-06-02"), "做实验")
        };
        let c2 = Todo {
            parent_id: Some("plan-p2".to_string()),
            ..todo("plan-c2", Some("2025-06-02"), "跑脚本")
        };

        let created =
            create_plan_todos_inner(&state, vec![p1, c1, p2, c2]).unwrap();
        assert_eq!(created.len(), 4);
        let p1 = created.iter().find(|t| t.id == "plan-p1").unwrap();
        assert_eq!(p1.title, "写报告", "标题需去除首尾空白");
        assert_eq!(p1.time.as_deref(), Some("09:30"));
        assert_eq!(p1.repeat, "none");
        assert_eq!(p1.color, None);
        assert!(!p1.done, "AI 规划只创建未完成待办");
        let p2 = created.iter().find(|t| t.id == "plan-p2").unwrap();
        assert_eq!(p2.description, "整理数据");
        let c1 = created.iter().find(|t| t.id == "plan-c1").unwrap();
        assert_eq!(c1.parent_id.as_deref(), Some("plan-p1"));
        assert!(c1.created_at > p1.created_at, "批次内保持顺序");

        let may = store.load_shard("2025-05").unwrap();
        let june = store.load_shard("2025-06").unwrap();
        assert_eq!(may.todos.len(), 3, "已有待办不能被覆盖");
        assert!(may.todos.iter().any(|t| t.id == "old"));
        assert_eq!(june.todos.len(), 2, "跨月计划应写入对应月份分片");
        assert_eq!(load_all_inner(&store).unwrap().len(), 5);
    }

    #[test]
    fn create_plan_todos_rejects_invalid_payloads() {
        let (dir, _guard) = test_temp_dir("cmd-plan-invalid");
        let state = state_in(&dir);
        let store = state.store();
        save_todo_inner(&state, todo("dup", Some("2025-05-01"), "已有")).unwrap();

        assert!(create_plan_todos_inner(&state, vec![]).is_err());
        assert!(create_plan_todos_inner(
            &state,
            vec![todo("a", Some("2025-05-01"), "一"), todo("a", Some("2025-05-02"), "二")]
        )
        .is_err());
        assert!(create_plan_todos_inner(&state, vec![todo("dup", Some("2025-05-01"), "重复 ID")]).is_err());
        assert!(create_plan_todos_inner(&state, vec![todo("bad-date", Some("2025-02-30"), "坏日期")]).is_err());
        assert!(create_plan_todos_inner(&state, vec![todo("loose-date", Some("2025-6-1"), "非严格日期")]).is_err());
        assert!(create_plan_todos_inner(&state, vec![todo("empty-title", Some("2025-05-01"), "  ")]).is_err());

        let bad_time = Todo {
            time: Some("25:00".to_string()),
            ..todo("bad-time", Some("2025-05-01"), "坏时间")
        };
        assert!(create_plan_todos_inner(&state, vec![bad_time]).is_err());

        let orphan = Todo {
            parent_id: Some("missing-parent".to_string()),
            ..todo("orphan", Some("2025-05-01"), "无父项子待办")
        };
        assert!(create_plan_todos_inner(&state, vec![orphan]).is_err());

        let parent = todo("p", Some("2025-05-01"), "父");
        let wrong_date_child = Todo {
            parent_id: Some("p".to_string()),
            ..todo("c", Some("2025-05-02"), "日期不一致")
        };
        let err = create_plan_todos_inner(&state, vec![parent, wrong_date_child]).unwrap_err();
        assert!(err.contains("日期必须与父待办一致"), "{err}");

        let too_many: Vec<Todo> = (0..=MAX_PLAN_TODOS)
            .map(|i| todo(&format!("many-{i}"), Some("2025-07-01"), "批量项"))
            .collect();
        assert!(create_plan_todos_inner(&state, too_many).is_err());

        let all = load_all_inner(&store).unwrap();
        assert_eq!(all.len(), 1, "被拒绝的计划不得写入任何条目");
        assert_eq!(all[0].id, "dup");
    }

    #[test]
    fn create_plan_todos_concurrent_writes_do_not_overwrite() {
        let (dir, _guard) = test_temp_dir("cmd-plan-concurrent");
        let state = state_in(&dir);
        let store = state.store();

        std::thread::scope(|scope| {
            for thread in 0..6 {
                let state = &state;
                scope.spawn(move || {
                    let batch: Vec<Todo> = (0..5)
                        .map(|j| {
                            let id = format!("plan-{thread}-{j}");
                            if j == 1 {
                                Todo {
                                    parent_id: Some(format!("plan-{thread}-0")),
                                    ..todo(&id, Some("2025-08-15"), &format!("子项-{thread}-{j}"))
                                }
                            } else {
                                todo(&id, Some("2025-08-15"), &format!("任务-{thread}-{j}"))
                            }
                        })
                        .collect();
                    create_plan_todos_inner(state, batch).unwrap();
                });
            }
        });

        let all = load_all_inner(&store).unwrap();
        assert_eq!(all.len(), 30, "并发确认的计划条目都必须落盘");
        let unique: HashSet<&str> = all.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(unique.len(), 30);
    }
}

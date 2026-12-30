//! 专注 / 倒计时引擎：单活动计时器，截止时间驱动（避免 setInterval 漂移），
//! 由后台线程每秒广播 `timer-state` 给所有窗口，并驱动独立的透明计时浮窗。

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::model::now_ms;
use crate::state::AppState;
use crate::util::{civil_from_days, days_from_civil, days_in_month};

pub const STYLE_CAPSULE: &str = "capsule";
pub const STYLE_RINGS: &str = "rings";
pub const ACTIVE_FOCUS: &str = "focus";
pub const ACTIVE_COUNTDOWN: &str = "countdown";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FocusState {
    pub phase: String,
    pub work_minutes: u32,
    pub break_minutes: u32,
    pub remaining_secs: u32,
    pub total_secs: u32,
    pub running: bool,
    pub started: bool,
}

impl Default for FocusState {
    fn default() -> Self {
        let total = 25 * 60;
        Self {
            phase: "work".into(),
            work_minutes: 25,
            break_minutes: 5,
            remaining_secs: total,
            total_secs: total,
            running: false,
            started: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CountdownState {
    pub name: String,
    pub repeat: String,
    pub target_ms: i64,
    pub remaining_secs: u32,
    pub total_secs: u32,
    pub running: bool,
    pub finished: bool,
    pub started: bool,
}

impl Default for CountdownState {
    fn default() -> Self {
        Self {
            name: String::new(),
            repeat: "none".into(),
            target_ms: 0,
            remaining_secs: 0,
            total_secs: 0,
            running: false,
            finished: false,
            started: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimerState {
    pub style: String,
    pub active: String,
    pub focus: FocusState,
    pub countdown: CountdownState,
}

impl Default for TimerState {
    fn default() -> Self {
        Self {
            style: STYLE_CAPSULE.into(),
            active: ACTIVE_FOCUS.into(),
            focus: FocusState::default(),
            countdown: CountdownState::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum TimerEvent {
    FocusWorkDone,
    FocusBreakDone,
    CountdownDone { name: String },
}

/// 计时器引擎：对外只暴露序列化状态，截止时间保存在内部避免跨窗口漂移
pub struct TimerEngine {
    pub state: TimerState,
    focus_deadline_ms: Option<i64>,
    countdown_deadline_ms: Option<i64>,
}

fn secs_ceil(ms: i64) -> u32 {
    if ms <= 0 {
        return 0;
    }
    let secs = (ms + 999) / 1000;
    secs.min(u32::MAX as i64) as u32
}

/// 重复倒计时的下一次目标时间：daily/weekly 按固定毫秒，monthly 按 UTC+8 日历月（月末 clamp）
pub fn next_repeat_ms(target_ms: i64, repeat: &str) -> i64 {
    let day = 86_400_000i64;
    match repeat {
        "daily" => target_ms + day,
        "weekly" => target_ms + 7 * day,
        "monthly" => {
            let secs = target_ms.div_euclid(1000);
            let shifted = secs + 8 * 3600;
            let days = shifted.div_euclid(86_400);
            let sod = shifted.rem_euclid(86_400);
            let (y, m, d) = civil_from_days(days);
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            let nd = d.min(days_in_month(ny, nm));
            (days_from_civil(ny, nm, nd) * 86_400 - 8 * 3600 + sod) * 1000
        }
        _ => target_ms,
    }
}

impl TimerEngine {
    pub fn new() -> Self {
        Self {
            state: TimerState::default(),
            focus_deadline_ms: None,
            countdown_deadline_ms: None,
        }
    }

    fn pause_focus(&mut self, now: i64) {
        if self.state.focus.running {
            if let Some(deadline) = self.focus_deadline_ms {
                self.state.focus.remaining_secs = secs_ceil(deadline - now);
            }
            self.state.focus.running = false;
            self.focus_deadline_ms = None;
        }
    }

    fn pause_countdown(&mut self, now: i64) {
        if self.state.countdown.running {
            if let Some(deadline) = self.countdown_deadline_ms {
                self.state.countdown.remaining_secs = secs_ceil(deadline - now);
            }
            self.state.countdown.running = false;
            self.countdown_deadline_ms = None;
        }
    }

    pub fn focus_start(&mut self, work_minutes: u32, break_minutes: u32, now: i64) {
        let work = work_minutes.clamp(1, 180);
        let brk = break_minutes.clamp(1, 60);
        self.pause_countdown(now);
        let total = work * 60;
        self.state.active = ACTIVE_FOCUS.into();
        self.state.focus = FocusState {
            phase: "work".into(),
            work_minutes: work,
            break_minutes: brk,
            remaining_secs: total,
            total_secs: total,
            running: true,
            started: true,
        };
        self.focus_deadline_ms = Some(now + total as i64 * 1000);
    }

    /// 专注计时暂停/继续；若当前活动的是倒计时，切回专注并暂停倒计时
    pub fn focus_toggle(&mut self, now: i64) -> Result<(), String> {
        if !self.state.focus.started {
            return Err("focus timer is not started".into());
        }
        if self.state.active != ACTIVE_FOCUS {
            self.pause_countdown(now);
            self.state.active = ACTIVE_FOCUS.into();
        }
        if self.state.focus.running {
            self.pause_focus(now);
        } else {
            if self.state.focus.remaining_secs == 0 {
                let total = self.state.focus.total_secs.max(60);
                self.state.focus.remaining_secs = total;
            }
            self.focus_deadline_ms =
                Some(now + self.state.focus.remaining_secs as i64 * 1000);
            self.state.focus.running = true;
        }
        Ok(())
    }

    pub fn focus_reset(&mut self, now: i64) {
        // 重置专注回到起点时，若倒计时正在跑也一并暂停，保持“单活动计时”
        self.pause_countdown(now);
        self.focus_deadline_ms = None;
        self.state.active = ACTIVE_FOCUS.into();
        let total = self.state.focus.work_minutes.max(1) * 60;
        self.state.focus.phase = "work".into();
        self.state.focus.running = false;
        self.state.focus.started = false;
        self.state.focus.total_secs = total;
        self.state.focus.remaining_secs = total;
    }

    pub fn countdown_start(
        &mut self,
        name: &str,
        target_ms: i64,
        repeat: &str,
        now: i64,
    ) -> Result<(), String> {
        if target_ms <= now {
            return Err("countdown target must be in the future".into());
        }
        let repeat = match repeat {
            "daily" | "weekly" | "monthly" => repeat,
            _ => "none",
        };
        self.pause_focus(now);
        let total = secs_ceil(target_ms - now);
        self.state.active = ACTIVE_COUNTDOWN.into();
        self.state.countdown = CountdownState {
            name: name.trim().to_string(),
            repeat: repeat.into(),
            target_ms,
            remaining_secs: total,
            total_secs: total,
            running: true,
            finished: false,
            started: true,
        };
        self.countdown_deadline_ms = Some(target_ms);
        Ok(())
    }

    pub fn countdown_toggle(&mut self, now: i64) -> Result<(), String> {
        if !self.state.countdown.started {
            return Err("countdown is not started".into());
        }
        if self.state.countdown.finished {
            return Ok(());
        }
        if self.state.active != ACTIVE_COUNTDOWN {
            self.pause_focus(now);
            self.state.active = ACTIVE_COUNTDOWN.into();
        }
        if self.state.countdown.running {
            self.pause_countdown(now);
        } else {
            // 继续时以当前时刻 + 冻结的剩余秒数重建目标，避免暂停期间“偷跑”
            self.pause_focus(now);
            let target = now + self.state.countdown.remaining_secs as i64 * 1000;
            self.state.countdown.target_ms = target;
            self.countdown_deadline_ms = Some(target);
            self.state.countdown.running = true;
        }
        Ok(())
    }

    pub fn countdown_stop(&mut self) {
        self.countdown_deadline_ms = None;
        self.state.countdown = CountdownState::default();
        self.state.active = ACTIVE_FOCUS.into();
    }

    pub fn set_style(&mut self, style: &str) -> bool {
        let next = match style {
            STYLE_CAPSULE => STYLE_CAPSULE,
            STYLE_RINGS => STYLE_RINGS,
            _ => return false,
        };
        if self.state.style == next {
            return false;
        }
        self.state.style = next.into();
        true
    }

    /// 浮窗点击 / 右键切换：专注未开始时直接以当前时长启动
    pub fn toggle_active(&mut self, now: i64) -> Result<(), String> {
        if self.state.active == ACTIVE_FOCUS {
            if !self.state.focus.started {
                let w = self.state.focus.work_minutes;
                let b = self.state.focus.break_minutes;
                self.focus_start(w, b, now);
                return Ok(());
            }
            self.focus_toggle(now)
        } else {
            self.countdown_toggle(now)
        }
    }

    /// 右键菜单「重置 / 结束」：倒计时结束需要隐藏浮窗，返回 true
    pub fn reset_active(&mut self, now: i64) -> bool {
        if self.state.active == ACTIVE_COUNTDOWN {
            self.countdown_stop();
            true
        } else {
            self.focus_reset(now);
            false
        }
    }

    /// 推进时间：更新剩余秒数，处理专注阶段切换（切到下一阶段并暂停）与倒计时到点
    pub fn tick(&mut self, now: i64) -> Vec<TimerEvent> {
        let mut events = Vec::new();

        if self.state.focus.running {
            if let Some(deadline) = self.focus_deadline_ms {
                if now >= deadline {
                    let finished_work = self.state.focus.phase == "work";
                    let next_phase = if finished_work { "break" } else { "work" };
                    let next_minutes = if finished_work {
                        self.state.focus.break_minutes
                    } else {
                        self.state.focus.work_minutes
                    };
                    let total = next_minutes.max(1) * 60;
                    self.state.focus.phase = next_phase.into();
                    self.state.focus.total_secs = total;
                    self.state.focus.remaining_secs = total;
                    self.state.focus.running = false;
                    self.focus_deadline_ms = None;
                    events.push(if finished_work {
                        TimerEvent::FocusWorkDone
                    } else {
                        TimerEvent::FocusBreakDone
                    });
                } else {
                    self.state.focus.remaining_secs = secs_ceil(deadline - now);
                }
            }
        }

        if self.state.countdown.running {
            if let Some(deadline) = self.countdown_deadline_ms {
                if now >= deadline {
                    events.push(TimerEvent::CountdownDone {
                        name: self.state.countdown.name.clone(),
                    });
                    if self.state.countdown.repeat != "none" {
                        let old_target = self.state.countdown.target_ms.max(deadline);
                        let next = next_repeat_ms(old_target, &self.state.countdown.repeat);
                        let cycle = ((next - old_target).max(1000) / 1000) as u32;
                        self.state.countdown.target_ms = next;
                        self.state.countdown.total_secs = cycle;
                        self.state.countdown.remaining_secs = secs_ceil(next - now);
                        self.countdown_deadline_ms = Some(next);
                    } else {
                        self.state.countdown.running = false;
                        self.state.countdown.finished = true;
                        self.state.countdown.remaining_secs = 0;
                        self.countdown_deadline_ms = None;
                    }
                } else {
                    self.state.countdown.remaining_secs = secs_ceil(deadline - now);
                }
            }
        }

        events
    }
}

impl Default for TimerEngine {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// 窗口管理
// ---------------------------------------------------------------------------

pub fn window_size(style: &str) -> (f64, f64) {
    if style == STYLE_RINGS {
        (136.0, 136.0)
    } else {
        (240.0, 72.0)
    }
}

fn resize_timer_window(app: &AppHandle, style: &str) {
    let Some(win) = app.get_webview_window("timer") else {
        return;
    };
    let (w, h) = window_size(style);
    let old_size = win.outer_size().ok();
    let old_pos = win.outer_position().ok();
    let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize::new(w, h)));
    // 保持右边缘位置不变（浮窗默认贴右上角）：切换胶囊 / 圆环时视觉上对齐
    if let (Some(old), Some(pos)) = (old_size, old_pos) {
        let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
        let new_w = (w * scale).round() as i32;
        let dx = old.width as i32 - new_w;
        if dx != 0 {
            let _ = win.set_position(tauri::PhysicalPosition::new(pos.x + dx, pos.y));
        }
    }
}

/// 首次启动时把计时浮窗放在待办浮窗正下方，同为右上角对齐
pub fn position_timer_window(app: &AppHandle) {
    let Some(win) = app.get_webview_window("timer") else {
        return;
    };
    let Ok(Some(monitor)) = app.primary_monitor() else {
        return;
    };
    let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
    let Ok(size) = win.outer_size() else {
        return;
    };
    let margin = (16.0 * scale).round() as i32;
    let top = monitor.position().y + (122.0 * scale).round() as i32;
    let x = monitor.position().x + monitor.size().width as i32 - size.width as i32 - margin;
    let _ = win.set_position(tauri::PhysicalPosition::new(x, top));
}

pub fn show_timer_window(app: &AppHandle) {
    let style = app
        .state::<AppState>()
        .timer
        .lock()
        .unwrap()
        .state
        .style
        .clone();
    resize_timer_window(app, &style);
    if let Some(win) = app.get_webview_window("timer") {
        let _ = win.show();
    }
}

pub fn hide_timer_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("timer") {
        let _ = win.hide();
    }
}

fn broadcast_state(app: &AppHandle, snapshot: &TimerState) {
    let _ = app.emit("timer-state", snapshot);
}

// ---------------------------------------------------------------------------
// 完成提醒：系统通知（按语言）+ 主窗口提醒音事件（避免多窗口重复播放）
// ---------------------------------------------------------------------------

fn handle_completion(app: &AppHandle, event: TimerEvent) {
    let lang = app
        .state::<AppState>()
        .store()
        .load_settings()
        .get("language")
        .and_then(|v| v.as_str())
        .unwrap_or("zh")
        .to_string();
    let en = lang == "en";
    let (title, body): (String, String) = match event {
        TimerEvent::FocusWorkDone => {
            if en {
                ("Focus finished".into(), "Time for a break".into())
            } else {
                ("专注结束".into(), "休息一下".into())
            }
        }
        TimerEvent::FocusBreakDone => {
            if en {
                ("Break over".into(), "Back to focus".into())
            } else {
                ("休息结束".into(), "开始专注".into())
            }
        }
        TimerEvent::CountdownDone { name } => {
            let title = if !name.trim().is_empty() {
                name
            } else if en {
                "Countdown finished".into()
            } else {
                "倒计时结束".into()
            };
            let body = if en {
                "Countdown finished".into()
            } else {
                "倒计时结束".into()
            };
            (title, body)
        }
    };

    use tauri_plugin_notification::NotificationExt;
    let _ = app
        .notification()
        .builder()
        .title(&title)
        .body(&body)
        .show();
    let _ = app.emit_to(
        "main",
        "reminder-due",
        json!({ "title": title, "body": body }),
    );
}

/// 后台计时线程：每 250ms 推进一次，状态变化时广播（每秒约一次）
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_fingerprint = String::new();
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let now = now_ms();
            let (events, snapshot) = {
                let state = app.state::<AppState>();
                let mut engine = state.timer.lock().unwrap();
                let events = engine.tick(now);
                (events, engine.state.clone())
            };
            for event in events {
                handle_completion(&app, event);
            }
            let fingerprint = serde_json::to_string(&snapshot).unwrap_or_default();
            if fingerprint != last_fingerprint {
                last_fingerprint = fingerprint;
                broadcast_state(&app, &snapshot);
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

fn commit(app: &AppHandle, snapshot: &TimerState) {
    broadcast_state(app, snapshot);
}

#[tauri::command]
pub fn timer_state(state: tauri::State<'_, AppState>) -> TimerState {
    state.timer.lock().unwrap().state.clone()
}

#[tauri::command]
pub fn timer_focus_start(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    work_minutes: u32,
    break_minutes: u32,
) -> Result<TimerState, String> {
    let snapshot = {
        let mut engine = state.timer.lock().unwrap();
        engine.focus_start(work_minutes, break_minutes, now_ms());
        engine.state.clone()
    };
    show_timer_window(&app);
    commit(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn timer_focus_toggle(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<TimerState, String> {
    let snapshot = {
        let mut engine = state.timer.lock().unwrap();
        engine.focus_toggle(now_ms())?;
        engine.state.clone()
    };
    show_timer_window(&app);
    commit(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn timer_focus_reset(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<TimerState, String> {
    let snapshot = {
        let mut engine = state.timer.lock().unwrap();
        engine.focus_reset(now_ms());
        engine.state.clone()
    };
    commit(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn timer_countdown_start(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    name: String,
    target_ms: i64,
    repeat: String,
) -> Result<TimerState, String> {
    let snapshot = {
        let mut engine = state.timer.lock().unwrap();
        engine.countdown_start(&name, target_ms, &repeat, now_ms())?;
        engine.state.clone()
    };
    show_timer_window(&app);
    commit(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn timer_countdown_toggle(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<TimerState, String> {
    let snapshot = {
        let mut engine = state.timer.lock().unwrap();
        engine.countdown_toggle(now_ms())?;
        engine.state.clone()
    };
    show_timer_window(&app);
    commit(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn timer_countdown_stop(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<TimerState, String> {
    let snapshot = {
        let mut engine = state.timer.lock().unwrap();
        engine.countdown_stop();
        engine.state.clone()
    };
    hide_timer_window(&app);
    commit(&app, &snapshot);
    Ok(snapshot)
}

/// 浮窗点击：暂停/继续当前活动计时器；专注空闲时直接开始
#[tauri::command]
pub fn timer_toggle(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<TimerState, String> {
    let (snapshot, hide) = {
        let mut engine = state.timer.lock().unwrap();
        let finished_countdown = engine.state.active == ACTIVE_COUNTDOWN
            && engine.state.countdown.finished;
        if finished_countdown {
            // 已结束的倒计时再点一下浮窗：收尾关闭
            engine.countdown_stop();
            (engine.state.clone(), true)
        } else {
            engine.toggle_active(now_ms())?;
            (engine.state.clone(), false)
        }
    };
    if hide {
        hide_timer_window(&app);
    }
    commit(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn timer_set_style(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    style: String,
) -> Result<TimerState, String> {
    let (snapshot, changed) = {
        let mut engine = state.timer.lock().unwrap();
        let changed = engine.set_style(&style);
        (engine.state.clone(), changed)
    };
    if changed {
        resize_timer_window(&app, &style);
        commit(&app, &snapshot);
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn timer_show_window(app: AppHandle) -> Result<(), String> {
    show_timer_window(&app);
    Ok(())
}

#[tauri::command]
pub fn timer_hide_window(app: AppHandle) -> Result<(), String> {
    hide_timer_window(&app);
    Ok(())
}

// ---------------------------------------------------------------------------
// 浮窗右键原生菜单（与待办浮窗菜单同模式）
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn show_timer_menu(
    app: AppHandle,
    style: String,
    active: String,
    running: bool,
    finished: bool,
    started: bool,
) -> Result<(), String> {
    use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};

    let win = app
        .get_webview_window("timer")
        .ok_or_else(|| "timer window not found".to_string())?;
    let map_err = |e: tauri::Error| e.to_string();
    let is_countdown = active == ACTIVE_COUNTDOWN;

    let toggle_enabled = started && !(is_countdown && finished);
    let toggle_label = if is_countdown && finished {
        "已结束"
    } else if running {
        "暂停"
    } else {
        "继续"
    };
    let toggle = MenuItem::with_id(&app, "tm-toggle", toggle_label, toggle_enabled, None::<&str>)
        .map_err(map_err)?;
    let reset_enabled = if is_countdown { started } else { true };
    let reset_label = if is_countdown { "结束" } else { "重置" };
    let reset = MenuItem::with_id(&app, "tm-reset", reset_label, reset_enabled, None::<&str>)
        .map_err(map_err)?;

    let style_options = [(STYLE_CAPSULE, "灵动胶囊"), (STYLE_RINGS, "活动圆环")];
    let mut style_items = Vec::with_capacity(style_options.len());
    for (id, label) in style_options {
        style_items.push(
            CheckMenuItem::with_id(
                &app,
                format!("tm-style-{id}"),
                label,
                true,
                style == id,
                None::<&str>,
            )
            .map_err(map_err)?,
        );
    }
    let style_refs: Vec<&dyn IsMenuItem<tauri::Wry>> =
        style_items.iter().map(|item| item as _).collect();
    let style_menu =
        Submenu::with_items(&app, "浮窗样式", true, &style_refs).map_err(map_err)?;

    let sep1 = PredefinedMenuItem::separator(&app).map_err(map_err)?;
    let sep2 = PredefinedMenuItem::separator(&app).map_err(map_err)?;
    let open = MenuItem::with_id(&app, "tm-open", "打开主窗口", true, None::<&str>).map_err(map_err)?;
    let hide = MenuItem::with_id(&app, "tm-hide", "隐藏悬浮窗", true, None::<&str>).map_err(map_err)?;

    let items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![
        &toggle, &reset, &sep1, &style_menu, &sep2, &open, &hide,
    ];
    let menu = Menu::with_items(&app, &items).map_err(map_err)?;
    win.popup_menu(&menu).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// 原生菜单事件入口（由 lib.rs 的 on_menu_event 调用）
// ---------------------------------------------------------------------------

pub fn menu_toggle(app: &AppHandle) {
    let snapshot = {
        let state = app.state::<AppState>();
        let mut engine = state.timer.lock().unwrap();
        if engine.toggle_active(now_ms()).is_ok() {
            Some(engine.state.clone())
        } else {
            None
        }
    };
    if let Some(snapshot) = snapshot {
        broadcast_state(app, &snapshot);
    }
}

pub fn menu_reset(app: &AppHandle) {
    let (snapshot, hide) = {
        let state = app.state::<AppState>();
        let mut engine = state.timer.lock().unwrap();
        let hide = engine.reset_active(now_ms());
        (engine.state.clone(), hide)
    };
    if hide {
        hide_timer_window(app);
    }
    broadcast_state(app, &snapshot);
}

pub fn menu_set_style(app: &AppHandle, style: &str) {
    let (snapshot, changed) = {
        let state = app.state::<AppState>();
        let mut engine = state.timer.lock().unwrap();
        let changed = engine.set_style(style);
        (engine.state.clone(), changed)
    };
    if changed {
        resize_timer_window(app, style);
        broadcast_state(app, &snapshot);
    }
}

pub fn menu_show(app: &AppHandle) {
    show_timer_window(app);
    let snapshot = app.state::<AppState>().timer.lock().unwrap().state.clone();
    broadcast_state(app, &snapshot);
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_700_000_000_000;

    #[test]
    fn focus_pause_and_resume_do_not_jump() {
        let mut engine = TimerEngine::new();
        engine.focus_start(25, 5, T0);
        assert_eq!(engine.state.focus.remaining_secs, 1500);
        assert!(engine.state.focus.running);

        // 经过 10.4 秒暂停：冻结剩余，不丢不跳
        engine.tick(T0 + 10_400);
        assert_eq!(engine.state.focus.remaining_secs, 1490);
        engine.focus_toggle(T0 + 10_400).unwrap();
        assert!(!engine.state.focus.running);
        let frozen = engine.state.focus.remaining_secs;
        assert_eq!(frozen, 1490);

        // 暂停 5 分钟后继续：剩余秒数保持不变
        engine.focus_toggle(T0 + 310_400).unwrap();
        assert!(engine.state.focus.running);
        engine.tick(T0 + 310_400);
        assert_eq!(engine.state.focus.remaining_secs, frozen);
        engine.tick(T0 + 311_400);
        assert_eq!(engine.state.focus.remaining_secs, frozen - 1);
    }

    #[test]
    fn focus_phase_switch_pauses_at_next_phase() {
        let mut engine = TimerEngine::new();
        engine.focus_start(1, 5, T0);
        let events = engine.tick(T0 + 60_000);
        assert_eq!(events, vec![TimerEvent::FocusWorkDone]);
        assert_eq!(engine.state.focus.phase, "break");
        assert_eq!(engine.state.focus.remaining_secs, 300);
        assert_eq!(engine.state.focus.total_secs, 300);
        assert!(!engine.state.focus.running, "切到下一阶段后应暂停");
        assert!(engine.state.focus.started);

        // 手动继续休息阶段，结束后切回专注并暂停
        engine.focus_toggle(T0 + 60_000).unwrap();
        let events = engine.tick(T0 + 360_000);
        assert_eq!(events, vec![TimerEvent::FocusBreakDone]);
        assert_eq!(engine.state.focus.phase, "work");
        assert_eq!(engine.state.focus.remaining_secs, 60);
        assert!(!engine.state.focus.running);
    }

    #[test]
    fn countdown_pause_resume_keeps_remaining() {
        let mut engine = TimerEngine::new();
        let target = T0 + 10 * 60 * 1000;
        engine.countdown_start("泡面", target, "none", T0).unwrap();
        assert_eq!(engine.state.countdown.remaining_secs, 600);
        engine.tick(T0 + 30_000);
        assert_eq!(engine.state.countdown.remaining_secs, 570);
        engine.countdown_toggle(T0 + 30_000).unwrap();
        assert!(!engine.state.countdown.running);
        let frozen = engine.state.countdown.remaining_secs;
        assert_eq!(frozen, 570);

        // 暂停 2 分钟后继续：目标时间重建为 now + frozen，剩余不跳
        let resume_at = T0 + 150_000;
        engine.countdown_toggle(resume_at).unwrap();
        assert!(engine.state.countdown.running);
        assert_eq!(engine.state.countdown.target_ms, resume_at + frozen as i64 * 1000);
        engine.tick(resume_at + 1000);
        assert_eq!(engine.state.countdown.remaining_secs, frozen - 1);

        // 到点：非重复倒计时进入 finished 并停止
        let deadline = resume_at + frozen as i64 * 1000;
        let events = engine.tick(deadline);
        assert_eq!(
            events,
            vec![TimerEvent::CountdownDone { name: "泡面".into() }]
        );
        assert!(engine.state.countdown.finished);
        assert!(!engine.state.countdown.running);
        assert_eq!(engine.state.countdown.remaining_secs, 0);
    }

    #[test]
    fn countdown_repeat_rolls_forward() {
        let mut engine = TimerEngine::new();
        // 2025-01-31 20:00:00 UTC+8
        let target = days_from_civil(2025, 1, 31) * 86_400_000 - 8 * 3600_000 + 20 * 3600_000;
        engine
            .countdown_start("日报", target, "monthly", target - 60_000)
            .unwrap();
        let events = engine.tick(target);
        assert_eq!(
            events,
            vec![TimerEvent::CountdownDone { name: "日报".into() }]
        );
        assert!(engine.state.countdown.running, "重复倒计时到点后继续下一轮");
        assert!(!engine.state.countdown.finished);
        let expected = days_from_civil(2025, 2, 28) * 86_400_000 - 8 * 3600_000 + 20 * 3600_000;
        assert_eq!(engine.state.countdown.target_ms, expected);
        assert_eq!(engine.state.countdown.remaining_secs, 28 * 86_400);
        assert_eq!(engine.state.countdown.total_secs, 28 * 86_400);
    }

    #[test]
    fn next_repeat_handles_daily_weekly_and_leap_month() {
        let base = days_from_civil(2024, 1, 31) * 86_400_000 + 9 * 3600_000;
        assert_eq!(next_repeat_ms(base, "daily"), base + 86_400_000);
        assert_eq!(next_repeat_ms(base, "weekly"), base + 7 * 86_400_000);
        assert_eq!(
            next_repeat_ms(base, "monthly"),
            days_from_civil(2024, 2, 29) * 86_400_000 + 9 * 3600_000
        );
    }

    #[test]
    fn single_active_timer_pauses_the_other() {
        let mut engine = TimerEngine::new();
        engine.focus_start(25, 5, T0);
        engine.tick(T0 + 60_000);
        let target = T0 + 600_000;
        engine.countdown_start("开会", target, "none", T0 + 60_000).unwrap();
        assert_eq!(engine.state.active, ACTIVE_COUNTDOWN);
        assert!(engine.state.countdown.running);
        assert!(!engine.state.focus.running, "开始倒计时后专注应自动暂停");
        assert_eq!(engine.state.focus.remaining_secs, 1440);

        // 专注恢复时应暂停倒计时，且还在原剩余附近
        engine.focus_toggle(T0 + 120_000).unwrap();
        assert_eq!(engine.state.active, ACTIVE_FOCUS);
        assert!(engine.state.focus.running);
        assert!(!engine.state.countdown.running);
        // 倒计时从 T0+60s 运行到 T0+120s 后被专注切回并暂停：600s - 60s 已过 = 480s? 目标 600s 剩余 480s
        assert_eq!(engine.state.countdown.remaining_secs, 480);
    }

    #[test]
    fn toggle_active_starts_idle_focus_with_defaults() {
        let mut engine = TimerEngine::new();
        engine.toggle_active(T0).unwrap();
        assert!(engine.state.focus.started);
        assert!(engine.state.focus.running);
        assert_eq!(engine.state.focus.remaining_secs, 1500);
    }

    #[test]
    fn style_normalization_and_switch() {
        let mut engine = TimerEngine::new();
        assert!(!engine.set_style("capsule"));
        assert!(engine.set_style("rings"));
        assert_eq!(engine.state.style, "rings");
        assert!(!engine.set_style("unknown"));
        assert!(engine.set_style("capsule"));
        assert_eq!(window_size("capsule"), (240.0, 72.0));
        assert_eq!(window_size("rings"), (136.0, 136.0));
    }

    #[test]
    fn countdown_rejects_past_target() {
        let mut engine = TimerEngine::new();
        assert!(engine.countdown_start("x", T0 - 1, "none", T0).is_err());
        assert_eq!(engine.state.countdown, CountdownState::default());
    }
}

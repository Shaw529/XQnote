mod ai;
mod commands;
mod model;
mod scheduler;
mod state;
mod store;
mod timer;
mod update;
mod util;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use state::AppState;

/// 浮窗默认贴主屏右上角：以物理像素计算，并按 DPI 留出 16dp 边距
fn position_floating_top_right(app: &tauri::AppHandle) {
    let Some(win) = app.get_webview_window("floating") else {
        return;
    };
    let Ok(Some(monitor)) = app.primary_monitor() else {
        return;
    };
    let Ok(size) = win.outer_size() else {
        return;
    };
    let scale = win.scale_factor().unwrap_or(1.0);
    let margin = (16.0 * scale).round() as i32;
    let (x, y) = top_right_position(
        monitor.position().x,
        monitor.position().y,
        monitor.size().width,
        size.width,
        margin,
    );
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = win.show();
}

fn top_right_position(
    monitor_x: i32,
    monitor_y: i32,
    monitor_w: u32,
    win_w: u32,
    margin: i32,
) -> (i32, i32) {
    (monitor_x + monitor_w as i32 - win_w as i32 - margin, monitor_y + margin)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 状态必须在窗口创建前注册：Tauri 先按配置创建窗口并加载前端，
    // 再执行 setup；若放在 setup 里 manage，浮窗的 load_all 会竞态失败。
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    let initial_state = AppState {
        data_dir: std::sync::Mutex::new(exe_dir.join("data")),
        fired_reminders: std::sync::Mutex::new(std::collections::HashSet::new()),
        timer: std::sync::Mutex::new(timer::TimerEngine::new()),
    };

    tauri::Builder::default()
        // 单实例必须最先注册：重复启动时只唤起已有实例的主窗口
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            handle_floating_menu_event(app, id);
            handle_timer_menu_event(app, id);
        })
        .manage(initial_state)
        .setup(move |app| {
            // 数据目录：可执行文件旁 data/（绿色可迁移；写不进时回退 app data）
            let data_dir = exe_dir.join("data");
            let dir = if std::fs::create_dir_all(&data_dir).is_ok() {
                data_dir
            } else {
                app.path()
                    .app_data_dir()
                    .unwrap_or_else(|_| std::path::PathBuf::from("."))
            };
            *app.state::<AppState>().data_dir.lock().unwrap() = dir;

            // 主窗口默认隐藏（开机自启不弹窗，托盘唤起）
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.hide();
            }

            // 浮窗默认出现在主屏右上角（配置里先隐藏，避免左上角闪一下）
            position_floating_top_right(app.handle());
            // 计时浮窗默认停在待办浮窗正下方，同样保持隐藏
            timer::position_timer_window(app.handle());

            // 托盘菜单
            let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let quick_add = MenuItem::with_id(app, "quick-add", "快速添加", true, None::<&str>)?;
            let floating = MenuItem::with_id(app, "floating", "显示浮窗", true, None::<&str>)?;
            let timer_show = MenuItem::with_id(app, "timer-show", "显示计时悬浮窗", true, None::<&str>)?;
            let overview = MenuItem::with_id(app, "overview", "显示总览", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show, &quick_add, &floating, &timer_show, &overview, &quit],
            )?;
            TrayIconBuilder::with_id("main-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main(app),
                    "quick-add" => {
                        show_main(app);
                        let _ = app.emit("quick-add", ());
                    }
                    "floating" => {
                        if let Some(w) = app.get_webview_window("floating") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "timer-show" => timer::menu_show(app),
                    "overview" => {
                        if let Some(w) = app.get_webview_window("overview") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // 全局快捷键：快速添加 / 主窗口显隐 / 浮窗开关
            // 快捷键注册失败（被其他程序占用等）不应导致应用启动失败
            if let Err(e) = app.global_shortcut().on_shortcut("Ctrl+Alt+Shift+A", |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    show_main(app);
                    let _ = app.emit("quick-add", ());
                }
            }) {
                eprintln!("注册 Ctrl+Alt+Shift+A 失败: {e}");
            }
            if let Err(e) = app.global_shortcut().on_shortcut("Ctrl+Alt+Shift+W", |app, _, event| {
                if event.state != ShortcutState::Pressed {
                    return;
                }
                if let Some(w) = app.get_webview_window("main") {
                    if w.is_visible().unwrap_or(false) {
                        let _ = w.hide();
                    } else {
                        let _ = w.unminimize();
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                }
            }) {
                eprintln!("注册 Ctrl+Alt+Shift+W 失败: {e}");
            }
            if let Err(e) = app.global_shortcut().on_shortcut("Ctrl+Alt+Shift+F", |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    let _ = app.emit("toggle-floating", ());
                }
            }) {
                eprintln!("注册 Ctrl+Alt+Shift+F 失败: {e}");
            }

            // 提醒调度线程 + 计时引擎广播线程
            scheduler::spawn(app.handle().clone());
            timer::spawn(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_all,
            commands::save_todo,
            commands::add_sub_todo,
            commands::create_plan_todos,
            commands::delete_todo,
            commands::save_settings,
            commands::data_dir,
            commands::change_data_dir,
            commands::set_autostart,
            commands::export_todos,
            commands::ai_report,
            ai::ai_list_models,
            ai::ai_test_connection,
            ai::ai_chat_stream,
            commands::show_ai_window,
            commands::show_overview_window,
            commands::show_vault_window,
            commands::show_floating_menu,
            commands::notify,
            commands::show_main_window,
            timer::timer_state,
            timer::timer_focus_start,
            timer::timer_focus_toggle,
            timer::timer_focus_reset,
            timer::timer_countdown_start,
            timer::timer_countdown_toggle,
            timer::timer_countdown_stop,
            timer::timer_toggle,
            timer::timer_set_style,
            timer::timer_show_window,
            timer::timer_hide_window,
            timer::show_timer_menu,
            update::check_update,
            update::app_version,
            commands::vault_load,
            commands::vault_save,
            commands::vault_clear
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

pub(crate) fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        // 最小化状态下 show() 不会还原窗口，先取消最小化
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 悬浮球右键菜单中会改变浮窗设置的勾选项
#[derive(Debug, PartialEq)]
enum FloatingMenuToggle {
    OnTop,
    Style(&'static str),
    Opacity(f64),
}

fn parse_floating_menu_toggle(id: &str) -> Option<FloatingMenuToggle> {
    match id {
        "fm-on-top" => Some(FloatingMenuToggle::OnTop),
        "fm-style-dynamic" => Some(FloatingMenuToggle::Style("dynamic")),
        "fm-style-rings" => Some(FloatingMenuToggle::Style("rings")),
        "fm-style-widget" => Some(FloatingMenuToggle::Style("widget")),
        "fm-style-orbit" => Some(FloatingMenuToggle::Style("orbit")),
        "fm-style-glyph" => Some(FloatingMenuToggle::Style("glyph")),
        "fm-style-pixel" => Some(FloatingMenuToggle::Style("pixel")),
        "fm-opacity-30" => Some(FloatingMenuToggle::Opacity(0.3)),
        "fm-opacity-50" => Some(FloatingMenuToggle::Opacity(0.5)),
        "fm-opacity-75" => Some(FloatingMenuToggle::Opacity(0.75)),
        "fm-opacity-90" => Some(FloatingMenuToggle::Opacity(0.9)),
        "fm-opacity-100" => Some(FloatingMenuToggle::Opacity(1.0)),
        _ => None,
    }
}

fn handle_floating_menu_event(app: &tauri::AppHandle, id: &str) {
    match id {
        "fm-open" => show_main(app),
        "fm-quick-add" => {
            show_main(app);
            let _ = app.emit("quick-add", ());
        }
        "fm-overview" => {
            if let Some(w) = app.get_webview_window("overview") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
        "fm-settings" => {
            show_main(app);
            let _ = app.emit("open-settings", ());
        }
        "fm-hide" => {
            if let Some(w) = app.get_webview_window("floating") {
                let _ = w.hide();
            }
        }
        "fm-quit" => app.exit(0),
        _ => {
            let Some(toggle) = parse_floating_menu_toggle(id) else {
                return;
            };
            let payload = match toggle {
                FloatingMenuToggle::OnTop => serde_json::json!({ "action": "onTop" }),
                FloatingMenuToggle::Style(style) => {
                    serde_json::json!({ "action": "style", "value": style })
                }
                FloatingMenuToggle::Opacity(opacity) => {
                    serde_json::json!({ "action": "opacity", "value": opacity })
                }
            };
            let _ = app.emit("xqnote:floating-menu", payload);
        }
    }
}

fn handle_timer_menu_event(app: &tauri::AppHandle, id: &str) {
    match id {
        "tm-toggle" => timer::menu_toggle(app),
        "tm-reset" => timer::menu_reset(app),
        "tm-style-capsule" => timer::menu_set_style(app, timer::STYLE_CAPSULE),
        "tm-style-rings" => timer::menu_set_style(app, timer::STYLE_RINGS),
        "tm-open" => show_main(app),
        "tm-hide" => timer::hide_timer_window(app),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_floating_menu_toggle, top_right_position, FloatingMenuToggle};

    #[test]
    fn places_floating_at_top_right_with_margin() {
        assert_eq!(top_right_position(0, 0, 1920, 96, 16), (1808, 16));
        assert_eq!(top_right_position(-1920, 0, 1920, 96, 16), (-112, 16));
        assert_eq!(top_right_position(0, -200, 2560, 96, 24), (2440, -176));
    }

    #[test]
    fn parses_floating_menu_toggle_ids() {
        assert_eq!(parse_floating_menu_toggle("fm-on-top"), Some(FloatingMenuToggle::OnTop));
        assert_eq!(
            parse_floating_menu_toggle("fm-style-orbit"),
            Some(FloatingMenuToggle::Style("orbit"))
        );
        assert_eq!(
            parse_floating_menu_toggle("fm-opacity-75"),
            Some(FloatingMenuToggle::Opacity(0.75))
        );
        assert_eq!(parse_floating_menu_toggle("fm-style-unknown"), None);
        assert_eq!(parse_floating_menu_toggle("fm-open"), None);
    }
}

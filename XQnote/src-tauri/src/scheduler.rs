use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::model::{now_ms, Todo};
use crate::state::AppState;
use crate::store::Store;
use crate::util::{date_utc8_from_epoch_secs, hm_utc8_from_epoch_secs, month_key, next_occurrence};

/// 提醒调度器：每 30s 扫描全部待办，到点触发系统通知 + "reminder-due" 事件
/// - 提醒去重：key 含日期 + id + 时刻；重复策略改期后能再次提醒
/// - 重复策略：daily/weekly/monthly 触发后更新分片中的日期（load -> 修改 -> save）
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let _ = scan_and_notify(&app);
    });
}

fn scan_and_notify(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let store = state.store();
    let all = crate::commands::load_all_inner(&store)?;
    let now_hm = now_hm_utc8();
    let today = today_utc8();
    let mut fired = state.fired_reminders.lock().unwrap();

    for todo in all {
        if todo.done || todo.parent_id.is_some() {
            continue;
        }
        let Some(time) = &todo.time else { continue };
        // 今天到期；重复待办若错过日期也应补触发一次
        let due = match &todo.date {
            Some(d) if d == &today => true,
            Some(d) if todo.repeat != "none" && d.as_str() < today.as_str() => true,
            _ => false,
        };
        if !due || time.as_str() > now_hm.as_str() {
            continue;
        }
        // key 必须包含日期，否则 daily 改期后 time 不变将永不再次提醒
        let date_key = todo.date.clone().unwrap_or_else(|| "inbox".to_string());
        let key = format!("{}|{}|{}", todo.id, date_key, time);
        if fired.contains(&key) {
            continue;
        }

        // 系统通知
        use tauri_plugin_notification::NotificationExt;
        let _ = app
            .notification()
            .builder()
            .title(&todo.title)
            .body(&todo.description)
            .show();
        // 前端声音事件
        let _ = app.emit(
            "reminder-due",
            json!({ "title": todo.title, "body": todo.description }),
        );
        fired.insert(key);

        // 重复策略：更新日期并写回存储
        if todo.repeat != "none" {
            if let Some(current) = &todo.date {
                let next = next_occurrence(current, &todo.repeat);
                if next != *current {
                    let _ = advance_todo(&store, &todo, &next);
                }
            }
        }
    }
    Ok(())
}

/// 把重复待办推到下一次日期。必须读到该分片完整内容后修改再写回，
/// 否则会覆盖同月其他待办；跨月时从旧分片移除并写入新分片。
fn advance_todo(store: &Store, todo: &Todo, next_date: &str) -> Result<(), String> {
    let old_month = month_key(&todo.date);
    let new_month = month_key(&Some(next_date.to_string()));
    let mut updated = todo.clone();
    updated.date = Some(next_date.to_string());
    updated.updated_at = now_ms();

    let mut shard = store.load_shard(&old_month)?;
    if old_month == new_month {
        if let Some(slot) = shard.todos.iter_mut().find(|t| t.id == updated.id) {
            *slot = updated;
        } else {
            shard.todos.push(updated);
        }
        return store.save_shard(&old_month, &shard);
    }

    shard.todos.retain(|t| t.id != updated.id);
    store.save_shard(&old_month, &shard)?;

    let mut target = store.load_shard(&new_month)?;
    if let Some(slot) = target.todos.iter_mut().find(|t| t.id == updated.id) {
        *slot = updated;
    } else {
        target.todos.push(updated);
    }
    store.save_shard(&new_month, &target)
}

pub fn now_hm_utc8() -> String {
    hm_utc8_from_epoch_secs(now_ms() / 1000)
}

pub fn today_utc8() -> String {
    date_utc8_from_epoch_secs(now_ms() / 1000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Shard;
    use crate::util::test_temp_dir;
    use std::sync::Mutex;

    #[test]
    fn advance_todo_preserves_other_todos_in_month() {
        let (dir, _guard) = test_temp_dir("scheduler-advance");
        let store = Store::new(dir.clone());
        let mut repeated = Todo {
            id: "r1".into(),
            title: "每日提醒".into(),
            date: Some("2025-01-31".into()),
            time: Some("09:00".into()),
            repeat: "daily".into(),
            ..Default::default()
        };
        let other = Todo {
            id: "o1".into(),
            title: "同月其他待办".into(),
            date: Some("2025-01-31".into()),
            ..Default::default()
        };
        store
            .save_shard(
                "2025-01",
                &Shard {
                    v: 1,
                    todos: vec![repeated.clone(), other.clone()],
                },
            )
            .unwrap();

        let next = next_occurrence("2025-01-31", "daily");
        assert_eq!(next, "2025-02-01");
        advance_todo(&store, &repeated, &next).unwrap();

        let jan = store.load_shard("2025-01").unwrap();
        assert_eq!(jan.todos.len(), 1);
        assert_eq!(jan.todos[0].id, "o1");
        let feb = store.load_shard("2025-02").unwrap();
        assert_eq!(feb.todos.len(), 1);
        assert_eq!(feb.todos[0].id, "r1");
        assert_eq!(feb.todos[0].date.as_deref(), Some("2025-02-01"));
        repeated.date = feb.todos[0].date.clone();

        // 同月内改期（weekly）也不能丢掉其他待办
        store
            .save_shard(
                "2025-02",
                &Shard {
                    v: 1,
                    todos: vec![repeated.clone(), other.clone()],
                },
            )
            .unwrap();
        let next2 = next_occurrence("2025-02-01", "weekly");
        assert_eq!(next2, "2025-02-08");
        advance_todo(&store, &repeated, &next2).unwrap();
        let feb2 = store.load_shard("2025-02").unwrap();
        assert_eq!(feb2.todos.len(), 2);
        assert_eq!(
            feb2.todos.iter().find(|t| t.id == "r1").unwrap().date.as_deref(),
            Some("2025-02-08")
        );
    }

    #[test]
    fn fired_key_includes_date() {
        let fired: Mutex<std::collections::HashSet<String>> = Mutex::new(std::collections::HashSet::new());
        let key = |id: &str, date: &str, time: &str| format!("{id}|{date}|{time}");
        let mut set = fired.lock().unwrap();
        set.insert(key("a", "2025-01-01", "09:00"));
        assert!(set.contains(&key("a", "2025-01-01", "09:00")));
        assert!(!set.contains(&key("a", "2025-01-02", "09:00")));
    }
}

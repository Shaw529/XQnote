use std::sync::Mutex;

/// 简单应用状态：数据目录 + 已触发提醒去重 + 全局共用的计时器引擎
pub struct AppState {
    pub data_dir: Mutex<std::path::PathBuf>,
    /// (todoId, HH:mm) 已提醒标记，避免同一提醒重复轰炸
    pub fired_reminders: Mutex<std::collections::HashSet<String>>,
    /// 专注 / 倒计时共享的单活动计时器
    pub timer: Mutex<crate::timer::TimerEngine>,
}

impl AppState {
    pub fn store(&self) -> crate::store::Store {
        let dir = self.data_dir.lock().unwrap().clone();
        crate::store::Store::new(dir)
    }
}

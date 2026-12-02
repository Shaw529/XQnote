use serde::{Deserialize, Serialize};

/// 单条待办/便签
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Todo {
    pub id: String,
    pub title: String,
    pub description: String,
    /// 'YYYY-MM-DD'；None 表示收集箱（无日期）
    pub date: Option<String>,
    /// 'HH:mm' 提醒时刻
    pub time: Option<String>,
    /// 提醒重复策略
    pub repeat: String, // none | daily | weekly | monthly
    /// 颜色标记（CSS 色值）
    pub color: Option<String>,
    pub done: bool,
    /// 子待办仅一层：parentId 指向父待办 id
    pub parent_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Todo {
    #[allow(dead_code)]
    pub fn is_inbox(&self) -> bool {
        self.date.is_none()
    }
}

/// 每月分片文件头
#[derive(Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Shard {
    pub v: u32,
    pub todos: Vec<Todo>,
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

use std::fs;
use std::path::PathBuf;
use serde_json::{json, Value};
use crate::model::Shard;

/// 密码箱文件名：内容为前端加密后的不透明字符串，Rust 侧不接触密码与明文
pub const VAULT_FILE: &str = "vault.json";

/// 数据目录管理 + JSON 分片读写 + 启动校验/损坏隔离
pub struct Store {
    pub dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Store {
        Store { dir }
    }

    pub fn ensure_dir(&self) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| format!("无法创建数据目录 {}: {e}", self.dir.display()))
    }

    pub fn load_settings(&self) -> Value {
        self.load_json_file("settings.json").unwrap_or_else(|_| json!({}))
    }

    pub fn save_settings(&self, v: &Value) -> Result<(), String> {
        self.save_json_file("settings.json", v)
    }

    /// 读取密码箱密文；未设置返回 None。
    /// 与普通分片不同：结构损坏时**保留原文件并报错**，绝不隔离/重建（用户唯一副本）。
    pub fn load_vault(&self) -> Result<Option<String>, String> {
        let path = self.dir.join(VAULT_FILE);
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("读取密码箱失败: {e}"))?;
        if serde_json::from_str::<Value>(&raw).is_err() {
            return Err(format!(
                "密码箱文件 {} 内容损坏，已保留原文件且未做任何修改",
                path.display()
            ));
        }
        Ok(Some(raw))
    }

    /// 全量写入密码箱密文（前端保证内容合法 JSON），临时文件 + rename 原子提交
    pub fn save_vault(&self, content: &str) -> Result<(), String> {
        if serde_json::from_str::<Value>(content).is_err() {
            return Err("密码箱内容格式不合法，已拒绝写入".to_string());
        }
        self.ensure_dir()?;
        let path = self.dir.join(VAULT_FILE);
        let tmp = self.dir.join(format!("{VAULT_FILE}.tmp"));
        fs::write(&tmp, content).map_err(|e| format!("写入密码箱失败: {e}"))?;
        fs::rename(&tmp, &path).map_err(|e| format!("提交密码箱写入失败: {e}"))
    }

    /// 清空密码箱（仅在用户二次确认后调用）
    pub fn clear_vault(&self) -> Result<(), String> {
        let path = self.dir.join(VAULT_FILE);
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("删除密码箱失败: {e}"))?;
        }
        Ok(())
    }

    /// 按月分片名：2025-01 -> todos-2025-01.json；收集箱 -> inbox.json
    pub fn shard_name(month: &str) -> String {
        if month == "inbox" {
            "inbox.json".to_string()
        } else {
            format!("todos-{month}.json")
        }
    }

    /// 列出数据目录里实际存在的分片 key（月份 + inbox），月份已排序
    pub fn list_month_keys(&self) -> Vec<String> {
        let mut months: Vec<String> = Vec::new();
        if let Ok(entries) = fs::read_dir(&self.dir) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if let Some(m) = name.strip_prefix("todos-").and_then(|s| s.strip_suffix(".json")) {
                    months.push(m.to_string());
                }
            }
        }
        months.sort();
        months.dedup();
        if self.dir.join("inbox.json").exists() {
            months.push("inbox".to_string());
        }
        months
    }

    /// 读分片，损坏时隔离为 .corrupt 并返回空分片（不阻塞主流程）。
    /// 字段缺失由 Todo 的 #[serde(default)] 按默认值补齐。
    pub fn load_shard(&self, month: &str) -> Result<Shard, String> {
        let path = self.dir.join(Store::shard_name(month));
        if !path.exists() {
            return Ok(Shard::default());
        }
        let raw = fs::read_to_string(&path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
        // 解析失败或结构不兼容：隔离文件并当作空分片返回，避免阻塞其他月份加载
        let parsed: Value = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(_) => {
                Self::quarantine(&path);
                return Ok(Shard::default());
            }
        };
        let todo_value = if parsed.is_array() {
            parsed
        } else if let Some(todos) = parsed.get("todos") {
            todos.clone()
        } else {
            Value::Array(Vec::new())
        };
        if !todo_value.is_array() {
            Self::quarantine(&path);
            return Ok(Shard::default());
        }
        let todos: Vec<crate::model::Todo> = match serde_json::from_value(todo_value) {
            Ok(v) => v,
            Err(_) => {
                Self::quarantine(&path);
                return Ok(Shard::default());
            }
        };
        Ok(Shard { v: 1, todos })
    }

    pub fn save_shard(&self, month: &str, shard: &Shard) -> Result<(), String> {
        let name = Store::shard_name(month);
        let value = serde_json::to_value(shard).map_err(|e| e.to_string())?;
        self.save_json_file(&name, &value)
    }

    /// 把现有 json 文件迁移到新目录（复制成功后删除旧文件），供 change_data_dir 使用
    pub fn migrate_to(&self, new_dir: &PathBuf) -> Result<(), String> {
        fs::create_dir_all(new_dir)
            .map_err(|e| format!("无法创建目标目录 {}: {e}", new_dir.display()))?;
        let mut names: Vec<String> = self
            .list_month_keys()
            .iter()
            .map(|m| Store::shard_name(m))
            .collect();
        if self.dir.join("settings.json").exists() {
            names.push("settings.json".to_string());
        }
        if self.dir.join(VAULT_FILE).exists() {
            names.push(VAULT_FILE.to_string());
        }
        for name in names {
            let src = self.dir.join(&name);
            if !src.is_file() {
                continue;
            }
            let dst = new_dir.join(&name);
            fs::copy(&src, &dst)
                .map_err(|e| format!("迁移 {} 失败: {e}", src.display()))?;
            fs::remove_file(&src)
                .map_err(|e| format!("删除旧文件 {} 失败: {e}", src.display()))?;
        }
        Ok(())
    }

    fn quarantine(path: &PathBuf) {
        let mut corrupt = path.clone();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("json")
            .to_string();
        corrupt.set_extension(format!("{ext}.corrupt"));
        let _ = fs::rename(path, &corrupt);
    }

    fn load_json_file(&self, name: &str) -> Result<Value, String> {
        let path = self.dir.join(name);
        if !path.exists() {
            return Ok(json!({}));
        }
        let raw = fs::read_to_string(&path).map_err(|e| format!("读取失败: {e}"))?;
        serde_json::from_str(&raw).map_err(|e| {
            Self::quarantine(&path);
            format!("文件损坏已隔离: {e}")
        })
    }

    fn save_json_file(&self, name: &str, v: &Value) -> Result<(), String> {
        self.ensure_dir()?;
        let path = self.dir.join(name);
        let tmp = self.dir.join(format!("{name}.tmp"));
        let content = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
        fs::write(&tmp, content).map_err(|e| format!("写入失败: {e}"))?;
        fs::rename(&tmp, &path).map_err(|e| format!("提交写入失败: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Todo;
    use crate::util::test_temp_dir;

    #[test]
    fn shard_roundtrip_and_settings() {
        let (dir, _guard) = test_temp_dir("store-roundtrip");
        let store = Store::new(dir.clone());
        let mut shard = Shard::default();
        shard.v = 1;
        let mut t = Todo::default();
        t.id = "a".into();
        t.title = "测试".into();
        t.date = Some("2025-01-01".into());
        shard.todos.push(t);
        store.save_shard("2025-01", &shard).unwrap();

        let loaded = store.load_shard("2025-01").unwrap();
        assert_eq!(loaded.v, 1);
        assert_eq!(loaded.todos.len(), 1);
        assert_eq!(loaded.todos[0].title, "测试");
        assert_eq!(Store::shard_name("2025-01"), "todos-2025-01.json");
        assert_eq!(Store::shard_name("inbox"), "inbox.json");
        assert!(dir.join("todos-2025-01.json").exists());

        store.save_settings(&json!({"theme": "dark"})).unwrap();
        assert_eq!(store.load_settings()["theme"], "dark");
    }

    #[test]
    fn corrupt_files_are_quarantined() {
        let (dir, _guard) = test_temp_dir("store-corrupt");
        let store = Store::new(dir.clone());
        std::fs::write(dir.join("todos-2025-02.json"), "{not json").unwrap();
        let shard = store.load_shard("2025-02").unwrap();
        assert!(shard.todos.is_empty());
        assert!(dir.join("todos-2025-02.json.corrupt").exists());

        std::fs::write(dir.join("settings.json"), "[[[").unwrap();
        assert_eq!(store.load_settings(), json!({}));
        assert!(dir.join("settings.json.corrupt").exists());
    }

    #[test]
    fn missing_fields_use_defaults() {
        let (dir, _guard) = test_temp_dir("store-defaults");
        let store = Store::new(dir.clone());
        std::fs::write(
            dir.join("inbox.json"),
            r#"{"v":1,"todos":[{"id":"x","title":"只有两个字段"}]}"#,
        )
        .unwrap();
        let shard = store.load_shard("inbox").unwrap();
        assert_eq!(shard.todos.len(), 1);
        assert_eq!(shard.todos[0].date, None);
        assert!(!shard.todos[0].done);
        assert_eq!(shard.todos[0].repeat, "");
    }

    #[test]
    fn migrate_json_files() {
        let (dir, _guard) = test_temp_dir("store-migrate-src");
        let (target, _guard2) = test_temp_dir("store-migrate-dst");
        let store = Store::new(dir.clone());
        store.save_shard("2025-03", &Shard::default()).unwrap();
        store.save_settings(&json!({"a": 1})).unwrap();
        let target_buf = PathBuf::from(&target);
        store.migrate_to(&target_buf).unwrap();
        assert!(target.join("todos-2025-03.json").exists());
        assert!(target.join("settings.json").exists());
        assert!(!dir.join("todos-2025-03.json").exists());
        assert!(!dir.join("settings.json").exists());
    }

    #[test]
    fn vault_roundtrip_corrupt_and_migration() {
        let (dir, _guard) = test_temp_dir("store-vault");
        let store = Store::new(dir.clone());
        assert_eq!(store.load_vault().unwrap(), None);

        let blob = r#"{"v":1,"cipher":"opaque"}"#;
        store.save_vault(blob).unwrap();
        assert_eq!(store.load_vault().unwrap().as_deref(), Some(blob));
        assert!(dir.join(VAULT_FILE).exists());
        assert!(store.save_vault("not json").is_err());

        // 损坏时保留原文件并报错，不隔离、不重建
        std::fs::write(dir.join(VAULT_FILE), "{broken").unwrap();
        assert!(store.load_vault().is_err());
        assert!(dir.join(VAULT_FILE).exists());
        assert!(!dir.join("vault.json.corrupt").exists());

        // 迁移包含密文文件
        store.save_vault(blob).unwrap();
        let (target, _guard2) = test_temp_dir("store-vault-dst");
        store.migrate_to(&PathBuf::from(&target)).unwrap();
        assert!(target.join(VAULT_FILE).exists());
        assert!(!dir.join(VAULT_FILE).exists());

        // 清空后回到未设置态
        let target_store = Store::new(PathBuf::from(&target));
        target_store.clear_vault().unwrap();
        assert_eq!(target_store.load_vault().unwrap(), None);
    }
}

//! AI 协议适配：OpenAI 兼容 / Anthropic / Google Gemini / Ollama。
//! 所有网络请求都在 Rust 侧完成，前端只负责展示模型列表与流式文本。

use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::Channel;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProtocol {
    Openai,
    Anthropic,
    Gemini,
    Ollama,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiModel {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

fn http_client(timeout_secs: u64, session_id: &str) -> Result<reqwest::Client, String> {
    let mut headers = HeaderMap::new();
    let session = session_id.trim();
    let session = if session.is_empty() { "xqnote-session" } else { session };
    if let Ok(value) = HeaderValue::from_str(session) {
        headers.insert("x-opencode-session", value);
    }
    headers.insert(USER_AGENT, HeaderValue::from_static(concat!("XQnote/", env!("CARGO_PKG_VERSION"))));
    reqwest::Client::builder()
        .default_headers(headers)
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))
}

fn trim_base(base: &str) -> String {
    base.trim().trim_end_matches('/').to_string()
}

/// Anthropic 的接口在 `/v1` 下；用户填不填 `/v1` 都兼容。
fn anthropic_url(base: &str, path: &str) -> String {
    let base = trim_base(base);
    if base.ends_with("/v1") {
        format!("{base}{path}")
    } else {
        format!("{base}/v1{path}")
    }
}

/// Gemini 的接口在 `/v1beta` 下；用户填了带版本的后缀也兼容。
fn gemini_base(base: &str) -> String {
    let mut base = trim_base(base);
    for suffix in ["/v1beta", "/v1"] {
        if base.ends_with(suffix) {
            base.truncate(base.len() - suffix.len());
            break;
        }
    }
    base
}

/// Ollama 原生接口在 `/api` 下；兼容用户误填 OpenAI 兼容的 `/v1`。
fn ollama_base(base: &str) -> String {
    let mut base = trim_base(base);
    if base.ends_with("/v1") {
        base.truncate(base.len() - 3);
    }
    base
}

fn redact(text: &str, api_key: &str) -> String {
    if api_key.is_empty() {
        text.to_string()
    } else {
        text.replace(api_key, "***")
    }
}

fn api_error(status: reqwest::StatusCode, text: &str, api_key: &str) -> String {
    let brief: String = redact(text, api_key).chars().take(500).collect();
    format!("AI 服务返回 {status}: {brief}")
}

fn network_error(context: &str, error: reqwest::Error, api_key: &str) -> String {
    format!("{context}: {}", redact(&error.to_string(), api_key))
}

fn text_of(value: &Value, path: &[&str]) -> Option<String> {
    let mut current = value;
    for key in path {
        current = current.get(*key)?;
    }
    current.as_str().map(str::to_string)
}

// ---------------------------------------------------------------------------
// 模型列表
// ---------------------------------------------------------------------------

pub async fn list_models(
    protocol: AiProtocol,
    base_url: &str,
    api_key: &str,
    session_id: &str,
) -> Result<Vec<AiModel>, String> {
    let client = http_client(30, session_id)?;
    let response = match protocol {
        AiProtocol::Openai => {
            let url = format!("{}/models", trim_base(base_url));
            client
                .get(url)
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
        }
        AiProtocol::Anthropic => {
            let url = anthropic_url(base_url, "/models");
            client
                .get(url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
        }
        AiProtocol::Gemini => {
            let url = format!("{}/v1beta/models", gemini_base(base_url));
            client
                .get(url)
                .query(&[("key", api_key)])
                .send()
                .await
        }
        AiProtocol::Ollama => {
            let url = format!("{}/api/tags", ollama_base(base_url));
            client.get(url).send().await
        }
    }
    .map_err(|e| network_error("请求模型列表失败", e, api_key))?;

    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| network_error("读取模型列表失败", e, api_key))?;
    if !status.is_success() {
        return Err(api_error(status, &text, api_key));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|e| format!("模型列表不是有效 JSON: {e}"))?;
    Ok(parse_models(protocol, &value))
}

fn parse_models(protocol: AiProtocol, value: &Value) -> Vec<AiModel> {
    let mut out: Vec<AiModel> = Vec::new();
    match protocol {
        AiProtocol::Openai => {
            if let Some(items) = value.get("data").and_then(Value::as_array) {
                for item in items {
                    if let Some(id) = item.get("id").and_then(Value::as_str) {
                        out.push(AiModel {
                            id: id.to_string(),
                            label: id.to_string(),
                        });
                    }
                }
            }
        }
        AiProtocol::Anthropic => {
            if let Some(items) = value.get("data").and_then(Value::as_array) {
                for item in items {
                    if let Some(id) = item.get("id").and_then(Value::as_str) {
                        let label = item
                            .get("display_name")
                            .and_then(Value::as_str)
                            .unwrap_or(id);
                        out.push(AiModel {
                            id: id.to_string(),
                            label: label.to_string(),
                        });
                    }
                }
            }
        }
        AiProtocol::Gemini => {
            if let Some(items) = value.get("models").and_then(Value::as_array) {
                for item in items {
                    let supports_chat = item
                        .get("supportedGenerationMethods")
                        .and_then(Value::as_array)
                        .map(|methods| {
                            methods
                                .iter()
                                .filter_map(Value::as_str)
                                .any(|m| m == "generateContent" || m == "streamGenerateContent")
                        })
                        .unwrap_or(false);
                    if !supports_chat {
                        continue;
                    }
                    let Some(name) = item.get("name").and_then(Value::as_str) else {
                        continue;
                    };
                    let id = name.strip_prefix("models/").unwrap_or(name).to_string();
                    let label = item
                        .get("displayName")
                        .and_then(Value::as_str)
                        .unwrap_or(&id)
                        .to_string();
                    out.push(AiModel { id, label });
                }
            }
        }
        AiProtocol::Ollama => {
            if let Some(items) = value.get("models").and_then(Value::as_array) {
                for item in items {
                    if let Some(name) = item.get("name").and_then(Value::as_str) {
                        out.push(AiModel {
                            id: name.to_string(),
                            label: name.to_string(),
                        });
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.label.to_lowercase().cmp(&b.label.to_lowercase()));
    let mut seen = std::collections::HashSet::new();
    out.retain(|m| seen.insert(m.id.clone()));
    out
}

// ---------------------------------------------------------------------------
// 流式对话
// ---------------------------------------------------------------------------

pub async fn chat_stream(
    protocol: AiProtocol,
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: Vec<ChatMessage>,
    session_id: &str,
    on_chunk: Channel<String>,
) -> Result<(), String> {
    let client = http_client(180, session_id)?;
    let response = match protocol {
        AiProtocol::Openai => {
            let url = format!("{}/chat/completions", trim_base(base_url));
            client
                .post(url)
                .header("Authorization", format!("Bearer {api_key}"))
                .json(&json!({
                    "model": model,
                    "messages": messages,
                    "stream": true,
                }))
                .send()
                .await
        }
        AiProtocol::Anthropic => {
            let url = anthropic_url(base_url, "/messages");
            client
                .post(url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": model,
                    "max_tokens": 4096,
                    "stream": true,
                    "messages": messages,
                }))
                .send()
                .await
        }
        AiProtocol::Gemini => {
            let model = model.strip_prefix("models/").unwrap_or(model);
            let url = format!(
                "{}/v1beta/models/{}:streamGenerateContent",
                gemini_base(base_url),
                model
            );
            let contents: Vec<Value> = messages
                .iter()
                .map(|m| {
                    json!({
                        "role": if m.role == "assistant" { "model" } else { "user" },
                        "parts": [{ "text": m.content }],
                    })
                })
                .collect();
            client
                .post(url)
                .query(&[("alt", "sse"), ("key", api_key)])
                .json(&json!({
                    "contents": contents,
                    "generationConfig": { "maxOutputTokens": 4096 },
                }))
                .send()
                .await
        }
        AiProtocol::Ollama => {
            let url = format!("{}/api/chat", ollama_base(base_url));
            client
                .post(url)
                .json(&json!({
                    "model": model,
                    "messages": messages,
                    "stream": true,
                }))
                .send()
                .await
        }
    }
    .map_err(|e| network_error("请求 AI 服务失败", e, api_key))?;

    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(api_error(status, &text, api_key));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| network_error("读取 AI 流式响应失败", e, api_key))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(pos) = buffer.find('\n') {
            let line: String = buffer.drain(..=pos).collect();
            if let Some(delta) = parse_stream_delta(protocol, &line) {
                if !delta.is_empty() && on_chunk.send(delta).is_err() {
                    return Ok(());
                }
            }
        }
    }
    if let Some(delta) = parse_stream_delta(protocol, &buffer) {
        if !delta.is_empty() {
            let _ = on_chunk.send(delta);
        }
    }
    Ok(())
}

/// 解析一行流式响应；不同协议格式不同。
pub fn parse_stream_delta(protocol: AiProtocol, line: &str) -> Option<String> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    match protocol {
        AiProtocol::Openai => {
            let data = line.strip_prefix("data:")?.trim();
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
        AiProtocol::Anthropic => {
            let data = line.strip_prefix("data:")?.trim();
            let value: Value = serde_json::from_str(data).ok()?;
            if value.get("type").and_then(Value::as_str) != Some("content_block_delta") {
                return None;
            }
            text_of(&value, &["delta", "text"])
        }
        AiProtocol::Gemini => {
            let data = line.strip_prefix("data:")?.trim();
            let value: Value = serde_json::from_str(data).ok()?;
            let parts = value
                .get("candidates")?
                .get(0)?
                .get("content")?
                .get("parts")?
                .as_array()?;
            let text: String = parts
                .iter()
                .filter_map(|p| p.get("text").and_then(Value::as_str))
                .collect();
            if text.is_empty() { None } else { Some(text) }
        }
        AiProtocol::Ollama => {
            let value: Value = serde_json::from_str(line).ok()?;
            if value.get("done").and_then(Value::as_bool).unwrap_or(false) {
                return None;
            }
            text_of(&value, &["message", "content"])
        }
    }
}

// ---------------------------------------------------------------------------
// 连通性测试
// ---------------------------------------------------------------------------

pub async fn test_connection(
    protocol: AiProtocol,
    base_url: &str,
    api_key: &str,
    model: &str,
    session_id: &str,
) -> Result<String, String> {
    let client = http_client(20, session_id)?;
    let response = match protocol {
        AiProtocol::Openai => {
            let url = format!("{}/chat/completions", trim_base(base_url));
            client
                .post(url)
                .header("Authorization", format!("Bearer {api_key}"))
                .json(&json!({
                    "model": model,
                    "messages": [{ "role": "user", "content": "ping" }],
                    "max_tokens": 1,
                }))
                .send()
                .await
        }
        AiProtocol::Anthropic => {
            let url = anthropic_url(base_url, "/messages");
            client
                .post(url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({
                    "model": model,
                    "max_tokens": 1,
                    "messages": [{ "role": "user", "content": "ping" }],
                }))
                .send()
                .await
        }
        AiProtocol::Gemini => {
            let model = model.strip_prefix("models/").unwrap_or(model);
            let url = format!(
                "{}/v1beta/models/{}:generateContent",
                gemini_base(base_url),
                model
            );
            client
                .post(url)
                .query(&[("key", api_key)])
                .json(&json!({
                    "contents": [{ "role": "user", "parts": [{ "text": "ping" }] }],
                    "generationConfig": { "maxOutputTokens": 1 },
                }))
                .send()
                .await
        }
        AiProtocol::Ollama => {
            let url = format!("{}/api/chat", ollama_base(base_url));
            client
                .post(url)
                .json(&json!({
                    "model": model,
                    "messages": [{ "role": "user", "content": "ping" }],
                    "stream": false,
                    "options": { "num_predict": 1 },
                }))
                .send()
                .await
        }
    }
    .map_err(|e| network_error("请求失败", e, api_key))?;

    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| network_error("读取响应失败", e, api_key))?;
    if !status.is_success() {
        return Err(api_error(status, &text, api_key));
    }
    let value: Value =
        serde_json::from_str(&text).map_err(|e| format!("响应不是有效 JSON: {e}"))?;
    let actual = value
        .get("model")
        .or_else(|| value.get("modelVersion"))
        .and_then(Value::as_str)
        .unwrap_or(model);
    Ok(format!("连接成功：{actual}"))
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn ai_list_models(
    protocol: AiProtocol,
    base_url: String,
    api_key: String,
    session_id: String,
) -> Result<Vec<AiModel>, String> {
    list_models(protocol, &base_url, &api_key, &session_id).await
}

#[tauri::command]
pub async fn ai_chat_stream(
    protocol: AiProtocol,
    base_url: String,
    api_key: String,
    model: String,
    messages: Vec<ChatMessage>,
    session_id: String,
    on_chunk: Channel<String>,
) -> Result<(), String> {
    chat_stream(protocol, &base_url, &api_key, &model, messages, &session_id, on_chunk).await
}

#[tauri::command]
pub async fn ai_test_connection(
    protocol: AiProtocol,
    base_url: String,
    api_key: String,
    model: String,
    session_id: String,
) -> Result<String, String> {
    test_connection(protocol, &base_url, &api_key, &model, &session_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_protocol_urls() {
        assert_eq!(anthropic_url("https://api.anthropic.com", "/models"), "https://api.anthropic.com/v1/models");
        assert_eq!(anthropic_url("https://api.anthropic.com/v1/", "/models"), "https://api.anthropic.com/v1/models");
        assert_eq!(gemini_base("https://generativelanguage.googleapis.com/v1beta"), "https://generativelanguage.googleapis.com");
        assert_eq!(ollama_base("http://localhost:11434/v1"), "http://localhost:11434");
    }

    #[test]
    fn parses_openai_models() {
        let value = json!({"data":[{"id":"gpt-4o"},{"id":"gpt-4o-mini"}]});
        let models = parse_models(AiProtocol::Openai, &value);
        assert_eq!(models.len(), 2);
        assert!(models.iter().any(|m| m.id == "gpt-4o-mini"));
    }

    #[test]
    fn parses_anthropic_models() {
        let value = json!({"data":[{"id":"claude-sonnet-4-5","display_name":"Claude Sonnet 4.5"}]});
        let models = parse_models(AiProtocol::Anthropic, &value);
        assert_eq!(models[0].id, "claude-sonnet-4-5");
        assert_eq!(models[0].label, "Claude Sonnet 4.5");
    }

    #[test]
    fn parses_gemini_models_and_filters_chat_capable() {
        let value = json!({"models":[
            {"name":"models/gemini-2.0-flash","displayName":"Gemini 2.0 Flash","supportedGenerationMethods":["generateContent"]},
            {"name":"models/text-embedding-004","supportedGenerationMethods":["embedContent"]}
        ]});
        let models = parse_models(AiProtocol::Gemini, &value);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gemini-2.0-flash");
    }

    #[test]
    fn parses_ollama_models() {
        let value = json!({"models":[{"name":"qwen2.5:7b"},{"name":"llama3.1:8b"}]});
        let models = parse_models(AiProtocol::Ollama, &value);
        assert_eq!(models.len(), 2);
    }

    #[test]
    fn parses_stream_deltas_for_each_protocol() {
        assert_eq!(
            parse_stream_delta(AiProtocol::Openai, "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n"),
            Some("你好".to_string())
        );
        assert_eq!(
            parse_stream_delta(AiProtocol::Anthropic, "data: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"Claude\"}}"),
            Some("Claude".to_string())
        );
        assert_eq!(
            parse_stream_delta(AiProtocol::Gemini, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini\"}]}}]}"),
            Some("Gemini".to_string())
        );
        assert_eq!(
            parse_stream_delta(AiProtocol::Ollama, "{\"message\":{\"content\":\"Ollama\"},\"done\":false}"),
            Some("Ollama".to_string())
        );
        assert_eq!(parse_stream_delta(AiProtocol::Openai, "data: [DONE]"), None);
        assert_eq!(parse_stream_delta(AiProtocol::Ollama, "{\"done\":true}"), None);
    }

    #[test]
    fn redacts_api_key_from_errors() {
        let message = redact("bad key sk-secret-123", "sk-secret-123");
        assert!(!message.contains("sk-secret-123"));
        assert!(message.contains("***"));
    }
}

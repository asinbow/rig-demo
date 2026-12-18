//! Chat streaming bridge.
//!
//! The webview never talks to Gemini. It sends the visible conversation to
//! this command and receives text deltas over a Tauri channel.

use std::{collections::HashMap, sync::Mutex};

use futures::StreamExt;
use rig::completion::{CompletionRequest, Message};
use rig::providers::gemini::Gemini;
use rig::streaming::{Item, StreamEvent};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio_util::sync::CancellationToken;

const DEFAULT_MODEL: &str = "gemini-3.5-flash-lite";

const PREAMBLE: &str = "You are RigChat, a concise, helpful assistant inside a desktop AI workspace. \
Answer in Markdown. Use fenced code blocks with a language tag for code, and keep prose tight.";

/// A conversation as the webview sees it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub messages: Vec<ChatMessage>,
    pub model: Option<String>,
    pub system_prompt: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// Events sent back to the webview for one run.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ChatEvent {
    Delta { text: String },
    Done,
    Error { message: String },
}

#[derive(Default)]
pub struct ChatState {
    runs: Mutex<HashMap<String, CancellationToken>>,
}

#[tauri::command]
pub async fn stream_chat(
    state: tauri::State<'_, ChatState>,
    run_id: String,
    request: ChatRequest,
    on_event: Channel<ChatEvent>,
) -> Result<(), String> {
    let cancelled = CancellationToken::new();
    {
        let mut runs = state.runs.lock().unwrap_or_else(|e| e.into_inner());
        runs.insert(run_id.clone(), cancelled.clone());
    }

    let outcome = run_stream(&request, &cancelled, &on_event).await;

    {
        let mut runs = state.runs.lock().unwrap_or_else(|e| e.into_inner());
        runs.remove(&run_id);
    }

    if let Err(message) = outcome {
        let _ = on_event.send(ChatEvent::Error { message });
    } else if !cancelled.is_cancelled() {
        let _ = on_event.send(ChatEvent::Done);
    }

    Ok(())
}

#[tauri::command]
pub fn cancel_chat(state: tauri::State<'_, ChatState>, run_id: String) {
    let runs = state.runs.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(cancelled) = runs.get(&run_id) {
        cancelled.cancel();
    }
}

async fn run_stream(
    request: &ChatRequest,
    cancelled: &CancellationToken,
    on_event: &Channel<ChatEvent>,
) -> Result<(), String> {
    let Some(last) = request.messages.last() else {
        return Err("The conversation is empty.".into());
    };

    let model_name = request
        .model
        .as_deref()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(DEFAULT_MODEL);

    let gemini = Gemini::from_env().map_err(|error| {
        format!(
            "GEMINI_API_KEY is not available ({error}). \
             Start RigChat from a shell with the key set, or put it in .env at the repo root."
        )
    })?;
    let model = gemini.completion(model_name);

    // Only the visible part of the tree is sent; cap it to keep requests small.
    let history_start = request.messages.len().saturating_sub(41);
    let history: Vec<Message> = request.messages[history_start..request.messages.len() - 1]
        .iter()
        .map(|message| match message.role.as_str() {
            "assistant" => Message::assistant(message.content.clone()),
            _ => Message::user(message.content.clone()),
        })
        .collect();

    let completion = CompletionRequest::new(Message::user(last.content.clone()))
        .preamble(
            request
                .system_prompt
                .clone()
                .filter(|prompt| !prompt.trim().is_empty())
                .unwrap_or_else(|| PREAMBLE.to_string()),
        )
        .messages(history);

    let mut stream = model
        .stream(completion)
        .map_err(|error| error.to_string())?;

    loop {
        if cancelled.is_cancelled() {
            break;
        }

        let item = tokio::select! {
            _ = cancelled.cancelled() => break,
            item = stream.next() => item,
        };

        let Some(item) = item else {
            break;
        };

        match item {
            Ok(Item::Event(StreamEvent::Text { text, .. })) => {
                if on_event.send(ChatEvent::Delta { text }).is_err() {
                    break;
                }
            }
            Ok(_) => {}
            Err(error) => return Err(error.to_string()),
        }
    }

    Ok(())
}

//! Session and message persistence in the PostgreSQL sidecar.
//!
//! The webview sends the whole visible state on save. That keeps this slice
//! small and makes deletes/renames atomic; a later milestone can move to
//! per-message commands without changing the tables.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use tauri::State;

use crate::AppState;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub title: String,
    pub model: String,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub messages: Vec<Message>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: i64,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(FromRow)]
struct SessionRow {
    id: String,
    title: String,
    model: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(FromRow)]
struct MessageRow {
    id: String,
    session_id: String,
    role: String,
    content: String,
    created_at: i64,
    status: String,
    error: Option<String>,
}

#[tauri::command]
pub async fn load_sessions(state: State<'_, AppState>) -> Result<Vec<Session>, String> {
    let rows = sqlx::query_as::<_, SessionRow>(
        "SELECT id, title, model, created_at, updated_at
         FROM sessions
         ORDER BY updated_at DESC",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|error| error.to_string())?;

    let message_rows = sqlx::query_as::<_, MessageRow>(
        "SELECT id, session_id, role, content, created_at, status, error
         FROM messages
         ORDER BY session_id, seq",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|error| error.to_string())?;

    let mut messages: HashMap<String, Vec<Message>> = HashMap::new();
    for row in message_rows {
        messages.entry(row.session_id).or_default().push(Message {
            id: row.id,
            role: row.role,
            content: row.content,
            created_at: row.created_at,
            status: row.status,
            error: row.error,
        });
    }

    Ok(rows
        .into_iter()
        .map(|row| Session {
            messages: messages.remove(&row.id).unwrap_or_default(),
            id: row.id,
            title: row.title,
            model: row.model,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
        .collect())
}

#[tauri::command]
pub async fn save_sessions(
    state: State<'_, AppState>,
    sessions: Vec<Session>,
) -> Result<(), String> {
    if sessions.is_empty() {
        return Ok(());
    }

    // Serialize whole-state saves so two debounced writes cannot interleave
    // their delete/insert pairs.
    let _guard = state.save_lock.lock().await;
    let mut transaction = state.db.begin().await.map_err(|error| error.to_string())?;

    let ids: Vec<String> = sessions.iter().map(|session| session.id.clone()).collect();
    sqlx::query("DELETE FROM sessions WHERE NOT (id = ANY($1))")
        .bind(&ids)
        .execute(&mut *transaction)
        .await
        .map_err(|error| error.to_string())?;

    for session in &sessions {
        sqlx::query(
            "INSERT INTO sessions (id, title, model, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO UPDATE SET
               title = EXCLUDED.title,
               model = EXCLUDED.model,
               updated_at = EXCLUDED.updated_at",
        )
        .bind(&session.id)
        .bind(&session.title)
        .bind(&session.model)
        .bind(session.created_at)
        .bind(session.updated_at)
        .execute(&mut *transaction)
        .await
        .map_err(|error| error.to_string())?;

        sqlx::query("DELETE FROM messages WHERE session_id = $1")
            .bind(&session.id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| error.to_string())?;

        for (seq, message) in session.messages.iter().enumerate() {
            sqlx::query(
                "INSERT INTO messages
                   (id, session_id, seq, role, content, status, error, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(&message.id)
            .bind(&session.id)
            .bind(seq as i64)
            .bind(&message.role)
            .bind(&message.content)
            .bind(&message.status)
            .bind(message.error.as_deref())
            .bind(message.created_at)
            .execute(&mut *transaction)
            .await
            .map_err(|error| error.to_string())?;
        }
    }

    transaction
        .commit()
        .await
        .map_err(|error| error.to_string())
}

mod chat;
mod db;
mod pg;

use std::sync::Mutex;

use tauri::Manager;

pub struct AppState {
    pub db: sqlx::PgPool,
    pub sidecar: Mutex<Option<pg::PgSidecar>>,
    pub save_lock: tokio::sync::Mutex<()>,
}

pub fn run() {
    dotenvy::dotenv().ok();

    let app = tauri::Builder::default()
        .manage(chat::ChatState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = handle.path().app_data_dir()?;
            let log_dir = handle.path().app_log_dir()?;
            let resource_dir = handle.path().resource_dir().ok();

            let (sidecar, pool) = tauri::async_runtime::block_on(async move {
                let (sidecar, pool) =
                    pg::PgSidecar::start(&data_dir, &log_dir, resource_dir.as_deref()).await?;
                sqlx::migrate!("./migrations").run(&pool).await?;
                Ok::<_, Box<dyn std::error::Error>>((sidecar, pool))
            })?;

            app.manage(AppState {
                db: pool,
                sidecar: Mutex::new(Some(sidecar)),
                save_lock: tokio::sync::Mutex::new(()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            chat::stream_chat,
            chat::cancel_chat,
            db::load_sessions,
            db::save_sessions
        ])
        .build(tauri::generate_context!())
        .expect("error while building RigChat");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event
            && let Some(state) = app_handle.try_state::<AppState>()
            && let Ok(mut sidecar) = state.sidecar.lock()
            && let Some(mut sidecar) = sidecar.take()
        {
            sidecar.stop();
        }
    });
}

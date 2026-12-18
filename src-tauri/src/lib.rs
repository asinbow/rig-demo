mod chat;

pub fn run() {
    dotenvy::dotenv().ok();

    tauri::Builder::default()
        .manage(chat::ChatState::default())
        .invoke_handler(tauri::generate_handler![
            chat::stream_chat,
            chat::cancel_chat
        ])
        .run(tauri::generate_context!())
        .expect("error while running RigChat");
}

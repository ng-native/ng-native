// The Tauri shell: one 800 x 600 window (tauri.conf.json) loading the Angular web build.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// The harness's `quit` command: exit once the web view has posted its result.
#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![quit])
        .run(tauri::generate_context!())
        .expect("error while running the Tauri benchmark app");
}

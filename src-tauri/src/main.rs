#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod double_copy;
mod keys;
mod ocr;

use std::{collections::HashMap, time::Duration};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;

/// Requests go through Rust because the translation services do not allow calls from a web page (CORS).
#[tauri::command]
async fn http_post(
    client: State<'_, reqwest::Client>,
    url: String,
    headers: HashMap<String, String>,
    body: String,
) -> Result<(u16, String), String> {
    let mut request = client.post(url).body(body);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let explain = |e: reqwest::Error| if e.is_timeout() { "連線逾時".into() } else { format!("連不上（{}）", e.without_url()) };
    let response = request.send().await.map_err(explain)?;
    Ok((response.status().as_u16(), response.text().await.map_err(explain)?))
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn translate_clipboard(app: &AppHandle) {
    let focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok());
    if focused == Some(true) {
        return; // copying inside our own window must not replace the source text
    }
    // The hook fires before the other program has handled the key, and it may hold the clipboard for a moment.
    for _ in 0..5 {
        std::thread::sleep(Duration::from_millis(80));
        if let Ok(text) = arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
            if !text.trim().is_empty() {
                show(app);
                let _ = app.emit("copied", text);
            }
            return;
        }
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Turn autostart on once, at the first launch of an installed copy; afterwards the tray menu decides.
    // A copy in a build folder must not take over from the installed one.
    let installed = std::env::current_exe()?.with_file_name("uninstall.exe").exists();
    let marker = app.path().app_config_dir()?.join("autostart-konnyaku");
    if installed && !marker.exists() {
        app.autolaunch().enable()?;
        std::fs::create_dir_all(marker.parent().unwrap())?;
        std::fs::write(marker, "")?;
    } else if installed && app.autolaunch().is_enabled().unwrap_or(false) {
        let _ = app.autolaunch().enable(); // the program may have moved, so point Windows at this copy
    }

    let open = MenuItem::with_id(app, "open", "開啟", true, None::<&str>)?;
    let on = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(app, "autostart", "開機自動啟動", true, on, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "結束", true, None::<&str>)?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip(if cfg!(debug_assertions) { "Konnyaku 開發版" } else { "Konnyaku 翻譯（Ctrl+C+C）" })
        .menu(&Menu::with_items(app, &[&open, &autostart, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            "autostart" => {
                let auto = app.autolaunch();
                let _ = if auto.is_enabled().unwrap_or(false) { auto.disable() } else { auto.enable() };
                let _ = autostart.set_checked(auto.is_enabled().unwrap_or(false));
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show(tray.app_handle());
            }
        })
        .build(app)?;

    if cfg!(debug_assertions) {
        app.get_webview_window("main").unwrap().set_title("Konnyaku 開發版")?;
    }

    let handle = app.handle().clone();
    #[cfg(windows)]
    double_copy::listen(move |key| match key {
        double_copy::Key::DoubleCopy => translate_clipboard(&handle),
        double_copy::Key::Snip => {
            if let Err(error) = ocr::capture(&handle) {
                show(&handle);
                let _ = handle.emit_to("main", "snip-failed", error);
            }
        }
        double_copy::Key::SnipTaken => *handle.state::<ocr::Ocr>().key_taken.lock().unwrap() = true,
    });

    if !std::env::args().any(|a| a == "--hidden") {
        show(app.handle());
    }
    Ok(())
}

fn main() {
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0")
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(90))
        .build()
        .expect("HTTP client");
    tauri::Builder::default()
        // Must come first: opening the app again only brings the running one to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(client)
        .manage(ocr::Ocr::default())
        .invoke_handler(tauri::generate_handler![
            http_post,
            keys::load_key,
            keys::save_key,
            ocr::screen,
            ocr::picture,
            ocr::show_snip,
            ocr::snip,
            ocr::load_picture,
            ocr::snip_key_taken,
            ocr::models,
            ocr::download_model,
            ocr::delete_model,
            ocr::read_picture,
        ])
        .setup(setup)
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                let _ = window.emit("closed", ());
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to start");
}

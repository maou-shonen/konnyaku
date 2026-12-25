//! Screen snips and on-device text recognition (PP-OCRv6 on ONNX Runtime).

use image::{DynamicImage, ImageFormat, RgbImage};
use oar_ocr::oarocr::{OAROCRBuilder, OAROCR};
use serde::Serialize;
use std::{fs, io::Write, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Emitter, Manager, State,
};

const SOURCE: &str = "https://github.com/GreatV/oar-ocr/releases/download/v0.7.0";
/// Name and total download size in bytes.
const MODELS: [(&str, u64); 2] = [("small", 31_114_837), ("medium", 138_662_763)];

#[derive(Default)]
pub struct Ocr {
    screen: Mutex<RgbImage>,
    picture: Mutex<RgbImage>,
    engine: Mutex<Option<(String, OAROCR)>>,
    pub key_taken: Mutex<bool>,
}

#[derive(Serialize)]
pub struct Line {
    text: String,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// The folder and files of a model. Only names in `MODELS` pass, so the page cannot reach other paths.
fn files(app: &AppHandle, name: &str) -> Result<(PathBuf, [String; 3]), String> {
    if !MODELS.iter().any(|(n, _)| *n == name) {
        return Err(format!("沒有這個模型：{name}"));
    }
    let dir = app.path().app_local_data_dir().map_err(text)?.join("models").join(name);
    let names = [format!("pp-ocrv6_{name}_det.onnx"), format!("pp-ocrv6_{name}_rec.onnx"), "ppocrv6_dict.txt".into()];
    Ok((dir, names))
}

fn bmp(picture: &Mutex<RgbImage>) -> Result<Response, String> {
    let mut out = std::io::Cursor::new(Vec::new());
    picture.lock().unwrap().write_to(&mut out, ImageFormat::Bmp).map_err(text)?;
    Ok(Response::new(out.into_inner()))
}

/// Freezes the screen under the mouse; the snip window shows itself once it has drawn it.
pub fn capture(app: &AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("snip").ok_or("no snip window")?;
    if window.is_visible().map_err(text)? {
        return Ok(());
    }
    let mouse = app.cursor_position().map_err(text)?;
    let monitor = app.monitor_from_point(mouse.x, mouse.y).map_err(text)?.ok_or("no monitor")?;
    let shot = xcap::Monitor::from_point(mouse.x as i32, mouse.y as i32).and_then(|m| m.capture_image()).map_err(text)?;
    *app.state::<Ocr>().screen.lock().unwrap() = DynamicImage::ImageRgba8(shot).into_rgb8();
    window.set_position(*monitor.position()).map_err(text)?;
    window.set_size(*monitor.size()).map_err(text)?;
    app.emit_to("snip", "screen", ()).map_err(text)
}

#[tauri::command]
pub fn screen(ocr: State<Ocr>) -> Result<Response, String> {
    bmp(&ocr.screen)
}

#[tauri::command]
pub fn picture(ocr: State<Ocr>) -> Result<Response, String> {
    bmp(&ocr.picture)
}

#[tauri::command]
pub fn show_snip(window: tauri::WebviewWindow) -> Result<(), String> {
    window.show().and_then(|()| window.set_focus()).map_err(text)
}

/// Takes the chosen part of the frozen screen, in its own pixels; no area means cancelled.
#[tauri::command]
pub fn snip(app: AppHandle, window: tauri::WebviewWindow, ocr: State<Ocr>, area: Option<[u32; 4]>) -> Result<(), String> {
    window.hide().map_err(text)?;
    let Some([x, y, w, h]) = area else { return Ok(()) };
    let part = image::imageops::crop_imm(&*ocr.screen.lock().unwrap(), x, y, w, h).to_image();
    *ocr.picture.lock().unwrap() = part;
    crate::show(&app);
    app.emit_to("main", "snipped", ()).map_err(text)
}

#[tauri::command]
pub fn load_picture(request: Request, ocr: State<Ocr>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("no picture".into()) };
    *ocr.picture.lock().unwrap() = image::load_from_memory(bytes).map_err(|_| "讀不懂這種圖片格式")?.into_rgb8();
    Ok(())
}

#[tauri::command]
pub fn snip_key_taken(ocr: State<Ocr>) -> bool {
    *ocr.key_taken.lock().unwrap()
}

#[tauri::command]
pub fn models(app: AppHandle) -> Vec<&'static str> {
    let whole = |name: &str| files(&app, name).is_ok_and(|(dir, names)| names.iter().all(|f| dir.join(f).exists()));
    MODELS.iter().map(|(name, _)| *name).filter(|name| whole(name)).collect()
}

#[tauri::command]
pub async fn download_model(app: AppHandle, client: State<'_, reqwest::Client>, name: String) -> Result<(), String> {
    let (dir, names) = files(&app, &name)?;
    let total = MODELS.iter().find(|(n, _)| *n == name).unwrap().1;
    fs::create_dir_all(&dir).map_err(text)?;
    let (mut done, mut shown) = (0, 0);
    for file in names {
        let explain = |e: reqwest::Error| format!("下載失敗（{}）", e.without_url());
        let request = client.get(format!("{SOURCE}/{file}")).timeout(Duration::from_secs(3600));
        let mut response = request.send().await.and_then(|r| r.error_for_status()).map_err(explain)?;
        // Written under another name first, so a broken download never looks like a finished one.
        let part = dir.join(format!("{file}.part"));
        let mut out = fs::File::create(&part).map_err(text)?;
        while let Some(chunk) = response.chunk().await.map_err(explain)? {
            out.write_all(&chunk).map_err(text)?;
            done += chunk.len() as u64;
            let percent = (done * 100 / total).min(100);
            if percent != shown {
                shown = percent;
                let _ = app.emit_to("main", "model-progress", (&name, percent));
            }
        }
        drop(out);
        fs::rename(part, dir.join(file)).map_err(text)?;
    }
    Ok(())
}

#[tauri::command]
pub fn delete_model(app: AppHandle, ocr: State<Ocr>, name: String) -> Result<(), String> {
    let (dir, _) = files(&app, &name)?;
    ocr.engine.lock().unwrap().take_if(|(loaded, _)| *loaded == name);
    fs::remove_dir_all(dir).map_err(text)
}

#[tauri::command]
pub async fn read_picture(app: AppHandle, name: String) -> Result<Vec<Line>, String> {
    let (dir, [det, rec, dict]) = files(&app, &name)?;
    let work = move || {
        let ocr = app.state::<Ocr>();
        let mut engine = ocr.engine.lock().unwrap();
        if engine.as_ref().is_none_or(|(loaded, _)| *loaded != name) {
            let built = OAROCRBuilder::new(dir.join(det), dir.join(rec), dir.join(dict)).build().map_err(text)?;
            *engine = Some((name, built));
        }
        let picture = ocr.picture.lock().unwrap().clone();
        let pages = engine.as_ref().unwrap().1.predict(&[picture]).map_err(text)?;
        let lines = pages.iter().flat_map(|page| &page.text_regions).filter_map(|region| {
            let b = &region.bounding_box;
            let (x, y) = (b.x_min(), b.y_min());
            Some(Line { text: region.text.as_ref()?.trim().into(), x, y, w: b.x_max() - x, h: b.y_max() - y })
        });
        Ok(lines.filter(|line| !line.text.is_empty()).collect())
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(text)?
}

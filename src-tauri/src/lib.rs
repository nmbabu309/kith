use librqbit::http_api::HttpApi;
use librqbit::{api::TorrentIdOrHash, AddTorrent, AddTorrentOptions, Api, Session};
use librqbit_dualstack_sockets::{BindOpts, TcpListener};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State, WebviewWindow};

#[cfg(desktop)]
use tauri::{LogicalSize, Size};

#[cfg(all(desktop, feature = "remote-control"))]
use enigo::{Key, KeyboardControllable, MouseButton, MouseControllable};

// =====================
// Types
// =====================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenInfo {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RemoteInputEvent {
    MouseMove { x: f64, y: f64 },
    MouseDown { button: String, x: f64, y: f64 },
    MouseUp { button: String, x: f64, y: f64 },
    MouseWheel { delta_y: f64 },
    KeyDown { key: String },
    KeyUp { key: String },
}

// =====================
// State
// =====================

pub struct ScreenCaptureState {
    pub is_capturing: Mutex<bool>,
}

impl Default for ScreenCaptureState {
    fn default() -> Self {
        Self {
            is_capturing: Mutex::new(false),
        }
    }
}

#[cfg(all(desktop, feature = "remote-control"))]
pub struct EnigoState {
    pub enigo: Mutex<enigo::Enigo>,
}

struct MagnetEngine {
    api: Api,
    port: u16,
}

pub struct MagnetState {
    engine: tokio::sync::Mutex<Option<MagnetEngine>>,
}

impl Default for MagnetState {
    fn default() -> Self {
        Self {
            engine: tokio::sync::Mutex::new(None),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MagnetStreamResponse {
    pub stream_url: String,
    pub file_name: String,
    pub torrent_id: usize,
}

async fn get_or_init_magnet_engine(
    app: &AppHandle,
    guard: &mut Option<MagnetEngine>,
) -> Result<(Api, u16), String> {
    if let Some(eng) = guard.as_ref() {
        return Ok((eng.api.clone(), eng.port));
    }

    std::env::set_var(
        "CORS_ALLOW_REGEXP",
        "^https?://(localhost(:[0-9]+)?|127\\.0\\.0\\.1(:[0-9]+)?|tauri\\.localhost)$",
    );

    let base_cache = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir());
    let cache_dir = base_cache.join("kith-torrents");
    std::fs::create_dir_all(&cache_dir)
        .map_err(|e| format!("Failed to create torrent cache directory: {e}"))?;

    let session: Arc<Session> = Session::new(cache_dir)
        .await
        .map_err(|e| format!("Failed to initialize torrent session: {e}"))?;

    let api = Api::new(session, None, None);
    let addr: SocketAddr = "127.0.0.1:0".parse().map_err(|e| format!("{e}"))?;
    let listener = TcpListener::bind_tcp(addr, BindOpts::default())
        .map_err(|e| format!("Failed to bind local stream server: {e}"))?;
    let port = listener.bind_addr().port();

    let server_api = api.clone();
    tauri::async_runtime::spawn(async move {
        let _ = HttpApi::new(server_api, None)
            .make_http_api_and_run(listener, None)
            .await;
    });

    *guard = Some(MagnetEngine {
        api: api.clone(),
        port,
    });
    Ok((api, port))
}

fn is_video_filename(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.ends_with(".mp4")
        || lower.ends_with(".webm")
        || lower.ends_with(".mkv")
        || lower.ends_with(".m4v")
        || lower.ends_with(".mov")
        || lower.ends_with(".avi")
}

// =====================
// Commands
// =====================

#[tauri::command]
fn get_screens() -> Result<Vec<ScreenInfo>, String> {
    Ok(vec![ScreenInfo {
        id: "main".to_string(),
        name: "Primary Display".to_string(),
        width: 1920,
        height: 1080,
        scale_factor: 1.0,
    }])
}

#[tauri::command]
fn start_screen_capture(state: State<'_, ScreenCaptureState>) -> Result<(), String> {
    if let Ok(mut is_capturing) = state.is_capturing.lock() {
        *is_capturing = true;
    }
    Ok(())
}

#[tauri::command]
fn stop_screen_capture(state: State<'_, ScreenCaptureState>) -> Result<(), String> {
    if let Ok(mut is_capturing) = state.is_capturing.lock() {
        *is_capturing = false;
    }
    Ok(())
}

#[cfg(all(desktop, feature = "remote-control"))]
#[tauri::command]
fn send_input_event(event: RemoteInputEvent, state: State<'_, EnigoState>) -> Result<(), String> {
    let mut enigo = state
        .enigo
        .lock()
        .map_err(|_| "Input controller lock poisoned".to_string())?;

    match event {
        RemoteInputEvent::MouseMove { x, y } => {
            enigo.mouse_move_to(x as i32, y as i32);
        }
        RemoteInputEvent::MouseDown { button, .. } => {
            let btn = parse_button(&button);
            enigo.mouse_down(btn);
        }
        RemoteInputEvent::MouseUp { button, .. } => {
            let btn = parse_button(&button);
            enigo.mouse_up(btn);
        }
        RemoteInputEvent::MouseWheel { delta_y } => {
            let clicks = if delta_y > 0.0 { -1 } else { 1 };
            enigo.mouse_scroll_y(clicks);
        }
        RemoteInputEvent::KeyDown { key } => {
            if let Some(k) = parse_key(&key) {
                enigo.key_down(k);
            }
        }
        RemoteInputEvent::KeyUp { key } => {
            if let Some(k) = parse_key(&key) {
                enigo.key_up(k);
            }
        }
    }
    Ok(())
}

#[cfg(not(all(desktop, feature = "remote-control")))]
#[tauri::command]
fn send_input_event(_event: RemoteInputEvent) -> Result<(), String> {
    Err("Remote control is disabled in this release".to_string())
}

#[tauri::command]
async fn start_magnet_stream(
    app: AppHandle,
    magnet: String,
    state: State<'_, MagnetState>,
) -> Result<MagnetStreamResponse, String> {
    let trimmed = magnet.trim().to_string();
    if !trimmed.to_lowercase().starts_with("magnet:") {
        return Err("Only magnet: links are supported by start_magnet_stream".to_string());
    }

    let (api, port) = {
        let mut guard = state.engine.lock().await;
        get_or_init_magnet_engine(&app, &mut guard).await?
    };

    let opts = AddTorrentOptions {
        overwrite: true,
        ..Default::default()
    };

    let added = api
        .api_add_torrent(AddTorrent::from_url(&trimmed), Some(opts))
        .await
        .map_err(|e| format!("Failed to resolve magnet: {e:#}"))?;

    let torrent_id = added
        .id
        .ok_or_else(|| "Torrent added without an active ID".to_string())?;

    let files = added.details.files.unwrap_or_default();
    let best = files
        .iter()
        .enumerate()
        .filter(|(_, f)| is_video_filename(&f.name))
        .max_by_key(|(_, f)| f.length)
        .or_else(|| files.iter().enumerate().max_by_key(|(_, f)| f.length));

    let (file_idx, file_name) = match best {
        Some((idx, f)) => (idx, f.name.clone()),
        None => return Err("No playable files found inside magnet".to_string()),
    };

    Ok(MagnetStreamResponse {
        stream_url: format!("http://127.0.0.1:{port}/torrents/{torrent_id}/stream/{file_idx}"),
        file_name,
        torrent_id,
    })
}

#[tauri::command]
async fn stop_magnet_stream(
    torrent_id: usize,
    state: State<'_, MagnetState>,
) -> Result<(), String> {
    let api = {
        let guard = state.engine.lock().await;
        guard.as_ref().map(|e| e.api.clone())
    };
    if let Some(api) = api {
        let _ = api
            .api_torrent_action_delete(TorrentIdOrHash::Id(torrent_id))
            .await;
    }
    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
fn set_mini_overlay(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    window
        .set_always_on_top(enabled)
        .map_err(|e| format!("Failed to set always_on_top: {e}"))?;

    if enabled {
        let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(360.0, 200.0))));
        let _ = window.set_size(Size::Logical(LogicalSize::new(460.0, 250.0)));
    } else {
        let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(900.0, 600.0))));
        let _ = window.set_size(Size::Logical(LogicalSize::new(1200.0, 800.0)));
    }
    Ok(())
}

#[cfg(not(desktop))]
#[tauri::command]
fn set_mini_overlay(_window: WebviewWindow, _enabled: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(all(desktop, feature = "remote-control"))]
fn parse_button(button: &str) -> MouseButton {
    match button {
        "right" => MouseButton::Right,
        "middle" => MouseButton::Middle,
        _ => MouseButton::Left,
    }
}

#[cfg(all(desktop, feature = "remote-control"))]
fn parse_key(key: &str) -> Option<Key> {
    let mut chars = key.chars();
    if let (Some(ch), None) = (chars.next(), chars.next()) {
        return Some(Key::Layout(ch));
    }
    match key.to_lowercase().as_str() {
        "enter" => Some(Key::Return),
        "backspace" => Some(Key::Backspace),
        "shift" => Some(Key::Shift),
        "control" => Some(Key::Control),
        "alt" => Some(Key::Alt),
        "escape" => Some(Key::Escape),
        "space" => Some(Key::Space),
        _ => None,
    }
}

// =====================
// Entrypoint
// =====================

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(ScreenCaptureState::default())
        .manage(MagnetState::default())
        .plugin(tauri_plugin_shell::init());

    #[cfg(all(desktop, feature = "remote-control"))]
    let builder = builder.manage(EnigoState {
        enigo: Mutex::new(enigo::Enigo::new()),
    });

    builder
        .invoke_handler(tauri::generate_handler![
            get_screens,
            start_screen_capture,
            stop_screen_capture,
            send_input_event,
            start_magnet_stream,
            stop_magnet_stream,
            set_mini_overlay,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

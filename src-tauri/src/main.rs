#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[cfg(feature = "remote-control")]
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
        Self { is_capturing: Mutex::new(false) }
    }
}

#[cfg(feature = "remote-control")]
pub struct EnigoState {
    pub enigo: Mutex<enigo::Enigo>,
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
fn start_screen_capture(
    state: State<'_, ScreenCaptureState>,
) -> Result<(), String> {
    if let Ok(mut is_capturing) = state.is_capturing.lock() {
        *is_capturing = true;
    }
    Ok(())
}

#[tauri::command]
fn stop_screen_capture(
    state: State<'_, ScreenCaptureState>,
) -> Result<(), String> {
    if let Ok(mut is_capturing) = state.is_capturing.lock() {
        *is_capturing = false;
    }
    Ok(())
}

#[cfg(feature = "remote-control")]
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

#[cfg(not(feature = "remote-control"))]
#[tauri::command]
fn send_input_event(_event: RemoteInputEvent) -> Result<(), String> {
    Err("Remote control is disabled in this release".to_string())
}

#[cfg(feature = "remote-control")]
fn parse_button(button: &str) -> MouseButton {
    match button {
        "right" => MouseButton::Right,
        "middle" => MouseButton::Middle,
        _ => MouseButton::Left,
    }
}

#[cfg(feature = "remote-control")]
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
// Main
// =====================

fn main() {
    let builder = tauri::Builder::default()
        .manage(ScreenCaptureState::default())
        .plugin(tauri_plugin_shell::init());

    #[cfg(feature = "remote-control")]
    let builder = builder.manage(EnigoState {
        enigo: Mutex::new(enigo::Enigo::new()),
    });

    builder
        .invoke_handler(tauri::generate_handler![
            get_screens,
            start_screen_capture,
            stop_screen_capture,
            send_input_event,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

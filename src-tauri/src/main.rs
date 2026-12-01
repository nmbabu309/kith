use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

use enigo::{KeyboardControllable, Key, MouseControllable, MouseButton};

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

pub struct EnigoState {
    pub enigo: Mutex<enigo::Enigo>,
}

// =====================
// Remote Control Commands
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
    // For now this just flips the flag. Real capture happens in browser via getDisplayMedia.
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

#[tauri::command]
fn send_input_event(event: RemoteInputEvent, state: State<'_, EnigoState>) -> Result<(), String> {
    let mut enigo = state.enigo.lock().unwrap();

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

fn parse_button(button: &str) -> MouseButton {
    match button {
        "right" => MouseButton::Right,
        "middle" => MouseButton::Middle,
        _ => MouseButton::Left,
    }
}

fn parse_key(key: &str) -> Option<Key> {
    if key.len() == 1 {
        return Key::Layout(key.chars().next().unwrap()).into();
    }
    match key.to_lowercase().as_str() {
        "enter" => Key::Return.into(),
        "backspace" => Key::Backspace.into(),
        "shift" => Key::Shift.into(),
        "control" => Key::Control.into(),
        "alt" => Key::Alt.into(),
        "escape" => Key::Escape.into(),
        "space" => Key::Space.into(),
        _ => None,
    }
}

// =====================
// Main
// =====================

fn main() {
    tauri::Builder::default()
        .manage(ScreenCaptureState::default())
        .manage(EnigoState { enigo: Mutex::new(enigo::Enigo::new()) })
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_screens,
            start_screen_capture,
            stop_screen_capture,
            send_input_event,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

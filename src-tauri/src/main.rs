use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;
use tokio::sync::RwLock;
use uuid::Uuid;

// =====================
// Types
// =====================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Participant {
    pub id: String,
    pub display_name: String,
    pub color: String,
    pub joined_at: i64,
    pub is_muted: bool,
    pub is_video_on: bool,
    pub is_screen_sharing: bool,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSettings {
    pub is_locked: bool,
    pub max_participants: usize,
    pub allow_screen_share: bool,
    pub allow_remote_control: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Room {
    pub id: String,
    pub name: String,
    pub owner_id: String,
    pub participants: Vec<Participant>,
    pub created_at: i64,
    pub settings: RoomSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateRoomRequest {
    pub name: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JoinRoomRequest {
    pub room_id: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomResponse {
    pub room: Room,
    pub participant: Participant,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct ParticipantUpdates {
    pub is_muted: Option<bool>,
    pub is_video_on: Option<bool>,
    pub is_screen_sharing: Option<bool>,
    pub display_name: Option<String>,
}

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
    pub is_capturing: bool,
}

impl Default for ScreenCaptureState {
    fn default() -> Self {
        Self { is_capturing: false }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub rooms: Arc<RwLock<HashMap<String, Room>>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            rooms: Arc::new(RwLock::new(HashMap::new())),
        }
    }
}

const AVATAR_COLORS: &[&str] = &[
    "#6366f1", "#8b5cf6", "#ec4899", "#f43f5e",
    "#f97316", "#eab308", "#22c55e", "#14b8a6",
    "#06b6d4", "#3b82f6",
];

fn random_color() -> String {
    AVATAR_COLORS[fastrand::usize(..AVATAR_COLORS.len())].to_string()
}

fn now_ts() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn gen_room_id() -> String {
    let id = Uuid::new_v4().simple().to_string();
    format!("kith-{}", &id[..6])
}

fn gen_id() -> String {
    Uuid::new_v4().simple().to_string()
}

// =====================
// Room Commands
// =====================

#[tauri::command]
async fn create_room(
    req: CreateRoomRequest,
    state: State<'_, AppState>,
) -> Result<RoomResponse, String> {
    let participant_id = gen_id();
    let room_id = gen_room_id();

    let participant = Participant {
        id: participant_id.clone(),
        display_name: req.display_name,
        color: random_color(),
        joined_at: now_ts(),
        is_muted: false,
        is_video_on: false,
        is_screen_sharing: false,
        role: "owner".to_string(),
    };

    let room = Room {
        id: room_id.clone(),
        name: req.name,
        owner_id: participant_id.clone(),
        participants: vec![participant.clone()],
        created_at: now_ts(),
        settings: RoomSettings {
            is_locked: false,
            max_participants: 20,
            allow_screen_share: true,
            allow_remote_control: true,
        },
    };

    state.rooms.write().await.insert(room_id.clone(), room.clone());
    Ok(RoomResponse { room, participant })
}

#[tauri::command]
async fn join_room(
    req: JoinRoomRequest,
    state: State<'_, AppState>,
) -> Result<RoomResponse, String> {
    let mut rooms = state.rooms.write().await;
    let room = rooms.get_mut(&req.room_id).ok_or("Room not found")?;

    if room.participants.len() >= room.settings.max_participants {
        return Err("Room is full".into());
    }
    if room.settings.is_locked {
        return Err("Room is locked".into());
    }

    let participant = Participant {
        id: gen_id(),
        display_name: req.display_name,
        color: random_color(),
        joined_at: now_ts(),
        is_muted: false,
        is_video_on: false,
        is_screen_sharing: false,
        role: "member".to_string(),
    };

    room.participants.push(participant.clone());
    let room_clone = room.clone();
    drop(rooms);
    Ok(RoomResponse { room: room_clone, participant })
}

#[tauri::command]
async fn get_room(
    room_id: String,
    state: State<'_, AppState>,
) -> Result<Option<Room>, String> {
    let rooms = state.rooms.read().await;
    Ok(rooms.get(&room_id).cloned())
}

#[tauri::command]
async fn leave_room(
    room_id: String,
    participant_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut rooms = state.rooms.write().await;
    if let Some(room) = rooms.get_mut(&room_id) {
        room.participants.retain(|p| p.id != participant_id);
        if room.participants.is_empty() {
            rooms.remove(&room_id);
        }
    }
    Ok(())
}

#[tauri::command]
async fn update_participant(
    room_id: String,
    participant_id: String,
    updates: ParticipantUpdates,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut rooms = state.rooms.write().await;
    if let Some(room) = rooms.get_mut(&room_id) {
        if let Some(p) = room.participants.iter_mut().find(|p| p.id == participant_id) {
            if let Some(v) = updates.is_muted { p.is_muted = v; }
            if let Some(v) = updates.is_video_on { p.is_video_on = v; }
            if let Some(v) = updates.is_screen_sharing { p.is_screen_sharing = v; }
            if let Some(v) = updates.display_name { p.display_name = v; }
        }
    }
    Ok(())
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
    let mut cap = state.inner();
    cap.is_capturing = true;
    Ok(())
}

#[tauri::command]
fn stop_screen_capture(
    state: State<'_, ScreenCaptureState>,
) -> Result<(), String> {
    let mut cap = state.inner();
    cap.is_capturing = false;
    Ok(())
}

#[tauri::command]
fn send_input_event(event: RemoteInputEvent) -> Result<(), String> {
    // Placeholder for native input injection (Windows would use winapi::SendInput here).
    // Browsers cannot inject input into other tabs/OS directly — the receiver must
    // install the Tauri shell to receive WebRTC-bound input or accept via a local handler.
    match event {
        RemoteInputEvent::MouseMove { x, y } => {
            println!("[remote] mouse move {x},{y}");
        }
        RemoteInputEvent::MouseDown { button, x, y } => {
            println!("[remote] mouse down {button} at {x},{y}");
        }
        RemoteInputEvent::MouseUp { button, x, y } => {
            println!("[remote] mouse up {button} at {x},{y}");
        }
        RemoteInputEvent::MouseWheel { delta_y } => {
            println!("[remote] mouse wheel {delta_y}");
        }
        RemoteInputEvent::KeyDown { key } => {
            println!("[remote] key down {key}");
        }
        RemoteInputEvent::KeyUp { key } => {
            println!("[remote] key up {key}");
        }
    }
    Ok(())
}

// =====================
// Main
// =====================

fn main() {
    let app_state = AppState::new();

    tauri::Builder::default()
        .manage(app_state)
        .manage(ScreenCaptureState::default())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            create_room,
            join_room,
            get_room,
            leave_room,
            update_participant,
            get_screens,
            start_screen_capture,
            stop_screen_capture,
            send_input_event,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

# Kith

**A fast, private digital hangout room where friends and small teams can watch, listen, code, draw, and talk together — with zero required accounts.**

Open Kith, pick **Instant Free** (active by default with encrypted P2P signaling), create a room, and share your link or **QR code**. Need dedicated cloud rooms for a group of 5–10? Switch once in **Connection Options**, and share a **1-Tap Team Invite Link or QR Scan** so nobody else has to configure anything.

---

## Which Connection Mode Should You Use?

Click **Connection Options** on the home screen (or the top-bar pill inside a room). Only **3 everyday options** appear upfront (with Custom WebSocket & Mobile TURN tucked under **Advanced**):

| Option | Best For | Cost & Setup | Pros | Keep in Mind |
|---|---|---|---|---|
| **Instant Free** *(Default)* | Quick 1–4 person calls & watch parties | **$0** • **0 sec** | Zero accounts, zero keys, per-room encrypted P2P signaling out of the box | Uses public Nostr relays (1–2s extra peer discovery); rooms disappear when empty |
| **Firebase Cloud** | Teams of 5–10 wanting fast, reliable rooms | **$0 free tier** • **~30 sec** | Only **1 URL** to paste, **no SQL**, fast mobile/Wi-Fi presence & 1-tap Team Invites / QR | 1 teammate needs a Google account; paste the 1-click Rules JSON so test mode never expires after 30 days |
| **BYO Supabase** | Persistent rooms with host controls & RLS | **$0 free tier** • **~2 min** | Persistent Postgres rooms, room lock, capacity limits, RLS security, 1-tap Team Invites / QR | Requires 1-time SQL schema + turning on Anonymous Sign-Ins |
| **Custom WebSocket / Cloudflare** *(in Advanced)* | Developers wanting `<50ms` edge routing | **$0 free tier** • **~2 min** | Lowest latency edge signaling, full control, 1-tap Team Invites / QR | Requires deploying a small Cloudflare Worker (template included in-app) |

> **Only 1 person does the setup:** In **Firebase**, **BYO Supabase**, or **Custom WebSocket** mode, clicking **Copy Invite Link** (`/?join=...`), **Copy Code** (`kith:...`), or showing the **QR Invite** automatically bundles your room's connection config (including TURN). Friends click or scan once and join immediately.

---

## Minimal Setup Guides (With In-App Helpers)

Everything you need to copy/paste is built directly into Kith's **Connection Options** modal:

### Option A: Instant Free P2P (Nothing to do)
1. Launch Kith (web or desktop).
2. Click **Create a Room** → enter your name → share the short code (e.g. `kith-room` / `abcd-1234`).

### Option B: Firebase Realtime DB (~30 seconds, No SQL)
1. Open [Firebase Console](https://console.firebase.google.com/) → create a project → **Build → Realtime Database → Create Database**.
2. In Kith's **Connection Options → Firebase Realtime DB**, click **Copy Rules JSON** and paste it into the Firebase **Rules** tab (keeps all paths outside `/kith` locked).
3. Paste your database URL (or even paste the entire `firebaseConfig` snippet — Kith extracts the URL automatically) → click **Test** → **Save**.

### Option C: BYO Supabase (~2 minutes, Full DB & Room Lock)
1. Create a free project in the [Supabase Dashboard](https://supabase.com/dashboard).
2. Enable **Anonymous Sign-Ins** under **Authentication → Providers**.
3. Open **SQL Editor**, click **Copy Setup SQL** inside Kith's **Connection Options** (or use `supabase/schema.sql`), and run it. *(Upgrading older tables? Run `supabase/rls-policies.sql` instead.)*
4. Paste your **Project URL + Anon Key together** into Kith's **Quick Auto-Fill** input — Kith splits both fields automatically → click **Test Connection** → **Save**.

### Option D: Custom WebSocket / Cloudflare Worker (<50ms Edge)
1. Open [Cloudflare Dashboard](https://dash.cloudflare.com/) → create a Worker with a Durable Object binding named `KITH_ROOM`.
2. In Kith's **Connection Options → Custom WebSocket**, click **Copy Worker Script** and deploy it.
3. Paste your `wss://your-worker.workers.dev` URL → click **Test** → **Save**.

### Strict Mobile / Corporate Networks (Optional TURN Relay)
Peer-to-peer WebRTC voice/video works over Google & Cloudflare STUN out of the box. If participants are behind strict symmetric NAT / 4G carrier firewalls, expand **Custom TURN Relay** inside **Connection Options** and enter a free TURN provider URL (such as Metered or Cloudflare TURN) plus credentials — team invite links forward TURN settings automatically too.

---

## What You Can Do in Kith

- **Voice & Video Calls** — WebRTC P2P audio/video with microphone/camera device pickers, push-to-talk (`Space`), per-peer volume sliders, and optional 3D spatial stereo audio
- **Screen Sharing** — Configurable FPS/resolution/system audio + floating draggable/resizable & native picture-in-picture style windows
- **Watch Together** — Synchronized YouTube, direct video URLs, and desktop magnet/torrent video streaming
- **Listen Together** — Shared synchronized music queue + persistent playback across room tabs + ambient soundscapes
- **Whiteboard & Draw & Guess** — Collaborative `tldraw` canvas with a built-in multiplayer **Draw & Guess** party game
- **Code Together** — Live collaborative Monaco editor synced via Yjs CRDTs
- **Room Chat & Direct P2P File Sharing** — Real-time chat (`/` commands like `/help`, `/roll`, `/coin`, `/gg`), typing indicators, floating reactions, soundboard, confetti, and chunked WebRTC file transfers
- **Remote Help (Desktop)** — Consent-based remote input control powered by native Rust bindings on Windows
- **Command Palette (`Ctrl+K`)** — Jump to any activity, toggle audio/video, copy team invite links, or open Connection Options from anywhere

---

## Running Locally

```bash
# 1. Install frontend dependencies
npm install

# 2. Start the web app (http://localhost:1421)
npm run dev
```

*(Optional)* Pre-configure default Supabase credentials via `.env` so the app opens straight in Supabase mode without touching the UI:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

---

## Desktop Builds (Tauri 2)

```bash
# Development desktop window
npm run tauri:dev

# Production Windows / desktop installers (outputs to src-tauri/target/release/bundle/)
npm run tauri:build
```

> **Windows note:** Building native Rust installers (`npm run tauri:build`) requires Visual Studio C++ Build Tools (or `vcvars64.bat` in your shell) plus the Rust toolchain.

---

## Project Structure

```text
kith/
├── index.html                           # Entry + WebView CSP connect-src directives
├── package.json                         # Scripts (dev, build, tauri:dev, tauri:build)
├── supabase/
│   ├── schema.sql                       # Full schema, anonymous RLS & join_room_by_id RPC
│   ├── rls-policies.sql                 # Security policies for existing Supabase tables
│   └── cleanup.sql                      # Optional scheduled stale-room cleanup
├── src/
│   ├── App.tsx                          # Non-blocking root entry (lazy Supabase init)
│   ├── stores/roomStore.ts              # Zustand room, media, chat & spatial audio state
│   ├── lib/supabase.ts                  # Re-initializable Supabase client wrapper
│   ├── services/
│   │   ├── connection/
│   │   │   ├── connectionConfig.ts      # Backend config storage & ?join= / kith: token codec
│   │   │   └── roomBackend.ts           # Unified room CRUD, presence & roster sync
│   │   ├── signaling/
│   │   │   ├── types.ts                 # Shared ISignalingService contract
│   │   │   ├── P2PSignalingService.ts   # Zero-setup Trystero / Nostr relay signaling
│   │   │   ├── FirebaseSignalingService.ts # Firebase RTDB REST + EventSource SSE
│   │   │   ├── SupabaseSignalingService.ts # Supabase Realtime broadcast
│   │   │   └── WebSocketSignalingService.ts# Custom wss:// / Cloudflare Worker signaling
│   │   ├── roomService.ts               # Supabase REST helpers & RPC calls
│   │   ├── activities/ActivitySyncService.ts
│   │   └── webrtc/WebRTCManager.ts      # P2P media + DataChannels + dynamic TURN ICE
│   └── components/
│       ├── Room/
│       │   ├── Room.tsx                 # Landing screen, room hub, shortcuts & Cmd+K
│       │   ├── ConnectionSettingsModal.tsx # Multi-backend switcher, pros/cons & 1-click helpers
│       │   ├── FloatingScreenShare.tsx
│       │   └── GlobalMusicPlayer.tsx
│       ├── Sidebar/Sidebar.tsx
│       ├── ParticipantGrid/ParticipantGrid.tsx
│       └── Activities/                  # Watch, Music, Whiteboard, Code
└── src-tauri/                           # Tauri 2 Rust shell, native torrent/magnet & remote input
```

---

## Architecture Overview

```text
┌────────────────────────────────────────────────────────────────┐
│                  Kith UI (React + TypeScript)                  │
│     Connection Options ──▶ Room / Sidebar / Activities         │
└───────────────────────────────┬────────────────────────────────┘
                                │
        ┌───────────────────────┴────────────────────────┐
        ▼                                                ▼
┌───────────────────────┐                      ┌─────────────────────────┐
│    WebRTCManager      │                      │     roomBackend.ts      │
│  Audio / Video /      │                      │  ISignalingService +    │
│  Screen / DataChannel │                      │  1-Tap Invite Encoder   │
└───────────┬───────────┘                      └────────────┬────────────┘
            │ Peer-to-Peer Media                            │ Choose 1:
            ▼                                               ▼
      Direct Users                     ┌──────────────────────────────────────┐
   (+ Optional TURN)                   │ • Instant P2P (Trystero/Nostr)       │
                                       │ • Firebase RTDB (REST + SSE)         │
                                       │ • BYO Supabase (Postgres + Realtime) │
                                       │ • Custom WebSocket / Cloudflare DO   │
                                       └──────────────────────────────────────┘
```

---

## License

MIT

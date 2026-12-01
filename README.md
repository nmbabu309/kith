# Kith

**A persistent digital room where people feel together, regardless of physical distance.**

No account required. Share a room code and be together.

---

## Quick Start

### 1. Install dependencies

```bash
cd kith && npm install
```

### 2. Set up Supabase

1. Create a free Supabase project at [supabase.com](https://app.supabase.com)
2. Open the SQL Editor and run the schema from `supabase/schema.sql`
   (already have tables? run `supabase/rls-policies.sql` instead to secure them)
3. Copy your project URL and anon key

### 3. Run the app

```bash
cd kith && npm run dev
```

Open http://localhost:1421 in your browser. On first load, paste your Supabase credentials into the setup screen.

---

## What You Can Do

- **Voice chat** — low-latency audio with mute/unmute
- **Video** — camera on/off
- **Screen sharing** — share your entire screen, window, or tab
- **Watch together** — synchronized playback with friends
- **Listen together** — shared music queue with synced playback
- **Whiteboard** — collaborative drawing with pen, shapes, colors
- **Code together** — shared editor with syntax highlighting
- **Remote help** — request control of another person's computer (with explicit consent)
- **Chat** — text chat alongside everything else
- **Persistent rooms** — create once, return anytime via the room code

---

## Project Structure

```
kith/
├── package.json             # Frontend dependencies
├── vite.config.ts           # Vite + path aliases
├── tsconfig.json            # TypeScript config
│
├── src/
│   ├── main.tsx             # React entry
│   ├── App.tsx              # Root: Supabase setup → Room
│   ├── vite-env.d.ts        # TypeScript declarations
│   │
│   ├── types/
│   │   └── index.ts         # Shared TypeScript types
│   │
│   ├── stores/
│   │   └── roomStore.ts     # Zustand room state store
│   │
│   ├── lib/
│   │   └── supabase.ts      # Lazy Supabase client init
│   │
│   ├── services/
│   │   ├── roomService.ts   # Room CRUD via Supabase
│   │   ├── signaling/
│   │   │   └── SupabaseSignalingService.ts # Supabase Realtime signaling
│   │   ├── activities/
│   │   │   └── ActivitySyncService.ts      # Watch/music event sync
│   │   └── webrtc/
│   │       └── WebRTCManager.ts            # WebRTC peer management
│   │
│   ├── components/
│   │   ├── Room/
│   │   │   ├── Room.tsx              # Main room component
│   │   │   ├── GlobalMusicPlayer.tsx # Persistent music playback
│   │   │   ├── FloatingScreenShare.tsx
│   │   │   └── InlineDevicePicker.tsx
│   │   ├── Sidebar/
│   │   │   └── Sidebar.tsx         # Left sidebar with nav + participants
│   │   ├── ParticipantGrid/
│   │   │   └── ParticipantGrid.tsx # Video/avatar tiles
│   │   ├── ActivityBar/
│   │   │   └── ActivityBar.tsx     # Bottom activity switcher
│   │   └── Activities/
│   │       ├── WatchActivity.tsx
│   │       ├── MusicActivity.tsx
│   │       ├── WhiteboardActivity.tsx
│   │       └── CodeActivity.tsx
│   │
│   └── styles/
│       └── global.css              # Dark-mode design system
│
├── src-tauri/
│   ├── Cargo.toml          # Rust dependencies
│   ├── tauri.conf.json     # Tauri config (windows, CSP, bundle)
│   ├── src/
│   │   └── main.rs         # Tauri entry + native input injection (remote control)
│   └── icons/              # App icons
│
└── supabase/
    ├── schema.sql          # Database schema (run in Supabase SQL Editor)
    ├── rls-policies.sql    # Security policies for existing projects
    └── cleanup.sql         # Optional scheduled old-room cleanup
```

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Desktop shell | **Tauri 2** (Rust + WebView) |
| Frontend | **React 18 + TypeScript + Vite** |
| State | **Zustand** |
| Backend | **Supabase** (PostgreSQL + Realtime) |
| Media | **WebRTC** (browser-native peer connections) |
| Styling | Custom CSS (dark-mode design system) |

---

## Architecture

```
┌──────────────────────────────────────────────────┐
│              Kith Desktop App                     │
│  ┌────────────────────────────────────────────┐   │
│  │  React UI: Room / Sidebar / Activities     │   │
│  └────────────────────┬───────────────────────┘   │
│                       │                           │
│  ┌────────────────────▼───────────────────────┐   │
│  │  Zustand Store: room + media + UI state   │   │
│  └────────────────────┬───────────────────────┘   │
│                       │                           │
│  ┌────────────────────▼───────────────────────┐   │
│  │  WebRTC Manager: peer connections          │   │
│  │  - Voice / Video / Screen share P2P        │   │
│  └────────────────────┬───────────────────────┘   │
│                       │                           │
│  ┌────────────────────▼───────────────────────┐   │
│  │  Supabase Signaling: broadcast + presence   │   │
│  │  - SDP/ICE relay                           │   │
│  │  - Participant presence                     │   │
│  │  - Chat messages                            │   │
│  └────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────┘

┌─────────────────┐      ┌──────────────────┐
│   User A        │      │   User B         │
│   (WebRTC P2P)  │◄────►│   (WebRTC P2P)   │
│                 │      │                  │
│  - Mic/Video    │      │  - Mic/Video     │
│  - Screen share │      │  - Screen share  │
│  - Remote input │      │  - Remote input  │
└─────────────────┘      └──────────────────┘

         ┌─────────────────────────┐
         │      Supabase            │
         │  - PostgreSQL            │
         │  - Realtime Broadcast    │
         │  - Postgres Changes      │
         └─────────────────────────┘
```

### How it works

1. **Signaling** — Supabase Realtime Broadcast relays WebRTC SDP/ICE, chat messages, and presence updates.
2. **Media** — Peer-to-peer WebRTC for voice, video, and screen sharing.
3. **Activities** — Modules (Watch, Music, Whiteboard, Code) are React components that render inside the room.
4. **Remote control** — WebRTC carries screen capture; Tauri native commands inject input via OS APIs (Windows).
5. **No auth** — Room ID is the only credential. Anyone with the link can join (rooms can be locked).

---

## Running

```bash
# 1. Install dependencies
npm install

# 2. Run dev server
npm run dev
```

On first load, paste your Supabase credentials. They're saved in localStorage.

---

## Building for Desktop

```bash
# Make sure Supabase credentials are in the browser, then:
npm run tauri:dev
```

Outputs platform-specific installers to `src-tauri/target/release/bundle/`.

---

## Roadmap

- [x] Room creation/joining via shareable code (no auth)
- [x] Voice chat (WebRTC audio)
- [x] Video camera toggle
- [x] Screen sharing (browser API)
- [x] Participant list with status
- [x] Text chat
- [x] Watch Together (sync playback)
- [x] Music Together (queue + sync)
- [x] Whiteboard (real-time drawing)
- [x] Code collaboration (shared editor)
- [x] Remote computer control (request/accept + OS input injection)
- [x] Room deep-linking via URL
- [x] Dark-mode design system

Future:
- WebRTC SFU for >4 participants
- End-to-end encryption
- Recording sessions
- Friends list
- Mobile apps

---

## License

MIT

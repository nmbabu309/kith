import { useRoomStore } from "@/stores/roomStore";
import { setRoomLockedWithBackend as setRoomLocked } from "@/services/connection/roomBackend";
import { buildInviteUrl, buildShareableRoomCode } from "@/services/connection/connectionConfig";
import {
  Users,
  Copy,
  Check,
  Tv,
  Music,
  Pencil,
  Code2,
  Play,
  Pause,
  Lock,
  Unlock,
  Link2,
  Crown,
  Radio,
} from "lucide-react";
import { useState } from "react";
import type { ActivityType } from "@/types";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";

interface SidebarProps {
  currentActivity?: ActivityType;
  onActivityChange?: (activity: ActivityType) => void;
  activitySync?: ActivitySyncService | null;
  onLogoClick?: () => void;
}

export default function Sidebar({
  currentActivity = "none",
  onActivityChange,
  activitySync,
  onLogoClick,
}: SidebarProps) {
  const room = useRoomStore((s) => s.room);
  const participant = useRoomStore((s) => s.participant);
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const setRoom = useRoomStore((s) => s.setRoom);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [lockPending, setLockPending] = useState(false);

  const isOwner = participant?.role === "owner";
  const isLocked = Boolean(room?.settings.isLocked);

  const toggleLock = async () => {
    if (!room || !participant || !isOwner || lockPending) return;
    const nextLocked = !isLocked;
    setLockPending(true);
    try {
      await setRoomLocked(room.id, nextLocked);
      setRoom(
        { ...room, settings: { ...room.settings, isLocked: nextLocked } },
        participant
      );
    } catch (err) {
      console.error("Failed to update room lock:", err);
    } finally {
      setLockPending(false);
    }
  };

  const activities: { id: ActivityType; label: string; icon: typeof Users; shortcut: string }[] = [
    { id: "none", label: "Stage", icon: Users, shortcut: "1" },
    { id: "watch", label: "Watch", icon: Tv, shortcut: "2" },
    { id: "music", label: "Music", icon: Music, shortcut: "3" },
    { id: "whiteboard", label: "Whiteboard", icon: Pencil, shortcut: "4" },
    { id: "code", label: "Code", icon: Code2, shortcut: "5" },
  ];

  const copyRoomId = async () => {
    if (!room) return;
    await navigator.clipboard.writeText(buildShareableRoomCode(room.id, room.name));
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1800);
  };

  const copyInviteLink = async () => {
    if (!room) return;
    const url = buildInviteUrl(room.id, room.name);
    await navigator.clipboard.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <button
          type="button"
          className="brand-mark-btn"
          onClick={onLogoClick}
          title="Kith"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="2" width="20" height="20" rx="6" fill="var(--accent)" />
            <circle cx="9.5" cy="12" r="3.2" stroke="white" strokeWidth="1.9" />
            <circle cx="14.5" cy="12" r="3.2" stroke="white" strokeWidth="1.9" strokeOpacity="0.85" />
          </svg>
          <span className="brand-wordmark">Kith</span>
        </button>
        <span className="brand-badge">P2P</span>
      </div>

      <div className="room-info">
        <div className="room-info-top">
          <h3 title={room?.name || "Room"}>{room?.name || "Room"}</h3>
          {isOwner && (
            <button
              className={`copy-btn ${isLocked ? "locked" : ""}`}
              onClick={toggleLock}
              disabled={lockPending}
              title={isLocked ? "Room locked (click to unlock)" : "Lock room (block new joins)"}
            >
              {isLocked ? <Lock size={14} /> : <Unlock size={14} />}
            </button>
          )}
        </div>
        <div className="room-code">
          <span className="code-text" title={room?.id || ""}>
            {room?.id ? `${room.id.slice(0, 13)}…` : "---"}
          </span>
          <button className="copy-btn" onClick={copyRoomId} title="Copy Room ID">
            {copiedId ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button className="copy-btn" onClick={copyInviteLink} title="Copy Invite Link">
            {copiedLink ? <Check size={14} /> : <Link2 size={14} />}
          </button>
        </div>
      </div>

      <nav className="sidebar-nav">
        <div className="sidebar-section-label">Activities</div>
        {activities.map((activity) => {
          const Icon = activity.icon;
          return (
            <button
              key={activity.id}
              className={`nav-item ${currentActivity === activity.id ? "active" : ""}`}
              onClick={() => onActivityChange?.(activity.id)}
              title={`${activity.label} (Alt+${activity.shortcut})`}
            >
              <Icon size={17} />
              <span className="nav-item-label">{activity.label}</span>
              <kbd className="nav-kbd">⌥{activity.shortcut}</kbd>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-participants">
        <h4>In Room — {room?.participants.length || 0}</h4>
        <div className="participant-list">
          {room?.participants.map((p) => (
            <div key={p.id} className="participant-item">
              <div className="participant-avatar" style={{ backgroundColor: p.color }}>
                {p.displayName[0]?.toUpperCase()}
              </div>
              <div className="participant-info">
                <span className="participant-name">
                  {p.displayName}
                  {p.id === participant?.id && <span className="you-tag">you</span>}
                  {p.role === "owner" && (
                    <span className="owner-crown" title="Room Host">
                      <Crown size={11} />
                    </span>
                  )}
                </span>
                <div className="participant-status">
                  {p.isMuted && <span className="status muted">Muted</span>}
                  {p.isVideoOn && <span className="status video">Cam</span>}
                  {p.isScreenSharing && <span className="status screen">Live</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <SidebarMiniPlayer activitySync={activitySync} />

      <div className="sidebar-voice-footer">
        <div className={`voice-pill ${connectionStatus}`}>
          <Radio size={13} />
          <span>{connectionStatus === "connected" ? "Voice Connected" : "Connecting…"}</span>
        </div>
        <span className="voice-meta">Mesh P2P</span>
      </div>
    </aside>
  );
}

function SidebarMiniPlayer({ activitySync }: { activitySync?: ActivitySyncService | null }) {
  const musicState = useRoomStore((s) => s.musicState);
  const setMusicState = useRoomStore((s) => s.setMusicState);

  if (!musicState.url) return null;

  return (
    <div className="sidebar-mini-player">
      <div className="mini-player-label">
        <Music size={12} /> NOW PLAYING
      </div>
      <div className="mini-player-title">
        {musicState.title || (musicState.isLocalFile ? "Local File" : "YouTube Video")}
      </div>
      <div className="mini-player-row">
        <div className="mini-player-time">
          {Math.floor(musicState.time / 60)}:
          {(Math.floor(musicState.time) % 60).toString().padStart(2, "0")} /{" "}
          {Math.floor(musicState.duration / 60)}:
          {(Math.floor(musicState.duration) % 60).toString().padStart(2, "0")}
        </div>
        <button
          className="mini-player-btn"
          onClick={() => {
            const action = musicState.playing ? "pause" : "play";
            activitySync?.broadcast("music", action, { time: musicState.time });
            setMusicState({ playing: !musicState.playing });
          }}
        >
          {musicState.playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
      </div>
    </div>
  );
}

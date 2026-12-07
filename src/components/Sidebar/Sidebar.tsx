import { useRoomStore } from "@/stores/roomStore";
import { setRoomLocked } from "@/services/roomService";
import { Users, Copy, Check, Tv, Music, Pencil, Code2, Play, Pause, Lock, Unlock } from "lucide-react";
import { useState } from "react";
import type { ActivityType } from "@/types";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";

interface SidebarProps {
  currentActivity?: ActivityType;
  onActivityChange?: (activity: ActivityType) => void;
  activitySync?: ActivitySyncService | null;
}

export default function Sidebar({ currentActivity = "none", onActivityChange, activitySync }: SidebarProps) {
  const { room, participant, musicState, setMusicState, setRoom } = useRoomStore();
  const [copied, setCopied] = useState(false);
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

  const activities: { id: ActivityType; label: string; icon: typeof Users }[] = [
    { id: "none", label: "Room", icon: Users },
    { id: "watch", label: "Watch", icon: Tv },
    { id: "music", label: "Music", icon: Music },
    { id: "whiteboard", label: "Whiteboard", icon: Pencil },
    { id: "code", label: "Code", icon: Code2 },
  ];

  const copyRoomId = async () => {
    if (!room) return;
    await navigator.clipboard.writeText(room.id);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <h2>Kith</h2>
      </div>

      <div className="room-info">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
          <h3>{room?.name || "Room"}</h3>
          {isOwner && (
            <button
              className="copy-btn"
              onClick={toggleLock}
              disabled={lockPending}
              title={isLocked ? "Room locked (click to unlock)" : "Lock room (block new joins)"}
              style={{ color: isLocked ? "var(--warning)" : undefined }}
            >
              {isLocked ? <Lock size={14} /> : <Unlock size={14} />}
            </button>
          )}
        </div>
        <div className="room-code">
          <span className="code-text">{room?.id || "---"}</span>
          <button className="copy-btn" onClick={copyRoomId} title="Copy room ID">
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
      </div>

      <nav className="sidebar-nav">
        {activities.map((activity) => {
          const Icon = activity.icon;
          return (
            <button
              key={activity.id}
              className={`nav-item ${currentActivity === activity.id ? "active" : ""}`}
              onClick={() => onActivityChange?.(activity.id)}
            >
              <Icon size={18} />
              <span>{activity.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-participants">
        <h4>Participants</h4>
        <div className="participant-list">
          {room?.participants.map((p) => (
            <div key={p.id} className="participant-item">
              <div className="participant-avatar" style={{ backgroundColor: p.color }}>
                {p.displayName[0]?.toUpperCase()}
              </div>
              <div className="participant-info">
                <span className="participant-name">
                  {p.displayName}
                  {p.id === participant?.id && " (You)"}
                </span>
                <div className="participant-status">
                  {p.isMuted && <span className="status muted">Muted</span>}
                  {p.isVideoOn && <span className="status video">Video</span>}
                  {p.isScreenSharing && <span className="status screen">Screen</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {musicState.url && (
        <div className="sidebar-mini-player" style={{
          marginTop: "auto",
          padding: "16px",
          borderTop: "1px solid var(--border-color)",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          background: "var(--bg-secondary)"
        }}>
          <div style={{ fontSize: "12px", fontWeight: "600", color: "var(--text-secondary)", display: "flex", alignItems: "center", gap: "6px" }}>
            <Music size={12} /> NOW PLAYING
          </div>
          <div style={{ fontSize: "14px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {musicState.isLocalFile ? "Local File" : "YouTube Video"}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "4px" }}>
            <div style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
              {Math.floor(musicState.time / 60)}:{(Math.floor(musicState.time) % 60).toString().padStart(2, "0")} / {Math.floor(musicState.duration / 60)}:{(Math.floor(musicState.duration) % 60).toString().padStart(2, "0")}
            </div>
            <button 
              className="icon-btn"
              style={{ padding: "4px" }}
              onClick={() => {
                const action = musicState.playing ? "pause" : "play";
                activitySync?.broadcast("music", action, { time: musicState.time });
                setMusicState({ playing: !musicState.playing });
              }}
            >
              {musicState.playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}

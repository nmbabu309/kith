import { useRoomStore } from "@/stores/roomStore";
import { Users, Copy, Check, Tv, Music, Pencil, Code2, MessageCircle } from "lucide-react";
import { useState } from "react";
import type { ActivityType } from "@/types";

interface SidebarProps {
  currentActivity?: ActivityType;
  onActivityChange?: (activity: ActivityType) => void;
}

export default function Sidebar({ currentActivity = "none", onActivityChange }: SidebarProps) {
  const { room, participant } = useRoomStore();
  const [copied, setCopied] = useState(false);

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
        <h3>{room?.name || "Room"}</h3>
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
    </aside>
  );
}

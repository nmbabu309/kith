import type { ActivityType } from "@/types";

interface ActivityBarProps {
  currentActivity: ActivityType;
  onActivityChange: (activity: ActivityType) => void;
}

export default function ActivityBar({ currentActivity, onActivityChange }: ActivityBarProps) {
  const activities: { id: ActivityType; label: string; icon: string }[] = [
    { id: "none", label: "Room", icon: "💬" },
    { id: "watch", label: "Watch", icon: "🎬" },
    { id: "music", label: "Music", icon: "🎵" },
    { id: "whiteboard", label: "Whiteboard", icon: "🎨" },
    { id: "code", label: "Code", icon: "💻" },
  ];

  return (
    <div className="activity-bar">
      {activities.map((activity) => (
        <button
          key={activity.id}
          className={`activity-btn ${currentActivity === activity.id ? "active" : ""}`}
          onClick={() => onActivityChange(activity.id)}
          title={activity.label}
        >
          <span className="activity-icon">{activity.icon}</span>
          <span className="activity-label">{activity.label}</span>
        </button>
      ))}
    </div>
  );
}

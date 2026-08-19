import { useState, useEffect, useRef } from "react";
import { Rnd } from "react-rnd";
import { Maximize2, Minimize2 } from "lucide-react";

export interface ScreenShareStream {
  id: string;
  name: string;
  stream: MediaStream;
}

interface FloatingScreenShareProps {
  shares: ScreenShareStream[];
}

export default function FloatingScreenShare({ shares }: FloatingScreenShareProps) {
  const [isMinimized, setIsMinimized] = useState(true);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 320, height: 240 });
  const [position, setPosition] = useState({ x: 20, y: 20 });
  const initialized = useRef(false);

  // Auto-pin the first share if none is pinned or the pinned one is gone
  useEffect(() => {
    if (shares.length > 0) {
      if (!pinnedId || !shares.find((s) => s.id === pinnedId)) {
        setPinnedId(shares[0].id);
      }
    } else {
      setPinnedId(null);
    }
  }, [shares, pinnedId]);

  // Position it at the top right by default when first mounted
  useEffect(() => {
    if (!initialized.current && typeof window !== "undefined") {
      setPosition({
        x: window.innerWidth - 360,
        y: 80,
      });
      initialized.current = true;
    }
  }, []);

  if (shares.length === 0) return null;

  const pinnedShare = shares.find((s) => s.id === pinnedId) || shares[0];

  const toggleMaximize = () => {
    if (isMinimized) {
      setSize({ width: 800, height: 600 });
      // Center roughly
      setPosition({
        x: Math.max(0, (window.innerWidth - 800) / 2),
        y: Math.max(0, (window.innerHeight - 600) / 2),
      });
      setIsMinimized(false);
    } else {
      setSize({ width: 320, height: 240 });
      setIsMinimized(true);
    }
  };

  return (
    <Rnd
      size={{ width: size.width, height: size.height }}
      position={{ x: position.x, y: position.y }}
      onDragStop={(e, d) => setPosition({ x: d.x, y: d.y })}
      onResizeStop={(e, direction, ref, delta, position) => {
        setSize({
          width: parseInt(ref.style.width, 10),
          height: parseInt(ref.style.height, 10),
        });
        setPosition(position);
        if (parseInt(ref.style.width, 10) > 400) {
          setIsMinimized(false);
        }
      }}
      minWidth={200}
      minHeight={150}
      bounds=".room"
      className="floating-screen-share"
      dragHandleClassName="floating-header"
      style={{ 
        zIndex: 1000, 
        backgroundColor: "var(--bg-secondary)", 
        borderRadius: "8px", 
        overflow: "hidden",
        border: "1px solid var(--border-color)",
        boxShadow: "0 10px 30px rgba(0,0,0,0.5)",
        display: "flex",
        flexDirection: "column"
      }}
    >
      <div 
        className="floating-header" 
        style={{ 
          padding: "8px 12px", 
          backgroundColor: "var(--bg-tertiary)", 
          display: "flex", 
          justifyContent: "space-between", 
          alignItems: "center",
          cursor: "grab",
          userSelect: "none"
        }}
      >
        <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {pinnedShare.name}'s Screen
        </span>
        <button 
          onClick={toggleMaximize}
          style={{ background: "none", border: "none", color: "var(--text-secondary)", cursor: "pointer", display: "flex" }}
        >
          {isMinimized ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
        </button>
      </div>

      <div className="floating-content" style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
        <div className="floating-main-video" style={{ flex: 1, backgroundColor: '#000', position: 'relative' }}>
          <VideoPlayer stream={pinnedShare.stream} />
        </div>

        {shares.length > 1 && (
          <div className="floating-thumbnails" style={{ display: 'flex', gap: '8px', padding: '8px', backgroundColor: 'var(--bg-tertiary)', overflowX: 'auto', minHeight: '80px' }}>
            {shares.map(share => (
              <div 
                key={share.id} 
                className={`thumbnail ${pinnedId === share.id ? 'active' : ''}`}
                style={{ 
                  width: '80px', 
                  height: '60px', 
                  cursor: 'pointer',
                  border: pinnedId === share.id ? '2px solid var(--accent-color, #3b82f6)' : '2px solid transparent',
                  borderRadius: '4px',
                  flexShrink: 0,
                  position: 'relative',
                  overflow: 'hidden',
                  backgroundColor: '#000'
                }}
                onClick={() => setPinnedId(share.id)}
              >
                <VideoPlayer stream={share.stream} muted />
                <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, fontSize: '10px', background: 'rgba(0,0,0,0.6)', padding: '2px 4px', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'center' }}>
                  {share.name}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Rnd>
  );
}

function VideoPlayer({ stream, muted = true }: { stream: MediaStream, muted?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted={muted}
      style={{ width: '100%', height: '100%', objectFit: 'contain' }}
    />
  );
}

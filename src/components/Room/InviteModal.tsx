import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { X, Copy, Check, QrCode, Smartphone } from "lucide-react";
import {
  buildInviteUrl,
  buildShareableRoomCode,
  BACKEND_META,
  getConnectionConfig,
} from "@/services/connection/connectionConfig";

interface InviteModalProps {
  open: boolean;
  roomId: string;
  roomName?: string;
  onClose: () => void;
}

export default function InviteModal({ open, roomId, roomName, onClose }: InviteModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const inviteUrl = open && roomId ? buildInviteUrl(roomId, roomName) : "";
  const shareCode = open && roomId ? buildShareableRoomCode(roomId, roomName) : "";
  const modeMeta = BACKEND_META[getConnectionConfig().mode];

  useEffect(() => {
    if (!open || !inviteUrl) return;
    let active = true;
    QRCode.toDataURL(inviteUrl, {
      width: 220,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, inviteUrl]);

  if (!open || !roomId) return null;

  const copyLink = async () => {
    await navigator.clipboard.writeText(inviteUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  const copyCode = async () => {
    await navigator.clipboard.writeText(shareCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card invite-qr-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Invite Friends"
      >
        <div className="modal-head">
          <div className="invite-qr-head">
            <QrCode size={18} />
            <h3>Invite to {roomName || "Room"}</h3>
          </div>
          <button type="button" className="header-icon-btn" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        <p className="invite-qr-sub">
          <Smartphone size={13} />
          <span>
            Scan on mobile or share link — <strong>{modeMeta.shortLabel}</strong> settings are
            included automatically (no setup needed for friends).
          </span>
        </p>

        <div className="invite-qr-frame">
          {qrDataUrl ? (
            <img src={qrDataUrl} alt="Room Invite QR Code" width={200} height={200} />
          ) : (
            <div className="invite-qr-placeholder">Generating QR…</div>
          )}
        </div>

        <div className="invite-qr-actions">
          <button type="button" className="landing-btn primary" onClick={copyLink}>
            {copiedLink ? <Check size={14} /> : <Copy size={14} />}
            <span>{copiedLink ? "Invite Link Copied" : "Copy 1-Tap Invite Link"}</span>
          </button>
          <button type="button" className="landing-btn secondary" onClick={copyCode}>
            {copiedCode ? <Check size={14} /> : <Copy size={14} />}
            <span>{copiedCode ? "Code Copied" : "Copy Room Code"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

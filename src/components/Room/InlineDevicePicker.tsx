import { useState, useEffect, useCallback, useRef } from "react";
import { Mic, Volume2, ChevronDown, ShieldAlert } from "lucide-react";
import {
  getPermissionsSnapshot,
  probeAudioPermission,
  type PermissionStateLike,
} from "@/utils/permissions";

interface DeviceInfo {
  deviceId: string;
  label: string;
  isFallback?: boolean;
}

interface InlineDevicePickerProps {
  onAudioInputChange: (deviceId: string) => void;
  onAudioOutputChange: (deviceId: string) => void;
  currentAudioInput: string;
  currentAudioOutput: string;
  refreshKey?: number;
  activeStream?: MediaStream | null;
}

export default function InlineDevicePicker({
  onAudioInputChange,
  onAudioOutputChange,
  currentAudioInput,
  currentAudioOutput,
  refreshKey = 0,
  activeStream = null,
}: InlineDevicePickerProps) {
  const [audioInputs, setAudioInputs] = useState<DeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<DeviceInfo[]>([]);
  const [micPerm, setMicPerm] = useState<PermissionStateLike>("prompt");
  const [hasUnlabeledHardware, setHasUnlabeledHardware] = useState(false);
  const [showMicDropdown, setShowMicDropdown] = useState(false);
  const [showSpeakerDropdown, setShowSpeakerDropdown] = useState(false);
  const micRef = useRef<HTMLDivElement>(null);
  const speakerRef = useRef<HTMLDivElement>(null);

  const refreshDevices = useCallback(async () => {
    try {
      const snap = await getPermissionsSnapshot();
      setMicPerm(snap.microphone);

      if (!navigator.mediaDevices?.enumerateDevices) {
        setAudioInputs([]);
        setAudioOutputs([]);
        return;
      }

      const devices = await navigator.mediaDevices.enumerateDevices();
      const rawInputs = devices.filter((d) => d.kind === "audioinput");
      const rawOutputs = devices.filter((d) => d.kind === "audiooutput");

      const validInputs: DeviceInfo[] = rawInputs
        .filter((d) => Boolean(d.deviceId))
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${i + 1}`,
        }));

      // Fallback if permission was just granted or browser hides deviceId until stream starts
      if (validInputs.length === 0 && activeStream) {
        const track = activeStream.getAudioTracks()[0];
        if (track) {
          const settingsId = track.getSettings?.().deviceId || "default";
          validInputs.push({
            deviceId: settingsId,
            label: track.label || "Default Microphone",
            isFallback: true,
          });
        }
      }

      const validOutputs: DeviceInfo[] = rawOutputs
        .filter((d) => Boolean(d.deviceId))
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || `Speaker ${i + 1}`,
        }));

      // Browsers like Firefox/Safari/some WebViews don't list audiooutput devices via enumerateDevices
      // even though audio playback works via the system default output.
      const supportsSinkSelection =
        typeof HTMLMediaElement !== "undefined" &&
        "setSinkId" in HTMLMediaElement.prototype;
      if (validOutputs.length === 0 && (!supportsSinkSelection || snap.microphone === "granted")) {
        validOutputs.push({
          deviceId: "default",
          label: "System Default Speaker",
          isFallback: true,
        });
      }

      setHasUnlabeledHardware(
        (rawInputs.length > 0 && validInputs.length === 0) ||
          (rawOutputs.length > 0 && rawOutputs.every((d) => !d.deviceId))
      );
      setAudioInputs(validInputs);
      setAudioOutputs(validOutputs);
    } catch {
      /* ignore enumeration errors */
    }
  }, [activeStream]);

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices, refreshKey]);

  useEffect(() => {
    const md = navigator.mediaDevices;
    const onPermissionsUpdated = () => {
      void refreshDevices();
    };
    window.addEventListener("kith_permissions_updated", onPermissionsUpdated);
    if (md?.addEventListener) {
      md.addEventListener("devicechange", refreshDevices);
    }
    return () => {
      window.removeEventListener("kith_permissions_updated", onPermissionsUpdated);
      if (md?.removeEventListener) {
        md.removeEventListener("devicechange", refreshDevices);
      }
    };
  }, [refreshDevices]);

  const ensureDevicesLoaded = useCallback(async () => {
    await refreshDevices();
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return;
    const devices = await md.enumerateDevices().catch(() => []);
    const hasRealInput = devices.some((d) => d.kind === "audioinput" && d.deviceId);
    if (!hasRealInput) {
      const granted = await probeAudioPermission();
      if (granted) await refreshDevices();
    }
  }, [refreshDevices]);

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (micRef.current && !micRef.current.contains(e.target as Node)) {
        setShowMicDropdown(false);
      }
      if (speakerRef.current && !speakerRef.current.contains(e.target as Node)) {
        setShowSpeakerDropdown(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const currentMicLabel =
    audioInputs.find((d) => d.deviceId === currentAudioInput)?.label ||
    audioInputs[0]?.label ||
    (micPerm === "denied" ? "Mic Blocked" : "Default Mic");

  const currentSpeakerLabel =
    audioOutputs.find((d) => d.deviceId === currentAudioOutput)?.label ||
    audioOutputs[0]?.label ||
    "System Speaker";

  const truncate = (s: string, max: number) =>
    s.length > max ? s.slice(0, max) + "…" : s;

  const isInsecure = typeof window !== "undefined" && !window.isSecureContext;

  return (
    <div className="inline-device-pickers">
      {/* Mic Picker */}
      <div className="device-picker-wrapper" ref={micRef}>
        <button
          type="button"
          className="device-picker-pill"
          onClick={() => {
            const next = !showMicDropdown;
            if (next) void ensureDevicesLoaded();
            setShowMicDropdown(next);
            setShowSpeakerDropdown(false);
          }}
          title={currentMicLabel}
        >
          <Mic size={14} />
          <span>{truncate(currentMicLabel, 14)}</span>
          <ChevronDown size={12} />
        </button>
        {showMicDropdown && (
          <div className="device-dropdown">
            <div className="device-dropdown-header">Microphone</div>
            {audioInputs.map((d) => (
              <button
                key={d.deviceId}
                type="button"
                className={`device-dropdown-item ${
                  d.deviceId === currentAudioInput || (!currentAudioInput && d === audioInputs[0])
                    ? "active"
                    : ""
                }`}
                onClick={() => {
                  if (!d.isFallback) onAudioInputChange(d.deviceId);
                  setShowMicDropdown(false);
                }}
              >
                <span className="device-dropdown-dot" />
                <span>{d.label}</span>
              </button>
            ))}
            {audioInputs.length === 0 && (
              <div className="device-dropdown-empty">
                {isInsecure ? (
                  "Open via localhost or HTTPS for mic access."
                ) : micPerm === "denied" ? (
                  "Mic permission is blocked in browser site settings."
                ) : (
                  <button
                    type="button"
                    className="device-perm-btn"
                    onClick={async () => {
                      await probeAudioPermission();
                      await refreshDevices();
                    }}
                  >
                    <ShieldAlert size={13} />
                    <span>
                      {hasUnlabeledHardware
                        ? "Allow Mic Access to List Devices"
                        : "Retry Mic Detection"}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Speaker Picker */}
      <div className="device-picker-wrapper" ref={speakerRef}>
        <button
          type="button"
          className="device-picker-pill"
          onClick={() => {
            const next = !showSpeakerDropdown;
            if (next) void ensureDevicesLoaded();
            setShowSpeakerDropdown(next);
            setShowMicDropdown(false);
          }}
          title={currentSpeakerLabel}
        >
          <Volume2 size={14} />
          <span>{truncate(currentSpeakerLabel, 14)}</span>
          <ChevronDown size={12} />
        </button>
        {showSpeakerDropdown && (
          <div className="device-dropdown">
            <div className="device-dropdown-header">Speaker</div>
            {audioOutputs.map((d) => (
              <button
                key={d.deviceId}
                type="button"
                className={`device-dropdown-item ${
                  d.deviceId === currentAudioOutput || (!currentAudioOutput && d === audioOutputs[0])
                    ? "active"
                    : ""
                }`}
                onClick={() => {
                  if (!d.isFallback) onAudioOutputChange(d.deviceId);
                  setShowSpeakerDropdown(false);
                }}
              >
                <span className="device-dropdown-dot" />
                <span>{d.label}</span>
              </button>
            ))}
            {audioOutputs.length === 0 && (
              <div className="device-dropdown-empty">
                {isInsecure ? (
                  "Open via localhost or HTTPS for speaker routing."
                ) : (
                  <button
                    type="button"
                    className="device-perm-btn"
                    onClick={async () => {
                      await probeAudioPermission();
                      await refreshDevices();
                    }}
                  >
                    <ShieldAlert size={13} />
                    <span>Allow Audio Access to List Speakers</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

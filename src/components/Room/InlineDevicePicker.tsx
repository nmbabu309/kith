import { useState, useEffect, useCallback, useRef } from "react";
import { Mic, Volume2, ChevronDown } from "lucide-react";

interface DeviceInfo {
  deviceId: string;
  label: string;
}

interface InlineDevicePickerProps {
  onAudioInputChange: (deviceId: string) => void;
  onAudioOutputChange: (deviceId: string) => void;
  currentAudioInput: string;
  currentAudioOutput: string;
}

export default function InlineDevicePicker({
  onAudioInputChange,
  onAudioOutputChange,
  currentAudioInput,
  currentAudioOutput,
}: InlineDevicePickerProps) {
  const [audioInputs, setAudioInputs] = useState<DeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<DeviceInfo[]>([]);
  const [showMicDropdown, setShowMicDropdown] = useState(false);
  const [showSpeakerDropdown, setShowSpeakerDropdown] = useState(false);
  const micRef = useRef<HTMLDivElement>(null);
  const speakerRef = useRef<HTMLDivElement>(null);

  const refreshDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputs(
        devices
          .filter((d) => d.kind === "audioinput" && d.deviceId)
          .map((d, i) => ({
            deviceId: d.deviceId,
            label: d.label || `Microphone ${i + 1}`,
          }))
      );
      setAudioOutputs(
        devices
          .filter((d) => d.kind === "audiooutput" && d.deviceId)
          .map((d, i) => ({
            deviceId: d.deviceId,
            label: d.label || `Speaker ${i + 1}`,
          }))
      );
    } catch {}
  }, []);

  useEffect(() => {
    refreshDevices();
    navigator.mediaDevices.addEventListener("devicechange", refreshDevices);
    return () => navigator.mediaDevices.removeEventListener("devicechange", refreshDevices);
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
    "Default Mic";

  const currentSpeakerLabel =
    audioOutputs.find((d) => d.deviceId === currentAudioOutput)?.label ||
    audioOutputs[0]?.label ||
    "Default Speaker";

  // Truncate long names
  const truncate = (s: string, max: number) =>
    s.length > max ? s.slice(0, max) + "…" : s;

  return (
    <div className="inline-device-pickers">
      {/* Mic Picker */}
      <div className="device-picker-wrapper" ref={micRef}>
        <button
          className="device-picker-pill"
          onClick={() => {
            setShowMicDropdown(!showMicDropdown);
            setShowSpeakerDropdown(false);
          }}
          title={currentMicLabel}
        >
          <Mic size={14} />
          <span>{truncate(currentMicLabel, 22)}</span>
          <ChevronDown size={12} />
        </button>
        {showMicDropdown && (
          <div className="device-dropdown">
            <div className="device-dropdown-header">Microphone</div>
            {audioInputs.map((d) => (
              <button
                key={d.deviceId}
                className={`device-dropdown-item ${
                  d.deviceId === currentAudioInput ? "active" : ""
                }`}
                onClick={() => {
                  onAudioInputChange(d.deviceId);
                  setShowMicDropdown(false);
                }}
              >
                <span className="device-dropdown-dot" />
                <span>{d.label}</span>
              </button>
            ))}
            {audioInputs.length === 0 && (
              <div className="device-dropdown-empty">No microphones found</div>
            )}
          </div>
        )}
      </div>

      {/* Speaker Picker */}
      <div className="device-picker-wrapper" ref={speakerRef}>
        <button
          className="device-picker-pill"
          onClick={() => {
            setShowSpeakerDropdown(!showSpeakerDropdown);
            setShowMicDropdown(false);
          }}
          title={currentSpeakerLabel}
        >
          <Volume2 size={14} />
          <span>{truncate(currentSpeakerLabel, 22)}</span>
          <ChevronDown size={12} />
        </button>
        {showSpeakerDropdown && (
          <div className="device-dropdown">
            <div className="device-dropdown-header">Speaker</div>
            {audioOutputs.map((d) => (
              <button
                key={d.deviceId}
                className={`device-dropdown-item ${
                  d.deviceId === currentAudioOutput ? "active" : ""
                }`}
                onClick={() => {
                  onAudioOutputChange(d.deviceId);
                  setShowSpeakerDropdown(false);
                }}
              >
                <span className="device-dropdown-dot" />
                <span>{d.label}</span>
              </button>
            ))}
            {audioOutputs.length === 0 && (
              <div className="device-dropdown-empty">No speakers found</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

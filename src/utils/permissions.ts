export type PermissionStateLike = "granted" | "denied" | "prompt" | "unsupported";

export interface AppPermissionsSnapshot {
  microphone: PermissionStateLike;
  camera: PermissionStateLike;
  notifications: PermissionStateLike;
  secureContext: boolean;
}

let activePrimePromise: Promise<void> | null = null;
let gestureHookAttached = false;

async function queryPermission(name: string): Promise<PermissionStateLike> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) {
    return "prompt";
  }
  try {
    const res = await navigator.permissions.query({ name: name as PermissionName });
    return res.state;
  } catch {
    return "prompt";
  }
}

export async function getPermissionsSnapshot(): Promise<AppPermissionsSnapshot> {
  const secureContext = typeof window !== "undefined" ? Boolean(window.isSecureContext) : true;
  const [microphone, camera] = await Promise.all([
    navigator.mediaDevices ? queryPermission("microphone") : Promise.resolve<PermissionStateLike>("unsupported"),
    navigator.mediaDevices ? queryPermission("camera") : Promise.resolve<PermissionStateLike>("unsupported"),
  ]);

  let notifications: PermissionStateLike = "unsupported";
  if (typeof Notification !== "undefined") {
    notifications = Notification.permission === "default" ? "prompt" : Notification.permission;
  }

  return { microphone, camera, notifications, secureContext };
}

/**
 * Waits for any currently running permission probe so hardware open calls
 * (e.g. initAudio) never collide with a startup probe on Windows audio drivers.
 */
export async function waitForPermissionPrime(): Promise<void> {
  if (activePrimePromise) {
    await activePrimePromise.catch(() => {});
  }
}

/**
 * Requests all required/helpful browser permissions (mic, camera, notifications,
 * persistent storage). Safe to call on startup and retried on first user gesture
 * if the browser suppressed the pre-gesture prompt.
 */
export function primeAppPermissions(forceRetry = false): Promise<void> {
  if (activePrimePromise) return activePrimePromise;

  const run = async () => {
    if (typeof window === "undefined") return;

    const snap = await getPermissionsSnapshot();

    // 1. Media permissions (mic + camera) — skip probing if both already granted
    const needMic = snap.microphone === "prompt";
    const needCam = snap.camera === "prompt";

    if (navigator.mediaDevices?.getUserMedia && (forceRetry || needMic || needCam)) {
      let probeStream: MediaStream | null = null;
      const wantAudio = forceRetry || needMic;
      const wantVideo = forceRetry || needCam;

      try {
        probeStream = await navigator.mediaDevices.getUserMedia({
          audio: wantAudio,
          video: wantVideo,
        });
      } catch {
        // Fallback independently so missing/unplugged webcam never blocks mic permission
        if (wantAudio) {
          try {
            probeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } catch {
            /* mic denied or unavailable */
          }
        }
        if (!probeStream && wantVideo) {
          try {
            probeStream = await navigator.mediaDevices.getUserMedia({ video: true });
          } catch {
            /* camera denied or unavailable */
          }
        }
      }

      if (probeStream) {
        probeStream.getTracks().forEach((t) => t.stop());
        window.dispatchEvent(new CustomEvent("kith_permissions_updated"));
      }
    }

    // 2. Notification permission
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      try {
        await Notification.requestPermission();
      } catch {
        /* ignore browsers requiring gesture */
      }
    }

    // 3. Persistent local storage
    if (navigator.storage?.persist) {
      navigator.storage.persist().catch(() => {});
    }

    // 4. If browser suppressed pre-gesture prompts, retry once on the first user click/keypress
    if (!gestureHookAttached) {
      const after = await getPermissionsSnapshot();
      if (
        after.microphone === "prompt" ||
        after.camera === "prompt" ||
        after.notifications === "prompt"
      ) {
        gestureHookAttached = true;
        const onFirstGesture = () => {
          window.removeEventListener("pointerdown", onFirstGesture, true);
          window.removeEventListener("keydown", onFirstGesture, true);
          void primeAppPermissions(true);
        };
        window.addEventListener("pointerdown", onFirstGesture, { capture: true, once: true });
        window.addEventListener("keydown", onFirstGesture, { capture: true, once: true });
      }
    }
  };

  activePrimePromise = run().finally(() => {
    activePrimePromise = null;
  });

  return activePrimePromise;
}

/**
 * Probes audio permission on demand (e.g., when opening a device picker before
 * any audio stream was started) and stops the temporary probe track right away.
 */
export async function probeAudioPermission(): Promise<boolean> {
  await waitForPermissionPrime();
  if (!navigator.mediaDevices?.getUserMedia) return false;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    window.dispatchEvent(new CustomEvent("kith_permissions_updated"));
    return true;
  } catch {
    return false;
  }
}

import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { Tldraw, createTLStore, defaultShapeUtils, TLRecord } from "tldraw";
import { getAssetUrls } from "@tldraw/assets/selfHosted";
import "tldraw/tldraw.css";

class WhiteboardErrorBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(err: Error) {
    return { error: err?.message || "Whiteboard failed to initialize" };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="whiteboard-fallback">
          <h3>Whiteboard couldn&apos;t load</h3>
          <p>{this.state.error}</p>
          <button
            type="button"
            className="primary-btn"
            onClick={() => this.setState({ error: null })}
          >
            Retry Whiteboard
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Only sync structural records, ignore ephemeral things like mouse pointers, cameras, and user instances
const isShareable = (record: TLRecord) => {
  return ["shape", "binding", "asset", "document", "page"].includes(record.typeName);
};

export default function WhiteboardActivity() {
  const [store] = useState(() => createTLStore({ shapeUtils: defaultShapeUtils }));
  const [storeReady, setStoreReady] = useState(false);
  const assetUrls = useMemo(() => getAssetUrls({ baseUrl: "/tldraw" }), []);

  useEffect(() => {
    // 1. Listen for local changes and broadcast them
    const unlisten = store.listen((entry) => {
      if (entry.source !== "user") return;
      
      const added = Object.fromEntries(
        Object.entries(entry.changes.added).filter(([_, r]) => isShareable(r))
      );
      const updated = Object.fromEntries(
        Object.entries(entry.changes.updated).filter(([_, [oldR, newR]]) => isShareable(newR))
      );
      const removed = Object.fromEntries(
        Object.entries(entry.changes.removed).filter(([_, r]) => isShareable(r))
      );

      if (Object.keys(added).length === 0 && Object.keys(updated).length === 0 && Object.keys(removed).length === 0) {
        return; // Nothing shareable changed
      }

      const payload = {
        type: "tldraw_sync",
        changes: { added, updated, removed },
      };
      
      window.dispatchEvent(new CustomEvent("broadcast_tldraw", { detail: payload }));
    });

    // 2. Listen for incremental remote changes
    const handleReceiveTldraw = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { changes } = customEvent.detail;
      
      if (!changes) return;

      try {
        store.mergeRemoteChanges(() => {
          const toPut = [
            ...Object.values(changes.added as Record<string, TLRecord>),
            ...Object.values(changes.updated as Record<string, [TLRecord, TLRecord]>).map((u) => u[1])
          ];
          if (toPut.length > 0) {
            store.put(toPut);
          }

          const toRemove = Object.keys(changes.removed as Record<string, TLRecord>);
          if (toRemove.length > 0) {
            store.remove(toRemove as any[]);
          }
        });
      } catch (err) {
        console.error("Failed to merge remote tldraw changes:", err);
      }
    };

    // 3. Handle incoming sync requests from late joiners
    const handleReceiveRequestSync = () => {
      const records = store.allRecords();
      const snapshot = records.filter(isShareable);
      
      // We wait a tiny bit to prevent flooding the network if multiple peers respond simultaneously
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent("broadcast_tldraw_full_sync", { detail: { snapshot } }));
      }, Math.random() * 500);
    };

    // 4. Handle incoming full syncs (when we join late)
    const handleReceiveFullSync = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { snapshot } = customEvent.detail;
      
      if (!snapshot || !Array.isArray(snapshot)) return;

      try {
        store.mergeRemoteChanges(() => {
          store.put(snapshot);
        });
      } catch (err) {
        console.error("Failed to load tldraw snapshot:", err);
      }
    };

    window.addEventListener("receive_tldraw", handleReceiveTldraw);
    window.addEventListener("receive_tldraw_request_sync", handleReceiveRequestSync);
    window.addEventListener("receive_tldraw_full_sync", handleReceiveFullSync);
    
    setStoreReady(true);

    // Request full state in case we joined late
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent("broadcast_tldraw_request_sync"));
    }, 1000);

    return () => {
      unlisten();
      window.removeEventListener("receive_tldraw", handleReceiveTldraw);
      window.removeEventListener("receive_tldraw_request_sync", handleReceiveRequestSync);
      window.removeEventListener("receive_tldraw_full_sync", handleReceiveFullSync);
    };
  }, [store]);

  if (!storeReady) return null;

  return (
    <div className="whiteboard-activity" style={{ inset: 0, position: "absolute", width: "100%", height: "100%" }}>
      <WhiteboardErrorBoundary>
        <Tldraw
          store={store}
          assetUrls={assetUrls}
          onMount={(editor) => {
            editor.user.updateUserPreferences({ colorScheme: "dark" });
          }}
        />
      </WhiteboardErrorBoundary>
    </div>
  );
}

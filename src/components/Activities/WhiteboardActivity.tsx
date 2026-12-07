import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Tldraw, createTLStore, defaultShapeUtils, TLRecord } from "tldraw";
import { getAssetUrls } from "@tldraw/assets/selfHosted";
import { Gamepad2, SkipForward, Trophy, X } from "lucide-react";
import { useRoomStore } from "@/stores/roomStore";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";
import { playSoundboard } from "@/utils/audioFx";
import "tldraw/tldraw.css";

const DRAW_WORDS = [
  "rocket", "guitar", "penguin", "volcano", "pizza", "lighthouse",
  "astronaut", "dragon", "bicycle", "umbrella", "coffee", "robot",
  "treasure", "waterfall", "compass", "castle", "octopus", "tornado",
  "cactus", "submarine", "crown", "skateboard", "headphones", "campfire",
];

interface DrawGameState {
  active: boolean;
  drawerId: string;
  drawerName: string;
  word: string;
  roundEndsAt: number;
  scores: Record<string, number>;
  lastWinner: string | null;
}

class WhiteboardErrorBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };

  private onCspViolation = (e: SecurityPolicyViolationEvent) => {
    if (
      e.blockedURI?.includes("tldraw") ||
      e.sourceFile?.includes("tldraw") ||
      e.sourceFile?.includes("Whiteboard")
    ) {
      this.setState({
        error: `Blocked by WebView security policy (${e.violatedDirective}): ${e.blockedURI || "inline resource"}`,
      });
    }
  };

  componentDidMount() {
    window.addEventListener("securitypolicyviolation", this.onCspViolation);
  }

  componentWillUnmount() {
    window.removeEventListener("securitypolicyviolation", this.onCspViolation);
  }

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

export default function WhiteboardActivity({
  activitySync = null,
}: {
  activitySync?: ActivitySyncService | null;
}) {
  const room = useRoomStore((s) => s.room);
  const participant = useRoomStore((s) => s.participant);
  const [store] = useState(() => createTLStore({ shapeUtils: defaultShapeUtils }));
  const [storeReady, setStoreReady] = useState(false);
  const [game, setGame] = useState<DrawGameState>({
    active: false,
    drawerId: "",
    drawerName: "",
    word: "",
    roundEndsAt: 0,
    scores: {},
    lastWinner: null,
  });
  const [guessText, setGuessText] = useState("");
  const [secsLeft, setSecsLeft] = useState(0);
  const gameRef = useRef(game);
  gameRef.current = game;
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

  useEffect(() => {
    if (!activitySync) return;
    const unsub = activitySync.on("whiteboard_game", ({ action, data }) => {
      if (action === "state" && data?.game) {
        setGame(data.game as DrawGameState);
      } else if (action === "guess" && data?.text) {
        const g = gameRef.current;
        if (!g.active || g.drawerId !== participant?.id) return;
        const guess = String(data.text).trim().toLowerCase();
        if (guess && guess === g.word.toLowerCase()) {
          playSoundboard("fanfare");
          const nextWord = DRAW_WORDS[Math.floor(Math.random() * DRAW_WORDS.length)];
          const nextScores = {
            ...g.scores,
            [String(data.guesserName || "Player")]:
              (g.scores[String(data.guesserName || "Player")] || 0) + 1,
          };
          const nextGame: DrawGameState = {
            active: true,
            drawerId: String(data.guesserId || participant.id),
            drawerName: String(data.guesserName || participant.displayName),
            word: nextWord,
            roundEndsAt: Date.now() + 60_000,
            scores: nextScores,
            lastWinner: `${data.guesserName || "Someone"} guessed "${g.word}"!`,
          };
          setGame(nextGame);
          activitySync.broadcast("whiteboard_game", "state", { game: nextGame });
        }
      }
    });
    return unsub;
  }, [activitySync, participant?.id, participant?.displayName]);

  useEffect(() => {
    if (!game.active) {
      setSecsLeft(0);
      return;
    }
    const tick = () => {
      setSecsLeft(Math.max(0, Math.ceil((game.roundEndsAt - Date.now()) / 1000)));
    };
    tick();
    const id = setInterval(tick, 400);
    return () => clearInterval(id);
  }, [game.active, game.roundEndsAt]);

  const startOrNextRound = (overrideWord?: string) => {
    const word = overrideWord || DRAW_WORDS[Math.floor(Math.random() * DRAW_WORDS.length)];
    const nextGame: DrawGameState = {
      active: true,
      drawerId: participant?.id || "me",
      drawerName: participant?.displayName || "You",
      word,
      roundEndsAt: Date.now() + 60_000,
      scores: game.scores,
      lastWinner: null,
    };
    setGame(nextGame);
    activitySync?.broadcast("whiteboard_game", "state", { game: nextGame });
  };

  const stopGame = () => {
    const nextGame: DrawGameState = {
      active: false,
      drawerId: "",
      drawerName: "",
      word: "",
      roundEndsAt: 0,
      scores: {},
      lastWinner: null,
    };
    setGame(nextGame);
    activitySync?.broadcast("whiteboard_game", "state", { game: nextGame });
  };

  const submitGuess = () => {
    const text = guessText.trim();
    if (!text || !game.active) return;
    setGuessText("");
    if (text.toLowerCase() === game.word.toLowerCase()) {
      playSoundboard("fanfare");
      const name = participant?.displayName || "You";
      const nextWord = DRAW_WORDS[Math.floor(Math.random() * DRAW_WORDS.length)];
      const nextGame: DrawGameState = {
        active: true,
        drawerId: participant?.id || "me",
        drawerName: name,
        word: nextWord,
        roundEndsAt: Date.now() + 60_000,
        scores: { ...game.scores, [name]: (game.scores[name] || 0) + 1 },
        lastWinner: `${name} guessed "${game.word}"!`,
      };
      setGame(nextGame);
      activitySync?.broadcast("whiteboard_game", "state", { game: nextGame });
      return;
    }
    activitySync?.broadcast("whiteboard_game", "guess", {
      text,
      guesserId: participant?.id,
      guesserName: participant?.displayName || "Someone",
    });
  };

  if (!storeReady) return null;

  const isDrawer = game.drawerId === participant?.id || (room?.participants.length ?? 1) <= 1;
  const maskedWord = game.word
    .split("")
    .map((ch) => (ch === " " ? "  " : "_"))
    .join(" ");
  const topScores = Object.entries(game.scores).sort((a, b) => b[1] - a[1]).slice(0, 3);

  return (
    <div className="whiteboard-activity" style={{ inset: 0, position: "absolute", width: "100%", height: "100%" }}>
      <div className="wb-game-dock">
        {!game.active ? (
          <button
            type="button"
            className="wb-game-start-btn"
            onClick={() => startOrNextRound()}
            title="Play Draw & Guess on this Whiteboard"
          >
            <Gamepad2 size={14} />
            <span>Draw &amp; Guess</span>
          </button>
        ) : (
          <div className="wb-game-bar">
            <span className="wb-game-timer">{secsLeft}s</span>
            {isDrawer ? (
              <span className="wb-game-prompt">
                Draw: <strong>{game.word.toUpperCase()}</strong>
              </span>
            ) : (
              <span className="wb-game-prompt">
                {game.drawerName} is drawing: <code>{maskedWord}</code> ({game.word.length})
              </span>
            )}
            {game.lastWinner && (
              <span className="wb-game-winner">🎉 {game.lastWinner}</span>
            )}
            {!isDrawer && (
              <div className="wb-game-guess-form">
                <input
                  type="text"
                  placeholder="Type guess…"
                  value={guessText}
                  onChange={(e) => setGuessText(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submitGuess()}
                />
                <button type="button" onClick={submitGuess}>Guess</button>
              </div>
            )}
            {topScores.length > 0 && (
              <span className="wb-game-scores">
                <Trophy size={12} />
                {topScores.map(([n, s]) => `${n}: ${s}`).join(" · ")}
              </span>
            )}
            {isDrawer && (
              <button
                type="button"
                className="wb-game-icon-btn"
                onClick={() => startOrNextRound()}
                title="New Word"
              >
                <SkipForward size={13} />
              </button>
            )}
            <button
              type="button"
              className="wb-game-icon-btn"
              onClick={stopGame}
              title="End Draw & Guess"
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>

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

import { useEffect, useRef, useState } from "react";
import { Timer, Play, Pause, RotateCcw, Plus, Check, Trash2, X } from "lucide-react";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";
import { playSoundboard } from "@/utils/audioFx";

type TimerPreset = "focus" | "short" | "long";

const PRESET_SECS: Record<TimerPreset, number> = {
  focus: 25 * 60,
  short: 5 * 60,
  long: 15 * 60,
};

interface FocusTodo {
  id: string;
  text: string;
  done: boolean;
  author: string;
}

interface SyncedFocusState {
  preset: TimerPreset;
  remainingSec: number;
  running: boolean;
  anchorAt: number;
  todos: FocusTodo[];
}

interface FocusTimerPanelProps {
  activitySync: ActivitySyncService | null;
  displayName: string;
  onNotify?: (msg: string) => void;
}

export default function FocusTimerPanel({
  activitySync,
  displayName,
  onNotify,
}: FocusTimerPanelProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SyncedFocusState>({
    preset: "focus",
    remainingSec: PRESET_SECS.focus,
    running: false,
    anchorAt: Date.now(),
    todos: [],
  });
  const [displaySec, setDisplaySec] = useState(PRESET_SECS.focus);
  const [todoInput, setTodoInput] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);
  const completedRef = useRef(false);

  // Close outside click
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Receive synced focus timer & shared checklist updates
  useEffect(() => {
    if (!activitySync) return;
    const unsub = activitySync.on("focus_sync", ({ action, data }) => {
      if (action === "state" && data?.state) {
        completedRef.current = false;
        setState(data.state as SyncedFocusState);
      }
    });
    return unsub;
  }, [activitySync]);

  // Live 1s countdown computation
  useEffect(() => {
    const compute = () => {
      if (!state.running) {
        setDisplaySec(state.remainingSec);
        return;
      }
      const elapsed = Math.floor((Date.now() - state.anchorAt) / 1000);
      const next = Math.max(0, state.remainingSec - elapsed);
      setDisplaySec(next);
      if (next === 0 && !completedRef.current) {
        completedRef.current = true;
        playSoundboard("chime");
        onNotify?.(
          state.preset === "focus"
            ? "Focus session complete! Time for a break."
            : "Break complete! Ready for the next focus sprint."
        );
        setState((prev) => ({ ...prev, running: false, remainingSec: 0 }));
      }
    };
    compute();
    if (!state.running) return;
    const t = setInterval(compute, 400);
    return () => clearInterval(t);
  }, [state, onNotify]);

  const broadcastState = (next: SyncedFocusState) => {
    completedRef.current = false;
    setState(next);
    activitySync?.broadcast("focus_sync", "state", { state: next });
  };

  const toggleRun = () => {
    const currentRemaining = state.running
      ? Math.max(0, state.remainingSec - Math.floor((Date.now() - state.anchorAt) / 1000))
      : state.remainingSec || PRESET_SECS[state.preset];

    broadcastState({
      ...state,
      remainingSec: currentRemaining,
      running: !state.running,
      anchorAt: Date.now(),
    });
  };

  const selectPreset = (preset: TimerPreset) => {
    broadcastState({
      ...state,
      preset,
      remainingSec: PRESET_SECS[preset],
      running: false,
      anchorAt: Date.now(),
    });
  };

  const resetTimer = () => {
    broadcastState({
      ...state,
      remainingSec: PRESET_SECS[state.preset],
      running: false,
      anchorAt: Date.now(),
    });
  };

  const addTodo = () => {
    const text = todoInput.trim();
    if (!text) return;
    setTodoInput("");
    const nextTodos: FocusTodo[] = [
      ...state.todos,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text,
        done: false,
        author: displayName || "Someone",
      },
    ];
    broadcastState({ ...state, todos: nextTodos });
  };

  const toggleTodo = (id: string) => {
    const nextTodos = state.todos.map((t) =>
      t.id === id ? { ...t, done: !t.done } : t
    );
    broadcastState({ ...state, todos: nextTodos });
  };

  const removeTodo = (id: string) => {
    const nextTodos = state.todos.filter((t) => t.id !== id);
    broadcastState({ ...state, todos: nextTodos });
  };

  const mins = Math.floor(displaySec / 60)
    .toString()
    .padStart(2, "0");
  const secs = (displaySec % 60).toString().padStart(2, "0");
  const openTasks = state.todos.filter((t) => !t.done).length;

  return (
    <div className="focus-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`focus-trigger-btn ${state.running ? "running" : ""} ${open ? "active" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title="Group Focus Timer & Shared Tasks"
      >
        <Timer size={14} />
        <span className="focus-trigger-label">
          {state.running || displaySec !== PRESET_SECS[state.preset]
            ? `${mins}:${secs}`
            : "Focus"}
        </span>
        {openTasks > 0 && <span className="focus-task-badge">{openTasks}</span>}
      </button>

      {open && (
        <div className="focus-popover" onClick={(e) => e.stopPropagation()}>
          <div className="focus-popover-head">
            <span>Group Focus &amp; Tasks</span>
            <button
              type="button"
              className="icon-close-btn"
              onClick={() => setOpen(false)}
              title="Close"
            >
              <X size={14} />
            </button>
          </div>

          <div className="focus-presets">
            <button
              type="button"
              className={state.preset === "focus" ? "active" : ""}
              onClick={() => selectPreset("focus")}
            >
              Focus 25m
            </button>
            <button
              type="button"
              className={state.preset === "short" ? "active" : ""}
              onClick={() => selectPreset("short")}
            >
              Break 5m
            </button>
            <button
              type="button"
              className={state.preset === "long" ? "active" : ""}
              onClick={() => selectPreset("long")}
            >
              Long 15m
            </button>
          </div>

          <div className="focus-clock-row">
            <div className="focus-clock">
              {mins}:{secs}
            </div>
            <div className="focus-clock-actions">
              <button
                type="button"
                className="focus-btn primary"
                onClick={toggleRun}
                title={state.running ? "Pause timer for room" : "Start timer for room"}
              >
                {state.running ? <Pause size={15} /> : <Play size={15} />}
                <span>{state.running ? "Pause" : "Start"}</span>
              </button>
              <button
                type="button"
                className="focus-btn"
                onClick={resetTimer}
                title="Reset timer"
              >
                <RotateCcw size={14} />
              </button>
            </div>
          </div>

          <div className="focus-todos-section">
            <div className="focus-todos-label">Shared Room Checklist</div>
            <div className="focus-todo-input-row">
              <input
                type="text"
                placeholder="Add shared goal or task…"
                value={todoInput}
                maxLength={80}
                onChange={(e) => setTodoInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addTodo()}
              />
              <button type="button" onClick={addTodo} title="Add task">
                <Plus size={14} />
              </button>
            </div>
            <div className="focus-todo-list">
              {state.todos.length === 0 ? (
                <p className="focus-todo-empty">
                  Add tasks here—everyone in the room stays accountable together.
                </p>
              ) : (
                state.todos.map((item) => (
                  <div
                    key={item.id}
                    className={`focus-todo-item ${item.done ? "done" : ""}`}
                  >
                    <button
                      type="button"
                      className="focus-todo-check"
                      onClick={() => toggleTodo(item.id)}
                    >
                      {item.done && <Check size={12} />}
                    </button>
                    <span className="focus-todo-text">{item.text}</span>
                    <span className="focus-todo-author">{item.author}</span>
                    <button
                      type="button"
                      className="focus-todo-del"
                      onClick={() => removeTodo(item.id)}
                      title="Remove"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

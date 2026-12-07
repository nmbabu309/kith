import { useEffect, useRef, useState } from "react";
import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import * as Y from "yjs";
import { MonacoBinding } from "y-monaco";
import { Play, Terminal as TerminalIcon } from "lucide-react";

// Bundle Monaco locally instead of loading from jsDelivr CDN (CSP + offline safe)
(self as any).MonacoEnvironment = {
  getWorker(_: string, label: string) {
    if (label === "typescript" || label === "javascript") {
      return new tsWorker();
    }
    return new editorWorker();
  },
};
loader.config({ monaco });

// Piston API language versions
const LANGUAGE_VERSIONS: Record<string, string> = {
  javascript: "18.15.0",
  typescript: "5.0.3",
  python: "3.10.0",
  java: "15.0.2",
  cpp: "10.2.0",
};

export default function CodeActivity() {
  const [language, setLanguage] = useState("javascript");
  const [output, setOutput] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [showTerminal, setShowTerminal] = useState(true);
  
  const editorRef = useRef<any>(null);
  const ydocRef = useRef<Y.Doc | null>(null);
  const ytextRef = useRef<Y.Text | null>(null);
  const ymetaRef = useRef<Y.Map<string> | null>(null);
  const bindingRef = useRef<MonacoBinding | null>(null);

  useEffect(() => {
    // 1. Initialize Yjs Doc
    const doc = new Y.Doc();
    const ytext = doc.getText("monaco");
    const ymeta = doc.getMap<string>("meta");
    
    ydocRef.current = doc;
    ytextRef.current = ytext;
    ymetaRef.current = ymeta;

    const handleMetaChange = () => {
      const syncedLang = ymeta.get("language");
      if (syncedLang) {
        setLanguage(syncedLang);
      }
    };
    ymeta.observe(handleMetaChange);

    // 2. Listen for local Yjs updates and broadcast them
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      // Don't broadcast if this update was triggered by an incoming WebRTC message
      if (origin === "remote") return;

      // Convert Uint8Array to base64 for JSON serialization
      let binary = '';
      for (let i = 0; i < update.length; i++) {
        binary += String.fromCharCode(update[i]);
      }
      const b64 = btoa(binary);

      window.dispatchEvent(new CustomEvent("broadcast_code", { 
        detail: { update: b64 } 
      }));
    });

    // 3. Listen for incoming WebRTC updates
    const handleReceiveCode = (e: any) => {
      if (!ydocRef.current) return;
      try {
        const b64 = e.detail.update;
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        
        Y.applyUpdate(ydocRef.current, bytes, "remote");
      } catch (err) {
        console.error("Failed to apply Yjs update", err);
      }
    };

    // 4. Listen for sync requests (from late joiners)
    const handleRequestCodeSync = (e: any) => {
      if (ydocRef.current) {
        // Send full state as an update
        const state = Y.encodeStateAsUpdate(ydocRef.current);
        let binary = '';
        for (let i = 0; i < state.length; i++) {
          binary += String.fromCharCode(state[i]);
        }
        const b64 = btoa(binary);
        
        // Only broadcast if we have something other than the empty doc
        if (state.length > 2) {
           window.dispatchEvent(new CustomEvent("broadcast_code", { 
             detail: { update: b64, targetId: e.detail.fromId } 
           }));
        }
      }
    };

    window.addEventListener("receive_code", handleReceiveCode);
    window.addEventListener("request_code_sync", handleRequestCodeSync);

    // 5. Request sync when opening code activity
    const syncTimer = setTimeout(() => {
      window.dispatchEvent(new CustomEvent("broadcast_request_code_sync"));
    }, 1000);

    return () => {
      clearTimeout(syncTimer);
      ymeta.unobserve(handleMetaChange);
      window.removeEventListener("receive_code", handleReceiveCode);
      window.removeEventListener("request_code_sync", handleRequestCodeSync);
      if (bindingRef.current) bindingRef.current.destroy();
      doc.destroy();
    };
  }, []);

  const handleEditorDidMount = (editor: any, monaco: any) => {
    editorRef.current = editor;

    // Bind Yjs to Monaco
    if (ydocRef.current && ytextRef.current) {
      bindingRef.current = new MonacoBinding(
        ytextRef.current,
        editor.getModel(),
        new Set([editor]),
        // Optional awareness could go here
      );
    }
  };

  const executeCode = async () => {
    if (!editorRef.current) return;
    const code = editorRef.current.getValue();
    if (!code.trim()) return;

    setIsRunning(true);
    setShowTerminal(true);
    setOutput("Running...");

    try {
      const res = await fetch("https://emkc.org/api/v2/piston/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          language: language === "cpp" ? "c++" : language,
          version: LANGUAGE_VERSIONS[language],
          files: [
            {
              name: `main.${language === "python" ? "py" : language === "java" ? "java" : language === "cpp" ? "cpp" : "ts"}`,
              content: code,
            },
          ],
        }),
      });

      const data = await res.json();
      if (data.run) {
        setOutput(data.run.output || "Program finished with no output.");
      } else if (data.message) {
        setOutput(`Error: ${data.message}`);
      }
    } catch (err: any) {
      setOutput(`Execution failed: ${err.message}`);
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="code-activity">
      {/* Toolbar */}
      <div className="code-toolbar">
        <div className="code-toolbar-left">
          <select
            className="code-select"
            value={language}
            onChange={(e) => {
              const nextLang = e.target.value;
              setLanguage(nextLang);
              ymetaRef.current?.set("language", nextLang);
            }}
          >
            <option value="javascript">JavaScript (Node)</option>
            <option value="typescript">TypeScript</option>
            <option value="python">Python 3</option>
            <option value="java">Java</option>
            <option value="cpp">C++</option>
          </select>
          <span className="code-subtitle">Synced Editor (CRDT)</span>
        </div>

        <div className="code-toolbar-right">
          <button
            className={`code-console-btn ${showTerminal ? "active" : ""}`}
            onClick={() => setShowTerminal(!showTerminal)}
          >
            <TerminalIcon size={14} /> Console
          </button>
          <button
            className="code-run-btn"
            onClick={executeCode}
            disabled={isRunning}
          >
            <Play size={14} /> {isRunning ? "Running…" : "Run Code"}
          </button>
        </div>
      </div>

      {/* Editor & Terminal Container */}
      <div className="code-workspace">
        <div className="code-editor-wrap">
          <Editor
            height="100%"
            theme="vs-dark"
            language={language}
            onMount={handleEditorDidMount}
            options={{
              minimap: { enabled: false },
              fontSize: 14,
              wordWrap: "on",
              padding: { top: 14 },
              automaticLayout: true,
            }}
          />
        </div>

        {showTerminal && (
          <div className="code-terminal">
            <div className="code-terminal-header">Terminal Output</div>
            <pre className="code-terminal-body">
              {output || "Ready. Click 'Run Code' to execute."}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

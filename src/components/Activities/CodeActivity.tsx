import { useEffect, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import * as Y from "yjs";
import { MonacoBinding } from "y-monaco";
import { Play, Terminal as TerminalIcon } from "lucide-react";
import { useRoomStore } from "@/stores/roomStore";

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
  const bindingRef = useRef<MonacoBinding | null>(null);
  const isUpdatingRef = useRef(false);
  
  const participant = useRoomStore((s) => s.participant);

  useEffect(() => {
    // 1. Initialize Yjs Doc
    const doc = new Y.Doc();
    const ytext = doc.getText("monaco");
    
    ydocRef.current = doc;
    ytextRef.current = ytext;

    // 2. Listen for local Yjs updates and broadcast them
    doc.on("update", (update: Uint8Array) => {
      // Don't broadcast if this update was triggered by an incoming WebRTC message
      if (isUpdatingRef.current) return;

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
        
        isUpdatingRef.current = true;
        Y.applyUpdate(ydocRef.current, bytes);
        isUpdatingRef.current = false;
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
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent("broadcast_request_code_sync"));
    }, 1000);

    return () => {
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
    <div className="code-activity" style={{ display: "flex", flexDirection: "column", height: "100%", background: "#1e1e1e" }}>
      {/* Toolbar */}
      <div className="code-toolbar" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 16px", background: "#252526", borderBottom: "1px solid #3c3c3c" }}>
        <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
          <select 
            value={language} 
            onChange={(e) => setLanguage(e.target.value)}
            style={{ background: "#3c3c3c", color: "white", border: "none", padding: "4px 8px", borderRadius: "4px" }}
          >
            <option value="javascript">JavaScript (Node)</option>
            <option value="typescript">TypeScript</option>
            <option value="python">Python 3</option>
            <option value="java">Java</option>
            <option value="cpp">C++</option>
          </select>
          <span style={{ color: "#858585", fontSize: "13px" }}>Shared Editor</span>
        </div>
        
        <div style={{ display: "flex", gap: "8px" }}>
          <button 
            onClick={() => setShowTerminal(!showTerminal)}
            style={{ display: "flex", alignItems: "center", gap: "6px", background: "transparent", color: "#ccc", border: "none", cursor: "pointer", padding: "4px 8px" }}
          >
            <TerminalIcon size={14} /> Console
          </button>
          <button 
            onClick={executeCode}
            disabled={isRunning}
            style={{ display: "flex", alignItems: "center", gap: "6px", background: "#0e639c", color: "white", border: "none", borderRadius: "4px", padding: "4px 12px", cursor: isRunning ? "not-allowed" : "pointer", opacity: isRunning ? 0.7 : 1 }}
          >
            <Play size={14} /> {isRunning ? "Running..." : "Run Code"}
          </button>
        </div>
      </div>

      {/* Editor & Terminal Container */}
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        {/* Monaco Editor */}
        <div style={{ flex: 1, minHeight: 0 }}>
          <Editor
            height="100%"
            theme="vs-dark"
            language={language}
            onMount={handleEditorDidMount}
            options={{
              minimap: { enabled: false },
              fontSize: 14,
              wordWrap: "on",
              padding: { top: 16 },
              automaticLayout: true,
            }}
          />
        </div>

        {/* Terminal Output */}
        {showTerminal && (
          <div style={{ height: "30%", borderTop: "1px solid #3c3c3c", background: "#1e1e1e", display: "flex", flexDirection: "column" }}>
            <div style={{ padding: "4px 12px", background: "#252526", color: "#ccc", fontSize: "12px", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              Terminal Output
            </div>
            <pre style={{ flex: 1, margin: 0, padding: "12px", color: "#fff", fontFamily: "monospace", fontSize: "13px", overflowY: "auto", whiteSpace: "pre-wrap" }}>
              {output || "Ready. Click 'Run Code' to execute."}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

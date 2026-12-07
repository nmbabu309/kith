import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig(async () => {
  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            react: ["react", "react-dom", "zustand"],
            supabase: ["@supabase/supabase-js"],
            monaco: ["@monaco-editor/react", "monaco-editor"],
            tldraw: ["tldraw"],
            yjs: ["yjs", "y-monaco"],
          },
        },
      },
    },
    optimizeDeps: {
      include: [
        "monaco-editor",
        "@monaco-editor/react",
        "yjs",
        "y-monaco",
        "tldraw",
      ],
    },
    // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
    clearScreen: false,
    server: {
      port: 1421,
      strictPort: true,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
    },
  };
});

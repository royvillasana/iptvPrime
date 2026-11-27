import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // VITE_MOCK=1 npm run dev → la interfaz corre en un navegador normal con datos simulados
      ...(process.env.VITE_MOCK ? {
        "@tauri-apps/api/core": path.resolve(__dirname, "./src/mock/tauri-core.ts"),
        "@tauri-apps/api/event": path.resolve(__dirname, "./src/mock/tauri-event.ts"),
        "@tauri-apps/api/window": path.resolve(__dirname, "./src/mock/tauri-window.ts"),
      } : {}),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));

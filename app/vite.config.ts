import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
    root,
    plugins: [react(), tailwindcss()],
    build: { outDir: "dist", emptyOutDir: true },
    server: {
        port: 5173,
        host: "127.0.0.1",
        // During development the HUD runs on :5173 and talks to the server on :4545.
        proxy: { "/api": { target: "http://127.0.0.1:4545", headers: { "x-jarvis-dev": "1" } } }
    }
});

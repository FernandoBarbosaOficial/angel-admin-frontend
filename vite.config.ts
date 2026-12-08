import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  preview: {
    host: "0.0.0.0",
    port: Number(process.env.PORT) || 4173,
    allowedHosts: [
      "frontend-production-533e.up.railway.app",
      "frontend-staging-dfc0.up.railway.app",
      "frontend-production-polibon.up.railway.app",
      "angel.infohouseosasco.com.br"
    ]
  }
});
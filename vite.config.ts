import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

/**
 * 极简探针（Monitor）主题：COMMANDER。
 * 站点挂在根路径，主题只读 hub 的公开接口；开发时 /api 代理到本地桩 hub（npm run mock）。
 * 反代/隧道：COMMANDER_HUB=https://hub.example.com npm run dev（保留 ws:true 以代理 /api/ws）。
 */
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": import.meta.dirname + "/src" } },
  build: { chunkSizeWarningLimit: 700 },
  server: {
    port: 5183,
    proxy: {
      "/api": {
        target: process.env.COMMANDER_HUB || "http://127.0.0.1:18790",
        changeOrigin: true,
        ws: true,
      },
    },
  },
})

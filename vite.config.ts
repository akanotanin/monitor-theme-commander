import { readFileSync, writeFileSync } from "node:fs"
import { defineConfig, minify } from "vite"
import react from "@vitejs/plugin-react"

// dist/ 是访客能直接 View Source 的公开产物：源码里的说明注释只留给维护者，
// 打包时统一剥掉 —— HTML 注释、内联 <script> 里的 JS 注释、public/title-probe.js
// 的头部说明（后者原样拷进 dist，不压就带着整段中文说明上公网）。
function stripShippedComments() {
  return {
    name: "strip-shipped-comments",
    apply: "build" as const,
    async transformIndexHtml(html: string) {
      const clean = html.replace(/<!--[\s\S]*?-->/g, "")
      const re = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi
      let out = ""
      let last = 0
      for (let m; (m = re.exec(clean)); ) {
        out += clean.slice(last, m.index)
        try {
          out += `<script${m[1]}>${(await minify("inline.js", m[2], {})).code}</script>`
        } catch {
          out += m[0]
        }
        last = m.index + m[0].length
      }
      return out + clean.slice(last)
    },
    async closeBundle() {
      const file = new URL("./dist/title-probe.js", import.meta.url)
      try {
        writeFileSync(file, (await minify("title-probe.js", readFileSync(file, "utf8"), {})).code)
      } catch {
        // 没有独立探针文件的主题跳过
      }
    },
  }
}

/**
 * 极简探针（Monitor）主题：COMMANDER。
 * 站点挂在根路径，主题只读 hub 的公开接口；开发时 /api 代理到本地桩 hub（npm run mock）。
 * 反代/隧道：COMMANDER_HUB=https://hub.example.com npm run dev（保留 ws:true 以代理 /api/ws）。
 */
export default defineConfig({
  plugins: [react(), stripShippedComments()],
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

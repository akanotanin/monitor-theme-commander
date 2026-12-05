/**
 * 最小 CDP 客户端（零依赖）—— smoke.mjs / shot.mjs 共用。
 *
 * 为什么不装 puppeteer：DESIGN 的硬约束是「零运行时依赖」，工具链也不该为一次截图表
 * 多装 300MB。需要的只有三件事：开 headless Chrome、连上 DevTools WebSocket、发
 * 命令收事件；这些 Chrome 自己的 `--remote-debugging-port` 就全给了。
 *
 * 这里手写的部分：
 *   - Chrome 启动与 DevToolsActivePort 发现（--remote-debugging-port=0）
 *   - WebSocket 客户端（node:net + crypto：握手、掩码帧、粘包/半包、ping/pong、close）
 *   - CDP 请求/事件分发（id → Promise，method → 监听器）
 *   - 页面级便利方法（evaluate / waitFor / 打字 / 按键 / 截图 / 视口 / 错误收集）
 *
 * 没有实现（用不到）：分片发送、扩展协商、二进制 CDP、Target 会话多路复用。
 */
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { request } from "node:http"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

export const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)))

export const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

/* ────────────────────────────── 找 Chrome ────────────────────────────── */

const WIN_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
]
const NIX_CANDIDATES = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
]

/** 找可执行的 Chrome/Chromium；找不到返回 null。 */
export function findChrome() {
  const fromEnv = [process.env.CHROME_BIN, process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH].filter(Boolean)
  for (const candidate of fromEnv) {
    if (existsSync(candidate)) return candidate
  }
  const candidates = process.platform === "win32" ? WIN_CANDIDATES : NIX_CANDIDATES
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  // PATH 里再兜一遍（linux 容器里常见 /usr/local/bin/chrome）。
  const names = process.platform === "win32" ? ["chrome.exe", "msedge.exe"] : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"]
  const which = process.platform === "win32" ? "where" : "which"
  for (const name of names) {
    const result = spawnSync(which, [name], { encoding: "utf8", windowsHide: true })
    const first = (result.stdout ?? "").split(/\r?\n/u).find((line) => line.trim() !== "")
    if (result.status === 0 && first && existsSync(first.trim())) return first.trim()
  }
  return null
}

export function chromeHint() {
  return [
    "找不到 Chrome/Chromium。可用环境变量指定：CHROME_BIN=/path/to/chrome",
    process.platform === "win32" ? "Windows 默认路径：C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : "Linux：apt install chromium 或下载 google-chrome",
  ].join("\n")
}

/* ────────────────────────────── HTTP（DevTools 端口） ────────────────────────────── */

/** GET http://127.0.0.1:<port>/<path> → JSON。 */
export function devtoolsJson(port, path, { method = "GET", timeoutMs = 5000 } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, timeout: timeoutMs }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => {
        body += chunk
      })
      res.on("end", () => {
        try {
          resolvePromise(JSON.parse(body))
        } catch (error) {
          reject(new Error(`DevTools ${path} 返回的不是 JSON：${body.slice(0, 200)}（${error.message}）`))
        }
      })
    })
    req.on("timeout", () => req.destroy(new Error(`DevTools ${path} 超时`)))
    req.on("error", reject)
    req.end()
  })
}

/* ────────────────────────────── WebSocket 客户端 ────────────────────────────── */

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

/**
 * 够用就好的 WebSocket 客户端：文本帧、ping/pong、close。
 * 服务端（Chrome）的帧不掩码，我们发出去的必须掩码。
 */
export class WsClient {
  constructor(url) {
    const parsed = new URL(url)
    if (parsed.protocol !== "ws:") throw new Error(`只支持 ws://，收到 ${url}`)
    this.host = parsed.hostname
    this.port = Number(parsed.port || 80)
    this.path = `${parsed.pathname}${parsed.search}`
    this.socket = null
    this.buffer = Buffer.alloc(0)
    this.state = "new" // new | handshake | open | closed
    this.fragment = null
    this.fragmentOpcode = 0
    this.listeners = { message: [], close: [], error: [] }
    this.handshakeResolve = null
    this.handshakeReject = null
  }

  on(event, fn) {
    (this.listeners[event] ??= []).push(fn)
    return this
  }

  emit(event, ...args) {
    for (const fn of this.listeners[event] ?? []) fn(...args)
  }

  /** 返回 Promise：101 之后 resolve。 */
  connect({ timeoutMs = 10_000 } = {}) {
    return new Promise((resolvePromise, reject) => {
      this.handshakeResolve = resolvePromise
      this.handshakeReject = reject
      const socket = connect({ host: this.host, port: this.port })
      this.socket = socket
      const timer = setTimeout(() => {
        reject(new Error(`WebSocket 握手超时（${this.host}:${this.port}${this.path}）`))
        socket.destroy()
      }, timeoutMs)
      const key = randomBytes(16).toString("base64")
      socket.setNoDelay(true)
      socket.on("connect", () => {
        this.state = "handshake"
        socket.write(
          [
            `GET ${this.path} HTTP/1.1`,
            `Host: ${this.host}:${this.port}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Key: ${key}`,
            "Sec-WebSocket-Version: 13",
            "",
            "",
          ].join("\r\n"),
        )
      })
      let raw = Buffer.alloc(0)
      let upgraded = false
      socket.on("data", (chunk) => {
        if (!upgraded) {
          raw = Buffer.concat([raw, chunk])
          const end = raw.indexOf("\r\n\r\n")
          if (end === -1) return
          const head = raw.subarray(0, end).toString("latin1")
          const rest = raw.subarray(end + 4)
          const status = Number(/^HTTP\/1\.1 (\d+)/u.exec(head)?.[1] ?? 0)
          const accept = /sec-websocket-accept:\s*(\S+)/iu.exec(head)?.[1]
          const want = createHash("sha1").update(key + WS_GUID).digest("base64")
          if (status !== 101 || accept !== want) {
            clearTimeout(timer)
            this.state = "closed"
            reject(new Error(`WebSocket 升级失败：HTTP ${status}${accept && accept !== want ? "（Sec-WebSocket-Accept 不匹配）" : ""}`))
            socket.destroy()
            return
          }
          clearTimeout(timer)
          upgraded = true
          this.state = "open"
          this.handshakeResolve?.()
          if (rest.length > 0) this.feed(rest)
          return
        }
        this.feed(chunk)
      })
      socket.on("error", (error) => {
        clearTimeout(timer)
        if (this.state !== "open") this.handshakeReject?.(error)
        this.emit("error", error)
      })
      socket.on("close", () => {
        clearTimeout(timer)
        this.state = "closed"
        this.emit("close")
      })
    })
  }

  /** 解析服务器帧（不掩码）。 */
  feed(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    for (;;) {
      const frame = this.readFrame()
      if (!frame) return
      const { opcode, payload, fin } = frame
      if (opcode === 0x8) {
        // close：回一个 close 然后收工。
        try {
          this.writeFrame(0x8, Buffer.alloc(0))
        } catch {
          /* ignore */
        }
        this.socket.end()
        this.state = "closed"
        return
      }
      if (opcode === 0x9) {
        this.writeFrame(0xa, payload)
        continue
      }
      if (opcode === 0xa) continue
      if (!fin) {
        this.fragment = this.fragment === null ? Buffer.from(payload) : Buffer.concat([this.fragment, payload])
        this.fragmentOpcode = opcode
        continue
      }
      let data = payload
      let dataOpcode = opcode
      if (this.fragment !== null) {
        data = Buffer.concat([this.fragment, payload])
        dataOpcode = this.fragmentOpcode
        this.fragment = null
      }
      this.emit("message", dataOpcode === 0x1 ? data.toString("utf8") : data)
    }
  }

  /** 从 buffer 里取出一个完整帧；不够返回 null。 */
  readFrame() {
    const buf = this.buffer
    if (buf.length < 2) return null
    const fin = (buf[0] & 0x80) !== 0
    const opcode = buf[0] & 0x0f
    const masked = (buf[1] & 0x80) !== 0 // 服务端不该掩码，出于礼貌也算一下
    let length = buf[1] & 0x7f
    let offset = 2
    if (length === 126) {
      if (buf.length < 4) return null
      length = buf.readUInt16BE(2)
      offset = 4
    } else if (length === 127) {
      if (buf.length < 10) return null
      length = Number(buf.readBigUInt64BE(2))
      offset = 10
    }
    const maskLength = masked ? 4 : 0
    if (buf.length < offset + maskLength + length) return null
    let payload = buf.subarray(offset + maskLength, offset + maskLength + length)
    if (masked) {
      const mask = buf.subarray(offset, offset + 4)
      payload = Buffer.from(payload)
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
    }
    this.buffer = buf.subarray(offset + maskLength + length)
    return { fin, opcode, payload }
  }

  /** 发一帧（客户端 → 服务端必须掩码）。 */
  writeFrame(opcode, payload) {
    if (!this.socket || this.socket.destroyed) return
    const mask = randomBytes(4)
    const length = payload.length
    let header
    if (length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | length])
    } else if (length < 65_536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    const body = Buffer.alloc(length)
    for (let i = 0; i < length; i++) body[i] = payload[i] ^ mask[i % 4]
    this.socket.write(Buffer.concat([header, mask, body]))
  }

  send(text) {
    this.writeFrame(0x1, Buffer.from(text, "utf8"))
  }

  close() {
    if (this.state === "open") {
      try {
        this.writeFrame(0x8, Buffer.alloc(0))
      } catch {
        /* ignore */
      }
    }
    this.state = "closed"
    this.socket?.end()
  }
}

/* ────────────────────────────── Chrome 进程 ────────────────────────────── */

/** 等 DevToolsActivePort 文件出现（Chrome 启动完成后写）。 */
async function waitForDevtoolsPort(userDataDir, timeoutMs) {
  const file = join(userDataDir, "DevToolsActivePort")
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (existsSync(file)) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/u).filter((line) => line.trim() !== "")
      const port = Number(lines[0])
      if (Number.isInteger(port) && port > 0) return port
    }
    await sleep(100)
  }
  throw new Error(`Chrome 在 ${timeoutMs}ms 内没有打开调试端口（DevToolsActivePort 缺失）：${file}`)
}

/** 杀进程树（Windows 上 proc.kill 杀不掉 Chrome 的子进程）。 */
export function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
    return
  }
  /**
   * POSIX：必须杀**整个进程组**，不能只 kill 根进程。
   *
   * Chromium 会 fork 出 GPU / renderer / zygote / crashpad 等子进程，它们各自成组或
   * 继承父组。只 `child.kill('SIGKILL')` 会把根进程杀掉，子进程变孤儿继续吃 CPU
   * （实测在 2 核机器上残留 62 个 chromium 进程、load average 飙到 17）。
   *
   * spawn 时如果用 detached: true，子进程就是自己的进程组组长，用 -pid 可以整组杀。
   * 这里两种情形都处理：先试进程组，再兜底直接杀。
   */
  try {
    // 负 PID = 整个进程组（要求 spawn 时 detached: true）
    process.kill(-child.pid, "SIGKILL")
  } catch {
    try {
      child.kill("SIGKILL")
    } catch {
      /* 已经退出了 */
    }
  }
  // 兜底：按 user-data-dir 兜一遍残留（进程组没生效时仍可能留下 crashpad 之类的旁支）
  try {
    spawnSync("pkill", ["-9", "-f", `user-data-dir=${child.__userDataDir ?? ""}`], { stdio: "ignore" })
  } catch {
    /* pkill 不存在就跳过 */
  }
}

/**
 * 启动 headless Chrome。
 * 返回 { proc, port, userDataDir, wsUrl, close() }。
 */
export async function launchChrome({ width = 1440, height = 900, args = [], timeoutMs = 25_000, extraEnv = {}, headless = true } = {}) {
  const chrome = findChrome()
  if (!chrome) throw new Error(chromeHint())
  const userDataDir = mkdtempSync(join(tmpdir(), "tty-cdp-"))
  const headlessArgs = headless ? ["--headless=new"] : []
  /**
   * 沙箱与 /dev/shm。
   *
   * 原来只看 process.env.CI —— 但「root 身份」才是真正的判据：Chrome 以 uid 0 运行时
   * 会直接拒绝启动（"Running as root without --no-sandbox is not supported"），
   * 不管有没有 CI 变量。任何以 root 跑门禁的环境（VPS、容器、运维手动执行）都会踩到，
   * 而且失败信息埋在 stderr 里，看起来像「脚本自己的问题」，很难查。
   *
   * 另一个常见坑是容器里 /dev/shm 只有 64MB，Chrome 渲染大页面会崩 → --disable-dev-shm-usage。
   */
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0
  const ciArgs = process.env.CI || isRoot ? ["--no-sandbox", "--disable-dev-shm-usage"] : []
  const chromeArgs = [
    ...headlessArgs,
    "--disable-gpu",
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-features=Translate,BackForwardCache,AcceptCHFrame",
    "--disable-sync",
    "--metrics-recording-only",
    "--force-device-scale-factor=1",
    ...ciArgs,
    `--window-size=${width},${height}`,
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    ...args,
    "about:blank",
  ]
  const proc = spawn(chrome, chromeArgs, {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
    // detached: 让 Chrome 成为自己进程组的组长，killTree 才能用 -pid 整组回收。
    // POSIX 上不加这个，GPU/renderer 子进程会在父进程死后继续跑（见 killTree 注释）。
    detached: process.platform !== "win32",
    env: { ...process.env, ...extraEnv },
  })
  // 交给 killTree 做兜底清理时用（pkill -f user-data-dir=...）
  proc.__userDataDir = userDataDir
  let stderr = ""
  proc.stderr?.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk
  })
  let exited = null
  proc.on("exit", (code) => {
    exited = code
  })

  try {
    const port = await waitForDevtoolsPort(userDataDir, timeoutMs)
    // 调试端口开了不代表进程还活着。
    if (exited !== null) throw new Error(`Chrome 启动即退出（code ${exited}）：${stderr.slice(-800)}`)
    const version = await devtoolsJson(port, "/json/version")
    return {
      proc,
      port,
      userDataDir,
      wsUrl: version.webSocketDebuggerUrl,
      browser: version.Browser ?? "Chrome",
      async close() {
        killTree(proc)
        await sleep(150)
        try {
          rmSync(userDataDir, { recursive: true, force: true })
        } catch {
          /* 文件锁没放干净时留给系统清理 */
        }
      },
    }
  } catch (error) {
    killTree(proc)
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr.slice(-800)}`.trim())
  }
}

/** 等页面 target 出现并返回它的 webSocketDebuggerUrl。 */
export async function waitForPageTarget(chrome, { urlHint = null, timeoutMs = 20_000 } = {}) {
  const started = Date.now()
  let lastTargets = []
  while (Date.now() - started < timeoutMs) {
    try {
      const list = await devtoolsJson(chrome.port, "/json/list")
      lastTargets = Array.isArray(list) ? list : []
      const pages = lastTargets.filter((t) => t.type === "page" && typeof t.webSocketDebuggerUrl === "string")
      const match = urlHint ? (pages.find((t) => t.url.startsWith(urlHint)) ?? pages.find((t) => t.url === "about:blank") ?? pages[0]) : pages[0]
      if (match) return match
    } catch {
      /* 端口刚开，/json/list 可能还没起 */
    }
    await sleep(120)
  }
  throw new Error(`等不到页面 target（${lastTargets.map((t) => `${t.type}:${t.url}`).join(", ") || "空列表"}）`)
}

/* ────────────────────────────── CDP 页面会话 ────────────────────────────── */

const KEY_DEFS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  Delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  Home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  End: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
}

/** 一个页面级 CDP 会话。 */
export class CdpPage {
  constructor(wsUrl, target) {
    this.wsUrl = wsUrl
    this.target = target
    this.ws = new WsClient(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.handlers = new Map()
    this.closed = false
    this.events = { consoleErrors: [], exceptions: [], logErrors: [], http4xx: [], requestFailures: [], consoleAll: [] }
    this.ws.on("message", (text) => {
      if (typeof text !== "string") return
      let msg
      try {
        msg = JSON.parse(text)
      } catch {
        return
      }
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id)
        if (!waiter) return
        this.pending.delete(msg.id)
        if (msg.error) waiter.reject(new Error(`CDP ${waiter.method} 失败：${msg.error.message}`))
        else waiter.resolve(msg.result)
        return
      }
      if (msg.method) this.dispatch(msg.method, msg.params ?? {})
    })
    this.ws.on("close", () => {
      this.closed = true
      for (const waiter of this.pending.values()) waiter.reject(new Error("CDP 连接已断开"))
      this.pending.clear()
    })
  }

  static async connect(wsUrl, target) {
    const page = new CdpPage(wsUrl, target)
    await page.ws.connect()
    return page
  }

  on(method, fn) {
    const list = this.handlers.get(method)
    if (list) list.push(fn)
    else this.handlers.set(method, [fn])
    return this
  }

  dispatch(method, params) {
    for (const fn of this.handlers.get(method) ?? []) fn(params)
    switch (method) {
      case "Runtime.consoleAPICalled": {
        const text = (params.args ?? [])
          .map((arg) => (arg.value !== undefined ? String(arg.value) : (arg.description ?? arg.type)))
          .join(" ")
        this.events.consoleAll.push({ type: params.type, text })
        if (params.type === "error") this.events.consoleErrors.push(text)
        break
      }
      case "Runtime.exceptionThrown": {
        const details = params.exceptionDetails ?? {}
        const text = details.exception?.description ?? details.text ?? "exception"
        this.events.exceptions.push(text.split(/\r?\n/u)[0])
        break
      }
      case "Log.entryAdded": {
        const entry = params.entry ?? {}
        if (entry.level === "error") this.events.logErrors.push(`${entry.source ?? ""} ${entry.text ?? ""}`.trim())
        break
      }
      case "Network.responseReceived": {
        const response = params.response ?? {}
        if (response.status >= 400) this.events.http4xx.push({ url: response.url, status: response.status })
        break
      }
      case "Network.loadingFailed": {
        const errorText = params.errorText ?? ""
        if (!params.canceled && !/ERR_ABORTED/u.test(errorText)) this.events.requestFailures.push(errorText)
        break
      }
      default:
        break
    }
  }

  send(method, params = {}, { timeoutMs = 15_000 } = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP 连接已关闭，无法发送 ${method}`))
    const id = this.nextId++
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP ${method} 超时（${timeoutMs}ms）`))
      }, timeoutMs)
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer)
          resolvePromise(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  /** 打开常用域并开始收集错误。 */
  async enable() {
    await this.send("Page.enable")
    await this.send("Runtime.enable")
    await this.send("Log.enable")
    await this.send("Network.enable")
    return this
  }

  /** Runtime.evaluate，默认返回 JSON 可序列化值。 */
  async evaluate(expression, { awaitPromise = false, timeoutMs = 10_000 } = {}) {
    const result = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise, userGesture: true, allowUnsafeEvalBlockedByCSP: true },
      { timeoutMs },
    )
    if (result.exceptionDetails) {
      const details = result.exceptionDetails
      throw new Error(`页面脚本异常：${details.exception?.description ?? details.text}`)
    }
    return result.result?.value
  }

  /** 轮询表达式直到 truthy；超时抛出并带上最后一次的值。 */
  async waitFor(expression, { timeoutMs = 20_000, intervalMs = 120, description = expression } = {}) {
    const started = Date.now()
    let last
    let lastError = null
    while (Date.now() - started < timeoutMs) {
      try {
        last = await this.evaluate(expression)
        if (last) return last
      } catch (error) {
        lastError = error
      }
      await sleep(intervalMs)
    }
    throw new Error(`等待超时（${timeoutMs}ms）：${description}${last !== undefined ? `（最后的值：${JSON.stringify(last)}）` : ""}${lastError ? `（最后错误：${lastError.message}）` : ""}`)
  }

  async waitForText(text, { timeoutMs = 20_000, description = `页面出现 ${JSON.stringify(text)}` } = {}) {
    const escaped = JSON.stringify(text)
    return this.waitFor(`(() => (document.body?.innerText ?? "").includes(${escaped}))()`, { timeoutMs, description })
  }

  /** 打开 URL 并等 load 事件。 */
  async navigate(url, { timeoutMs = 20_000 } = {}) {
    const loaded = new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error(`页面加载超时（${timeoutMs}ms）：${url}`)), timeoutMs)
      this.on("Page.loadEventFired", () => {
        clearTimeout(timer)
        resolvePromise()
      })
    })
    await this.send("Page.navigate", { url })
    await loaded
  }

  async reload({ timeoutMs = 20_000 } = {}) {
    const loaded = new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error(`页面重载超时（${timeoutMs}ms）`)), timeoutMs)
      this.on("Page.loadEventFired", () => {
        clearTimeout(timer)
        resolvePromise()
      })
    })
    await this.send("Page.reload", { ignoreCache: false })
    await loaded
  }

  /** 完整页面文本（#root 优先；终端渲染在 DOM 里，innerText 就是屏幕）。 */
  async screenText() {
    return this.evaluate(
      "(() => { const root = document.getElementById('root') || document.body; return (root.innerText || root.textContent || '').replace(/\\u00a0/g, ' ') })()",
    )
  }

  /** 按字符打字（可打印 ASCII）；走 CDP 的按键事件，与真人按键同路径。 */
  async typeText(text) {
    for (const ch of text) {
      await this.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: ch,
        unmodifiedText: ch,
        key: ch,
      })
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch })
    }
  }

  /** 按特殊键（Enter/Escape/方向键/Tab…）。 */
  async pressKey(name) {
    const def = KEY_DEFS[name]
    if (!def) throw new Error(`不认识的特殊键：${name}`)
    const base = {
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode,
      nativeVirtualKeyCode: def.windowsVirtualKeyCode,
    }
    await this.send("Input.dispatchKeyEvent", { type: def.text === undefined ? "rawKeyDown" : "keyDown", ...base, ...(def.text === undefined ? {} : { text: def.text, unmodifiedText: def.text }) })
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base })
  }

  /** 组合键（Ctrl+C 等）；name 只支持字母与常用功能键。 */
  async pressCombo(modifiers, keyName) {
    const modifierBits = { alt: 1, ctrl: 2, meta: 4, shift: 8 }
    const mask = modifiers.reduce((sum, m) => sum | (modifierBits[m] ?? 0), 0)
    const char = keyName.length === 1 ? keyName : keyName
    const def = KEY_DEFS[keyName] ?? {
      key: char,
      code: `Key${char.toUpperCase()}`,
      windowsVirtualKeyCode: char.toUpperCase().charCodeAt(0),
    }
    const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.windowsVirtualKeyCode, modifiers: mask }
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base })
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base })
  }

  async click(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
  }

  async focusInput() {
    const focused = await this.evaluate(
      "(() => { const el = document.querySelector('#root input, #root textarea, input, textarea'); if (!el) return false; el.focus(); return document.activeElement === el })()",
    )
    if (focused) return true
    // 没有隐藏输入框（或还没渲染）时，点一下屏幕中央让终端自己抢焦点。
    await this.click(640, 420)
    await sleep(120)
    return this.evaluate("(() => { const el = document.querySelector('#root input, #root textarea, input, textarea'); if (el) el.focus(); return Boolean(document.activeElement && document.activeElement !== document.body) })()")
  }

  /** 打一行命令：focus → 逐字 → Enter。 */
  async runCommand(line, { settleMs = 350 } = {}) {
    await this.focusInput()
    await this.typeText(line)
    await this.pressKey("Enter")
    if (settleMs > 0) await sleep(settleMs)
  }

  async setViewport(width, height, { mobile = false, deviceScaleFactor = 1, touch = false } = {}) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile,
      screenWidth: width,
      screenHeight: height,
    })
    // 触屏模拟：只有 pointer: coarse 时 .touchbar 才会出现（DESIGN §0.6 手机档）。
    if (touch) {
      await this.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
      await this.send("Emulation.setEmulatedMedia", {
        media: "",
        features: [
          { name: "pointer", value: "coarse" },
          { name: "hover", value: "none" },
          { name: "any-pointer", value: "coarse" },
        ],
      })
    } else {
      await this.send("Emulation.setTouchEmulationEnabled", { enabled: false })
      await this.send("Emulation.setEmulatedMedia", { media: "", features: [] })
    }
  }

  /** 截屏；返回 PNG Buffer。 */
  async screenshot({ selector = null } = {}) {
    const params = { format: "png", fromSurface: true, captureBeyondViewport: false }
    if (selector) {
      const box = await this.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), scale: 1 } })()`)
      if (box) params.clip = box
    }
    const result = await this.send("Page.captureScreenshot", params, { timeoutMs: 20_000 })
    return Buffer.from(result.data, "base64")
  }

  /** 拼一份错误摘要（没有错误返回 null）。 */
  errorSummary() {
    const parts = []
    if (this.events.consoleErrors.length > 0) parts.push(`console.error ×${this.events.consoleErrors.length}: ${this.events.consoleErrors.slice(0, 5).join(" | ")}`)
    if (this.events.exceptions.length > 0) parts.push(`pageerror ×${this.events.exceptions.length}: ${this.events.exceptions.slice(0, 5).join(" | ")}`)
    if (this.events.logErrors.length > 0) parts.push(`log.error ×${this.events.logErrors.length}: ${this.events.logErrors.slice(0, 5).join(" | ")}`)
    if (this.events.http4xx.length > 0) parts.push(`HTTP 4xx ×${this.events.http4xx.length}: ${this.events.http4xx.slice(0, 5).map((e) => `${e.status} ${e.url.split("/").at(-1)}`).join(" | ")}`)
    if (this.events.requestFailures.length > 0) parts.push(`请求失败 ×${this.events.requestFailures.length}: ${this.events.requestFailures.slice(0, 5).join(" | ")}`)
    return parts.length === 0 ? null : parts.join("\n")
  }

  clearErrors() {
    this.events = { consoleErrors: [], exceptions: [], logErrors: [], http4xx: [], requestFailures: [], consoleAll: [] }
  }

  close() {
    this.ws.close()
  }
}

/** 启动 Chrome + 连上第一个页面（并导航到 url）。 */
export async function openPage({ url, width = 1440, height = 900, timeoutMs = 25_000, chromeArgs = [], headless = true } = {}) {
  const chrome = await launchChrome({ width, height, args: chromeArgs, headless })
  let page
  try {
    const target = await waitForPageTarget(chrome, { timeoutMs })
    page = await CdpPage.connect(target.webSocketDebuggerUrl, target)
    await page.enable()
    await page.setViewport(width, height)
    if (url) await page.navigate(url, { timeoutMs })
    return { chrome, page }
  } catch (error) {
    page?.close()
    await chrome.close()
    throw error
  }
}

#!/usr/bin/env node
/**
 * `npm run mock` —— 薄包装。
 *
 * 真正的桩 hub 在 scripts/lib/mockhub.mjs：smoke / shot 要在同一个进程里把它起起来
 * （拿随机端口 + 调 /__ws、/__close 控制端点），所以服务实现必须可 import；
 * 这个文件只负责 CLI 入口，保持 `node scripts/mockhub.mjs` 的行为与参数不变。
 */
import { runCli } from "./lib/mockhub.mjs"

const code = await runCli(process.argv.slice(2))
// 正常起服务时 code=0，event loop 被 server 撑着不会退出；参数错误/端口占用才主动退出。
if (code !== 0) process.exit(code)

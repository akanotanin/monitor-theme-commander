# Commander 2.0.2 · Linux 真机修复

2.0.1 在一台 Debian 12 低配 VPS（2 核 / 2.9 GB）上做实机测试时暴露的两个可移植性问题。
都不影响访客看到的页面，但会让**在服务器上跑门禁的人**白白浪费时间排查。

## 修复

### 以 root 运行时 headless Chrome 起不来

`scripts/lib/cdp.mjs` 原来只在 `process.env.CI` 存在时才加 `--no-sandbox`。
但真正的判据是「uid 0」—— Chrome 以 root 身份运行时直接拒绝启动：

```
Running as root without --no-sandbox is not supported.
```

GitHub Actions 会设 `CI=true` 所以碰不到；**任何以 root 跑门禁的环境都会中招**
（VPS、容器、运维手动执行）。失败信息埋在 stderr 里，表现成「脚本自己的问题」。

改成检测 `process.getuid() === 0`，同时补上 `--disable-dev-shm-usage`
（容器里 /dev/shm 常只有 64 MB，Chrome 渲染大页面会崩）。

### 门禁跑完留下几十个 chromium 进程

`killTree()` 在 POSIX 上只做 `child.kill("SIGKILL")` —— 杀掉根进程，
但 Chromium fork 出的 GPU / renderer / zygote / crashpad 子进程会变成孤儿继续吃 CPU。
Windows 分支用的是 `taskkill /T`（整棵树），POSIX 分支却不是，两边不对称。

实测后果：连跑几轮门禁后机器上残留 **62 个 chromium 进程**、load average 飙到 **17.7**（2 核机器），
于是后续 smoke 从 22 秒劣化到 101 秒，并偶发 `CDP Runtime.evaluate 超时`。

修法：
- `spawn` 加 `detached: true`（POSIX），让 Chrome 成为自己的进程组组长；
- `killTree` 用 `process.kill(-pid, "SIGKILL")` 整组回收；
- 再按 `user-data-dir` 用 `pkill -f` 兜一遍旁支。

修后同一台机器：verify 从 **164.7s → 60.4s**，运行结束后 chromium 进程数 **0**。

## 实机验证记录

在同一台 Debian 12 / 2 核 / 2.9 GB 上跑了：

| 场景 | 结果 |
|---|---|
| 完整门禁（lint→smoke 七阶段） | 全过，60.4s |
| 190 秒长跑（12 次采样 + 切视图 + 10 轮抽屉） | LIVE 保持，heap 6–15 MB，DOM 2562 稳定 |
| 5 个移动视口（375/390/414/360/768） | 零横向溢出，四视图可切，底部导航不遮内容 |
| 慢网络 800ms / 1500ms | 正常降级，无白屏 |
| config 接口 500 | 保留默认皮肤，数据仍显示 |
| 全部接口 500 | 显示加载态，未崩溃 |
| WS 不可用 | 自动落到 POLL，数据照常 |
| 200 台机群 | 图钉 200，heap 17 MB，零长任务 |
| 真实 HTTP 部署（含 SPA 回退、字体、刷新记忆） | 全部正常 |
| 2 客户端并发（WS 转发） | wsClients=2，errors=0，链路升到 LIVE |

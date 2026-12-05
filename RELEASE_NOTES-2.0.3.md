# Commander 2.0.3 · CI 焦点仿真

一个只在 GitHub CI 上偶发、本地与真机都复现不出来的失败：

```
✗ Esc 收起点名结果  等待超时（6000ms）：消失 rollcall-result（最后的值：false）
```

## 根因

`Input.dispatchKeyEvent` 发的是**真实**按键 —— 只有页面/窗口有焦点时才会被派发到
document。`smoke.mjs` 从头到尾没有调用过 `Page.bringToFront`，也没开焦点仿真，所以
「按 R 点名」「Esc 收起」「数字键切视图」这些断言能否通过，取决于 headless Chrome 在
CI runner（Xvfb / 非活动标签）上恰好有没有焦点。

表现就是最烦人的那种：同一个 commit 本地过、CI 挂，重跑有时又过。

## 修法

`openPage` 之后立刻：

```js
await page.send("Page.bringToFront")
await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
```

失败不致命（老版本 Chrome 没有这个域），降级成原来的行为并打印提示。
`shot.mjs` 同样处理 —— 截图与键盘交互都要求页面在前台。

## 真机验证

同一台 Debian 12 / 2 核 / 2.9 GB 连跑 3 轮 smoke：**29 项全过**，零 chromium 残留。

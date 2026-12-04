# 字体（FONTS）

COMMANDER 的字体策略：**拉丁字形随包、中文字形交给系统**。不联 CDN、不请求第三方字体，
离线与内网环境都能完整显示。

## 1. 随包的 5 个 woff2

全部在 `public/fonts/`（构建后进 `dist/fonts/`，随发布包分发），由 `public/fonts/fonts.css`
用 `@font-face` 声明，`font-display: swap` + `unicode-range` 只接管拉丁区段：

| 文件 | 字族 / 字重 | 用途 | 大小 |
| --- | --- | --- | --- |
| `barlow-condensed-latin-500-normal.woff2` | Barlow Condensed 500 | 数字读数、次级 LATIN 标签 | 20.9 KB |
| `barlow-condensed-latin-600-normal.woff2` | Barlow Condensed 600 | 主显示字：`COMMANDER` 字标、视图标题、大数字 | 21.8 KB |
| `barlow-condensed-latin-700-normal.woff2` | Barlow Condensed 700 | 强调标签（`CLASSIFIED`、`SITMAP`、印章英文） | 21.9 KB |
| `space-mono-latin-400-normal.woff2` | Space Mono 400 | 坐标、时钟、表格读数、frame 时刻 | 16.1 KB |
| `space-mono-latin-700-normal.woff2` | Space Mono 700 | 告警数字、点名结果、关键读数 | 16.3 KB |

合计约 **97 KB raw**（woff2 已自带压缩，服务端不会再压），计入 `npm run budget` 的
「字体 ≤ 260 KB」预算。

字体栈（`src/styles/tokens.css`）：

```css
--font-display: "Barlow Condensed", "Oswald", "Arial Narrow", "Impact", sans-serif;
--font-mono:    "Space Mono", "Cascadia Mono", "Consolas", "SFMono-Regular", monospace;
--font-ui:      "Noto Sans SC", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Source Han Sans SC", system-ui, sans-serif;
--font-doc:     "Songti SC", "STSong", "SimSun", "Noto Serif SC", "Source Han Serif SC", serif;
```

- **display / mono** 只用拉丁：罗马字、数字、标点由随包 woff2 承担，`unicode-range` 限定在
  U+0000–00FF 等拉丁区段，中文永远不会去匹配这两个字体，回退是确定性的。
- **ui（正文）** 与 **doc（文书/印章/中文大标题）** 是纯系统字体栈：中文由访客系统提供
  （Windows 微软雅黑 / macOS 苹方 / Linux Noto 等），Doc 一列优先宋体类，用来做「战区文件」
  与印章的衬线味。夜战只用 doc 排档案与印章，晨图里更多。

**为什么中文不随包**：一套覆盖常用汉字的 CJK 字重动辄 3–8 MB，是本主题全部资源的好几倍，
会直接把首屏预算打穿；而中文系统字体的可获得性远高于任何随包方案。代价是不同系统中文
字形略有差异（这是预期行为，不是 bug）。

## 2. 来源与许可

- 两套字体均来自 Google Fonts 上游的 **latin 子集**构建（Fontsource 分发），未修改字形、
  未改字体名。上游：Barlow <https://github.com/jpt/barlow>，Space Mono <https://github.com/googlefonts/spacemono>。
- 许可：**SIL Open Font License 1.1（OFL-1.1）**，允许随软件分发与嵌入。
- 许可文本位置：
  - Barlow Condensed 的原始版权声明 + OFL 全文：`public/fonts/OFL-BarlowCondensed.txt`
    （会随 `dist/` 一起进发布包）。
  - 两份字体的 OFL-1.1 全文：见仓库根 [THIRD-PARTY.md](THIRD-PARTY.md) 第 6 节。

## 3. 重新获取/替换字体时

1. 替换 `public/fonts/*.woff2` 后跑 `node scripts/budget.mjs`（字体总量 ≤ 260 KB）。
2. 若文件名变了，同步改 `public/fonts/fonts.css` 的 `src`，并更新
   `scripts/check-config.mjs` 里的 `FONT_FILES` 清单（门禁会核对 5 个文件与 `fonts.css` 的引用）。
3. 更新本文件与 `THIRD-PARTY.md` 的版权声明。字体若带 **Reserved Font Name**，派生子集不得
   沿用原字体名（OFL 第 3 条）。

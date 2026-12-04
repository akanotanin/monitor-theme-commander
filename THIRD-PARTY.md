# 第三方资源声明（THIRD-PARTY）

本主题（COMMANDER · 战情指挥所）的**代码**以 MIT 发布，全文见 [LICENSE](LICENSE)。
本文件声明随仓库/随发布包分发的第三方资源、数据来源与许可，以及仅用于构建的工具依赖。

## 1. 随包字体（分发）

| 资源 | 位置 | 许可 |
| --- | --- | --- |
| Barlow Condensed 500 / 600 / 700（latin 子集 woff2） | `public/fonts/barlow-condensed-latin-{500,600,700}-normal.woff2` | SIL Open Font License 1.1 |
| Space Mono 400 / 700（latin 子集 woff2） | `public/fonts/space-mono-latin-{400,700}-normal.woff2` | SIL Open Font License 1.1 |

- Barlow Condensed：Copyright 2017 The Barlow Project Authors（<https://github.com/jpt/barlow>）。
  原始版权声明与 OFL 全文随包分发在 `public/fonts/OFL-BarlowCondensed.txt`。
- Space Mono：Copyright 2016 The Space Mono Project Authors（<https://github.com/googlefonts/spacemono>），
  由 Google Fonts 发行。两套字体均为 **OFL-1.1**，本文件第 6 节附许可全文；字体文件本身不含
  Reserved Font Name，主题未修改字形、也未改字体名。
- 上述 woff2 取自 Fontsource 的 latin 子集构建（与 Google Fonts 上游同版），未做子集化之外的修改。
  各文件的用途、字重与中文回退策略见 [FONTS.md](FONTS.md)。

## 2. 地图数据（构建期嵌入产物，随包分发）

沙盘底图由三份数据合成，构建产物在 `src/data/world.ts` 与 `src/data/countries.ts`。
仓库不直接打包原始数据集，只分发主题自身的合成产物；来源与许可如下：

| 来源 | 用途 | 许可 |
| --- | --- | --- |
| [Natural Earth](https://www.naturalearthdata.com/)（1:110m / 1:50m 陆地与国界） | 点阵陆地、海岸线、国界 | **Public Domain**（Natural Earth 官方声明：no permission needed） |
| [world-atlas](https://github.com/topojson/world-atlas)（TopoJSON 分发） | 把 Natural Earth 转成 TopoJSON 的中间格式 | ISC（构建脚本/分发），数据本身仍为 Natural Earth public domain |
| [mledoze/countries](https://github.com/mledoze/countries) | ISO 3166-1 alpha-2 国家码 → 国家名 / 经纬度锚点 | **ODbL-1.0**（Open Database License，数据编译版权） |

说明：
- world-atlas 的数据源即 Natural Earth，属公有领域；world-atlas 仓库只提供转换脚本与
  TopoJSON 分发，其代码以 ISC 授权。
- mledoze/countries 仅用于「国家码 → 中文名 / 定位点」的查表；本主题对该数据做了投影裁剪，
  派生数据仍按 ODbL-1.0 提供。若你从本主题再分发这些派生数据，请保留本声明。
- 地图仅作展示，不构成测绘成果；坐标精度与行政边界以原始数据集为准。

## 3. 运行时依赖（随包，MIT）

| 依赖 | 许可 | 说明 |
| --- | --- | --- |
| React / React DOM 19 | MIT | 唯一运行时依赖；无 UI/图表/3D/图标库（DESIGN §1） |

## 4. 仅用于构建的工具（不进发布包）

| 依赖 | 许可 | 用途 |
| --- | --- | --- |
| Vite | MIT | 构建/开发服务器 |
| TypeScript | Apache-2.0 | 类型检查 |
| @vitejs/plugin-react | MIT | React 编译 |
| sharp | Apache-2.0 | 仅 `tools/gen-icons.mjs` 光栅化 favicon（构建期） |
| oxlint | MIT | 静态检查（`npm run lint`） |

sharp 与 oxlint 只在本机/CI 构建阶段使用，不进入 `dist/`、也不进入 `release/theme.tar.gz`。

## 5. 设计资产

- 主题内所有 SVG 图标、印章、图表、纹理均为本项目手写（无第三方图标库）。
- 官方图标四件套（`public/favicon*`、`apple-touch-icon*`）由 `tools/gen-icons.mjs` 从
  `public/favicon.svg` 生成，属本项目资产（MIT）。

## 6. SIL Open Font License 1.1 全文

以下文本同时适用于 Barlow Condensed 与 Space Mono：

```
-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

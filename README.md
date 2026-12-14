# Wediace translation

**划词即查，整页双语，生词本自动进 Notion。** 一个不依赖服务器、不做统计的 Chrome 扩展。

> Select any word to look it up, press <kbd>Alt</kbd>+<kbd>T</kbd> for a full-page bilingual view, and save words straight into your own Notion database.

![Manifest V3](https://img.shields.io/badge/manifest-v3-6366f1)
![Version](https://img.shields.io/badge/version-26.12.14-6366f1)
![Chrome 102+](https://img.shields.io/badge/chrome-102%2B-0ea5e9)
![License MIT](https://img.shields.io/badge/license-MIT-10b981)
![No backend](https://img.shields.io/badge/backend-none-8b5cf6)

<p align="center">
  <img src="docs/screenshot-popup.png" width="420" alt="弹窗查词">
</p>

## 能做什么

| 场景 | 怎么用 |
| --- | --- |
| 网页划词 | 选中文字 → 浮出「译」圆点 → 点开面板（音标 / 释义 / 英英释义 / 例句 / 词形 / 考试标签） |
| 中文查英文 | 选中「机制」这类中文词，面板给拼音、中文释义和对应英文（mechanism），不再原地返回同一个词 |
| 双击取词 | 双击单词直接弹面板，词尾的逗号句号会自动去掉 |
| 整页对照 | <kbd>Alt</kbd>+<kbd>T</kbd> 开关，或右键「沉浸式翻译本页」 |
| PDF | 工具栏「PDF 划词」，可拖文件、开本地路径或 `?file=` 网址 PDF，文本层能划词 |
| 生词本 | 面板点 ☆ 收藏，一键同步到 Notion 数据库，或导出 Markdown / CSV / TSV |

- **译文沿用原标题排版**：`<h2>` 的译文还是 `<h2>`，列表项、表格单元格就地插入，字号行高缩进全跟原文，不是统一灰底小字。
- **整页一次翻完**：进页面就把正文段落全部入队，视口内的先翻，滚到哪都有；懒加载新段落自动补。
- **动态站点不丢译文**：Notion 这类持续重建正文的站点会自动切到浮动译文层，页面清不掉。
- **Shadow DOM 也翻**：MDN 的浏览器兼容性表（两层 Web Component 嵌套）照样逐格出译文。
- **词典两个就够**：有道（中文释义 / 音标 / 例句 / 词形 / CET4·考研 / 中英双向）+ dictionaryapi（英英释义 / 真人发音）。中文词条走有道的汉英部分，英文词条再补一条英英释义；两个都没结果才走机翻。查词一律 3 秒内出首屏，短语不白等英英接口。

## 安装

**方式一：下载 zip**

从 [Releases](../../releases) 下载最新的 `Wediace-translation-x.y.z.zip`，解压到一个固定目录（之后别删，Chrome 会一直从这儿读）。

**方式二：克隆源码**

```bash
git clone https://github.com/mikazuhe13-ui/wediace-translation.git
```

然后：

1. 打开 `chrome://extensions/`，右上角开启**开发者模式**
2. 点**加载已解压的扩展程序**，选上面那个文件夹（里面直接就是 `manifest.json`）
3. 建议在 `chrome://extensions/shortcuts` 确认「开关整页沉浸式翻译」是 <kbd>Alt</kbd>+<kbd>T</kbd>

> 改了代码之后：`chrome://extensions` 点卡片上的刷新箭头；已经在读的网页要按 <kbd>F5</kbd> 才会换成新脚本。扩展版本号显示在弹窗标题右侧。

## 整页双语对照

三种显示方式（设置里选）：

| 模式 | 效果 |
| --- | --- |
| 追加（默认） | 原文保留，译文紧跟其后 |
| 替换 | 原文隐藏，只留译文 |
| 悬停 | 鼠标停在段落上才出译文 |

翻译中状态条给「停止」，翻完换成「**恢复原文**」，一下清掉整页译文；「仅看译文 / 对照原文」是临时切换，不改设置。

引擎的几个关键点：

- **分段**：以「只含行内内容」的块为一段。`<p>`、`<li>`、标题、表格单元，以及大量网站用 `<div>` 直接写正文的情况都能切出来；块级容器继续向下拆，不会把整页当一个段落。
- **正文识别**：先排除 `nav / footer / aside`、`role=navigation|banner|complementary`、以及 class/id 命中 `menu|sidebar|comment|share|related|cookie|modal|prev|next|pagination…` 的区域；若多数段落落在同一个 `article / main / #content / .post-content` 容器里，只翻那个容器。侧栏与目录可以单独开关。
- **容错**：单批失败重试一次；失败段落标 `data-lx-fail` 并按 3s/10s/30s/60s 自动补，不会「停在 8/62」或后半页永久空白。
- **跳过**：代码块（`pre`/`code`）、输入框、按钮、`contenteditable`、纯中文段落、隐藏元素。

## 翻译源与降级链

```
有道词典（中文释义 / 音标 / 例句；中文词条走 ce / 汉英 / 现代汉语）
  └ 英文单字再补 → dictionaryapi（英英释义 / 发音，3.5s 超时，短语不查）
      └ 还是没有中文释义、或整句 → Google gtx
          └ 429 / 超时 → Google clients5（同厂第二条免费端点，配额分开算）
              └ 还是不行 → MyMemory
```

冷却按错误类型分级：429 只封 2 秒、5xx 封 4 秒、返回空封 10 秒、MyMemory 配额耗尽封 10 分钟。结果按「文本 + 语言 + 启用的源」缓存 7 天（上限 600 条，设置页可一键清）；换开关不会命中旧结果。单次查询最多取前 800 字，面板会标出来。

## 生词本 → Notion

面板点 ☆ 收藏。字段五个：`单词`（Title）`释义` `来源` `链接` `时间`。

配 Notion 三步：

1. 打开 [notion.so/my-integrations](https://www.notion.so/my-integrations) → New integration（Internal）→ 复制 **Internal Integration Secret**
2. Notion 里新建一个数据库（空白即可，列名不用管）
3. 打开该数据库页 → 右上 `···` → **Connections** → 加上刚才那个 integration；再复制页面链接里那串 32 位 id

设置页选 Notion → 填 Secret 与数据库 id（整条链接粘进去也行）→「测试连接」。测试时会把缺的列补齐；标题列叫「名称 / Name」会改名成「单词」。之后「同步全部未同步」即可，速率压到约 3 次/秒。

不想接 Notion 也能用：生词本支持导出 Markdown / CSV / TSV。

## 隐私

- 没有自己的服务器，没有账号，没有统计上报。
- 翻译与查词请求只发往：`dict.youdao.com`、`api.dictionaryapi.dev`、`translate.googleapis.com`、`clients5.google.com`、`api.mymemory.translated.net`；开启同步时额外请求 `api.notion.com`（用你自己的令牌）。
- 设置、生词本、翻译缓存都在本机 `chrome.storage.local`（前缀 `lx::`），卸载扩展即清除。
- 只有你主动划词、点翻译、按快捷键时才会发请求，不会静默采集页面内容。

## 目录结构

```
├── manifest.json          # MV3；可选站点授权用于读取网址 PDF
├── background.js          # 词典源 + 机翻降级 + 缓存 + Notion 同步 + 快捷键自愈注入
├── content.js             # 浮球、双击取词、双语对照引擎（分段 / 正文识别 / 滚动续翻 / 悬停）
├── content.css            # 译文段落样式
├── panel.js               # 查词面板（网页与 PDF 共用，Shadow DOM 隔离）
├── pdfviewer.html/js/css  # PDF.js 阅读器 + 文本层划词
├── popup.html/js          # 弹窗：查词、当前页状态、最近查询
├── options.html/js        # 设置、Notion 配置、生词本
├── vendor/                # PDF.js 3.11.174 + 169 个 CMap + 16 个标准字体
├── icons/                 # 16 / 32 / 48 / 128 / 512
├── docs/                  # 截图
└── tools/                 # 测试
```

## 测试

```bash
npm i jsdom@24
NODE_PATH=./node_modules node tools/bg-test.js        # 42 项：词典 / 翻译 / 缓存 / Notion / 限流自愈
NODE_PATH=./node_modules node tools/content-test.js   # 38 项：面板、分段与排版、双击取词、标点清洗（jsdom 真 DOM）
node tools/parse-test.js                              # 19 项：解析 fixture + mock 网络（中文词条 / 英英分区 / 短语不查英英 / 截断 / 缓存指纹）
node tools/reload-test.js                             # 10 项：扩展更新后快捷键自愈注入
node tools/pdf-test.js                                # 15 项：真 pdf.js 解析真 PDF 的文本层定位
```

另外几组用 Chrome for Testing + DevTools 协议跑真浏览器（脚本在仓库外的开发目录里）：端到端 22 项、动态重建站点 7 项、MDN 侧栏 6 项、快捷键 10 项、查词链路真机 10 项（中文词条 / 短语 / 带标点双击 / 耗时）、300 段长文压测 100% 覆盖。

## 已知限制

| 项 | 说明 |
| --- | --- |
| PDF 旋转页 | 文本层按未旋转坐标摆放，旋转页选区可能偏 |
| PDF 扫描件 | 没有文本层，划不了词（需 OCR，不在本版范围） |
| PDF 搜索 / 目录 / 批注 | 只做渲染 + 划词 |
| 网址 PDF 首次打开 | 可能被跨域拦住，点「授权并重试」授权该站点即可 |
| `chrome://`、扩展商店 | 浏览器禁止任何扩展注入 |
| 接口非官方 | 有道 / MyMemory 可能限流或改结构，解析集中在 `background.js` 的 `parseYoudao` |
| 整页翻译质量 | 免费机翻，长文不如大模型；两个 Google 端点都被限流时会退到 MyMemory，配额用完则剩余段落待补（弹窗点「补翻」） |
| iframe 内文字 | `all_frames: false`，不处理 |

## 二次开发

- **换 / 加词典**：在 `background.js` 写 `lookupXxx()` 返回 `{defs, phonetic, sents, web, forms, exam, audio}`，挂进 `lookup()`
- **改 Notion 列名**：`NS_COLUMNS`
- **改 PDF 选择器 / 渲染**：`pdfviewer.js` 的 `buildTextLayer`、`fitScaleFor`
- **改面板样式**：`panel.js` 顶部 `CSS`（在 Shadow DOM 里，不会被网页样式污染）

## 第三方

`vendor/` 下 `pdf.min.js`、`pdf.worker.min.js`、`cmaps/`、`standard_fonts/` 来自 **PDF.js 3.11.174（Apache-2.0）**，原样拷贝未修改，详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。其余代码为本项目自写。

CMap 与标准字体不是可选项：没有 CMap，中文 PDF 的文本层取不到字（画布能画出来但选中是空的）；没有 standard_fonts，未内嵌字体的 PDF 会渲染空白。

## License

[MIT](LICENSE)

---

更新记录见 [CHANGELOG.md](CHANGELOG.md)。
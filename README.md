# PaperLens

**本地优先的学术论文精读与双语研读桌面工作台**

> Windows 便携免安装 · 零外部云托管 · 0 Token 纯本地核心体验 · BYOK 自带任意 OpenAI 兼容模型 · AGPL-3.0 开源

PaperLens 专为科研人员、硕博研究生与重度论文读者设计。它在**100% 保留原版 PDF 双栏版式、插图与数学公式**的前提下，提供左右双语同步对照、4 色荧光高亮、0-Token 符号与缩写速查、30 秒本地结构化速览卡与一键 Obsidian Markdown 精读归档。所有 PDF、数据库与笔记均只存放在你自己的电脑里，不依赖云端账号，不强制绑定任何付费模型。

---

## 界面预览

### 1. 素纸学术风 · 双语对照 + 智能去白边 + 降噪折叠
左侧保留原版 PDF 完整图表与公式，右侧呈现中文译文；支持一键裁剪左右白边（`C`）、自动折叠页眉/页脚与参考文献噪音，并具备块级锚点分段线性同步滚动与双向点击联动高亮。

![素纸学术风 · 双语对照 + 智能去白边 + 降噪折叠](docs/screenshots/bilingual-paper.webp)

### 2. 暗夜护眼 · PDF 柔和反色 + 0-Token 符号速查抽屉
低眩光暗夜主题支持独立的「PDF 护眼反色」开关（查看彩色光谱/显微图像时可随时关掉反色保留原色）；按 `G` 秒开 0-Token「符号与缩写速查」抽屉，一键跳回首次定义句。

![暗夜护眼 · PDF 柔和反色 + 0-Token 符号速查抽屉](docs/screenshots/bilingual-dark.webp)

### 3. 一键沉浸阅读 · 满屏画布 + 顶部悬停浮出工具栏
按 `F` 进入沉浸阅读模式，自动收起侧栏与顶栏释放全部屏幕视野；鼠标移至屏幕顶部即自动浮出工具栏，按 `Esc` 随时退出。

![一键沉浸阅读 · 满屏画布 + 顶部悬停浮出工具栏](docs/screenshots/zen-mode.webp)

### 4. 30 秒结构化速览卡 + 原文锚点直达 + Obsidian 精读归档
0 Token 本地提取「痛点与背景 / 核心方法 / 主要创新 / 关键指标与结果 / 局限与展望」五维摘要与一句话速览，每条要点均带可点击的 `P.x · Sxxx` 原文跳转锚点，并支持一键导出完整的 Obsidian Markdown 精读归档。

![30 秒结构化速览卡 + 原文锚点直达 + Obsidian 精读归档](docs/screenshots/digest-card.webp)

---

## 核心功能

PaperLens 明确划分**「0 Token 纯本地能力」**与**「可选 BYOK AI 增强」**：不填任何 API Key 即可完整使用离线精读闭环；接入自有模型后，按需开启翻译与深度研读增强。

### 一、0 Token 纯本地能力（完全离线、零费用）

| 模块 | 核心能力说明 |
| --- | --- |
| **三大阅读视图 A / B / C** | **原版 PDF A**：双层坐标透视画布，原样保留图表与公式，支持聚光灯透视、持久刮开与划句词注；<br>**句句精读 B**：按双栏阅读顺序智能去连字符重排的中英逐句画布；<br>**双语对照 C**：内置三种零额外依赖子布局——「原版 PDF ⇄ 中文译文」（锚点同步滚动 + 双向点击高亮）、「逐段·逐句硬对齐」（零漂移表格对照）、「双 PDF 并排」（支持挂载 pdf2zh / BabelDOC 等成品中文 PDF），支持一键互换左右栏、拖拽分割线调宽与行内编辑译文。 |
| **智能去白边 & 降噪折叠** | 视图 A 与 C 一键裁剪 PDF 左右空白边缘放大正文视野（快捷键 `C`）；视图 C 自动折叠页眉、页脚、版权栏与参考文献噪音，点击可随时展开。 |
| **4 色荧光高亮与批注** | 在视图 A 与视图 C 的原版 PDF 上直接拖框添加 4 种语义荧光高亮（黄·重点 / 绿·方法 / 蓝·公式 / 红·疑问），支持补充批注、一键追加到右侧 Markdown 笔记并实现双向回跳定位。 |
| **离线词典词注 & 生词本** | 内置离线学术词典，划句即显示逐词中文释义；自动按频次、跨论文出现与掌握状态汇总生词本，支持导出 UTF-8 制表符文本导入 Anki。 |
| **篇内双语检索 & 跨全库检索** | `Ctrl+F` 实时检索当前论文中英文原文、译文与补充内容；`Ctrl+Shift+F` 跨整个本地论文库一键搜索所有论文与笔记。 |
| **引用悬浮预览 & 本地库直达** | 悬停或点按正文中的图号、表号、公式号与文献号，弹出高清截图或文献信息卡；支持「钉住对照」、自动匹配并「打开库内原文」，以及一键跳转 DOI / arXiv / Google Scholar。 |
| **0-Token 符号与缩写速查** | 按 `G` 打开侧边抽屉，本地自动提取整篇论文的专有缩写、希腊字母与数学符号及其首次定义句，点击直达原文锚点。 |
| **30 秒本地结构化速览卡** | 零 Token 规则引擎提炼五维结构化速览（痛点 / 方法 / 创新 / 指标 / 局限）与 TL;DR，每条要点附带经过校验的 `P.x · Sxxx` 跳转锚点，并缓存在本地 SQLite 中秒开复用。 |
| **Obsidian Markdown 精读归档** | 一键导出 `.md` 文件或复制到剪贴板，自动打包 YAML Frontmatter、30 秒速览、按章节分组的 4 色高亮与中英原句、个人笔记、图表公式索引与符号表。 |
| **Zotero 只读导入 & 文献管理** | 只读扫描本地 Zotero 存储目录导入 PDF（绝不改写 Zotero 原库），支持分组、标签、未读/在读/已读状态筛选与 2–10 篇多篇本地对比表；支持主动将笔记同步回 Zotero。 |
| **三套护眼主题 & 沉浸阅读** | 内置「素纸 / 暖纸 / 暗夜」三套阅读主题，暗夜模式自带独立的「PDF 护眼反色」开关；按 `F` 进入沉浸阅读，满屏专注。 |
| **iPad 局域网接力 & 离线 HTML** | 同一可信 Wi-Fi 下扫码即可在 iPad 浏览器同步阅读本机 SQLite 论文库，也可导出单文件离线 HTML 随身阅读。 |
| **Windows 本机 OCR & 高级解析** | 针对扫描版 PDF 框选正文调用 Windows 本机语言包 OCR 识别，并支持手工粘贴 LaTeX / Markdown 表格预览后写入检索索引。 |

### 二、可选 BYOK AI 增强（自带 API Key，按需触发）

支持任意 **OpenAI Chat Completions 兼容接口**（如 DeepSeek、阿里云百炼 DashScope、OpenAI、OpenRouter、本地 Ollama / vLLM 等），亦保留零成本的「外部 AI 接力」导出/导入工作流：

- **优先当前页 SSE 流式翻译 + 智能降噪省 Token**：从当前正在阅读的页码优先开译，边译边看、随时暂停；默认自动跳过页眉/页脚与参考文献区，典型学术论文可节省 **20%–35% Token**。
- **AI 整页语境对齐与学科语境词注**：在视图 A 按页补全生词/短语译文对齐，或开启模式 3 语境词注结合论文上下文精准释义。
- **AI 精炼速览卡**：在 30 秒本地速览基础上按需一键 AI 精炼，内置 `seq_id` 锚点校验防止模型幻觉，结果写入本地 SQLite 缓存避免重复消耗。
- **问论文 / 问公式**：针对选中段落、符号或公式直接提问，基于原文上下文作答并一键存为速记卡。
- **组会讲稿与多篇对比**：一键生成组会汇报大纲 / PPT 提纲，或对 2–10 篇选定论文生成结构化横向对比。
- **复杂公式与表格视觉识别**：在「高级解析」中框选复杂公式或跨栏表格，按需发送至视觉大模型识别为 LaTeX / Markdown。

---

## 快捷键速查

| 快捷键 | 功能说明 | 适用范围 |
| --- | --- | --- |
| `F` | 进入 / 退出沉浸阅读模式（隐藏侧栏与顶栏，顶部悬停浮出工具栏） | 已打开论文 |
| `Esc` | 依次关闭悬浮卡 / 检索框 / 弹窗 / 符号抽屉，退回浏览模式或退出沉浸模式 | 全局 |
| `J` / `K` | 在双语视图中跳转至下一句 / 上一句并同步居中高亮 | 视图 C（双语对照 / 硬对齐） |
| `[` / `]` | 上一页 / 下一页 | 已打开论文 |
| `C` | 开启 / 关闭 PDF 智能去白边 | 视图 A / 视图 C |
| `G` | 打开 / 收起「符号与缩写速查」抽屉 | 已打开论文 |
| `N` | 展开 / 收起右侧 Markdown 笔记与速览面板 | 全局 |
| `R` | 复位当前论文所有已刮开的中文译文 | 视图 A / 视图 B |
| `Ctrl+F`（macOS `Cmd+F`） | 打开当前论文双语篇内检索 | 已打开论文 |
| `Ctrl+Shift+F`（macOS `Cmd+Shift+F`） | 打开跨全库全文检索（搜所有论文原文、译文与笔记） | 全局 |

---

## 3 步开箱指南（普通用户 · Windows x64 免安装）

无需安装 Python、Node.js 或任何命令行工具，下载即用：

1. **下载便携包**：前往本仓库的 **Releases** 页面，下载最新的 `PaperLens-Windows-x64.zip`（内置独立 Python 3.13 运行环境、已编译前端与本机 OCR 组件，采用干净空库）。
2. **解压到短路径**：完整解压到有写入权限的较短本地目录（例如 `D:\PaperLens`），保留压缩包内的 `.runtime`、`frontend`、`backend`、`desktop` 等完整目录结构。
3. **双击 `PaperLens.exe` 启动**：
   - **首次运行 SmartScreen 提示**：由于开源软件未购买商业代码签名证书，Windows Defender 可能弹出「Windows 已保护你的电脑（未知发布者）」，点击 **「更多信息」 → 「仍要运行」** 即可。
   - **零配置直接体验**：无需填任何 Key，启动后在左栏点击 **「加载示例论文」** 或直接把本地 PDF 拖入窗口，即可立即体验全部 0 Token 离线功能。
   - **按需接入大模型（BYOK）**：点击左栏底部 **「API 设置」** 填入你自己的 DeepSeek / 阿里云百炼 / OpenAI 兼容接口（密钥仅用于当前窗口），或复制 [`backend/.env.example`](backend/.env.example) 为 `backend/.env` 进行持久化配置。
   - 更多日常精读技巧、iPad 局域网接力与数据备份说明，请参阅压缩包自带的 [`使用说明.md`](使用说明.md)。

---

## 从源码构建与开发

### 环境要求

- **操作系统**：Windows 10 / 11 (x64)
- **PowerShell**：PowerShell 7+ (`pwsh`)
- **Python / 包管理**：Python 3.13 或 `uv`（项目脚本会自动在本地 `.runtime/` 中创建隔离的 Python 3.13 环境，不污染全局 Python）
- **前端构建**：Node.js 20+（含 `npm`）
- **桌面启动器编译**：Windows 自带 .NET Framework 4.x (`csc.exe`)

### 构建与测试步骤

```powershell
# 1. 准备项目隔离的 Python 3.13 运行环境与后端依赖（依据 backend/uv.lock）
pwsh -File .\desktop\prepare-runtime.ps1

# 2.（可选）准备本地 BYOK 环境变量配置（不配置也能运行全部离线功能）
Copy-Item .\backend\.env.example .\backend\.env

# 3. 构建前端（TypeScript 严格检查 + Vite 按需分包构建）
cd frontend
npm ci
npm run build
cd ..

# 4. 编译 Windows 托盘启动器 PaperLens.exe 与本机 OCR 组件 WindowsOcr.exe
pwsh -File .\desktop\build.ps1

# 5. 运行后端自动化测试
.\.runtime\venv\Scripts\pytest.exe -q backend\tests

# 6. 启动桌面托盘应用（默认监听 http://127.0.0.1:8765）
.\PaperLens.exe
# 或通过脚本指定端口 / 局域网模式：
# pwsh -File .\start_paper_lens.ps1 -Port 8765
```

### 构建 Windows x64 便携发行包

打包脚本基于严格白名单，自动包含已构建的前端、隔离 Python 运行时、许可文件与文档，**绝不会收集本地 `data/` 论文库、`workspace_exchange/`、`backend/.env` 或个人隐私文件**：

```powershell
$py = (Get-Item .\.runtime\python\cpython-3.13.*-windows-x86_64-none\python.exe | Select-Object -First 1).FullName
& $py .\desktop\package.py --output .\PaperLens-Windows-x64.zip
```

---

## 隐私安全与数据架构

- **100% 本地数据主权**：所有导入的 PDF 原文副本、提取图表、SQLite 数据库（`data/paper_lens.db`）、荧光高亮、Markdown 笔记与速览缓存全部存放在程序目录下的 `data/` 文件夹，无云端同步、无遥测上报、无第三方账号。
- **默认仅监听本机回环**：内置 FastAPI 服务默认绑定 `127.0.0.1:8765`；仅在用户主动通过托盘菜单开启「允许 iPad 局域网连接」时才对外暴露局域网地址，并附带本次会话的临时配对凭证。
- **最小密钥暴露面**：`backend/.env` 中的密钥仅由本机 Python 后端读取，接口仅返回脱敏掩码；在「API 设置」中输入的自定义密钥仅驻留当前浏览器窗口内存，勾选记住配置时只保存接口地址、模型名称与词注偏好。
- **可控出网边界**：离线阅读、检索、去白边、高亮、离线词典词注、符号速查、30 秒本地速览、Obsidian 归档与 Windows 本机 OCR 均在本地完成；仅当你主动点击 AI 翻译、AI 词注、AI 精炼或视觉识别时，才会向你自己配置的 API 接口发送请求。

---

## 开源协议与第三方组件

本项目采用 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 开源协议发布。

由于后端核心 PDF 解析与版面提取基于 **PyMuPDF (AGPL-3.0)**，本项目整体采用 **AGPL-3.0** 协议以确保与上游核心引擎完全合规兼容。

### 主要第三方开源组件致谢

| 组件 | 用途 | 开源协议 |
| --- | --- | --- |
| [PyMuPDF](https://github.com/pymupdf/PyMuPDF) | PDF 版面解析、文本块/坐标提取与插图裁剪 | AGPL-3.0 |
| [PDF.js](https://github.com/mozilla/pdf.js) | 高保真原版 PDF 画布渲染 | Apache-2.0 |
| [KaTeX](https://github.com/KaTeX/KaTeX) | 学术数学公式快速排版渲染 | MIT |
| [FastAPI](https://github.com/fastapi/fastapi) / [Uvicorn](https://github.com/encode/uvicorn) | 本地高性能异步 API 与 SSE 流式服务 | MIT / BSD-3-Clause |
| [React](https://github.com/facebook/react) / [Vite](https://github.com/vitejs/vite) | 交互式前端界面与按需分包构建 | MIT |
| [Lucide Icons](https://github.com/lucide-icons/lucide) | 界面矢量图标体系 | ISC |

> 便携发行包内的 `licenses/frontend/` 目录已随包完整附带所有前端生产依赖的原始开源许可证文件。

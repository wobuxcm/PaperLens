# PaperLens

**原版 PDF 双语对照 × 全论文 Agent AI 伴读工作台**

**简体中文** | [English](README.en.md)

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Platform: Windows | Web | iPad](https://img.shields.io/badge/Platform-Windows%20%7C%20Web%20%7C%20iPad-0ea5e9.svg)](#快速开始)
[![BYOK: OpenAI Compatible](https://img.shields.io/badge/AI-BYOK%20OpenAI%20Compatible-10b981.svg)](#二不止是聊天框全论文-agent-ai-伴读体系)
[![Local-First & Self-Hosted](https://img.shields.io/badge/Data-100%25%20Local--First%20%7C%20Self--Hosted-6366f1.svg)](#隐私安全与数据架构)

> 双语同步精读 · 6 大只读 Agent 工具伴读 · 框选公式多模态推导 · iPad 触控笔手写墨迹 · 零云托管 BYOK · Windows 便携免安装 / 私有云自托管

PaperLens 是面向科研人员、硕博研究生与重度学术读者的开源论文工作台。它专注把**两件事做到极致**：
1. **读得顺**：在 **100% 保留原版 PDF 双栏版式、插图与数学公式** 的前提下，提供自然成文的左右双语同步对照、智能去白边与流式降噪翻译；
2. **问得深**：内置**懂全文、能查库、能搜文献、看得懂圈选公式与手写标注**的科研 AI 伴读助手（PaperChat），并把每一条推导与结论无缝沉淀到你的本地笔记与 Obsidian 知识库中。

所有 PDF、SQLite 数据库、高亮墨迹与笔记**100% 存放在你自己的电脑或私有服务器上**，不依赖第三方云账号，不强制绑定任何付费订阅——不填 API Key 也能完整使用全部离线核心能力。

---

## 一、高保真「双语对照」精读体验

传统划词翻译打断思路，整本机翻 PDF 又常毁掉公式与图表。PaperLens 以**「双语对照」为默认主力视图**，同时保留纯净「原版 PDF」视图（读中文论文或专注看图时一键切换）：

### 1. 三种双语布局，随论文类型自由切换

| 布局模式 | 核心体验 | 适用场景 |
| --- | --- | --- |
| **原版 PDF ⇄ 中文译文**（默认） | 左侧原样渲染 PDF 完整图表与公式，右侧默认以**「自然成文」连贯段落**呈现（中文正文 `2em` 首行缩进，自动识别章节标题、摘要框、图表题注与跨页续段），也可一键切回「逐句」模式；支持段落锚点分段线性同步滚动 + 双向点击高亮。 | 绝大多数英文顶刊/顶会论文日常精读 |
| **逐段 · 逐句硬对齐** | 左右严格锁定在同一水平行对照，绝不漂移；支持「按段 / 按句」粒度一键切换。 | 逐字抠细节、精校专业术语与方法推导 |
| **双 PDF 并排** | 支持挂载 `pdf2zh` / `BabelDOC` 等外部成品中文 PDF，与原版英文 PDF 同页并排对照。 | 已有成品译文 PDF、偏好纯 PDF 版式对照 |

### 2. 为重度论文阅读打磨的交互细节
- **优先当前页 SSE 流式翻译 + 智能降噪省 20%–35% Token**：点开哪页就从哪页优先开译，边译边看、随时暂停并自动落盘；自动跳过页眉、页脚、版权栏与参考文献噪音，大幅节省 Token。也保留零 API 成本的「外部 AI 翻译接力」导入/导出工作流。
- **零干扰底部毛玻璃操作坞**：平时完全隐藏不遮挡正文；点选任意句或用 `J` / `K` 步进时在译文栏底部居中浮出紧凑操作条，一键触发**词典词注 / 双击原地校对译文 / 速记入笔记 / 待校对标记**。
- **按习惯自由定制版面**：支持一键互换左右栏（`英左·中右 ⇄ 中左·英右`）、同步滚动独立开关、译文字号微调、拖拽分割线调宽、智能去白边（`C`）放大正文视野，以及自动折叠页眉/页脚/参考文献噪音。

---

## 二、不止是聊天框：全论文 Agent AI 伴读体系

PaperLens 的 AI 不是把一段文字扔给普通对话窗口，而是深度嵌入阅读画布的**科研伴读 Agent（PaperChat）**——侧边停靠或浮窗自由切换，**边看论文边追问、不遮挡正文**。

### 1. 懂整篇论文，更能主动查全库与查文献（内置 6 大只读 Agent 工具）
AI 默认载入当前论文全文上下文（超长论文自动按摘要、当前页邻域与关键词智能聚焦），并在输入框旁实时展示 **百万级上下文用量环**；聊久了输入 `/compact` 即可一键浓缩历史轮次与旧截图，省 Token 且不断思路。

遇到跨论文概念、前人工作或自己写过的笔记时，AI 会按需自主调用内置的 **6 个只读科研工具**（并实时展示调用步骤）：

| Agent 工具 | 能力说明 |
| --- | --- |
| `list_library_papers` | 浏览你本地论文库的文献清单、分组与阅读状态 |
| `search_library` | 跨全库全文检索其他论文的正文、译文与补充内容 |
| `read_paper_pages` | 按页码直接精读本地库内任意一篇关联论文的原文 |
| `read_paper_notes` | 查阅你在各篇论文中留下的精读笔记与荧光高亮 |
| `search_academic_web` | 直连 **OpenAlex** 与 **arXiv** 检索相关学术文献、DOI 与摘要 |
| `search_chat_history` | 跨会话回顾你此前对相关概念或公式的历史问答记录 |

### 2. 专为读公式、看图表与深度推导设计
- **4 档思考强度随时切换**：`关 · 极速` / `轻` / `中 · 推荐` / `深 · 推导`——查定义用极速直出，推公式与复杂论证切深度思考；支持在面板内直接切换已配置的任意模型（BYOK，兼容 DeepSeek、阿里云百炼 DashScope、OpenAI、OpenRouter、本地 Ollama / vLLM 等所有 OpenAI 兼容接口）。
- **页码引用一键回跳 + 干净公式渲染**：AI 回答中的 `P.x` 页码自动生成可点击引用标签，点一下直接跳回原版 PDF 对应页核对原文；回答全程按 Markdown + KaTeX 干净排版，彻底告别满屏井号星号与乱码公式。
- **框选公式/图表多模态问答**：在原版 PDF 上直接框选公式、光谱图、架构图甚至**连同你的手写墨迹标注一起**发给 AI，内置 `解释这段` / `推导公式` / `转 LaTeX` / `结合全文` 快捷指令，自动路由至视觉大模型精准解析。
- **`+` 挂载本地资料一起问**：支持通过输入框 `+` 菜单直接附带本地图片、实验代码/文档文件或整个本地文件夹，结合当前论文一起分析。
- **斜杠命令 & 跨论文个人画像 & 语音输入**：
  - 支持 `/summary`（总结全文）、`/latex`（提取圈选公式/表格为 LaTeX/Markdown）、`/note`（最近一条 AI 回答带页码锚点一键存入精读笔记）、`/compact`（压缩上下文）、`/profile`（个人阅读画像）、`/new`、`/clear`；
  - **个人阅读画像**跨论文全局生效，记住你的学科背景与偏好（如微纳光学、偏好物理直觉解释等），无需每次重复设定人设；
  - 支持**语音转文字提问**（已适配桌面端与 iPad 端录音），看论文不动键盘也能直接开口追问。

### 3. 场景化 AI 研读工具箱
- **非遮挡「问 AI / 视觉公式与表格识别」**：圈选复杂多行公式或跨栏表格，智能识别防乱码输出 LaTeX / Markdown，支持以 **KaTeX 渲染或原图裁剪** 形式一键收入右侧笔记卡片。
- **AI 精炼 30 秒速览卡**：在 0-Token 本地五维速览卡基础上按需一键 AI 精炼，内置 `seq_id` 原文锚点校验防止模型幻觉，结果写入本地 SQLite 缓存秒开复用。
- **组会讲稿 & 多篇横向对比**：一键生成组会汇报大纲 / PPT 提纲，或勾选库内 2–10 篇论文生成结构化对比矩阵。

---

## 三、扎实的 0-Token 本地底座与跨端能力

不填任何 API Key，PaperLens 依然是一套完整的离线论文精读与知识管理工具：

| 模块 | 核心能力 |
| --- | --- |
| **iPad + 触控笔手写墨迹** | 原生适配 iPad 浏览器与 Apple Pencil / 第三方触控笔：支持 `仅笔书写防误触`、多色钢笔/荧光笔/橡皮、整篇一键清墨迹，以及 iPad 端语音转文字输入。 |
| **4 色高亮 & KaTeX 笔记** | 在原版 PDF 上直接拖框添加 4 种语义高亮（重点 / 方法 / 公式 / 疑问），支持附带批注、公式防乱码裁图与双向回跳定位。 |
| **引用悬浮预览 & 符号速查** | 悬停/点击正文图号、表号、公式号与参考文献号即弹高清预览卡（支持钉住对照、直达库内原文或 DOI/arXiv/Scholar）；按 `G` 秒开 0-Token **符号与缩写速查抽屉**，一键跳回首次定义句。 |
| **离线词典 & 生词本** | 内置离线学术词典，按跨论文出现频次与掌握状态汇总生词本，支持导出 UTF-8 制表符文本导入 Anki。 |
| **30 秒本地速览 & Obsidian 归档** | 0-Token 规则引擎提炼五维速览卡并附带可点击 `P.x · Sxxx` 跳转锚点；一键导出含 YAML Frontmatter、按章节汇总高亮、个人笔记与符号表的 Obsidian Markdown 精读归档。 |
| **Zotero 只读导入 & 笔记回推** | 只读扫描本地 Zotero 存储导入 PDF（**绝不修改 Zotero 原库**），支持分组、标签、阅读进度管理与主动将笔记回推至 Zotero。 |
| **护眼主题 & 沉浸阅读** | 内置「素纸 / 暖纸 / 暗夜」三套主题，暗夜模式带独立「PDF 护眼反色」开关（看彩图随时关）；按 `F` 满屏沉浸阅读。 |
| **全库检索 & Windows OCR** | `Ctrl+F` 篇内双语实时检索，`Ctrl+Shift+F` 跨全库搜所有论文与笔记；针对扫描版 PDF 可框选调用 Windows 本机语言包 OCR 识别。 |
| **单机 / 局域网 / 私有云自托管** | 支持 Windows 单机运行、同一 Wi-Fi 下 iPad 扫码接力，或轻量部署到自有 Linux VPS，配合 `PAPERLENS_SERVER_PASSWORD` 启用无指纹密码门禁，实现电脑与 iPad 随时跨网同步研读。 |

---

## 四、界面预览

### 1. 原版 PDF 双语对照 × 全论文 AI 伴读（PaperChat）
左侧原版 PDF 保留完整双栏公式与图表，中间呈现自然成文中文双语对照，右侧打开全论文 AI 伴读窗口：内置 KaTeX 公式推导、思考强度调节、可点击 `P.1` / `P.2` 原文页码回跳、百万级上下文环与语音输入。

![原版 PDF 双语对照 × 全论文 AI 伴读](docs/screenshots/bilingual-ai-chat.png)

### 2. 素纸学术风 · 自然成文双语对照 + 智能去白边 + 底部毛玻璃操作坞
极简单行顶栏释放阅读视野；点击任意句触发双向高亮并在底部浮现毛玻璃操作坞（词注 / 原地编辑 / 速记 / 问公式），平时完全隐藏零遮挡。

![素纸学术风 · 双语对照 + 智能去白边 + 底部毛玻璃操作坞](docs/screenshots/bilingual-paper.png)

### 3. 暗夜护眼 · PDF 柔和反色 + 0-Token 符号速查抽屉
低眩光暗夜主题自带独立「PDF 护眼反色」开关（查看彩色光谱或显微图时可随时还原原色）；按 `G` 秒开 0-Token 符号与缩写速查抽屉，直达首次定义句。

![暗夜护眼 · PDF 柔和反色 + 0-Token 符号速查抽屉](docs/screenshots/bilingual-dark.webp)

### 4. 30 秒结构化速览卡 + 原文锚点直达 + Obsidian 精读归档
本地提取五维结构化速览与一句话总结，每条要点带可校验的 `P.x · Sxxx` 跳转锚点，并支持一键导出完整的 Obsidian Markdown 精读归档。

![30 秒结构化速览卡 + 原文锚点直达 + Obsidian 精读归档](docs/screenshots/digest-card.webp)

---

## 五、快捷键速查

| 快捷键 | 功能说明 | 适用范围 |
| --- | --- | --- |
| `J` / `K` | 在双语视图中跳转至下一句 / 上一句并同步居中高亮 | 双语对照 / 硬对齐 |
| `[` / `]` | 上一页 / 下一页 | 已打开论文 |
| `C` | 开启 / 关闭 PDF 智能去白边 | 原版 PDF / 双语对照 |
| `F` | 进入 / 退出沉浸阅读模式 | 已打开论文 |
| `G` | 打开 / 收起「符号与缩写速查」抽屉 | 已打开论文 |
| `N` | 展开 / 收起右侧 Markdown 笔记与速览面板 | 全局 |
| `Ctrl+F`（macOS `Cmd+F`） | 打开当前论文双语篇内检索 | 已打开论文 |
| `Ctrl+Shift+F`（macOS `Cmd+Shift+F`） | 打开跨全库全文检索（搜所有论文原文、译文与笔记） | 全局 |
| `Esc` | 依次关闭悬浮卡 / 检索框 / 弹窗 / 符号抽屉或退出沉浸模式 | 全局 |

---

## 快速开始

### 方式 A：Windows x64 免安装便携版（普通用户推荐）

无需安装 Python、Node.js 或命令行工具，3 步开箱：

1. **下载便携包**：前往本仓库 [**Releases**](https://github.com/wobuxcm/PaperLens/releases) 下载最新 `PaperLens-Windows-x64.zip`。
2. **解压到短路径**：完整解压至有写入权限的本地目录（如 `D:\PaperLens`），保留 `.runtime`、`frontend`、`backend`、`desktop` 等完整目录结构。
3. **双击 `PaperLens.exe` 启动**：
   - 首次运行若触发 Windows SmartScreen（开源软件未购商业签名证书），点击 **「更多信息」→「仍要运行」** 即可。
   - **零配置直接体验**：无需填 Key，拖入本地 PDF 或点击「加载示例论文」即可使用全部离线能力。
   - **接入你自己的大模型（BYOK）**：点击左下角 **「API 设置」** 填入任意 OpenAI 兼容接口（密钥仅驻留当前浏览器窗口），或复制 [`backend/.env.example`](backend/.env.example) 为 `backend/.env` 持久化配置。

### 方式 B：从源码运行 / 私有云自托管（Windows & Linux）

#### 环境要求
- **Python 3.12+**（Windows 桌面打包脚本使用 Python 3.13 / `uv` 隔离环境）
- **Node.js 20+**（用于构建前端 `frontend/dist/`）
- **可选（仅 Windows 托盘与本机 OCR）**：.NET Framework 4.x (`csc.exe`) 与 PowerShell 7+

#### 本地开发与构建

```powershell
# 1. 准备后端 Python 隔离环境与依赖（Windows 便携运行时）
pwsh -File .\desktop\prepare-runtime.ps1

# 2.（可选）配置 BYOK 环境变量（支持 DeepSeek / 百炼 / OpenAI / Ollama 等）
Copy-Item .\backend\.env.example .\backend\.env

# 3. 构建前端（TypeScript 严格类型检查 + Vite 分包构建）
cd frontend
npm ci
npm run build
cd ..

# 4. 启动服务（默认监听 http://127.0.0.1:8765）
.\.runtime\venv\Scripts\python.exe -m app.main --port 8765
```

> Linux / macOS 部署只需在 `backend/` 下创建 Python 虚拟环境安装依赖，完成 `frontend` 构建后运行 `python -m app.main --host 127.0.0.1 --port 8765` 即可。

#### 私有云自托管（给 iPad / 多设备随时访问）
在自建 VPS 上通过 Nginx / Caddy 反向代理 HTTPS 至本地 `127.0.0.1:8765`，并在 `backend/.env` 中配置 `PAPERLENS_SERVER_PASSWORD`：
- 启用密码门禁后，未登录访问 `/api/*`、`/data/*`、`/assets/*`、`/docs` 均自动拦截返回 `401`，根路径仅展示无应用指纹的极简登录页；
- 自动采用 `HttpOnly + Secure` HMAC 会话 Cookie、防爆破限速与 CSRF 校验，并自动隐藏服务端本机 Zotero/本地磁盘路径接口，安全省心。

#### 打包 Windows x64 便携发行包

```powershell
# 编译托盘启动器 PaperLens.exe 与本机 OCR 组件
pwsh -File .\desktop\build.ps1

# 按严格白名单打包（绝不包含本地 data/ 论文库或 backend/.env）
$py = (Get-Item .\.runtime\python\cpython-3.13.*-windows-x86_64-none\python.exe | Select-Object -First 1).FullName
& $py .\desktop\package.py --output .\PaperLens-Windows-x64.zip
```

---

## 隐私安全与数据架构

- **100% 数据主权**：所有 PDF 副本、裁剪插图、SQLite 数据库（`data/paper_lens.db`）、荧光高亮、手写墨迹、Markdown 笔记与对话记录均存储在你自己的 `data/` 目录，无第三方云端托管、无遥测统计。
- **默认仅监听本机回环**：桌面模式默认仅绑定 `127.0.0.1:8765`，仅在你主动开启 iPad 局域网接力或自托管反代时才对外暴露。
- **最小密钥暴露面**：`backend/.env` 仅由后端读取且前端只见脱敏掩码；面板临时输入的 API Key 仅驻留当前浏览器窗口内存，绝不落盘上传。
- **严格可控的出网边界**：离线阅读、高亮、墨迹、词典、符号速查、30 秒本地速览、Obsidian 归档与本机 OCR 均在本地完成；仅在你主动触发 AI 翻译、PaperChat 对话、学术文献工具检索（OpenAlex/arXiv）、视觉公式识别或语音转文字时才会发起外部请求。

---

## 开源协议与第三方组件

本项目采用 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 开源协议发布。

由于后端核心 PDF 解析与版面提取基于 **PyMuPDF (AGPL-3.0)**，本项目整体采用 **AGPL-3.0** 以确保与上游核心引擎完全合规兼容。

| 组件 | 用途 | 开源协议 |
| --- | --- | --- |
| [PyMuPDF](https://github.com/pymupdf/PyMuPDF) | PDF 版面解析、文本块/坐标提取与插图裁剪 | AGPL-3.0 |
| [PDF.js](https://github.com/mozilla/pdf.js) | 高保真原版 PDF 画布渲染 | Apache-2.0 |
| [KaTeX](https://github.com/KaTeX/KaTeX) | 学术数学公式与笔记/AI 回答快速排版渲染 | MIT |
| [FastAPI](https://github.com/fastapi/fastapi) / [Uvicorn](https://github.com/encode/uvicorn) | 本地高性能异步 API 与 SSE 流式服务 | MIT / BSD-3-Clause |
| [React](https://github.com/facebook/react) / [Vite](https://github.com/vitejs/vite) | 交互式前端界面与按需分包构建 | MIT |
| [Lucide Icons](https://github.com/lucide-icons/lucide) | 界面矢量图标体系 | ISC |

> 便携发行包内的 `licenses/frontend/` 目录已随包完整附带所有前端生产依赖的原始开源许可证文件。

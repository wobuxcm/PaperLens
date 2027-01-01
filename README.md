# PaperLens

**原版 PDF 双语对照 × 全论文 Agent AI 伴读工作台**

**简体中文** | [English](README.en.md)

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/wobuxcm/PaperLens?color=0ea5e9)](https://github.com/wobuxcm/PaperLens/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Web%20%7C%20iPad-6366f1.svg)](#快速开始)
[![BYOK](https://img.shields.io/badge/AI-BYOK%20OpenAI%20Compatible-10b981.svg)](#2-全论文-agent-ai-伴读paperchat)

读英文论文，不用再在 PDF 和翻译工具之间来回切换：**左栏 100% 保留原版双栏排版与公式，右栏连贯中文同步滚动并双向高亮；看不懂的公式图表框一下就能问 AI，点回答里的页码直接跳回原文。** 数据全留本地或自有服务器，零订阅绑定，不填 API Key 也能完整离线精读。

![PaperLens 核心研读闭环：双语同步高亮 → 框选公式 → AI KaTeX 推导 → 点击页码回跳原文](docs/screenshots/demo-workflow.gif)

---

## 核心特色

### 1. 高保真双语对照
- **三种双语布局一键切换**：**原版 PDF ⇄ 自然成文中文**（默认，连贯段落排版 + 锚点同步滚动 + 双向点击高亮）、**逐段/逐句硬对齐**（零漂移）、**双 PDF 并排**（可挂载 `pdf2zh` / `BabelDOC` 译文 PDF）；读中文论文时一键切回纯净「原版 PDF」。
- **优先当前页 SSE 流式翻译**：打开哪页先译哪页，边译边看随时暂停；自动跳过页眉/页脚与参考文献噪音，典型论文节省 **20%–35% Token**（也支持零 API 成本的外部 AI 接力）。
- **零遮挡精读体验**：极简单行顶栏、一键去白边（`C`）、左右栏互换、同步滚动开关、双击原地修订译文，点击任意句在底部浮出毛玻璃操作坞（词注 / 编辑 / 速记 / 问公式）。

### 2. 全论文 Agent AI 伴读（PaperChat）
- **懂整篇论文，主动查全库与外部文献**：默认载入全文上下文（支持百万级上下文环与 `/compact` 压缩），内置 **6 个只读科研工具**，可自主检索你的本地论文库、跨论文精读、查阅历史笔记与对话，并直连 **OpenAlex / arXiv** 查相关文献。
- **4 档思考深度 + 页码回跳 + KaTeX 公式**：随时切换 `关 / 轻 / 中 / 深` 推理强度与任意 BYOK 模型（DeepSeek、阿里云百炼、OpenAI、OpenRouter、本地 Ollama 等）；AI 回答中的 `P.x` 引用点击直达原版 PDF 对应页。
- **框选公式/图表多模态推导**：在 PDF 上直接框选公式、图表或手写墨迹发给 AI（内置 `解释这段` / `推导公式` / `转 LaTeX` / `结合全文`），也可点 `+` 挂载本地图片、代码/文档或整个文件夹一起问。
- **斜杠命令、个人阅读画像与语音提问**：支持 `/summary`、`/latex`、`/note`（带页码一键存笔记）、`/compact`、`/profile`；支持跨论文全局学科画像，以及桌面端与 iPad 端语音转文字提问。
- **配套研读工具箱**：非遮挡视觉公式/表格识别（KaTeX 或高清裁图存笔记）、AI 精炼 30 秒速览卡、组会讲稿与 2–10 篇论文横向对比。

---

## 快速开始

### Windows x64 免安装便携版（推荐，3 步即用）
1. 前往 [**Releases**](https://github.com/wobuxcm/PaperLens/releases/latest) 下载 `PaperLens-Windows-x64.zip`（内置独立 Python 3.13 运行时、已构建前端与本机 OCR，无需装 Python / Node）。
2. 解压到短路径目录（如 `D:\PaperLens`），双击 `PaperLens.exe` 启动（若遇 SmartScreen 提示，点「更多信息 → 仍要运行」）。
3. 拖入本地 PDF 或点击「加载示例论文」即可零配置体验离线功能；如需 AI 翻译与伴读，点左下角 **「API 设置」** 填入自己的 OpenAI 兼容 Key 即可（或配置 `backend/.env`）。

---

## 更多细节（点击展开）

<details>
<summary><strong>高清界面截图（双语 AI 伴读 · 素纸对照 · 暗夜反色 · 30 秒速览卡）</strong></summary>

<br>

**原版 PDF 双语对照 × 全论文 AI 伴读（KaTeX 推导 + `P.x` 页码回跳）**
![原版 PDF 双语对照 × 全论文 AI 伴读](docs/screenshots/bilingual-ai-chat.png)

**素纸双语对照 + 智能去白边 + 底部毛玻璃操作坞**
![素纸双语对照 + 去白边 + 底部毛玻璃操作坞](docs/screenshots/bilingual-paper.png)

**暗夜护眼（独立 PDF 反色开关）+ `G` 键 0-Token 符号速查抽屉**
![暗夜护眼 + 符号速查](docs/screenshots/bilingual-dark.webp)

**30 秒本地结构化速览卡 + 原文锚点直达 + 一键 Obsidian Markdown 归档**
![30 秒结构化速览卡](docs/screenshots/digest-card.webp)

</details>

<details>
<summary><strong>0-Token 离线底座 &amp; 跨端能力（iPad 触控笔 / Zotero / Obsidian / 词典）</strong></summary>

- **iPad + 触控笔手写墨迹**：支持 Apple Pencil / 第三方笔、`仅笔书写防误触`、多色钢笔/荧光笔/橡皮、一键清墨迹与 iPad 语音输入。
- **4 色语义高亮 &amp; KaTeX 笔记**：直接在原版 PDF 拖框高亮（重点 / 方法 / 公式 / 疑问），支持批注、公式防乱码裁图与双向回跳。
- **引用悬浮预览 &amp; 符号速查（`G`）**：悬停图/表/公式/文献号即弹预览卡（支持钉住对照与直达库内原文）；按 `G` 秒查全文缩写与希腊字母首次定义句。
- **离线词典 &amp; 生词本**：内置离线学术词典，按跨论文频次汇总生词本并支持导出 Anki。
- **Zotero 只读导入 &amp; Obsidian 导出**：只读导入本地 Zotero PDF（绝不修改原库）并支持笔记回推；一键导出完整 Obsidian Markdown 精读归档。
- **三主题 + 沉浸阅读 + 全库检索 + Windows OCR**：素纸/暖纸/暗夜三主题、`F` 沉浸满屏、`Ctrl+F` / `Ctrl+Shift+F` 双语检索，以及扫描 PDF 本机 OCR。

</details>

<details>
<summary><strong>快捷键速查</strong></summary>

| 快捷键 | 功能 |
| --- | --- |
| `J` / `K` | 双语视图下一句 / 上一句并同步居中高亮 |
| `[` / `]` | 上一页 / 下一页 |
| `C` | 开启 / 关闭 PDF 智能去白边 |
| `F` | 进入 / 退出沉浸阅读模式 |
| `G` | 打开 / 收起「符号与缩写速查」抽屉 |
| `N` | 展开 / 收起右侧 Markdown 笔记与速览面板 |
| `Ctrl+F` / `Ctrl+Shift+F` | 篇内双语检索 / 跨全库全文检索（macOS 用 `Cmd`） |
| `Esc` | 依次关闭浮层或退出沉浸模式 |

</details>

<details>
<summary><strong>从源码运行、Linux VPS 私有云自托管与打包</strong></summary>

**环境要求**：Python 3.13（匹配 `backend/pyproject.toml` 的 `>=3.13,<3.14`，Windows 便携运行时脚本使用 `uv`）、Node.js 20+。

```powershell
# 1. 准备 Windows 隔离运行时（Linux/macOS 直接在 backend/ 创建 Python 3.13 venv 安装依赖即可）
pwsh -File .\desktop\prepare-runtime.ps1

# 2.（可选）配置 BYOK 环境变量
Copy-Item .\backend\.env.example .\backend\.env

# 3. 构建前端并启动服务（默认 http://127.0.0.1:8765）
cd frontend; npm ci; npm run build; cd ..
.\.runtime\venv\Scripts\python.exe -m app.main --port 8765
```

**私有云自托管（电脑 + iPad 跨网同步）**：在自有 Linux VPS 上用 Nginx/Caddy 反代 HTTPS 至 `127.0.0.1:8765`，并在 `backend/.env` 中设置 `PAPERLENS_SERVER_PASSWORD`，即可自动启用无指纹登录页、`HttpOnly + Secure` HMAC Cookie、防爆破限速与 CSRF 校验，并自动屏蔽服务端本地磁盘路径接口。请确保反向代理正确透传 `X-Forwarded-For`（例如 Nginx 配置 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`），以保障登录防爆破限速按真实客户端 IP 准确生效。

**打包 Windows x64 便携包**（严格白名单，绝不含本地 `data/` 或 `.env`）：
```powershell
pwsh -File .\desktop\build.ps1
$py = (Get-Item .\.runtime\python\cpython-3.13.*-windows-x86_64-none\python.exe | Select-Object -First 1).FullName
& $py .\desktop\package.py --output .\PaperLens-Windows-x64.zip
```

</details>

<details>
<summary><strong>隐私安全与 AGPL-3.0 开源协议</strong></summary>

- **100% 本地数据主权**：所有 PDF、SQLite 数据库（`data/paper_lens.db`）、高亮、墨迹与笔记仅存于你自己的 `data/` 目录，无遥测、无云端托管；默认仅监听 `127.0.0.1:8765`。
- **最小密钥暴露面**：`backend/.env` 仅后端读取；前端面板临时填入的 Key 仅驻留内存，仅在你主动触发 AI 翻译/伴读/视觉识别/OpenAlex 检索/语音转文字时才发外部请求。
- **开源协议**：本项目采用 **[GNU AGPL-3.0](LICENSE)** 开源，以完全兼容核心 PDF 引擎 [PyMuPDF](https://github.com/pymupdf/PyMuPDF)（AGPL-3.0），同时致谢 [PDF.js](https://github.com/mozilla/pdf.js)、[KaTeX](https://github.com/KaTeX/KaTeX)、[FastAPI](https://github.com/fastapi/fastapi)、[React](https://github.com/facebook/react) 与 [Lucide](https://github.com/lucide-icons/lucide)。

</details>

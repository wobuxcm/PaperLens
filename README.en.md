# PaperLens

**Bilingual PDF Paper Reader × Full-Paper AI Agent Workbench**

**English** | [简体中文](README.md)

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/wobuxcm/PaperLens?color=0ea5e9)](https://github.com/wobuxcm/PaperLens/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Web%20%7C%20iPad-6366f1.svg)](#quick-start)
[![BYOK](https://img.shields.io/badge/AI-BYOK%20OpenAI%20Compatible-10b981.svg)](#2-full-paper-ai-agent-paperchat)

Stop bouncing between a PDF viewer and a translator: **PaperLens keeps 100% of the original two-column PDF layout on the left, syncs fluent article-style translation on the right, and lets you lasso any equation or figure to ask AI—with clickable page citations that jump straight back to the source.** Local-first, self-hostable, BYOK, and fully usable offline with 0 tokens.

![PaperLens Core Workflow: Synced Bilingual Reading → Equation Lasso → KaTeX AI Derivation → Clickable Page Jump](docs/screenshots/demo-workflow.gif)

---

## Core Highlights

### 1. High-Fidelity Bilingual Reading
- **Three Bilingual Layouts**: **Original PDF ⇄ Article-Style Translation** *(default, continuous paragraphs + anchor-synced scrolling + bidirectional highlighting)*, **Row-Aligned Table** *(zero drift, per paragraph or sentence)*, and **Dual PDF Side-by-Side** *(mount `pdf2zh` / `BabelDOC` translated PDFs)*—plus a clean one-click **Original PDF** view.
- **Current-Page-First SSE Streaming Translation**: Translates the page you are reading first with pause/resume auto-save; skips headers, footers, and references to save **20%–35% tokens** (zero-API external AI relay also supported).
- **Zero-Clutter Reading UX**: Compact single-row top bar, smart margin cropping (`C`), pane swap, sync-scroll toggle, inline translation editing, and a bottom glass floating dock on sentence click.

### 2. Full-Paper AI Agent (PaperChat)
- **Full-Paper Context + 6 Built-In Read-Only Research Tools**: Loads the entire manuscript with a live **1M-token context ring** and `/compact` compression; autonomously invokes tools to browse/search your local library, read other papers' pages, inspect your notes & chat history, and query **OpenAlex / arXiv**.
- **4-Level Thinking Effort + Clickable Page Citations + KaTeX**: Toggle `Off / Low / Medium / High` reasoning effort and switch between any OpenAI-compatible BYOK models (DeepSeek, DashScope/Qwen, OpenAI, OpenRouter, local Ollama/vLLM); `P.x` citations jump straight to the source PDF page.
- **Multimodal Equation & Ink Lasso**: Box-select any equation, figure, or handwritten ink stroke to send directly to vision models (`Explain`, `Derive`, `To LaTeX`, `Connect to Full Paper`), or click `+` to attach local images, code/docs, or entire folders.
- **Slash Commands, Global Reader Profile & Voice Input**: Built-in `/summary`, `/latex`, `/note` (save answer with page anchor to notes), `/compact`, and `/profile`, plus desktop & iPad voice-to-text input.
- **Research AI Toolbox**: Non-blocking visual formula/table recognition (save as KaTeX or crop), AI-refined 30s digest with `seq_id` anti-hallucination verification, presentation outlines, and 2–10 paper comparison matrices.

---

## Quick Start

### Windows x64 Portable App (Recommended — 3 Steps)
1. Download `PaperLens-Windows-x64.zip` from [**Releases**](https://github.com/wobuxcm/PaperLens/releases/latest) (bundles isolated Python 3.13, built frontend, and native Windows OCR—no Python/Node setup needed).
2. Extract to a short writable path (e.g. `D:\PaperLens`) and double-click `PaperLens.exe` (if SmartScreen prompts, click **More info → Run anyway**).
3. Drop any PDF or click **Load Sample Paper** to use all offline features immediately; open **API Settings** (bottom-left) or `backend/.env` to plug in your own OpenAI-compatible API key.

---

## More Details (Click to Expand)

<details>
<summary><strong>More Screenshots (Bilingual AI Chat · Paper Theme · Dark Mode Inversion · 30s Digest)</strong></summary>

<br>

**Bilingual Split View × Full-Paper AI Companion (KaTeX + `P.x` Source Jump)**
![Bilingual Split View and PaperChat AI Companion](docs/screenshots/bilingual-ai-chat.png)

**Clean Paper Theme · Smart Margin Cropping &amp; Bottom Floating Dock**
![Clean Paper Theme · Bilingual Reading](docs/screenshots/bilingual-paper.png)

**Dark Mode (Independent PDF Inversion Toggle) + `G` 0-Token Symbol Glossary**
![Dark Mode and Symbol Glossary](docs/screenshots/bilingual-dark.webp)

**30-Second Structured Digest + Verified Anchors + Obsidian Markdown Export**
![30-Second Structured Digest](docs/screenshots/digest-card.webp)

</details>

<details>
<summary><strong>0-Token Offline Foundation &amp; Cross-Device Features (iPad Ink / Zotero / Obsidian)</strong></summary>

- **iPad + Stylus Ink**: Native Apple Pencil / stylus support with `Pen-Only` palm rejection, multi-color pen/highlighter/eraser, one-tap clear-all ink, and iPad voice input.
- **4-Color Highlights &amp; KaTeX Notes**: Semantic PDF highlights (`Key / Method / Equation / Question`) with annotations, formula crops, and bidirectional jump-back.
- **Reference Hover &amp; Symbol Glossary (`G`)**: Hover figures, tables, equations, or citations for instant preview cards; press `G` for a 0-token acronym/symbol glossary jumping to first definitions.
- **Offline Dictionary &amp; Anki Export**: Built-in offline academic dictionary and cross-paper vocabulary tracker with Anki TSV export.
- **Read-Only Zotero Import &amp; Obsidian Export**: Imports PDFs from local Zotero storage without touching your Zotero DB (plus note push-back); one-click Obsidian Markdown archive export.
- **Themes, Zen Mode &amp; Full-Library Search**: Paper / Warm / Dark themes, `F` fullscreen Zen mode, `Ctrl+F` / `Ctrl+Shift+F` search, and native Windows OCR for scanned PDFs.

</details>

<details>
<summary><strong>Keyboard Shortcuts</strong></summary>

| Shortcut | Action |
| --- | --- |
| `J` / `K` | Next / previous sentence with synchronized highlight |
| `[` / `]` | Previous / next page |
| `C` | Toggle smart PDF margin cropping |
| `F` | Toggle Zen fullscreen reading mode |
| `G` | Toggle 0-token Symbol &amp; Acronym Glossary drawer |
| `N` | Toggle right-side Markdown Notes &amp; Digest panel |
| `Ctrl+F` / `Ctrl+Shift+F` | In-paper / library-wide search (`Cmd` on macOS) |
| `Esc` | Dismiss overlays or exit Zen mode |

</details>

<details>
<summary><strong>Build from Source &amp; Linux VPS Private Cloud Self-Hosting</strong></summary>

**Requirements**: Python 3.13 (matching `>=3.13,<3.14` in `backend/pyproject.toml`; Windows portable script uses `uv`), Node.js 20+.

```powershell
# 1. Prepare Windows isolated runtime (on Linux/macOS, create a Python 3.13 venv in backend/)
pwsh -File .\desktop\prepare-runtime.ps1

# 2. (Optional) Configure BYOK env vars
Copy-Item .\backend\.env.example .\backend\.env

# 3. Build frontend and launch server (http://127.0.0.1:8765)
cd frontend; npm ci; npm run build; cd ..
.\.runtime\venv\Scripts\python.exe -m app.main --port 8765
```

**Private Cloud Self-Hosting (Desktop + iPad Sync)**: Reverse-proxy HTTPS to `127.0.0.1:8765` via Nginx/Caddy and set `PAPERLENS_SERVER_PASSWORD` in `backend/.env` to enable a fingerprint-free login gate, `HttpOnly + Secure` HMAC cookies, rate limiting, and CSRF checks. Make sure your reverse proxy forwards `X-Forwarded-For` (e.g. `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` in Nginx) so login brute-force rate limiting accurately tracks each client IP.

</details>

<details>
<summary><strong>Privacy &amp; AGPL-3.0 License</strong></summary>

- **100% Data Ownership**: PDFs, SQLite (`data/paper_lens.db`), highlights, ink strokes, notes, and chat logs stay strictly in your own `data/` folder with zero telemetry; binds to `127.0.0.1:8765` by default.
- **Minimal Key Exposure**: `backend/.env` stays server-side only; UI-entered keys live in browser memory only. Network calls happen only when you invoke AI translation, PaperChat, vision recognition, OpenAlex/arXiv search, or speech-to-text.
- **License**: Released under **[GNU AGPL-3.0](LICENSE)** for full compatibility with [PyMuPDF](https://github.com/pymupdf/PyMuPDF) (AGPL-3.0). Thanks to [PDF.js](https://github.com/mozilla/pdf.js), [KaTeX](https://github.com/KaTeX/KaTeX), [FastAPI](https://github.com/fastapi/fastapi), [React](https://github.com/facebook/react), and [Lucide](https://github.com/lucide-icons/lucide).

</details>

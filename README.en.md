# PaperLens

**Bilingual PDF Paper Reader × Full-Paper AI Agent Workbench**

**English** | [简体中文](README.md)

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Platform: Windows | Web | iPad](https://img.shields.io/badge/Platform-Windows%20%7C%20Web%20%7C%20iPad-0ea5e9.svg)](#quick-start)
[![BYOK: OpenAI Compatible](https://img.shields.io/badge/AI-BYOK%20OpenAI%20Compatible-10b981.svg)](#2-beyond-a-chatbox-full-paper-ai-agent-paperchat)
[![Local-First & Self-Hosted](https://img.shields.io/badge/Data-100%25%20Local--First%20%7C%20Self--Hosted-6366f1.svg)](#privacy--data-architecture)

> Side-by-Side Bilingual Reading · 6 Read-Only Research Agent Tools · Multimodal Equation Lasso · iPad Stylus Ink · BYOK · Portable Windows App & Self-Hosted Private Cloud

PaperLens is an open-source academic reading workbench built for researchers, graduate students, and heavy paper readers. It focuses on doing **two things exceptionally well**:

1. **Read Smoothly**: Preserves **100% of the original PDF's two-column layout, figures, and math equations** while providing synchronized, article-style bilingual reading, smart margin cropping, and noise-aware streaming translation.
2. **Ask Deeply**: Embeds a full-paper **Research AI Companion (PaperChat)** that understands the entire document, searches your local library and OpenAlex/arXiv, inspects lassoed equations or handwritten ink, adjusts reasoning effort, and saves verified derivations straight into your notes and Obsidian vault.

Every PDF, SQLite database, highlight, ink stroke, and note stays **100% on your own machine or private server**—no third-party cloud lock-in, no mandatory subscription, and full offline functionality even without an API key.

---

## 1. High-Fidelity Bilingual Reading

Copy-pasting into translators breaks flow, while full-PDF machine translation often mangles figures and equations. PaperLens makes **Bilingual Split View** the default workspace while keeping a clean **Original PDF** view one click away.

### Three Bilingual Layouts

| Layout | Experience | Best For |
| --- | --- | --- |
| **Original PDF ⇄ Translation** *(Default)* | Original PDF with crisp figures & equations on one side; continuous **article-style paragraphs** on the other (auto-detected headings, abstracts, captions, and cross-page continuations, or toggle back to sentence-by-sentence). Anchor-based synchronized scrolling + bidirectional click highlighting. | Daily deep reading of English journal & conference papers |
| **Row-Aligned Table** | Strict horizontal alignment per paragraph or per sentence with zero drift. | Close line-by-line checking and terminology polishing |
| **Dual PDF Side-by-Side** | Mount external translated PDFs (e.g., from `pdf2zh` or `BabelDOC`) alongside the original PDF on the same page. | Reading pre-rendered translated PDFs side by side |

### Crafted for Heavy Paper Reading
- **Current-Page-First SSE Streaming Translation (20%–35% Token Savings)**: Translates the page you are reading first so you never wait for the whole paper; pauses cleanly anytime with auto-save; automatically skips headers, footers, copyright blocks, and references. Also supports a zero-API external AI relay workflow.
- **Zero-Clutter Floating Action Dock**: Stays hidden while reading; clicking any sentence or stepping with `J` / `K` surfaces a compact bottom dock for dictionary glosses, inline translation edits, quick notes, and review flags.
- **Flexible Layout Controls**: Swap left/right panes, toggle sync scrolling, tune translation font size, drag the divider, smart-crop PDF margins (`C`), and auto-fold header/footer/reference noise.

---

## 2. Beyond a Chatbox: Full-Paper AI Agent (PaperChat)

PaperChat docks smoothly beside your paper or floats without blocking your reading canvas.

### Full-Paper Context + 6 Built-In Read-Only Research Tools
PaperChat loads the entire paper into context (with smart section focusing for extra-long manuscripts) and displays a live **context usage ring** (supporting 1M-token models). Run `/compact` anytime to compress long threads and old screenshots without losing your train of thought.

When your question spans multiple papers, prior notes, or external literature, PaperChat invokes **6 built-in read-only tools** with live step indicators:

| Agent Tool | Purpose |
| --- | --- |
| `list_library_papers` | Browse papers, groups, and reading status in your local library |
| `search_library` | Full-text search across all papers, translations, and supplements |
| `read_paper_pages` | Read specific pages from any other paper in your library |
| `read_paper_notes` | Inspect your personal notes and highlights across papers |
| `search_academic_web` | Query **OpenAlex** and **arXiv** for related works, DOIs, and abstracts |
| `search_chat_history` | Search across previous Q&A sessions for past derivations and discussions |

### Built for Equations, Figures, and Deep Derivations
- **4-Level Thinking Effort**: Switch between `Off (Fast)` / `Low` / `Medium` / `High (Deep Derivation)` on the fly, and switch between any configured OpenAI-compatible models (DeepSeek, DashScope/Qwen, OpenAI, OpenRouter, local Ollama / vLLM, etc.).
- **Clickable Page Citations & Clean KaTeX Math**: `P.x` citations inside AI responses jump directly to the exact PDF page; responses render cleanly with Markdown + KaTeX.
- **Multimodal Lasso & Vision Routing**: Drag a box around any equation, spectrum plot, architecture figure—or even your handwritten ink annotations—to send both crop and text directly to AI (`Explain`, `Derive Equation`, `To LaTeX`, `Connect to Full Paper`).
- **`+` Local Context Attachment**: Attach local images, code/text files, or an entire local folder alongside the paper in one click.
- **Slash Commands, Reader Profile & Voice Input**:
  - Built-in `/summary`, `/latex`, `/note` (save latest answer with page anchor to notes), `/compact`, `/profile`, `/new`, and `/clear`;
  - **Cross-Paper Reader Profile** remembers your research domain and preferred explanation style globally;
  - **Voice-to-Text Input** works on both desktop and iPad browsers.

### Targeted AI Research Tools
- **Non-Blocking Ask AI & Visual Formula/Table Recognition**: Lasso complex multi-line equations or wide tables to extract clean LaTeX/Markdown and save them to notes as KaTeX or crisp figure crops.
- **AI-Refined 30-Second Digest**: Refines the 0-token local five-dimension summary with `seq_id` anchor validation to prevent hallucinations, cached in local SQLite.
- **Group-Meeting Deck & Multi-Paper Matrix**: Generate presentation outlines or structured comparison tables across 2–10 papers.

---

## 3. Solid 0-Token Offline Foundation & Cross-Device Workflow

Even without entering any API key, PaperLens provides a complete offline reading stack:

| Feature | Details |
| --- | --- |
| **iPad + Stylus Ink** | Tuned for iPad browsers with Apple Pencil / third-party styluses: `Pen-Only` palm rejection, multi-color pen/highlighter/eraser, one-tap clear-all ink, and iPad voice input. |
| **4-Color Highlights & KaTeX Notes** | Semantic highlights (`Key / Method / Equation / Question`) directly on the PDF with notes, formula crops, and bidirectional jump-back. |
| **Reference Hover & Symbol Glossary (`G`)** | Hover figures, tables, equations, or citations for instant preview cards (pin, open local library paper, or jump to DOI/arXiv/Scholar); press `G` for a 0-token glossary of acronyms and symbols with first-definition jumps. |
| **Offline Dictionary & Vocabulary** | Built-in offline academic dictionary and cross-paper vocabulary tracker with Anki TSV export. |
| **30s Local Digest & Obsidian Export** | Rule-based 5-dimension digest with verified `P.x · Sxxx` anchors + one-click Obsidian Markdown export (YAML frontmatter, highlights by section, notes, and symbol table). |
| **Read-Only Zotero Import** | Imports PDFs from local Zotero storage without ever modifying your Zotero database, plus optional note push-back. |
| **Themes & Zen Mode (`F`)** | Paper / Warm / Dark themes with an independent **PDF dark-mode inversion** toggle; press `F` for distraction-free fullscreen reading. |
| **Full-Library Search & Windows OCR** | `Ctrl+F` in-paper bilingual search, `Ctrl+Shift+F` library-wide search, and native Windows OCR for scanned PDFs. |
| **Desktop / LAN / Private Cloud** | Run locally on Windows, connect iPad over trusted LAN, or self-host on a lightweight Linux VPS protected by `PAPERLENS_SERVER_PASSWORD`. |

---

## 4. Screenshots

### 1. Bilingual Split View × Docked PaperChat AI Companion
Original PDF with margin cropping on the left, continuous article-style Chinese translation in the center, and the full-paper PaperChat AI agent docked on the right with KaTeX math and clickable `P.x` citations.

![Bilingual Split View and PaperChat AI Companion](docs/screenshots/bilingual-ai-chat.png)

### 2. Clean Paper Theme · Bilingual Reading + Floating Action Dock
Single-row compact top bar, smart margin cropping (`C`), noise folding, and zero-clutter bottom glass action dock.

![Clean Paper Theme · Bilingual Reading](docs/screenshots/bilingual-paper.png)

### 3. Dark Mode · Soft PDF Inversion + 0-Token Symbol Glossary
Low-glare dark theme with independent PDF color inversion toggle and instant `G` symbol/acronym drawer.

![Dark Mode and Symbol Glossary](docs/screenshots/bilingual-dark.webp)

### 4. 30-Second Structured Digest + Obsidian Markdown Export
Five-dimension structured summary with verified `P.x · Sxxx` anchors and one-click Obsidian archive export.

![30-Second Structured Digest](docs/screenshots/digest-card.webp)

---

## 5. Keyboard Shortcuts

| Shortcut | Action | Scope |
| --- | --- | --- |
| `J` / `K` | Jump to next / previous sentence with synchronized highlight | Bilingual / Row-Aligned |
| `[` / `]` | Previous / next page | Paper open |
| `C` | Toggle smart PDF margin cropping | Original PDF / Bilingual |
| `F` | Toggle Zen fullscreen reading mode | Paper open |
| `G` | Toggle 0-token Symbol & Acronym Glossary drawer | Paper open |
| `N` | Toggle right-side Markdown Notes & Digest panel | Global |
| `Ctrl+F` / `Cmd+F` | In-paper bilingual search | Paper open |
| `Ctrl+Shift+F` / `Cmd+Shift+F` | Library-wide full-text search | Global |
| `Esc` | Dismiss popovers / drawers or exit Zen mode | Global |

---

## Quick Start

### Option A: Windows x64 Portable App (No Installation Required)

1. Download the latest `PaperLens-Windows-x64.zip` from [**Releases**](https://github.com/wobuxcm/PaperLens/releases).
2. Extract to a short writable folder (e.g., `D:\PaperLens`), keeping `.runtime`, `frontend`, `backend`, and `desktop` intact.
3. Double-click `PaperLens.exe`:
   - If Windows SmartScreen warns about an unsigned open-source binary, click **More info → Run anyway**.
   - Click **Load Sample Paper** or drop any local PDF to try all offline features immediately.
   - Open **API Settings** (bottom-left) to plug in your own OpenAI-compatible API key (memory-only in browser), or copy [`backend/.env.example`](backend/.env.example) to `backend/.env` for persistent setup.

### Option B: Build from Source / Self-Host on Linux VPS

- **Requirements**: Python 3.12+ (Windows portable script uses Python 3.13 / `uv`), Node.js 20+.

```powershell
# 1. Prepare isolated Python runtime (Windows)
pwsh -File .\desktop\prepare-runtime.ps1

# 2. (Optional) Configure BYOK environment variables
Copy-Item .\backend\.env.example .\backend\.env

# 3. Build frontend
cd frontend
npm ci
npm run build
cd ..

# 4. Run server (default: http://127.0.0.1:8765)
.\.runtime\venv\Scripts\python.exe -m app.main --port 8765
```

**Private Cloud Self-Hosting (for iPad & Multi-Device Sync)**: Reverse-proxy `127.0.0.1:8765` over HTTPS via Nginx/Caddy and set `PAPERLENS_SERVER_PASSWORD` in `backend/.env`. All `/api/*`, `/data/*`, `/assets/*`, and `/docs` routes return `401` when unauthenticated, while `/` serves a minimal fingerprint-free sign-in screen with `HttpOnly + Secure` HMAC cookies, rate limiting, and CSRF checks.

---

## Privacy & Data Architecture

- **100% Data Ownership**: PDFs, cropped figures, SQLite (`data/paper_lens.db`), highlights, ink strokes, notes, and chat logs live strictly inside your own `data/` directory with zero telemetry.
- **Loopback by Default**: Desktop mode binds to `127.0.0.1:8765` only until you explicitly opt into LAN iPad sharing or self-hosted proxying.
- **Minimal Key Exposure**: Keys in `backend/.env` never leave the backend process; ad-hoc keys entered in the UI stay in browser memory only.
- **Explicit Network Boundary**: External requests occur only when you trigger AI translation, PaperChat, academic literature search (OpenAlex/arXiv), visual recognition, or speech-to-text.

---

## License

Released under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** to ensure full license compatibility with [PyMuPDF](https://github.com/pymupdf/PyMuPDF) (AGPL-3.0).

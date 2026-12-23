"""Self-contained single-file HTML exporter for completely offline reading on iPad / Safari."""

from __future__ import annotations

import base64
import html
import json
from pathlib import Path

from app.dictionary.gloss import gloss_sentence_offline
from app.schemas import BlockItem, GlossaryTerm, NoteItem, PaperSummary, SentenceItem
from app.utils.markdown_html import markdown_to_html


def _embed_figure_data_url(image_url: str | None, figures_dir: Path) -> str | None:
    """Convert `/data/figures/<paper_id>/<file.png>` into an inline data URI if present on disk."""
    if not image_url or not image_url.startswith("/data/figures/"):
        return None
    rel = image_url.removeprefix("/data/figures/").lstrip("/")
    candidate = (figures_dir / rel).resolve()
    try:
        if not candidate.is_relative_to(figures_dir.resolve()) or not candidate.is_file():
            return None
        raw = candidate.read_bytes()
    except OSError:
        return None
    encoded = base64.b64encode(raw).decode("ascii")
    mime = "image/png" if candidate.suffix.lower() == ".png" else "image/jpeg"
    return f"data:{mime};base64,{encoded}"


def _safe_json_for_script(payload: object) -> str:
    """Serialize JSON safely for embedding inside a <script> tag."""
    return (
        json.dumps(payload, ensure_ascii=False)
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
    )


def build_offline_reader_html(
    *,
    paper: PaperSummary,
    blocks: list[BlockItem],
    sentences: list[SentenceItem],
    note: NoteItem,
    glossary: list[GlossaryTerm],
    figures_dir: Path,
) -> str:
    """Generate a complete standalone HTML reader supporting Modes 1, 2, 3 and Notes offline."""
    sentences_by_block: dict[str, list[SentenceItem]] = {}
    for sent in sentences:
        sentences_by_block.setdefault(sent.block_id, []).append(sent)

    # Pre-populate offline word glosses when sentence count is reasonable so Mode 3 works everywhere offline
    auto_gloss_all = len(sentences) <= 450
    gloss_map: dict[str, list[dict[str, object]]] = {}
    initial_revealed: list[str] = []

    for sent in sentences:
        if sent.is_revealed:
            initial_revealed.append(sent.seq_id)
        if sent.word_glosses:
            gloss_map[sent.seq_id] = [t.model_dump() for t in sent.word_glosses]
        elif auto_gloss_all:
            tokens = gloss_sentence_offline(sent.source_text, glossary)
            gloss_map[sent.seq_id] = [t.model_dump() for t in tokens]

    blocks_html_parts: list[str] = []
    for block in blocks:
        if block.block_type == "heading":
            blocks_html_parts.append(
                f'<h2 class="doc-heading">{html.escape(block.source_text)}</h2>'
            )
        elif block.block_type == "equation":
            blocks_html_parts.append(
                f'<div class="doc-equation">{html.escape(block.source_text)}</div>'
            )
        elif block.block_type == "figure":
            data_uri = _embed_figure_data_url(block.image_url, figures_dir)
            if data_uri:
                blocks_html_parts.append(
                    f'<figure class="doc-figure">'
                    f'<img src="{data_uri}" alt="{html.escape(block.source_text)}" loading="lazy" />'
                    f'<figcaption>{html.escape(block.source_text)}</figcaption>'
                    f"</figure>"
                )
        else:
            block_sents = sentences_by_block.get(block.id, [])
            if not block_sents:
                blocks_html_parts.append(
                    f'<p class="doc-plain">{html.escape(block.source_text)}</p>'
                )
                continue
            sent_parts: list[str] = []
            for sent in block_sents:
                has_zh = bool(sent.translated_text and sent.translated_text.strip())
                zh_text = sent.translated_text.strip() if has_zh else "（该句尚未导入中文译文）"
                cls_extra = " has-translation" if has_zh else " no-translation"
                rev_cls = " is-revealed" if sent.is_revealed else ""
                sent_parts.append(
                    f'<div class="sentence-unit{cls_extra}{rev_cls}" data-seq="{html.escape(sent.seq_id)}">'
                    f'  <span class="seq-badge">{html.escape(sent.seq_id)}</span>'
                    f'  <div class="dual-stack">'
                    f'    <div class="layer-zh">{html.escape(zh_text)}</div>'
                    f'    <div class="layer-en">{html.escape(sent.source_text)}</div>'
                    f"  </div>"
                    f'  <div class="gloss-tray" hidden></div>'
                    f"</div>"
                )
            blocks_html_parts.append(f'<div class="doc-paragraph">{"".join(sent_parts)}</div>')

    note_html = (
        markdown_to_html(note.content_md)
        if note.content_md.strip()
        else '<p class="muted">暂无笔记内容。</p>'
    )
    embedded_state = _safe_json_for_script(
        {
            "paperId": paper.id,
            "initialRevealed": initial_revealed,
            "glosses": gloss_map,
        }
    )

    escaped_title = html.escape(paper.title)
    content_html = "\n".join(blocks_html_parts)

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <title>{escaped_title} — PaperLens 离线精读版</title>
  <style>
    :root {{
      --bg: #faf9f5;
      --paper: #ffffff;
      --ink: #1e293b;
      --muted: #64748b;
      --border: #e5e2d8;
      --teal: #0f766e;
      --teal-soft: rgba(15, 118, 110, 0.11);
      --amber: #d97706;
      --amber-soft: rgba(217, 119, 6, 0.12);
      --zh-bg: #fffaf0;
    }}
    * {{ box-sizing: border-box; }}
    html, body {{
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }}
    .topbar {{
      position: sticky;
      top: 0;
      z-index: 40;
      background: rgba(250, 249, 245, 0.94);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      padding: 10px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      justify-content: space-between;
    }}
    .brand {{
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 240px;
    }}
    .brand-tag {{
      background: var(--teal);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 999px;
      white-space: nowrap;
    }}
    .paper-title {{
      font-size: 14px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    .controls {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }}
    .seg {{
      display: inline-flex;
      background: #efede6;
      border-radius: 10px;
      padding: 3px;
      gap: 2px;
    }}
    .seg button, .btn {{
      border: none;
      background: transparent;
      color: var(--ink);
      font-size: 13px;
      padding: 6px 10px;
      border-radius: 8px;
      cursor: pointer;
      min-height: 34px;
      white-space: nowrap;
    }}
    .seg button.active {{
      background: #fff;
      color: var(--teal);
      font-weight: 600;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
    }}
    .seg button[data-mode="scratch"].active {{ color: var(--amber); }}
    .btn {{
      background: #fff;
      border: 1px solid var(--border);
    }}
    .radius-wrap {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--muted);
    }}
    .stage {{
      max-width: 860px;
      margin: 22px auto 64px;
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 28px 30px;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.04);
      position: relative;
    }}
    .stage.mode-spotlight, .stage.mode-scratch {{
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
      touch-action: none;
    }}
    .meta-strip {{
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 18px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border);
    }}
    .doc-heading {{
      font-size: 18px;
      margin: 22px 0 10px;
      color: #0f172a;
      line-height: 1.35;
    }}
    .doc-equation {{
      margin: 14px 0;
      padding: 12px 16px;
      background: #f8fafc;
      border-left: 3px solid var(--teal);
      border-radius: 8px;
      font-family: "Cambria Math", "Times New Roman", serif;
      text-align: center;
      overflow-x: auto;
    }}
    .doc-figure {{
      margin: 18px 0;
      text-align: center;
      background: #fcfcfa;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px;
    }}
    .doc-figure img {{
      max-width: 100%;
      height: auto;
      border-radius: 6px;
    }}
    .doc-figure figcaption {{
      margin-top: 8px;
      font-size: 12px;
      color: var(--muted);
    }}
    .doc-paragraph {{
      margin: 12px 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }}
    .sentence-unit {{
      position: relative;
      display: grid;
      grid-template-columns: 46px 1fr;
      gap: 10px;
      align-items: start;
      padding: 4px 6px;
      border-radius: 8px;
    }}
    .seq-badge {{
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: var(--muted);
      background: #f3f1ea;
      border-radius: 6px;
      padding: 2px 5px;
      text-align: center;
      margin-top: 4px;
    }}
    .dual-stack {{
      display: grid;
      position: relative;
      border-radius: 8px;
      overflow: hidden;
    }}
    .layer-zh, .layer-en {{
      grid-area: 1 / 1;
      padding: 6px 10px;
      border-radius: 8px;
      line-height: 1.78;
    }}
    .layer-zh {{
      background: var(--zh-bg);
      color: #143635;
      font-size: 15.5px;
    }}
    .layer-en {{
      background: var(--paper);
      color: var(--ink);
      font-family: Georgia, "Times New Roman", serif;
      font-size: 16px;
      transition: opacity 180ms ease;
    }}
    .sentence-unit.is-revealed.has-translation .layer-en {{
      opacity: 0;
      pointer-events: none;
    }}
    .sentence-unit.spotlight-active.has-translation .layer-en {{
      -webkit-mask-image: radial-gradient(circle var(--spot-r, 60px) at var(--spot-x, -999px) var(--spot-y, -999px), transparent 0%, transparent 28%, rgba(0,0,0,0.14) 48%, rgba(0,0,0,0.48) 68%, rgba(0,0,0,0.82) 85%, #000 100%);
      mask-image: radial-gradient(circle var(--spot-r, 60px) at var(--spot-x, -999px) var(--spot-y, -999px), transparent 0%, transparent 28%, rgba(0,0,0,0.14) 48%, rgba(0,0,0,0.48) 68%, rgba(0,0,0,0.82) 85%, #000 100%);
    }}
    .spotlight-veil-ring {{
      position: fixed;
      top: 0;
      left: 0;
      width: calc(var(--veil-r, 60px) * 2.12);
      height: calc(var(--veil-r, 60px) * 2.12);
      border-radius: 50%;
      border: none;
      outline: none;
      box-shadow: none;
      pointer-events: none;
      z-index: 25;
      opacity: 0;
      transform: translate3d(-9999px, -9999px, 0);
      background: radial-gradient(circle at center, transparent 0%, transparent 36%, rgba(255, 255, 255, 0.22) 60%, rgba(255, 255, 255, 0.1) 80%, transparent 100%);
      -webkit-backdrop-filter: blur(var(--veil-blur, 2px));
      backdrop-filter: blur(var(--veil-blur, 2px));
      -webkit-mask-image: radial-gradient(circle at center, transparent 0%, transparent 36%, rgba(0, 0, 0, 0.65) 56%, rgba(0, 0, 0, 0.92) 72%, rgba(0, 0, 0, 0.38) 88%, transparent 100%);
      mask-image: radial-gradient(circle at center, transparent 0%, transparent 36%, rgba(0, 0, 0, 0.65) 56%, rgba(0, 0, 0, 0.92) 72%, rgba(0, 0, 0, 0.38) 88%, transparent 100%);
      transition: opacity 0.1s ease;
      will-change: transform, opacity;
    }}
    .spotlight-veil-ring.is-visible {{ opacity: 1; }}
    .gloss-tray {{
      grid-column: 2;
      margin-top: 6px;
      padding: 10px 12px;
      background: #f8faf9;
      border: 1px solid #d7e6e3;
      border-radius: 10px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px 6px;
      align-items: flex-end;
    }}
    .gloss-tray[hidden] {{ display: none; }}
    .g-tok {{
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      padding: 2px 4px;
      border-radius: 5px;
    }}
    .g-tok.is-glossary {{ background: var(--teal-soft); }}
    .g-en {{
      font-family: Georgia, serif;
      font-size: 14.5px;
      color: #0f172a;
      line-height: 1.25;
    }}
    .g-zh {{
      font-size: 11px;
      color: var(--teal);
      margin-top: 2px;
      line-height: 1.2;
      white-space: nowrap;
    }}
    .notes-drawer {{
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: min(380px, 92vw);
      background: #fff;
      border-left: 1px solid var(--border);
      box-shadow: -8px 0 30px rgba(15, 23, 42, 0.12);
      z-index: 80;
      padding: 18px 20px;
      overflow-y: auto;
      transform: translateX(100%);
      transition: transform 200ms ease;
    }}
    .notes-drawer.open {{ transform: translateX(0); }}
    .notes-head {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
      margin-bottom: 12px;
    }}
    .muted {{ color: var(--muted); font-size: 13px; }}
    @media (max-width: 768px) {{
      .stage {{ margin: 10px; padding: 16px 14px; border-radius: 12px; }}
      .sentence-unit {{ grid-template-columns: 1fr; gap: 4px; }}
      .gloss-tray {{ grid-column: 1; }}
    }}
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <span class="brand-tag">PaperLens 离线版</span>
      <span class="paper-title">{escaped_title}</span>
    </div>
    <div class="controls">
      <div class="seg" role="tablist">
        <button data-mode="browse" class="active">浏览</button>
        <button data-mode="spotlight">聚光灯</button>
        <button data-mode="scratch">刮开</button>
        <button data-mode="gloss">词注</button>
      </div>
      <label class="radius-wrap">
        半径 <input id="radiusInput" type="range" min="8" max="260" step="2" value="60" /> <span id="radiusValue">60px</span>
      </label>
      <button id="resetBtn" class="btn">复位刮开 (R)</button>
      <button id="notesBtn" class="btn">笔记</button>
    </div>
  </header>

  <main id="stage" class="stage">
    <div id="veilRing" class="spotlight-veil-ring" aria-hidden="true"></div>
    <div class="meta-strip">
      <span>共 {paper.page_count} 页 · {paper.total_sentences} 句（已译 {paper.translated_sentences} 句）</span>
      <span>提示：单击画布切换聚光灯 · 双击切换刮开 · 词注模式点击任意句展开逐词直注</span>
    </div>
    {content_html}
  </main>

  <aside id="notesDrawer" class="notes-drawer" aria-hidden="true">
    <div class="notes-head">
      <strong>论文笔记</strong>
      <button id="closeNotesBtn" class="btn">关闭</button>
    </div>
    <div>{note_html}</div>
  </aside>

  <script>
    const DATA = {embedded_state};
    const STORAGE_KEY = "paperlens_offline_revealed_" + DATA.paperId;
    const stage = document.getElementById("stage");
    const topbarEl = document.querySelector(".topbar");
    const veilRing = document.getElementById("veilRing");
    const radiusInput = document.getElementById("radiusInput");
    const radiusValue = document.getElementById("radiusValue");
    const modeButtons = Array.from(document.querySelectorAll(".seg button[data-mode]"));
    const units = Array.from(document.querySelectorAll(".sentence-unit"));

    const TOUCH_SPOTLIGHT_OFFSET_MIN_PX = 56;
    const TOUCH_SPOTLIGHT_OFFSET_MAX_PX = 72;

    function getTouchSpotlightOffsetY(pointerType, r) {{
      if (pointerType !== "touch") return 0;
      const safeR = Number.isFinite(r) ? r : 60;
      const clampedR = Math.min(Math.max(safeR, 8), 160);
      return Math.max(
        TOUCH_SPOTLIGHT_OFFSET_MIN_PX,
        Math.min(
          TOUCH_SPOTLIGHT_OFFSET_MAX_PX,
          Math.round(TOUCH_SPOTLIGHT_OFFSET_MIN_PX + clampedR * 0.1)
        )
      );
    }}

    function applyTouchSpotlightOffset(clientX, clientY, pointerType, r, minTop) {{
      const offsetY = getTouchSpotlightOffsetY(pointerType, r);
      if (offsetY === 0) {{
        return {{ x: clientX, y: clientY, offsetY: 0 }};
      }}
      const clampTop = typeof minTop === "number" ? minTop : 8;
      return {{
        x: clientX,
        y: Math.max(clampTop, clientY - offsetY),
        offsetY: offsetY
      }};
    }}

    let mode = "browse";
    let radius = Number(radiusInput.value) || 60;
    let revealed = new Set(DATA.initialRevealed || []);
    let lastPointer = {{ x: -9999, y: -9999, inside: false, pointerType: "mouse" }};
    let pointerDownPos = null;
    let suppressNextClick = false;

    try {{
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (Array.isArray(saved)) revealed = new Set(saved);
    }} catch (_e) {{}}

    function saveRevealed() {{
      try {{ localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(revealed))); }} catch (_e) {{}}
    }}

    function syncRevealedDOM() {{
      for (const u of units) {{
        u.classList.toggle("is-revealed", revealed.has(u.dataset.seq));
      }}
    }}
    syncRevealedDOM();

    function clearSpotlight() {{
      for (const u of units) u.classList.remove("spotlight-active");
      if (veilRing) veilRing.classList.remove("is-visible");
    }}

    function setMode(next) {{
      mode = next;
      stage.classList.toggle("mode-spotlight", mode === "spotlight");
      stage.classList.toggle("mode-scratch", mode === "scratch");
      for (const b of modeButtons) b.classList.toggle("active", b.dataset.mode === mode);
      if (mode !== "spotlight") {{
        clearSpotlight();
      }} else if (lastPointer.inside) {{
        updatePointer(lastPointer.x, lastPointer.y, lastPointer.pointerType);
      }}
    }}

    for (const b of modeButtons) {{
      b.addEventListener("click", () => setMode(b.dataset.mode));
    }}

    radiusInput.addEventListener("input", () => {{
      radius = Number(radiusInput.value) || 60;
      if (radiusValue) radiusValue.textContent = radius + "px";
      if (mode === "spotlight" && lastPointer.inside) {{
        updatePointer(lastPointer.x, lastPointer.y, lastPointer.pointerType);
      }}
    }});

    function resetScratch() {{
      revealed.clear();
      saveRevealed();
      syncRevealedDOM();
    }}
    document.getElementById("resetBtn").addEventListener("click", resetScratch);
    window.addEventListener("keydown", (e) => {{
      if (e.key === "r" || e.key === "R") resetScratch();
    }});

    const notesDrawer = document.getElementById("notesDrawer");
    document.getElementById("notesBtn").addEventListener("click", () => notesDrawer.classList.toggle("open"));
    document.getElementById("closeNotesBtn").addEventListener("click", () => notesDrawer.classList.remove("open"));

    function updatePointer(clientX, clientY, pointerType) {{
      const pType = pointerType || lastPointer.pointerType || "mouse";
      if (mode === "spotlight") {{
        const topbarBottom = topbarEl ? Math.max(0, topbarEl.getBoundingClientRect().bottom) : 0;
        const minTop = Math.max(8, Math.round(topbarBottom + 4));
        const pos = applyTouchSpotlightOffset(clientX, clientY, pType, radius, minTop);
        const effX = pos.x;
        const effY = pos.y;
        let anyActive = false;
        for (const u of units) {{
          if (!u.classList.contains("has-translation") || u.classList.contains("is-revealed")) continue;
          const layer = u.querySelector(".layer-en");
          const rect = layer.getBoundingClientRect();
          const near = effX + radius + 12 >= rect.left && effX - radius - 12 <= rect.right &&
                       effY + radius + 12 >= rect.top && effY - radius - 12 <= rect.bottom;
          if (near) {{
            u.classList.add("spotlight-active");
            layer.style.setProperty("--spot-x", (effX - rect.left).toFixed(1) + "px");
            layer.style.setProperty("--spot-y", (effY - rect.top).toFixed(1) + "px");
            layer.style.setProperty("--spot-r", radius + "px");
            anyActive = true;
          }} else {{
            u.classList.remove("spotlight-active");
          }}
        }}
        if (veilRing) {{
          if (anyActive) {{
            const half = (radius * 2.12) / 2;
            const blurPx = Math.max(1.5, Math.min(2.4, 1.5 + (radius - 12) * 0.006));
            veilRing.style.setProperty("--veil-r", radius + "px");
            veilRing.style.setProperty("--veil-blur", blurPx.toFixed(2) + "px");
            veilRing.style.transform = "translate3d(" + (effX - half).toFixed(1) + "px, " + (effY - half).toFixed(1) + "px, 0)";
            veilRing.classList.add("is-visible");
          }} else {{
            veilRing.classList.remove("is-visible");
          }}
        }}
      }} else if (mode === "scratch") {{
        const brushR = Math.max(8, Math.round(radius * 0.5));
        let changed = false;
        for (const u of units) {{
          if (!u.classList.contains("has-translation")) continue;
          const seq = u.dataset.seq;
          if (revealed.has(seq)) continue;
          const rect = u.querySelector(".dual-stack").getBoundingClientRect();
          if (clientX + brushR >= rect.left && clientX - brushR <= rect.right &&
              clientY + brushR >= rect.top && clientY - brushR <= rect.bottom) {{
            revealed.add(seq);
            u.classList.add("is-revealed");
            changed = true;
          }}
        }}
        if (changed) saveRevealed();
      }}
    }}

    if ("PointerEvent" in window) {{
      stage.addEventListener("pointerdown", (e) => {{
        const pType = e.pointerType || "mouse";
        lastPointer = {{ x: e.clientX, y: e.clientY, inside: true, pointerType: pType }};
        pointerDownPos = {{ x: e.clientX, y: e.clientY, pointerType: pType }};
        suppressNextClick = false;
        if ((pType === "touch" || pType === "pen") && (mode === "spotlight" || mode === "scratch")) {{
          updatePointer(e.clientX, e.clientY, pType);
        }}
      }});
      stage.addEventListener("pointermove", (e) => {{
        const pType = e.pointerType || "mouse";
        lastPointer = {{ x: e.clientX, y: e.clientY, inside: true, pointerType: pType }};
        if (mode === "spotlight" || mode === "scratch") {{
          updatePointer(e.clientX, e.clientY, pType);
        }}
      }});
      stage.addEventListener("pointerup", (e) => {{
        const down = pointerDownPos;
        pointerDownPos = null;
        const pType = e.pointerType || (down ? down.pointerType : lastPointer.pointerType) || "mouse";
        const isTouch = pType === "touch" || Boolean(down && down.pointerType === "touch");
        const movedDist = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 0;
        if (isTouch) {{
          lastPointer.inside = false;
          if (mode === "spotlight") clearSpotlight();
        }}
        if ((pType === "touch" || pType === "pen") && movedDist > 6 && (mode === "spotlight" || mode === "scratch")) {{
          suppressNextClick = true;
          if (mode === "spotlight") clearSpotlight();
        }}
      }});
      stage.addEventListener("pointercancel", (e) => {{
        pointerDownPos = null;
        if ((e.pointerType || lastPointer.pointerType) === "touch") {{
          lastPointer.inside = false;
        }}
        if (mode === "spotlight") clearSpotlight();
      }});
      stage.addEventListener("pointerleave", () => {{
        lastPointer.inside = false;
        clearSpotlight();
      }});
    }} else {{
      // Fallback for legacy iOS Safari without PointerEvent
      stage.addEventListener("touchstart", (e) => {{
        const t = e.touches && e.touches[0];
        if (!t) return;
        lastPointer = {{ x: t.clientX, y: t.clientY, inside: true, pointerType: "touch" }};
        pointerDownPos = {{ x: t.clientX, y: t.clientY, pointerType: "touch" }};
        suppressNextClick = false;
        if (mode === "spotlight" || mode === "scratch") {{
          e.preventDefault();
          updatePointer(t.clientX, t.clientY, "touch");
        }}
      }}, {{ passive: false }});
      stage.addEventListener("touchmove", (e) => {{
        const t = e.touches && e.touches[0];
        if (!t) return;
        lastPointer = {{ x: t.clientX, y: t.clientY, inside: true, pointerType: "touch" }};
        if (mode === "spotlight" || mode === "scratch") {{
          e.preventDefault();
          updatePointer(t.clientX, t.clientY, "touch");
        }}
      }}, {{ passive: false }});
      stage.addEventListener("touchend", () => {{
        pointerDownPos = null;
        lastPointer.inside = false;
        if (mode === "spotlight") clearSpotlight();
      }});
      stage.addEventListener("touchcancel", () => {{
        pointerDownPos = null;
        lastPointer.inside = false;
        if (mode === "spotlight") clearSpotlight();
      }});
      stage.addEventListener("mousemove", (e) => {{
        lastPointer = {{ x: e.clientX, y: e.clientY, inside: true, pointerType: "mouse" }};
        if (mode === "spotlight" || mode === "scratch") {{
          updatePointer(e.clientX, e.clientY, "mouse");
        }}
      }});
      stage.addEventListener("mouseleave", () => {{
        lastPointer.inside = false;
        clearSpotlight();
      }});
    }}

    window.addEventListener("scroll", () => {{
      if (mode === "spotlight" && lastPointer.inside) {{
        updatePointer(lastPointer.x, lastPointer.y, lastPointer.pointerType);
      }}
    }}, {{ passive: true }});

    function toggleGloss(unit) {{
      const tray = unit.querySelector(".gloss-tray");
      if (!tray.hidden) {{
        tray.hidden = true;
        return;
      }}
      const tokens = DATA.glosses[unit.dataset.seq] || [];
      if (!tokens.length) {{
        tray.innerHTML = '<span class="muted">该句无缓存离线词注。</span>';
      }} else if (!tray.dataset.built) {{
        const frag = document.createDocumentFragment();
        for (const tok of tokens) {{
          const span = document.createElement("span");
          span.className = "g-tok" + (tok.source === "glossary" ? " is-glossary" : "");
          const en = document.createElement("span");
          en.className = "g-en";
          en.textContent = tok.word;
          span.appendChild(en);
          if (!tok.is_punctuation && tok.zh) {{
            const zh = document.createElement("span");
            zh.className = "g-zh";
            zh.textContent = tok.zh;
            span.appendChild(zh);
          }}
          frag.appendChild(span);
        }}
        tray.appendChild(frag);
        tray.dataset.built = "1";
      }}
      tray.hidden = false;
    }}

    // Single-click -> Mode 1, Double-click -> Mode 2, Mode 3 tap -> interlinear gloss
    let clickTimer = null;
    stage.addEventListener("click", (e) => {{
      if (suppressNextClick) {{
        suppressNextClick = false;
        return;
      }}
      const unit = e.target.closest(".sentence-unit");
      if (mode === "gloss" && unit) {{
        toggleGloss(unit);
        return;
      }}
      const clickPointerType = e.pointerType || lastPointer.pointerType || "mouse";
      if (clickTimer) {{
        clearTimeout(clickTimer);
        clickTimer = null;
        setMode(mode === "scratch" ? "browse" : "scratch");
        if (mode === "scratch") {{
          updatePointer(e.clientX, e.clientY, clickPointerType);
        }}
      }} else {{
        clickTimer = setTimeout(() => {{
          clickTimer = null;
          setMode(mode === "spotlight" ? "browse" : "spotlight");
          if (mode === "spotlight" && clickPointerType !== "touch") {{
            updatePointer(e.clientX, e.clientY, clickPointerType);
          }}
        }}, 230);
      }}
    }});
  </script>
</body>
</html>
"""

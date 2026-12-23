"""Tests for iPad touch spotlight upward offset in offline single-file HTML export."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, build_settings
from app.main import create_app


@pytest.fixture()
def isolated_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> TestClient:
    """Create an isolated FastAPI TestClient without touching real data or Zotero."""
    for env_key in (
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_PROVIDER",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_LLM_AVAILABLE_MODELS",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_KEY_REF",
    ):
        monkeypatch.delenv(env_key, raising=False)

    dist_dir = tmp_path / "frontend_dist"
    dist_dir.mkdir(parents=True, exist_ok=True)
    (dist_dir / "index.html").write_text("<html><body>SPA</body></html>", encoding="utf-8")

    mock_env = tmp_path / "empty.env"
    mock_env.write_text("", encoding="utf-8")

    settings: Settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "workspace_exchange",
        db_path=tmp_path / "data" / "paper_lens.db",
        frontend_dist_dir=dist_dir,
        zotero_dir=tmp_path / "zotero_unused",
        env_file=mock_env,
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=False)
    with TestClient(app) as client:
        yield client


def _export_sample_offline_html(client: TestClient) -> str:
    load_resp = client.post("/api/papers/load-sample")
    assert load_resp.status_code == 200
    paper_id = load_resp.json()["paper"]["id"]

    tr_resp = client.post(f"/api/papers/{paper_id}/apply-sample-translation")
    assert tr_resp.status_code == 200

    html_resp = client.get(f"/api/papers/{paper_id}/export-offline-html")
    assert html_resp.status_code == 200
    assert "text/html" in html_resp.headers["content-type"]
    return html_resp.text


def _extract_inline_script(html_doc: str) -> str:
    match = re.search(r"<script>(.*?)</script>", html_doc, flags=re.DOTALL)
    assert match is not None, "Offline HTML must contain an inline <script> block"
    return match.group(1)


def _extract_inline_style(html_doc: str) -> str:
    match = re.search(r"<style>(.*?)</style>", html_doc, flags=re.DOTALL)
    assert match is not None, "Offline HTML must contain an inline <style> block"
    return match.group(1)


def test_offline_html_structure_and_template_escaping(isolated_client: TestClient) -> None:
    """Verify exported HTML is structurally complete with zero unescaped f-string braces."""
    body = _export_sample_offline_html(isolated_client)

    assert body.startswith("<!DOCTYPE html>")
    assert "<html " in body and "</html>" in body
    assert "<head>" in body and "</head>" in body
    assert "<body>" in body and "</body>" in body
    assert 'id="veilRing"' in body
    assert 'class="spotlight-veil-ring"' in body

    style = _extract_inline_style(body)
    script = _extract_inline_script(body)
    script_without_data = re.sub(r"const DATA = .*?;\n", "", script, count=1)

    # No double-brace f-string escaping bugs leaked into CSS or JS code
    assert "{{" not in style
    assert "}}" not in style
    assert "{{" not in script_without_data
    assert "}}" not in script_without_data

    assert ".spotlight-veil-ring {" in style
    assert ".spotlight-veil-ring.is-visible { opacity: 1; }" in style


def test_offline_html_touch_spotlight_offset_and_mode_isolation(
    isolated_client: TestClient,
) -> None:
    """Verify touch-only 56-72px spotlight offset, veil ring sync, and zero scratch offset."""
    body = _export_sample_offline_html(isolated_client)
    script = _extract_inline_script(body)

    # Offset bounds & pointerType guard
    assert "const TOUCH_SPOTLIGHT_OFFSET_MIN_PX = 56;" in script
    assert "const TOUCH_SPOTLIGHT_OFFSET_MAX_PX = 72;" in script
    assert "function getTouchSpotlightOffsetY(pointerType, r)" in script
    assert 'if (pointerType !== "touch") return 0;' in script
    assert "function applyTouchSpotlightOffset(clientX, clientY, pointerType, r, minTop)" in script

    # Spotlight applies effective coordinates to both mask vars and misty veil ring
    spotlight_section = re.search(
        r'if \(mode === "spotlight"\)(.*?)else if \(mode === "scratch"\)',
        script,
        flags=re.DOTALL,
    )
    assert spotlight_section is not None
    spotlight_code = spotlight_section.group(1)
    assert "applyTouchSpotlightOffset(clientX, clientY, pType, radius, minTop)" in spotlight_code
    assert 'layer.style.setProperty("--spot-x", (effX - rect.left)' in spotlight_code
    assert 'layer.style.setProperty("--spot-y", (effY - rect.top)' in spotlight_code
    assert "veilRing.style.transform" in spotlight_code
    assert "(effX - half)" in spotlight_code
    assert "(effY - half)" in spotlight_code

    # Scratch mode must NEVER apply touch offset (must keep exact raw clientX/clientY)
    scratch_section = re.search(
        r'else if \(mode === "scratch"\)(.*?)\n    \}\n',
        script,
        flags=re.DOTALL,
    )
    assert scratch_section is not None
    scratch_code = scratch_section.group(1)
    assert "applyTouchSpotlightOffset" not in scratch_code
    assert "getTouchSpotlightOffsetY" not in scratch_code
    assert "effX" not in scratch_code
    assert "effY" not in scratch_code
    assert "clientX + brushR" in scratch_code
    assert "clientY + brushR" in scratch_code

    # Both PointerEvent and legacy TouchEvent fallback paths exist and clean up on lift/cancel
    for event_name in (
        "pointerdown",
        "pointermove",
        "pointerup",
        "pointercancel",
        "pointerleave",
        "touchstart",
        "touchmove",
        "touchend",
        "touchcancel",
    ):
        assert f'"{event_name}"' in script

    # Touch pointerup must clear spotlight unconditionally (even when movedDist <= 6 stationary peek)
    pointerup_section = re.search(
        r'stage\.addEventListener\("pointerup",\s*\(e\)\s*=>\s*\{(.*?)\n      \}\);',
        script,
        flags=re.DOTALL,
    )
    assert pointerup_section is not None
    pointerup_code = pointerup_section.group(1)
    assert 'if (isTouch)' in pointerup_code
    assert 'lastPointer.inside = false;' in pointerup_code
    assert 'if (mode === "spotlight") clearSpotlight();' in pointerup_code

    # Single-click entering spotlight must NOT paint a static ghost spotlight for touch
    click_section = re.search(
        r'stage\.addEventListener\("click",\s*\(e\)\s*=>\s*\{(.*?)\n    \}\);',
        script,
        flags=re.DOTALL,
    )
    assert click_section is not None
    click_code = click_section.group(1)
    assert 'if (mode === "spotlight" && clickPointerType !== "touch")' in click_code


def test_offline_html_touch_lift_and_tap_no_ghost_runtime(isolated_client: TestClient) -> None:
    """Execute the full exported offline script in a minimal DOM mock to prove zero touch ghosts."""
    node_bin = shutil.which("node")
    if not node_bin:
        pytest.skip("Node.js not available in PATH")

    body = _export_sample_offline_html(isolated_client)
    script = _extract_inline_script(body)

    sim_js = r"""
const fs = require("fs");
const vm = require("vm");
const payload = JSON.parse(fs.readFileSync(0, "utf8"));

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return Boolean(force);
    },
    contains: (c) => set.has(c),
    values: () => Array.from(set),
  };
}

function makeStyle() {
  const map = {};
  return {
    transform: "",
    setProperty: (k, v) => { map[k] = String(v); },
    getPropertyValue: (k) => map[k] || "",
    removeProperty: (k) => { delete map[k]; },
    _map: map,
  };
}

function makeEmitter() {
  const listeners = {};
  return {
    addEventListener: (type, fn) => {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    dispatch: (type, ev) => {
      for (const fn of (listeners[type] || [])) fn(ev);
    },
  };
}

const stageEm = makeEmitter();
const stage = {
  classList: makeClassList(["stage"]),
  addEventListener: stageEm.addEventListener,
  dispatch: stageEm.dispatch,
};
const veilRing = { classList: makeClassList(["spotlight-veil-ring"]), style: makeStyle() };
const topbarEl = { getBoundingClientRect: () => ({ top: 0, left: 0, right: 800, bottom: 50, width: 800, height: 50 }) };
const radiusInput = { value: "60", addEventListener: () => {} };
const radiusValue = { textContent: "60px" };
const resetBtn = { addEventListener: () => {} };
const notesBtn = { addEventListener: () => {} };
const closeNotesBtn = { addEventListener: () => {} };
const notesDrawer = { classList: makeClassList(["notes-drawer"]) };

const modeButtons = ["browse", "spotlight", "scratch", "gloss"].map((m) => {
  const em = makeEmitter();
  return {
    dataset: { mode: m },
    classList: makeClassList(m === "browse" ? ["active"] : []),
    addEventListener: em.addEventListener,
    click: () => em.dispatch("click", {}),
  };
});

const layerEn = {
  style: makeStyle(),
  getBoundingClientRect: () => ({ top: 200, left: 100, right: 700, bottom: 320, width: 600, height: 120 }),
};
const dualStack = {
  getBoundingClientRect: () => ({ top: 200, left: 100, right: 700, bottom: 320, width: 600, height: 120 }),
};
const unit1 = {
  dataset: { seq: "S001" },
  classList: makeClassList(["sentence-unit", "has-translation"]),
  querySelector: (sel) => (sel === ".layer-en" ? layerEn : sel === ".dual-stack" ? dualStack : { hidden: true }),
};

const timers = [];
let nextTimerId = 1;
const sandbox = {
  window: {
    PointerEvent: function PointerEvent() {},
    addEventListener: () => {},
  },
  document: {
    getElementById: (id) => ({
      stage,
      veilRing,
      radiusInput,
      radiusValue,
      resetBtn,
      notesBtn,
      closeNotesBtn,
      notesDrawer,
    }[id] || null),
    querySelector: (sel) => (sel === ".topbar" ? topbarEl : null),
    querySelectorAll: (sel) => {
      if (sel === ".seg button[data-mode]") return modeButtons;
      if (sel === ".sentence-unit") return [unit1];
      return [];
    },
  },
  localStorage: {
    getItem: () => null,
    setItem: () => {},
  },
  setTimeout: (fn) => {
    const id = nextTimerId++;
    timers.push({ id, fn });
    return id;
  },
  clearTimeout: (id) => {
    const idx = timers.findIndex((t) => t.id === id);
    if (idx >= 0) timers.splice(idx, 1);
  },
  Math,
  Number,
  Array,
  Set,
  Boolean,
  JSON,
};
sandbox.window.window = sandbox.window;

vm.runInNewContext(payload.fullScript, sandbox);

function flushTimers() {
  while (timers.length) {
    const t = timers.shift();
    t.fn();
  }
}

const dummyTarget = { closest: () => null };

// 1. Touch single-tap in browse mode -> enters spotlight with NO ghost ring or masked unit
stage.dispatch("pointerdown", { clientX: 300, clientY: 300, pointerType: "touch", target: dummyTarget });
stage.dispatch("pointerup", { clientX: 300, clientY: 300, pointerType: "touch", target: dummyTarget });
stage.dispatch("click", { clientX: 300, clientY: 300, pointerType: "touch", target: dummyTarget });
flushTimers();
const afterTouchTapEnter = {
  isSpotlightMode: stage.classList.contains("mode-spotlight"),
  unitMasked: unit1.classList.contains("spotlight-active"),
  veilVisible: veilRing.classList.contains("is-visible"),
};

// 2. Stationary touch press-and-peek (movedDist === 0) in spotlight mode -> shows offset spotlight, then clears IMMEDIATELY on pointerup
stage.dispatch("pointerdown", { clientX: 300, clientY: 300, pointerType: "touch", target: dummyTarget });
const duringTouchHold = {
  unitMasked: unit1.classList.contains("spotlight-active"),
  veilVisible: veilRing.classList.contains("is-visible"),
  spotX: layerEn.style.getPropertyValue("--spot-x"),
  spotY: layerEn.style.getPropertyValue("--spot-y"),
};
stage.dispatch("pointerup", { clientX: 300, clientY: 300, pointerType: "touch", target: dummyTarget });
const afterTouchStationaryLift = {
  unitMasked: unit1.classList.contains("spotlight-active"),
  veilVisible: veilRing.classList.contains("is-visible"),
};

// 3. Touch pointercancel in spotlight mode -> immediately clears spotlight
stage.dispatch("pointerdown", { clientX: 300, clientY: 300, pointerType: "touch", target: dummyTarget });
stage.dispatch("pointercancel", { clientX: 300, clientY: 300, pointerType: "touch", target: dummyTarget });
const afterTouchCancel = {
  unitMasked: unit1.classList.contains("spotlight-active"),
  veilVisible: veilRing.classList.contains("is-visible"),
};

// 4. Apple Pencil (pen) single-click in browse mode -> enters spotlight with exact 0px offset
modeButtons[0].click(); // back to browse
stage.dispatch("pointerdown", { clientX: 300, clientY: 260, pointerType: "pen", target: dummyTarget });
stage.dispatch("pointerup", { clientX: 300, clientY: 260, pointerType: "pen", target: dummyTarget });
stage.dispatch("click", { clientX: 300, clientY: 260, pointerType: "pen", target: dummyTarget });
flushTimers();
const afterPenClickEnter = {
  isSpotlightMode: stage.classList.contains("mode-spotlight"),
  unitMasked: unit1.classList.contains("spotlight-active"),
  veilVisible: veilRing.classList.contains("is-visible"),
  spotX: layerEn.style.getPropertyValue("--spot-x"),
  spotY: layerEn.style.getPropertyValue("--spot-y"),
};

console.log(JSON.stringify({
  afterTouchTapEnter,
  duringTouchHold,
  afterTouchStationaryLift,
  afterTouchCancel,
  afterPenClickEnter,
}));
"""

    proc = subprocess.run(
        [node_bin, "-e", sim_js],
        input=json.dumps({"fullScript": script}),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    res = json.loads(proc.stdout)

    # Touch single-tap enters spotlight cleanly with zero ghost
    assert res["afterTouchTapEnter"] == {
        "isSpotlightMode": True,
        "unitMasked": False,
        "veilVisible": False,
    }

    # Stationary touch press-and-peek offsets spotlight up by 62px (y=300-62=238 -> spotY=238-200=38.0px)
    assert res["duringTouchHold"] == {
        "unitMasked": True,
        "veilVisible": True,
        "spotX": "200.0px",
        "spotY": "38.0px",
    }

    # Lifting finger immediately clears spotlight with zero ghost
    assert res["afterTouchStationaryLift"] == {
        "unitMasked": False,
        "veilVisible": False,
    }

    # pointercancel immediately clears spotlight with zero ghost
    assert res["afterTouchCancel"] == {
        "unitMasked": False,
        "veilVisible": False,
    }

    # Apple Pencil single-click enters spotlight immediately at exact 0px offset (y=260-200=60.0px)
    assert res["afterPenClickEnter"] == {
        "isSpotlightMode": True,
        "unitMasked": True,
        "veilVisible": True,
        "spotX": "200.0px",
        "spotY": "60.0px",
    }


def test_offline_html_inline_js_syntax_and_offset_runtime(isolated_client: TestClient) -> None:
    """Validate full inline JS parses cleanly and produces exact 56-72px touch / 0px pen & mouse offsets."""
    node_bin = shutil.which("node")
    if not node_bin:
        pytest.skip("Node.js not available in PATH")

    body = _export_sample_offline_html(isolated_client)
    script = _extract_inline_script(body)

    # Extract only the pure offset constants + functions to execute in an isolated VM
    helper_match = re.search(
        r"(const TOUCH_SPOTLIGHT_OFFSET_MIN_PX = 56;.*?function applyTouchSpotlightOffset\(.*?\n    \})",
        script,
        flags=re.DOTALL,
    )
    assert helper_match is not None
    helper_code = helper_match.group(1)

    verifier_js = r"""
const fs = require("fs");
const vm = require("vm");
const payload = JSON.parse(fs.readFileSync(0, "utf8"));
const fullScript = payload.fullScript;
const helperScript = payload.helperScript;

// 1. Parse full inline script to guarantee zero JS syntax errors
new vm.Script(fullScript);

// 2. Execute extracted offset helpers and test exact outputs
const sandbox = {};
vm.runInNewContext(
  helperScript + "\nthis.__exports = { getTouchSpotlightOffsetY, applyTouchSpotlightOffset };",
  sandbox
);
const { getTouchSpotlightOffsetY, applyTouchSpotlightOffset } = sandbox.__exports;

const radii = [8, 12, 20, 60, 100, 120, 160, 200, 260];
const results = {
  touchOffsets: {},
  penOffsets: {},
  mouseOffsets: {},
  applied: {
    touchMid: applyTouchSpotlightOffset(240, 300, "touch", 60, 8),
    touchClampedDefault: applyTouchSpotlightOffset(240, 30, "touch", 60),
    touchClampedCustom: applyTouchSpotlightOffset(240, 80, "touch", 60, 64),
    penNearTop: applyTouchSpotlightOffset(240, 3, "pen", 60, 64),
    mouseNearTop: applyTouchSpotlightOffset(240, 3, "mouse", 60, 64),
  },
};

for (const r of radii) {
  results.touchOffsets[r] = getTouchSpotlightOffsetY("touch", r);
  results.penOffsets[r] = getTouchSpotlightOffsetY("pen", r);
  results.mouseOffsets[r] = getTouchSpotlightOffsetY("mouse", r);
}

console.log(JSON.stringify(results));
"""

    proc = subprocess.run(
        [node_bin, "-e", verifier_js],
        input=json.dumps({"fullScript": script, "helperScript": helper_code}),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    data = json.loads(proc.stdout)

    # Touch offsets strictly within [56, 72] and smoothly increasing with radius
    prev = 0
    for r_str, val in data["touchOffsets"].items():
        assert 56 <= val <= 72, f"radius={r_str} produced out-of-range offset {val}"
        assert val >= prev, f"offset should be monotonic, got {val} < {prev} at radius={r_str}"
        prev = val
    assert data["touchOffsets"]["60"] == 62
    assert data["touchOffsets"]["160"] == 72
    assert data["touchOffsets"]["260"] == 72

    # Apple Pencil (pen) and mouse strictly return 0 across all radii
    for r_str, val in data["penOffsets"].items():
        assert val == 0, f"pen offset must be 0 at radius={r_str}, got {val}"
    for r_str, val in data["mouseOffsets"].items():
        assert val == 0, f"mouse offset must be 0 at radius={r_str}, got {val}"

    # Coordinate application & top-edge clamping checks
    assert data["applied"]["touchMid"] == {"x": 240, "y": 238, "offsetY": 62}
    assert data["applied"]["touchClampedDefault"] == {"x": 240, "y": 8, "offsetY": 62}
    assert data["applied"]["touchClampedCustom"] == {"x": 240, "y": 64, "offsetY": 62}
    assert data["applied"]["penNearTop"] == {"x": 240, "y": 3, "offsetY": 0}
    assert data["applied"]["mouseNearTop"] == {"x": 240, "y": 3, "offsetY": 0}

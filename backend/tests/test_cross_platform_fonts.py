"""Regression tests for cross-platform Unicode font resolution and sample PDF generation."""

from __future__ import annotations

from pathlib import Path

import pymupdf
import pytest

from app.parser.sample_paper import ensure_sample_pdf
from app.utils import fonts


def _no_system_fonts(monkeypatch: pytest.MonkeyPatch) -> None:
    """Simulate a bare Linux container with no Windows, Linux, or macOS system fonts."""
    empty_candidates: dict[fonts.FontRole, tuple[Path, ...]] = {
        "serif": (Path("/nonexistent/times.ttf"),),
        "sans": (Path("/nonexistent/arial.ttf"),),
        "bold": (Path("/nonexistent/arialbd.ttf"),),
    }
    monkeypatch.setattr(fonts, "_SYSTEM_FONT_CANDIDATES", empty_candidates)


def test_sample_pdf_preserves_math_symbols_without_system_fonts(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _no_system_fonts(monkeypatch)
    assert fonts.resolve_system_font_path("serif", "φλπ√") is None
    assert fonts.resolve_system_font_path("sans", "φλπ√") is None
    assert fonts.resolve_system_font_path("bold", "φλπ√") is None

    pdf_path = ensure_sample_pdf(tmp_path / "samples", force_regenerate=True)
    assert pdf_path.is_file()

    doc = pymupdf.open(str(pdf_path))
    try:
        full_text = "\n".join(page.get_text("text") for page in doc)
    finally:
        doc.close()

    assert "?" not in full_text, f"Unexpected replacement '?' in sample PDF text: {full_text}"
    for symbol in ("φ", "λ", "π", "√", "²"):
        assert symbol in full_text, f"Missing symbol {symbol!r} in sample PDF text"


def test_unicode_symbols_including_white_bullet_survive_without_system_fonts(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _no_system_fonts(monkeypatch)
    sample_line = "φ(r, λ) = -(2π / λ) · (√(r² + f²) - f) | ω μ σ 12◦C 20°of 15ºfor 0.3–the user\u2019s"

    pdf_path = tmp_path / "unicode_fallback.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    fontname = fonts.register_unicode_font(
        page,
        alias="utf_body",
        role="sans",
        required_chars=sample_line,
    )
    page.insert_textbox(pymupdf.Rect(40, 60, 570, 140), sample_line, fontsize=10, fontname=fontname)
    doc.subset_fonts()
    doc.save(str(pdf_path), garbage=4, deflate=True)
    doc.close()

    doc2 = pymupdf.open(str(pdf_path))
    try:
        extracted = doc2[0].get_text("text")
    finally:
        doc2.close()

    assert "?" not in extracted
    assert "\x00" not in extracted
    for symbol in ("φ", "λ", "π", "√", "ω", "μ", "σ", "²", "◦", "°", "º", "–", "\u2019"):
        assert symbol in extracted, f"Missing symbol {symbol!r} in extracted text: {extracted!r}"

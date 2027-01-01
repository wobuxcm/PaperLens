"""Cross-platform Unicode font discovery and PyMuPDF registration helpers."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

import pymupdf

FontRole = Literal["serif", "sans", "bold"]

# Symbols used in the generated optics sample paper (formula Eq. 1, units, typography).
DEFAULT_SAMPLE_REQUIRED_CHARS = "φλπ√ωμ²σ·°º–’‘“”"

# Ordered cross-platform candidate font files per typographic role.
_SYSTEM_FONT_CANDIDATES: dict[FontRole, tuple[Path, ...]] = {
    "serif": (
        # Windows
        Path("C:/Windows/Fonts/times.ttf"),
        Path("C:/Windows/Fonts/georgia.ttf"),
        # Linux (Debian/Ubuntu, RHEL/Fedora, Arch)
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"),
        Path("/usr/share/fonts/dejavu/DejaVuSerif.ttf"),
        Path("/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf"),
        Path("/usr/share/fonts/truetype/liberation2/LiberationSerif-Regular.ttf"),
        Path("/usr/share/fonts/liberation/LiberationSerif-Regular.ttf"),
        Path("/usr/share/fonts/truetype/noto/NotoSerif-Regular.ttf"),
        Path("/usr/share/fonts/noto/NotoSerif-Regular.ttf"),
        Path("/usr/share/fonts/truetype/freefont/FreeSerif.ttf"),
        Path("/usr/share/fonts/freefont/FreeSerif.ttf"),
        # macOS
        Path("/System/Library/Fonts/Supplemental/Times New Roman.ttf"),
        Path("/Library/Fonts/Times New Roman.ttf"),
        Path("/System/Library/Fonts/Supplemental/Georgia.ttf"),
    ),
    "sans": (
        # Windows
        Path("C:/Windows/Fonts/arial.ttf"),
        Path("C:/Windows/Fonts/segoeui.ttf"),
        # Linux
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"),
        Path("/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf"),
        Path("/usr/share/fonts/liberation/LiberationSans-Regular.ttf"),
        Path("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"),
        Path("/usr/share/fonts/noto/NotoSans-Regular.ttf"),
        Path("/usr/share/fonts/truetype/freefont/FreeSans.ttf"),
        Path("/usr/share/fonts/freefont/FreeSans.ttf"),
        # macOS
        Path("/System/Library/Fonts/Supplemental/Arial.ttf"),
        Path("/Library/Fonts/Arial.ttf"),
        Path("/System/Library/Fonts/Supplemental/Helvetica.ttc"),
    ),
    "bold": (
        # Windows
        Path("C:/Windows/Fonts/arialbd.ttf"),
        Path("C:/Windows/Fonts/segoeuib.ttf"),
        # Linux
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
        Path("/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"),
        Path("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
        Path("/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf"),
        Path("/usr/share/fonts/liberation/LiberationSans-Bold.ttf"),
        Path("/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"),
        Path("/usr/share/fonts/noto/NotoSans-Bold.ttf"),
        Path("/usr/share/fonts/truetype/freefont/FreeSansBold.ttf"),
        Path("/usr/share/fonts/freefont/FreeSansBold.ttf"),
        # macOS
        Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
        Path("/Library/Fonts/Arial Bold.ttf"),
    ),
}

_BUILTIN_ROLE_FONTS: dict[FontRole, str] = {
    "serif": "tiro",
    "sans": "helv",
    "bold": "hebo",
}
_BUILTIN_WIDE_UNICODE_FALLBACK = "cjk"


def _required_codepoints(required_chars: str) -> tuple[int, ...]:
    """Return unique non-control/non-space codepoints to verify in candidate fonts."""
    return tuple(sorted({ord(ch) for ch in required_chars if ord(ch) > 0x20}))


def _font_covers_codepoints(font: pymupdf.Font, codepoints: tuple[int, ...]) -> bool:
    if not codepoints:
        return True
    return all(bool(font.has_glyph(cp)) for cp in codepoints)


def _missing_count(font: pymupdf.Font, codepoints: tuple[int, ...]) -> int:
    return sum(1 for cp in codepoints if not font.has_glyph(cp))


@lru_cache(maxsize=8)
def _get_builtin_font_data(builtin_name: str) -> tuple[pymupdf.Font, bytes | None]:
    """Load and cache one of PyMuPDF's embedded built-in fonts."""
    font = pymupdf.Font(builtin_name)
    buf = bytes(font.buffer) if font.buffer else None
    return font, buf


def resolve_system_font_path(role: FontRole, required_chars: str = "") -> Path | None:
    """Return the first existing system font for *role* covering *required_chars*."""
    codepoints = _required_codepoints(required_chars)
    for path in _SYSTEM_FONT_CANDIDATES[role]:
        if not path.is_file():
            continue
        if not codepoints:
            return path
        try:
            font = pymupdf.Font(fontfile=str(path))
        except Exception:
            continue
        if _font_covers_codepoints(font, codepoints):
            return path
    return None


def register_unicode_font(
    page: pymupdf.Page,
    *,
    alias: str,
    role: FontRole = "sans",
    required_chars: str = "",
) -> str:
    """Register a Unicode-capable font on *page* with zero-dependency built-in fallback.

    Resolution order:
    1. First matching system TrueType/OpenType font for *role* covering *required_chars*.
    2. PyMuPDF built-in font buffer for *role* (``tiro`` / ``helv`` / ``hebo``) embedded
       as a Unicode CID font via ``insert_font(fontbuffer=...)``.
    3. PyMuPDF built-in wide Unicode font buffer (``cjk`` / Droid Sans Fallback Regular),
       which covers symbols missing from Base-14 such as white bullet ``◦`` (U+25E6).
    """
    codepoints = _required_codepoints(required_chars)

    sys_path = resolve_system_font_path(role, required_chars)
    if sys_path is not None:
        try:
            page.insert_font(fontname=alias, fontfile=str(sys_path))
            return alias
        except Exception:
            pass

    builtin_name = _BUILTIN_ROLE_FONTS[role]
    best_font_buf: bytes | None = None
    best_missing = len(codepoints) + 1

    for candidate_name in (builtin_name, _BUILTIN_WIDE_UNICODE_FALLBACK):
        try:
            font, buf = _get_builtin_font_data(candidate_name)
        except Exception:
            continue
        if not buf:
            continue
        missing = _missing_count(font, codepoints)
        if missing == 0:
            page.insert_font(fontname=alias, fontbuffer=buf)
            return alias
        if missing < best_missing:
            best_missing = missing
            best_font_buf = buf

    if best_font_buf is not None:
        page.insert_font(fontname=alias, fontbuffer=best_font_buf)
        return alias

    return builtin_name


def register_unicode_fonts(
    page: pymupdf.Page,
    *,
    required_chars: str = DEFAULT_SAMPLE_REQUIRED_CHARS,
) -> dict[str, str]:
    """Register serif, sans, and bold Unicode fonts on *page* for PDF generation."""
    return {
        "serif": register_unicode_font(page, alias="utf_serif", role="serif", required_chars=required_chars),
        "sans": register_unicode_font(page, alias="utf_sans", role="sans", required_chars=required_chars),
        "bold": register_unicode_font(page, alias="utf_bold", role="bold", required_chars=required_chars),
    }

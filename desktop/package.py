"""Build a portable Windows folder from an allowlist. Never collect a user's library."""
from __future__ import annotations

import argparse
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def release_files():
    core = [
        "PaperLens.exe", "启动看论文工具.bat", "启动看论文工具-iPad局域网版.bat", "start_paper_lens.ps1",
        "README.md", "README.en.md", "LICENSE", "使用说明.md", ".gitignore",
        "backend/.env.example", "backend/desktop_server.py", "backend/pyproject.toml", "backend/uv.lock", "backend/.python-version",
        "desktop/PaperLens.cs", "desktop/WindowsOcr.cs", "desktop/build.ps1", "desktop/build-ocr.ps1",
        "desktop/prepare-runtime.ps1", "desktop/package.py", "desktop/bin/WindowsOcr.exe",
        "frontend/package.json", "frontend/package-lock.json", "frontend/tsconfig.json",
        "frontend/vite.config.ts", "frontend/index.html", "frontend/public/manifest.json",
    ]
    interpreter = next((p for p in (ROOT/".runtime/python").glob("cpython-3.13.*-windows-x86_64-none")
                        if (p/"python.exe").is_file() and not p.is_junction()), None)
    if interpreter is None:
        raise SystemExit("Run desktop/prepare-runtime.ps1 before packaging.")
    required = [ROOT/"frontend/dist/index.html", ROOT/".runtime/venv/Lib/site-packages/fastapi/__init__.py",
                ROOT/"frontend/dist/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap"]
    for path in required:
        if not path.is_file():
            raise SystemExit(f"Missing {path}. Build the frontend and runtime first.")
    for file in core:
        yield ROOT / file, file
    folders = ["backend/app","backend/tests","frontend/src","frontend/public/assets","frontend/dist",
               ".runtime/venv/Lib/site-packages", interpreter.relative_to(ROOT).as_posix()]
    for folder in folders:
        for file in sorted((ROOT/folder).rglob("*")):
            if not file.is_file() or file.is_symlink() or not file.resolve().is_relative_to(ROOT):
                continue
            rel = file.relative_to(ROOT)
            if "__pycache__" in rel.parts or file.suffix in {".pyc", ".pyo", ".env", ".pdf", ".sqlite", ".db", ".log"}:
                continue
            if file.name in {".env", ".credentials.yaml", "direct_url.json", "pyvenv.cfg"}:
                continue
            yield file, rel.as_posix()
    # Keep the local resource licences with the bundled production build.
    node_modules = ROOT/"frontend/node_modules"
    production = json.loads((ROOT/"frontend/package-lock.json").read_text(encoding="utf-8"))
    for name, item in production["packages"].items():
        if not name.startswith("node_modules/") or item.get("dev") or item.get("optional"):
            continue
        module = name.removeprefix("node_modules/")
        for licence in (node_modules/module).glob("LICENSE*"):
            if licence.is_file():
                yield licence, "licenses/frontend/"+module+"/"+licence.name


def build(target: Path) -> None:
    if target.suffix != ".zip" or target.name == "看论文工具.zip":
        raise SystemExit("Choose a dedicated .zip output file.")
    files = list(release_files())
    paths = {name for _,name in files}
    assert len(paths)==len(files)
    assert not any(
        name.startswith(("data/", "workspace_exchange/", ".work/", "backend/.venv/"))
        or (name.startswith("backend/.env") and name != "backend/.env.example")
        or Path(name).name in {".env", "HANDOFF.md", "验收说明.md"}
        or (Path(name).name.startswith("PaperLens-") and Path(name).suffix == ".zip")
        or ".." in Path(name).parts
        for name in paths
    )
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=5) as out:
        for item, relative in files:
            out.write(item, "PaperLens/"+relative)
    with zipfile.ZipFile(target) as check:
        bad = check.testzip()
        if bad:
            raise RuntimeError(f"Archive validation failed at {bad}")
    print(f"Ready: {target.name}, {len(files)} files, {target.stat().st_size/(1024*1024):.1f} MiB")


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT/"PaperLens-Windows-x64.zip")
    build(parser.parse_args().output.resolve())

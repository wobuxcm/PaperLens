"""On-demand recognition from the displayed page, with no changes until confirmation."""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
from pathlib import Path

from starlette.concurrency import run_in_threadpool

from app.config import PROJECT_ROOT
from app.parser.references import render_page_crop_png
from app.research_models import RecognitionResult, RecognizeRequest
from app.schemas import ApiConfig
from app.services.reading_assistant import complete

OCR_HELPER = PROJECT_ROOT / "desktop" / "bin" / "WindowsOcr.exe"


def windows_languages() -> list[str]:
    if os.name != "nt" or not OCR_HELPER.is_file():
        return []
    try:
        proc = subprocess.run([str(OCR_HELPER)], capture_output=True,
            timeout=10, creationflags=subprocess.CREATE_NO_WINDOW, check=True)
        return [v for v in proc.stdout.decode("utf-8-sig").splitlines() if v in {"zh-Hans-CN", "en-US"}]
    except (OSError, subprocess.SubprocessError):
        return []


def run_ocr(image: bytes, folder: Path, language: str) -> str:
    if os.name != "nt" or not OCR_HELPER.is_file():
        raise ValueError("未找到 Windows OCR 组件。可用视觉模型识别，或粘贴手工校对的结果。")
    with tempfile.TemporaryDirectory(prefix="reader-ocr-", dir=folder) as staging:
        path = Path(staging) / "page.png"
        path.write_bytes(image)
        try:
            proc = subprocess.run([str(OCR_HELPER), str(path), language], capture_output=True,
                                  timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
        except subprocess.TimeoutExpired as exc:
            raise ValueError("本机识别超时，请改为框选较小区域。") from exc
        except OSError as exc:
            raise ValueError("无法启动 Windows OCR 组件。") from exc
    if proc.returncode == 2:
        raise ValueError(f"电脑尚未安装 {language} 的 OCR 语言包。")
    if proc.returncode:
        raise ValueError("本机识别失败，请检查 Windows OCR 语言包或更换识别方式。")
    result = proc.stdout.decode("utf-8-sig", errors="replace").strip().replace("\r\n", "\n")
    if language == "zh-Hans-CN":
        result = re.sub(r"(?<=[\u4e00-\u9fff]) +(?=[\u4e00-\u9fff，。；：！？])", "", result)
    if not result:
        raise ValueError("选区中没有识别到文字，请改选区域、语言或视觉模型。")
    return result


async def recognize(pdf: Path, folder: Path, body: RecognizeRequest, model: ApiConfig | None) -> RecognitionResult:
    if body.method == "windows":
        png = await run_in_threadpool(render_page_crop_png, pdf, body.page_num, *body.bbox, dpi=220)
        text = await run_in_threadpool(run_ocr, png, folder, body.language)
        return RecognitionResult(content=text, method="windows")
    if not model:
        raise ValueError("请先配置支持图片输入的模型。")
    prompts = {
        "text": "按实际阅读顺序逐字转录选区正文。分栏先左后右，修复跨行连字符，按段落空行分隔，保留原语言。",
        "formula": r"将数学公式转成可直接排版的 LaTeX，保留上下标、希腊字母、分式、矩阵和编号。多行用 aligned。不要包裹 $ 或代码围栏。",
        "table": "仅输出标准 Markdown 表格，保持原始行列、全部表头、单位和数值，空单元格留空。",
    }
    system_prompt = "你是精确的学术转录工具。只输出转录内容，不解释、不补写，无法辨认的部分以 [?] 标注。"
    if body.image_data_url:
        text = await complete(
            model,
            system_prompt,
            prompts[body.kind],
            image_data_url=body.image_data_url,
            max_tokens=5000,
        )
    else:
        png = await run_in_threadpool(render_page_crop_png, pdf, body.page_num, *body.bbox, dpi=220)
        text = await complete(
            model,
            system_prompt,
            prompts[body.kind],
            image=png,
            max_tokens=5000,
        )
    text = re.sub(r"^\s*```(?:markdown|md|latex|tex)?\s*\n|\n```\s*$", "", text, flags=re.I).strip()
    if not text:
        raise ValueError("未收到有效识别结果。")
    return RecognitionResult(content=text, method="vision", model=model.model)

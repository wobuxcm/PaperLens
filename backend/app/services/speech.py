"""Speech-to-text transcription via OpenAI-compatible multimodal chat completions."""
from __future__ import annotations

import logging
from typing import Any

import httpx

from app.research_models import SpeechTranscribeRequest, SpeechTranscribeResponse
from app.schemas import ApiConfig
from app.services.reading_assistant import ResearchModelError
from app.translator.api_client import _normalize_completions_url, _post_completion

_logger = logging.getLogger(__name__)
_UNSUPPORTED_MESSAGE = "当前模型服务不支持云端语音转写，请检查 DashScope 配置或使用浏览器听写"
_ASR_MODEL_KEYWORDS = ("asr", "audio", "whisper")


def _resolve_asr_model(requested_model: str | None, default_asr_model: str) -> str:
    """Use an explicit ASR model if provided; otherwise fall back to ``default_asr_model``."""
    fallback = (default_asr_model or "qwen3-asr-flash").strip() or "qwen3-asr-flash"
    if requested_model:
        cleaned = requested_model.strip()
        lowered = cleaned.lower()
        if cleaned and any(keyword in lowered for keyword in _ASR_MODEL_KEYWORDS):
            return cleaned
    return fallback


def _extract_content_text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "".join(parts).strip()
    raise ValueError("Unexpected transcription content format")


async def transcribe_audio(
    config: ApiConfig,
    body: SpeechTranscribeRequest,
    *,
    default_asr_model: str = "qwen3-asr-flash",
) -> SpeechTranscribeResponse:
    """Transcribe a base64 audio data URL without logging audio payloads or credentials."""
    url = _normalize_completions_url(config.base_url)
    model_name = _resolve_asr_model(body.model, default_asr_model)

    messages: list[dict[str, Any]] = []
    if body.context_hint:
        messages.append(
            {
                "role": "system",
                "content": [
                    {
                        "type": "text",
                        "text": f"学术论文语境参考：{body.context_hint}",
                    }
                ],
            }
        )
    messages.append(
        {
            "role": "user",
            "content": [
                {
                    "type": "input_audio",
                    "input_audio": {"data": body.audio_data_url},
                }
            ],
        }
    )

    payload: dict[str, Any] = {
        "model": model_name,
        "messages": messages,
    }
    if body.language:
        payload["asr_options"] = {"language": body.language}

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=12.0)) as client:
            response = await _post_completion(
                client,
                url,
                {"Authorization": f"Bearer {config.api_key}"},
                payload,
            )
            if response.status_code in (400, 404, 422):
                raise ResearchModelError(_UNSUPPORTED_MESSAGE)
            if response.status_code >= 400:
                raise ResearchModelError(
                    f"语音转写服务返回 HTTP {response.status_code}，请稍后重试或检查 API 配置。"
                )
            choice = response.json()["choices"][0]
            text = _extract_content_text(choice["message"]["content"])
            mime_header = body.audio_data_url.split(";", 1)[0].removeprefix("data:")
            _logger.info(
                "speech transcribe ok model=%s mime=%s data_len=%d text_len=%d",
                model_name,
                mime_header,
                len(body.audio_data_url),
                len(text),
            )
            return SpeechTranscribeResponse(text=text, model=model_name)
    except ResearchModelError:
        raise
    except httpx.TimeoutException as exc:
        raise ResearchModelError("语音转写响应超时，请缩短录音或使用浏览器听写。") from exc
    except (httpx.HTTPError, ValueError, TypeError, IndexError, KeyError, AttributeError) as exc:
        raise ResearchModelError(
            "语音转写连接失败或返回格式不兼容，请检查 API 配置或使用浏览器听写。"
        ) from exc

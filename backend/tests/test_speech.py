"""Tests for speech-to-text transcription API and vision recognize image_data_url."""
from __future__ import annotations

import base64
import json
from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import build_settings, load_server_llm_config
from app.main import create_app
from app.services import visual as visual_service

TINY_WAV_B64 = base64.b64encode(b"RIFF\x24\x00\x00\x00WAVEfmt ").decode("ascii")
VALID_WAV_DATA_URL = f"data:audio/wav;base64,{TINY_WAV_B64}"
TINY_PNG_B64 = base64.b64encode(
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
    b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
).decode("ascii")
VALID_PNG_DATA_URL = f"data:image/png;base64,{TINY_PNG_B64}"


def _clear_llm_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in [
        "PAPERLENS_DB_PATH",
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_ASR_MODEL",
        "PAPERLENS_HOST",
        "PAPERLENS_SERVER_PASSWORD",
    ]:
        monkeypatch.delenv(key, raising=False)


@pytest.fixture()
def speech_workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _clear_llm_env(monkeypatch)
    monkeypatch.setenv("PAPERLENS_LLM_BASE_URL", "https://dashscope.invalid/compatible-mode/v1")
    monkeypatch.setenv("PAPERLENS_LLM_MODEL", "qwen3.8-flash")
    monkeypatch.setenv("PAPERLENS_LLM_API_KEY", "sk-test-secret-key-999")
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        zotero_dir=tmp_path / "zotero",
        env_file=tmp_path / "unused.env",
        host="127.0.0.1",
        db_path=tmp_path / "db" / "speech_test.db",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        with pymupdf.open() as doc:
            page = doc.new_page()
            page.insert_text((50, 60), "Optical Interferometry", fontsize=16, fontname="hebo")
            resp = client.post(
                "/api/papers/upload",
                files={"file": ("optics.pdf", doc.tobytes(), "application/pdf")},
            )
            paper_id = resp.raise_for_status().json()["paper"]["id"]
        yield client, settings, paper_id


def test_server_llm_config_asr_model_default_and_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _clear_llm_env(monkeypatch)
    cfg = load_server_llm_config(tmp_path / "missing.env")
    assert cfg.asr_model == "qwen3-asr-flash"

    monkeypatch.setenv("PAPERLENS_ASR_MODEL", "qwen3-asr-flash-realtime")
    cfg_override = load_server_llm_config(tmp_path / "missing.env")
    assert cfg_override.asr_model == "qwen3-asr-flash-realtime"


def test_speech_transcribe_wav_success_and_model_fallback(speech_workspace, monkeypatch):
    client, _settings, _paper_id = speech_workspace
    captured: list[httpx.Request] = []

    def mock_handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {"content": "这里推导了相位匹配条件"},
                        "finish_reason": "stop",
                    }
                ]
            },
        )

    real_client = httpx.AsyncClient

    def patched_client(**kwargs):
        kwargs.update(transport=httpx.MockTransport(mock_handler), trust_env=False)
        return real_client(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", patched_client)

    # Regular chat model name must NOT override default ASR model
    resp = client.post(
        "/api/speech/transcribe",
        json={
            "audio_data_url": VALID_WAV_DATA_URL,
            "language": "zh",
            "context_hint": "相位匹配条件 phase matching",
            "model": "qwen3.8-flash",
        },
    )
    assert resp.status_code == 200
    assert resp.json() == {"text": "这里推导了相位匹配条件", "model": "qwen3-asr-flash"}
    assert len(captured) == 1
    assert str(captured[0].url) == "https://dashscope.invalid/compatible-mode/v1/chat/completions"
    assert captured[0].headers["authorization"] == "Bearer sk-test-secret-key-999"
    sent = json.loads(captured[0].content)
    assert sent["model"] == "qwen3-asr-flash"
    assert sent["asr_options"] == {"language": "zh"}
    assert sent["messages"][0] == {
        "role": "system",
        "content": [{"type": "text", "text": "学术论文语境参考：相位匹配条件 phase matching"}],
    }
    assert sent["messages"][1] == {
        "role": "user",
        "content": [{"type": "input_audio", "input_audio": {"data": VALID_WAV_DATA_URL}}],
    }

    # Explicit ASR model name overrides default
    resp2 = client.post(
        "/api/speech/transcribe",
        json={
            "audio_data_url": VALID_WAV_DATA_URL,
            "model": "whisper-1",
        },
    )
    assert resp2.status_code == 200
    assert resp2.json()["model"] == "whisper-1"
    sent2 = json.loads(captured[1].content)
    assert sent2["model"] == "whisper-1"
    assert "asr_options" not in sent2
    assert len(sent2["messages"]) == 1


@pytest.mark.parametrize("status_code", [400, 404, 422])
def test_speech_transcribe_upstream_unsupported_returns_clear_error(
    speech_workspace, monkeypatch, status_code: int
):
    client, _settings, _paper_id = speech_workspace

    def mock_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, text="raw secret body sk-test-secret-key-999")

    real_client = httpx.AsyncClient

    def patched_client(**kwargs):
        kwargs.update(transport=httpx.MockTransport(mock_handler), trust_env=False)
        return real_client(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", patched_client)

    resp = client.post(
        "/api/speech/transcribe",
        json={"audio_data_url": VALID_WAV_DATA_URL},
    )
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert "当前模型服务不支持云端语音转写" in detail
    assert "sk-test-secret-key-999" not in detail
    assert "raw secret body" not in detail


def test_speech_transcribe_rejects_oversized_audio(speech_workspace):
    client, _settings, _paper_id = speech_workspace
    oversized_b64 = base64.b64encode(b"\x00" * (4 * 1024 * 1024 + 1)).decode("ascii")
    resp = client.post(
        "/api/speech/transcribe",
        json={"audio_data_url": f"data:audio/wav;base64,{oversized_b64}"},
    )
    assert resp.status_code == 422


@pytest.mark.parametrize(
    "bad_audio_url",
    [
        "",
        "https://evil.example/a.wav",
        "data:image/png;base64," + TINY_PNG_B64,
        "data:audio/flac;base64," + TINY_WAV_B64,
        "data:audio/x-wav;base64," + TINY_WAV_B64,
        "data:audio/wav;base64,",
        "data:audio/wav;base64,!!!invalid!!!",
        f"data:audio/wav;base64,{TINY_WAV_B64}\nextra",
    ],
)
def test_speech_transcribe_rejects_invalid_mime_and_data(speech_workspace, bad_audio_url: str):
    client, _settings, _paper_id = speech_workspace
    resp = client.post(
        "/api/speech/transcribe",
        json={"audio_data_url": bad_audio_url},
    )
    assert resp.status_code == 422


def test_speech_transcribe_requires_server_auth(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _clear_llm_env(monkeypatch)
    monkeypatch.setenv("PAPERLENS_SERVER_PASSWORD", "secret-pass-42")
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        zotero_dir=tmp_path / "zotero",
        env_file=tmp_path / "unused.env",
        host="127.0.0.1",
        db_path=tmp_path / "db" / "auth_speech.db",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        resp = client.post(
            "/api/speech/transcribe",
            json={"audio_data_url": VALID_WAV_DATA_URL},
        )
        assert resp.status_code == 401


def test_recognize_vision_with_image_data_url_skips_pdf_crop(speech_workspace, monkeypatch):
    client, _settings, paper_id = speech_workspace
    captured_calls: list[dict[str, object]] = []

    async def fake_complete(config, system, prompt, *, image=None, image_data_url=None, max_tokens=1500):
        captured_calls.append(
            {
                "model": config.model,
                "image": image,
                "image_data_url": image_data_url,
                "max_tokens": max_tokens,
            }
        )
        return r"```latex" + "\n" + r"\Delta \phi = \frac{2\pi}{\lambda} \Delta L" + "\n```"

    def forbidden_crop(*args, **kwargs):
        pytest.fail("image_data_url must skip PDF page cropping for vision recognize")

    monkeypatch.setattr(visual_service, "complete", fake_complete)
    monkeypatch.setattr(visual_service, "render_page_crop_png", forbidden_crop)

    resp = client.post(
        f"/api/papers/{paper_id}/recognize",
        json={
            "page_num": 1,
            "bbox": [0.1, 0.1, 0.6, 0.4],
            "kind": "formula",
            "method": "vision",
            "use_server_default": False,
            "base_url": "https://vision.invalid/v1",
            "api_key": "vision-test-key",
            "model": "qwen-vl-max",
            "image_data_url": VALID_PNG_DATA_URL,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["method"] == "vision"
    assert body["model"] == "qwen-vl-max"
    assert body["content"] == r"\Delta \phi = \frac{2\pi}{\lambda} \Delta L"
    assert len(captured_calls) == 1
    assert captured_calls[0]["image"] is None
    assert captured_calls[0]["image_data_url"] == VALID_PNG_DATA_URL


@pytest.mark.parametrize(
    "bad_image_url",
    [
        "https://evil.example/a.png",
        "data:image/svg+xml;base64,PHN2Zz4=",
        "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
        "data:image/png;base64,",
    ],
)
def test_recognize_rejects_invalid_image_data_url(speech_workspace, bad_image_url: str):
    client, _settings, paper_id = speech_workspace
    resp = client.post(
        f"/api/papers/{paper_id}/recognize",
        json={
            "page_num": 1,
            "bbox": [0.1, 0.1, 0.6, 0.4],
            "kind": "formula",
            "method": "vision",
            "image_data_url": bad_image_url,
        },
    )
    assert resp.status_code == 422

"""Tests for PaperLens ink stroke persistence, bulk operations, and /ask image_data_url."""
from __future__ import annotations

import base64
import json
from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.api import research_study as research_api
from app.config import build_settings
from app.main import create_app
from app.services import reading_assistant as assistant

TINY_PNG_B64 = base64.b64encode(
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
    b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
).decode("ascii")
VALID_PNG_DATA_URL = f"data:image/png;base64,{TINY_PNG_B64}"
VALID_JPEG_DATA_URL = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD="
VALID_WEBP_DATA_URL = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="


def _stroke(
    *,
    stroke_id: str | None = None,
    page_num: int = 1,
    layer: str = "pdf",
    tool: str = "pen",
    color: str = "#1d4ed8",
    width: float = 0.004,
    opacity: float = 0.9,
    points: list[list[float]] | None = None,
    bbox: list[float] | None = None,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "page_num": page_num,
        "layer": layer,
        "tool": tool,
        "color": color,
        "width": width,
        "opacity": opacity,
        "points": points if points is not None else [[0.1, 0.2, 0.5], [0.3, 0.4, 0.6]],
        "bbox": bbox if bbox is not None else [0.1, 0.2, 0.3, 0.4],
    }
    if stroke_id is not None:
        payload["id"] = stroke_id
    return payload


@pytest.fixture()
def ink_workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for key in [
        "PAPERLENS_DB_PATH",
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_HOST",
        "PAPERLENS_SERVER_PASSWORD",
    ]:
        monkeypatch.delenv(key, raising=False)
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        zotero_dir=tmp_path / "zotero",
        env_file=tmp_path / "unused.env",
        host="127.0.0.1",
        db_path=tmp_path / "db" / "ink_test.db",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        with pymupdf.open() as doc1:
            p1 = doc1.new_page()
            p1.insert_text((50, 60), "Quantum Waveguide Paper", fontsize=16, fontname="hebo")
            p1.insert_text(
                (50, 100),
                "The coupling constant (kappa) denotes evanescent mode overlap.",
                fontsize=11,
            )
            p2 = doc1.new_page()
            p2.insert_text((50, 60), "2. Derivation", fontsize=14, fontname="hebo")
            p2.insert_text((50, 100), "We measure 92.4% transmission efficiency.", fontsize=11)
            r1 = client.post(
                "/api/papers/upload",
                files={"file": ("waveguide.pdf", doc1.tobytes(), "application/pdf")},
            )
            paper_id = r1.raise_for_status().json()["paper"]["id"]

        with pymupdf.open() as doc2:
            p = doc2.new_page()
            p.insert_text((50, 60), "Second Paper", fontsize=16, fontname="hebo")
            r2 = client.post(
                "/api/papers/upload",
                files={"file": ("second.pdf", doc2.tobytes(), "application/pdf")},
            )
            other_paper_id = r2.raise_for_status().json()["paper"]["id"]

        yield client, app.state.db, paper_id, other_paper_id


def test_ink_crud_filtering_dot_stroke_and_cascade(ink_workspace):
    client, db, paper_id, other_paper_id = ink_workspace

    # Empty initially
    assert client.get(f"/api/papers/{paper_id}/ink").json() == []

    # Missing paper -> 404
    assert client.get("/api/papers/missing-id/ink").status_code == 404
    assert (
        client.post(
            "/api/papers/missing-id/ink", json={"strokes": [_stroke()]}
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/papers/missing-id/ink/bulk-delete", json={"page_num": 1}
        ).status_code
        == 404
    )

    # Batch create: explicit ID, auto-generated ID, dot stroke (x0==x1, y0==y1), both layers
    batch_resp = client.post(
        f"/api/papers/{paper_id}/ink",
        json={
            "strokes": [
                _stroke(stroke_id="stk_pdf_p1", page_num=1, layer="pdf", tool="pen", color="#dc2626"),
                _stroke(
                    page_num=1,
                    layer="scratchpad",
                    tool="highlighter",
                    color="#facc15",
                    width=0.02,
                    opacity=0.35,
                    points=[[0.5, 0.5, 0.5]],
                    bbox=[0.5, 0.5, 0.5, 0.5],
                ),
                _stroke(stroke_id="stk_pdf_p2", page_num=2, layer="pdf", tool="pen"),
            ]
        },
    )
    assert batch_resp.status_code == 200
    created = batch_resp.json()
    assert len(created) == 3
    assert created[0]["id"] == "stk_pdf_p1"
    assert created[0]["paper_id"] == paper_id
    assert created[0]["color"] == "#dc2626"
    assert len(created[1]["id"]) == 32  # uuid4 hex
    assert created[1]["bbox"] == [0.5, 0.5, 0.5, 0.5]
    assert created[1]["layer"] == "scratchpad"

    # Query filtering
    assert len(client.get(f"/api/papers/{paper_id}/ink").json()) == 3
    pdf_only = client.get(f"/api/papers/{paper_id}/ink", params={"layer": "pdf"}).json()
    assert [s["id"] for s in pdf_only] == ["stk_pdf_p1", "stk_pdf_p2"]
    pad_only = client.get(
        f"/api/papers/{paper_id}/ink", params={"layer": "scratchpad"}
    ).json()
    assert len(pad_only) == 1 and pad_only[0]["id"] == created[1]["id"]
    p1_pdf = client.get(
        f"/api/papers/{paper_id}/ink", params={"layer": "pdf", "page_num": 1}
    ).json()
    assert [s["id"] for s in p1_pdf] == ["stk_pdf_p1"]
    p2_all = client.get(f"/api/papers/{paper_id}/ink", params={"page_num": 2}).json()
    assert [s["id"] for s in p2_all] == ["stk_pdf_p2"]

    # Cross-paper single delete must return 404 and leave stroke untouched
    assert (
        client.delete(f"/api/papers/{other_paper_id}/ink/stk_pdf_p1").status_code == 404
    )
    assert (
        client.delete(f"/api/papers/{paper_id}/ink/nonexistent").status_code == 404
    )

    # Same-paper delete succeeds
    del_resp = client.delete(f"/api/papers/{paper_id}/ink/stk_pdf_p1")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"ok": True}
    assert len(client.get(f"/api/papers/{paper_id}/ink").json()) == 2

    # Cascade delete when paper is removed
    assert client.delete(f"/api/papers/{paper_id}").status_code == 200
    with db.connect() as conn:
        remaining = conn.execute(
            "SELECT COUNT(*) FROM paper_ink_strokes WHERE paper_id = ?", (paper_id,)
        ).fetchone()[0]
    assert remaining == 0


def test_idempotent_same_paper_recreate_and_cross_paper_hijack_protection(ink_workspace):
    client, _db, paper_id, other_paper_id = ink_workspace

    first = client.post(
        f"/api/papers/{paper_id}/ink",
        json={"strokes": [_stroke(stroke_id="shared_id_01", color="#1d4ed8")]},
    )
    assert first.status_code == 200
    created_at_1 = first.json()[0]["created_at"]

    # Idempotent recreate on SAME paper succeeds and preserves original created_at
    recreated = client.post(
        f"/api/papers/{paper_id}/ink",
        json={
            "strokes": [
                _stroke(
                    stroke_id="shared_id_01",
                    color="#16a34a",
                    points=[[0.2, 0.2, 0.4], [0.4, 0.4, 0.8]],
                    bbox=[0.2, 0.2, 0.4, 0.4],
                )
            ]
        },
    )
    assert recreated.status_code == 200
    recreated_item = recreated.json()[0]
    assert recreated_item["id"] == "shared_id_01"
    assert recreated_item["color"] == "#16a34a"
    assert recreated_item["created_at"] == created_at_1
    listed = client.get(f"/api/papers/{paper_id}/ink").json()
    assert len(listed) == 1 and listed[0]["color"] == "#16a34a"

    # Cross-paper ID hijack attempt MUST be rejected with 409 and roll back entire batch
    hijack = client.post(
        f"/api/papers/{other_paper_id}/ink",
        json={
            "strokes": [
                _stroke(stroke_id="fresh_other_stroke", color="#000000"),
                _stroke(stroke_id="shared_id_01", color="#dc2626"),
            ]
        },
    )
    assert hijack.status_code == 409
    assert client.get(f"/api/papers/{other_paper_id}/ink").json() == []
    original_after = client.get(f"/api/papers/{paper_id}/ink").json()
    assert len(original_after) == 1
    assert original_after[0]["paper_id"] == paper_id
    assert original_after[0]["color"] == "#16a34a"


def test_page_num_out_of_bounds_and_bulk_delete(ink_workspace):
    client, _db, paper_id, other_paper_id = ink_workspace

    # Page out of bounds -> 400 and atomic rollback of the whole batch
    oob = client.post(
        f"/api/papers/{paper_id}/ink",
        json={"strokes": [_stroke(stroke_id="ok_p1", page_num=1), _stroke(page_num=99)]},
    )
    assert oob.status_code == 400
    assert client.get(f"/api/papers/{paper_id}/ink").json() == []

    # Seed strokes across two pages, two layers, and another paper
    client.post(
        f"/api/papers/{paper_id}/ink",
        json={
            "strokes": [
                _stroke(stroke_id="p1_pdf_1", page_num=1, layer="pdf"),
                _stroke(stroke_id="p1_pdf_2", page_num=1, layer="pdf"),
                _stroke(stroke_id="p1_pad_1", page_num=1, layer="scratchpad"),
                _stroke(stroke_id="p2_pdf_1", page_num=2, layer="pdf"),
                _stroke(stroke_id="p2_pad_1", page_num=2, layer="scratchpad"),
            ]
        },
    ).raise_for_status()
    client.post(
        f"/api/papers/{other_paper_id}/ink",
        json={"strokes": [_stroke(stroke_id="other_p1", page_num=1, layer="pdf")]},
    ).raise_for_status()

    # Bulk delete by stroke_ids (cannot delete other paper's ID)
    r_ids = client.post(
        f"/api/papers/{paper_id}/ink/bulk-delete",
        json={"stroke_ids": ["p1_pdf_1", "other_p1", "nonexistent"]},
    )
    assert r_ids.status_code == 200
    assert r_ids.json() == {"ok": True, "deleted": 1}
    assert len(client.get(f"/api/papers/{other_paper_id}/ink").json()) == 1

    # Bulk delete by page_num + layer (keeps scratchpad on page 1 and everything on page 2)
    r_page_layer = client.post(
        f"/api/papers/{paper_id}/ink/bulk-delete",
        json={"page_num": 1, "layer": "pdf"},
    )
    assert r_page_layer.status_code == 200
    assert r_page_layer.json() == {"ok": True, "deleted": 1}
    remaining_ids = {s["id"] for s in client.get(f"/api/papers/{paper_id}/ink").json()}
    assert remaining_ids == {"p1_pad_1", "p2_pdf_1", "p2_pad_1"}

    # Bulk delete by page_num only (deletes both layers on page 2)
    r_page_all = client.post(
        f"/api/papers/{paper_id}/ink/bulk-delete",
        json={"page_num": 2},
    )
    assert r_page_all.status_code == 200
    assert r_page_all.json() == {"ok": True, "deleted": 2}
    assert [s["id"] for s in client.get(f"/api/papers/{paper_id}/ink").json()] == ["p1_pad_1"]


def test_bulk_delete_clear_all_layers_and_validation(ink_workspace):
    client, _db, paper_id, other_paper_id = ink_workspace

    client.post(
        f"/api/papers/{paper_id}/ink",
        json={
            "strokes": [
                _stroke(stroke_id="ca_p1_pdf", page_num=1, layer="pdf"),
                _stroke(stroke_id="ca_p2_pdf", page_num=2, layer="pdf"),
                _stroke(stroke_id="ca_p1_pad", page_num=1, layer="scratchpad"),
                _stroke(stroke_id="ca_p2_pad", page_num=2, layer="scratchpad"),
            ]
        },
    ).raise_for_status()
    client.post(
        f"/api/papers/{other_paper_id}/ink",
        json={"strokes": [_stroke(stroke_id="ca_other_pdf", page_num=1, layer="pdf")]},
    ).raise_for_status()

    # clear_all=True with layer='pdf' deletes all pdf strokes across pages, keeps scratchpad and other paper
    r_pdf = client.post(
        f"/api/papers/{paper_id}/ink/bulk-delete",
        json={"clear_all": True, "layer": "pdf"},
    )
    assert r_pdf.status_code == 200
    assert r_pdf.json() == {"ok": True, "deleted": 2}
    remaining = {s["id"] for s in client.get(f"/api/papers/{paper_id}/ink").json()}
    assert remaining == {"ca_p1_pad", "ca_p2_pad"}
    assert len(client.get(f"/api/papers/{other_paper_id}/ink").json()) == 1

    # clear_all=True without layer deletes all remaining strokes of this paper only
    r_all = client.post(
        f"/api/papers/{paper_id}/ink/bulk-delete",
        json={"clear_all": True},
    )
    assert r_all.status_code == 200
    assert r_all.json() == {"ok": True, "deleted": 2}
    assert client.get(f"/api/papers/{paper_id}/ink").json() == []
    assert len(client.get(f"/api/papers/{other_paper_id}/ink").json()) == 1


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"strokes": []},
        {"strokes": [_stroke(color="red")]},
        {"strokes": [_stroke(color="#fff")]},
        {"strokes": [_stroke(color="#12345g")]},
        {"strokes": [_stroke(points=[])]},
        {"strokes": [_stroke(points=[[-0.1, 0.2, 0.5]])]},
        {"strokes": [_stroke(points=[[0.1, 1.2, 0.5]])]},
        {"strokes": [_stroke(points=[[0.1, 0.2, 1.5]])]},
        {"strokes": [_stroke(points=[[0.1, 0.2]])]},
        {"strokes": [_stroke(points=[[0.1, 0.1, 0.5]] * 2501)]},
        {"strokes": [_stroke(bbox=[0.5, 0.2, 0.3, 0.4])]},
        {"strokes": [_stroke(bbox=[0.1, 0.6, 0.3, 0.4])]},
        {"strokes": [_stroke(width=0.0)]},
        {"strokes": [_stroke(width=0.09)]},
        {"strokes": [_stroke(opacity=0.0)]},
        {"strokes": [_stroke(opacity=1.1)]},
        {"strokes": [_stroke(stroke_id="")]},
        {"strokes": [_stroke(stroke_id="../bad")]},
        {"strokes": [_stroke(stroke_id="has space")]},
        {"strokes": [_stroke(stroke_id="a" * 81)]},
        {"strokes": [_stroke(layer="unknown")]},
        {"strokes": [_stroke(tool="brush")]},
        {"strokes": [{**_stroke(), "unexpected": True}]},
        {"strokes": [_stroke()] * 101},
    ],
)
def test_ink_create_validation_rejects_invalid_payloads(ink_workspace, bad_payload):
    client, _db, paper_id, _other = ink_workspace
    resp = client.post(f"/api/papers/{paper_id}/ink", json=bad_payload)
    assert resp.status_code == 422


@pytest.mark.parametrize(
    "bad_bulk",
    [
        {},
        {"stroke_ids": []},
        {"layer": "pdf"},
        {"stroke_ids": [], "layer": "scratchpad"},
        {"page_num": 0},
        {"page_num": 1, "extra_field": 1},
        {"clear_all": False},
        {"clear_all": False, "layer": "pdf"},
        {"clear_all": False, "stroke_ids": []},
    ],
)
def test_ink_bulk_delete_validation_rejects_invalid_payloads(ink_workspace, bad_bulk):
    client, _db, paper_id, _other = ink_workspace
    resp = client.post(f"/api/papers/{paper_id}/ink/bulk-delete", json=bad_bulk)
    assert resp.status_code == 422


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "https://evil.example/img.png",
        "javascript:alert(1)",
        "data:image/svg+xml;base64,PHN2Zz4=",
        "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
        "data:image/png;base64,",
        "data:image/png;base64,not valid base64!",
        f"data:image/png;base64,{TINY_PNG_B64}\nextra",
        "data:image/png;base64," + ("A" * 3_000_000),
    ],
)
def test_ask_rejects_invalid_image_data_url(ink_workspace, bad_url):
    client, _db, paper_id, _other = ink_workspace
    resp = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "解释这张手写图",
            "page_num": 1,
            "use_ai": False,
            "image_data_url": bad_url,
        },
    )
    assert resp.status_code == 422


def test_ask_offline_mode_stays_zero_token_with_image_data_url(ink_workspace, monkeypatch):
    client, _db, paper_id, _other = ink_workspace

    async def forbidden(*args, **kwargs):
        pytest.fail("Offline mode (use_ai=False) must never call AI model")

    monkeypatch.setattr(assistant, "complete", forbidden)
    resp = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "kappa",
            "mode": "definition",
            "page_num": 1,
            "use_ai": False,
            "image_data_url": VALID_PNG_DATA_URL,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["model"] is None
    assert data["sources"]


@pytest.mark.parametrize("data_url", [VALID_PNG_DATA_URL, VALID_JPEG_DATA_URL, VALID_WEBP_DATA_URL])
def test_ask_with_image_data_url_sends_multimodal_payload_and_precedes_bbox(
    ink_workspace, monkeypatch, data_url: str
):
    client, _db, paper_id, _other = ink_workspace
    captured_requests: list[httpx.Request] = []

    def mock_handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {"content": "手写推导正确，结论为 $E = mc^2$。"},
                        "finish_reason": "stop",
                    }
                ]
            },
        )

    real_client = httpx.AsyncClient

    def patched_async_client(**kwargs):
        kwargs.update(transport=httpx.MockTransport(mock_handler), trust_env=False)
        return real_client(**kwargs)

    def forbidden_crop(*args, **kwargs):
        pytest.fail("image_data_url must take precedence over image_bbox PDF crop")

    monkeypatch.setattr(httpx, "AsyncClient", patched_async_client)
    monkeypatch.setattr(research_api, "render_page_crop_png", forbidden_crop)

    resp = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "请把草稿纸上的手写公式转为 LaTeX 并检查符号",
            "page_num": 1,
            "use_ai": True,
            "use_server_default": False,
            "base_url": "https://vision.invalid/v1",
            "api_key": "test-key",
            "model": "vision-sim",
            "image_bbox": [0.1, 0.1, 0.5, 0.5],
            "image_data_url": data_url,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["model"] == "vision-sim"
    assert "手写推导正确" in body["answer"]
    assert len(captured_requests) == 1
    sent = json.loads(captured_requests[0].content)
    user_content = sent["messages"][1]["content"]
    assert isinstance(user_content, list)
    assert [part["type"] for part in user_content] == ["text", "image_url"]
    assert user_content[1]["image_url"]["url"] == data_url


def test_ink_routes_protected_by_server_auth(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("PAPERLENS_SERVER_PASSWORD", "secret-pass-42")
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        zotero_dir=tmp_path / "zotero",
        env_file=tmp_path / "unused.env",
        host="127.0.0.1",
        db_path=tmp_path / "db" / "auth_ink.db",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        assert client.get("/api/papers/any/ink").status_code == 401
        assert (
            client.post("/api/papers/any/ink", json={"strokes": [_stroke()]}).status_code
            == 401
        )
        assert (
            client.post("/api/papers/any/ink/bulk-delete", json={"page_num": 1}).status_code
            == 401
        )
        assert client.delete("/api/papers/any/ink/s1").status_code == 401

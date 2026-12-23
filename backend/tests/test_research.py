"""Regression tests for moved libraries, multiple readers and local research tools."""
from __future__ import annotations

import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.api import research as routes
from app.config import build_settings
from app.main import create_app
from app.parser.references import extract_paper_outline
from app.schemas import BlockItem, SentenceItem
from app.services import reading_assistant as assistant, visual
from app.storage.db import Database


@pytest.fixture()
def workspace(tmp_path: Path, monkeypatch):
    for key in ["PAPERLENS_DB_PATH", "PAPERLENS_LLM_API_KEY", "DASHSCOPE_API_KEY", "PAPERLENS_LLM_KEY_FILE",
                "PAPERLENS_LLM_BASE_URL", "PAPERLENS_LLM_MODEL", "PAPERLENS_HOST"]:
        monkeypatch.delenv(key, raising=False)
    settings = build_settings(project_root=tmp_path, data_dir=tmp_path/"data",
                              exchange_dir=tmp_path/"exchange", zotero_dir=tmp_path/"zotero",
                              host="127.0.0.1", db_path=tmp_path/"db"/"custom.db")
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        ids = []
        for index in (1, 2):
            with pymupdf.open() as doc:
                p = doc.new_page()
                p.insert_text((50, 60), f"Reader Test Paper {index}", fontsize=20, fontname="hebo")
                p.insert_text((50, 100), "1. Introduction", fontsize=14, fontname="hebo")
                p.insert_text((50, 130), "We propose a directional optical cavity for integration.", fontsize=11)
                p.insert_text((50, 157), "The quality factor (QF) represents the resonance quality.", fontsize=11)
                p.insert_text((50, 182), "An earlier method overcame the limitations of traditional systems.", fontsize=11)
                p = doc.new_page()
                p.insert_text((50, 60), "2. Experiments", fontsize=14, fontname="hebo")
                p.insert_text((50, 100), f"We achieve a measured efficiency of {80 + index}%.", fontsize=11)
                if index == 1:
                    p.insert_text((50, 130), "Our method is limited by the spectral range.", fontsize=11)
                p.insert_text((50, 170), "References", fontsize=15, fontname="hebo")
                p.insert_text((50, 197), "R. Jones, Upper limitations and our technique. Nature, 2020.", fontsize=10)
                resp = client.post("/api/papers/upload", files={"file": (f"实验{index}.pdf",doc.tobytes(),"application/pdf")})
                ids.append(resp.raise_for_status().json()["paper"]["id"])
        yield client, app.state.db, ids


def test_moved_windows_library_uses_only_managed_copies(workspace, tmp_path: Path):
    client, db, ids = workspace
    pid = ids[0]
    pdf = Path(db.get_paper_record(pid)["file_path"])
    old_name = r"C:\Users\previous\Desktop\paper\data\pdfs" + "\\" + pdf.name
    with db.connect() as c:
        c.execute("UPDATE papers SET file_path=? WHERE id=?", (old_name,pid))
    assert db.get_paper_record(pid)["file_path"] == str(pdf)
    assert client.get(f"/api/papers/{pid}/page-words?page=1").status_code == 200
    assert client.get(f"/api/papers/{pid}/page-crop?page=1&x0=0&x1=1&y0=0&y1=1").content[:4] == b"\x89PNG"
    with db.connect() as c:
        assert c.execute("SELECT file_path FROM papers WHERE id=?", (pid,)).fetchone()[0] == old_name
    assert client.delete(f"/api/papers/{pid}").status_code == 200
    assert not pdf.exists()


def test_simultaneous_partial_read_and_scratch_updates(workspace):
    client, db, (pid, _) = workspace
    api = f"/api/papers/{pid}/reading-state"
    jobs = [{"add_pdf_scratched_word_ids": [f"p1_w{i}", "p1_w0"]} for i in range(15)]
    jobs += [{"last_page_num": 2}, {"last_active_view": "reflow"}]
    with ThreadPoolExecutor(max_workers=6) as pool:
        assert all(pool.map(lambda patch: db.upsert_reading_state(pid, **patch), jobs))
    state = client.get(api).json()
    assert state["last_page_num"] == 2 and state["last_active_view"] == "reflow"
    assert set(state["pdf_scratched_word_ids"]) == {f"p1_w{i}" for i in range(15)}
    client.put(api,json={"pdf_scratched_word_ids":[]}).raise_for_status()
    assert client.put(api,json={"add_pdf_scratched_word_ids":["x","x"]}).json()["pdf_scratched_word_ids"] == ["x"]
    assert client.get("/api/papers").json()["papers"][1]["last_read_at"] or db.get_paper_summary(pid).last_read_at


def test_library_filter_fields_are_local_and_persistent(workspace):
    client, db, (pid, other) = workspace
    url = f"/api/papers/{pid}/library"
    body = {"tags": [" 器件 ", "QF", "qf", "", "器件"], "group_name": "  共振腔  ", "reading_status": "reading"}
    record = client.put(url,json=body).raise_for_status().json()
    assert record["tags"] == ["器件","QF"]
    assert record["group_name"] == "共振腔"
    assert Database(db.db_path, data_dir=db.data_dir).get_paper_summary(pid).reading_status == "reading"
    assert db.get_paper_summary(other).tags == []
    assert client.put(url,json={**body, "reading_status":"other"}).status_code == 422
    assert client.put(url,json={**body, "tags":["a"*40]}).status_code == 422
    assert client.put("/api/papers/missing/library",json=body).status_code == 404


def test_vocabulary_counts_and_manual_correction_survive_repeated_encounters(workspace):
    client, _, ids = workspace
    def hits(pid, mode, term, zh="光腔"):
        return client.post(f"/api/papers/{pid}/vocabulary",
            json={"hits":[{"term":term,"zh":zh,"mode":mode,"page_num":1,"context":"optical cavity"}]})
    assert hits(ids[0],"gloss","The").json()["accepted"] == 0
    assert hits(ids[0],"scratch","However").json()["accepted"] == 1
    assert hits(ids[0],"scratch","Cavity").json()["accepted"] == 1
    hits(ids[1],"gloss"," cavity ")
    client.patch("/api/vocabulary",json={"term":"CAVITY","zh":"谐振腔","mastered":True}).raise_for_status()
    hits(ids[1],"scratch","cavity")
    v=client.get("/api/vocabulary").json()[0]
    assert (v["term"],v["zh"],v["count"],v["scratch_count"],v["gloss_count"]) == ("cavity","谐振腔",3,2,1)
    assert len(v["sources"])==2 and client.get("/api/vocabulary/mastered").json()==["cavity"]
    client.patch("/api/vocabulary",json={"term":"cavity","mastered":False}).raise_for_status()
    assert client.get("/api/vocabulary/mastered").json()==[]
    client.delete(f"/api/papers/{ids[1]}").raise_for_status()
    assert all(len(w["sources"]) <= 1 for w in client.get("/api/vocabulary").json())
    assert hits("missing","scratch","term").status_code==404


def test_definition_and_local_comparison_exclude_bibliography(workspace, monkeypatch):
    client, _, (one,two) = workspace
    async def forbidden(*args, **kwargs):
        pytest.fail("Local tools should never contact a model")
    monkeypatch.setattr(assistant,"complete",forbidden)
    url=f"/api/papers/{one}/ask"
    info=client.post(url,json={"question":"QF","mode":"definition","page_num":2}).raise_for_status().json()
    assert info["sources"][0]["match"]=="definition" and info["sources"][0]["page_num"]==1
    assert "quality factor" in info["sources"][0]["text"]
    assert not client.post(url,json={"question":"missing","mode":"definition","page_num":1}).json()["sources"]
    assert client.post(url,json={"question":"QF","page_num":3}).status_code==400
    assert client.post(url,json={"question":"QF","page_num":1,"use_ai":True}).status_code==400
    assert client.post("/api/compare", json={"paper_ids":[one,one]}).status_code==422
    assert client.post("/api/compare", json={"paper_ids":[one,"missing"]}).status_code==404
    result=client.post("/api/compare",json={"paper_ids":[one,two]}).raise_for_status().json()
    assert not result["model"] and len(result["rows"])==2
    first, second = result["rows"]
    assert "propose" in first["method"]["text"] and "81%" in first["metrics"]["text"]
    assert first["metrics"]["source"]["page_num"]==2
    assert "spectral" in first["limitations"]["text"] and second["limitations"]["source"] is None


def test_math_term_boundaries_and_first_mention():
    sents=[SentenceItem(id=str(i),paper_id="p",block_id=f"b{i}",page_num=i,seq_id=f"S00{i}",source_text=text)
           for i,text in enumerate(("A flux variable x10.", "We refer to λ.", "其中 λ 表示入射波长。", "x₀ is a constant."),1)]
    assert not assistant.find_definition(sents,"x",4)
    matches=assistant.find_definition(sents,r"\lambda",4)
    assert [(m.match,m.page_num) for m in matches]==[("definition",3),("mention",2)]
    assert assistant.find_definition(sents,"x_0",4)[0].page_num==4


def test_supplements_are_non_destructive_searchable_and_removable(workspace):
    client, db, (pid,other) = workspace
    url=f"/api/papers/{pid}/supplements"
    existing=db.list_sentences(pid)
    pre=existing[0]
    db.patch_sentence(pid,pre.seq_id,translated_text="保留译文",update_translated_text=True)
    body={"page_num":1,"method":"manual","kind":"formula","content":r"\frac{a}{b}","bbox":[.2,.3,.7,.6]}
    item=client.post(url,json=body).raise_for_status().json()
    assert item["block_id"].startswith("plx-formula-")
    assert len(db.list_sentences(pid))==len(existing)+1
    assert any(s.source_text==body["content"] for s in db.list_sentences(pid))
    assert client.post(url,json={**body,"bbox":[.5,.5,.1,.9]}).status_code==422
    assert client.post(url,json={**body,"page_num":3}).status_code==400
    assert client.delete(f"/api/papers/{other}/supplements/{item['block_id']}").status_code==404
    assert client.delete(f"{url}/{pre.block_id}").status_code==404
    assert client.delete(f"{url}/{item['block_id']}").status_code==200
    assert client.get(url).json()==[]
    assert db.get_sentence(pid,pre.seq_id).translated_text=="保留译文"
    assert len(db.list_sentences(pid))==len(existing)


def test_explicit_vision_ask_and_compare_with_mock_model(workspace, monkeypatch):
    client, db, (one,two)=workspace
    config={"use_server_default":False,"base_url":"https://model.invalid/v1","api_key":"fixture-key","model":"local-sim"}
    calls=[]
    async def fake_model(config,system,prompt,**kwargs):
        calls.append((prompt,kwargs))
        if kwargs.get("image") is not None:
            assert kwargs["image"].startswith(b"\x89PNG")
            return "```latex\nx^2\n```"
        if "JSON" in system:
            packet=json.loads(prompt)
            return json.dumps([{"index":0,"method":{"text":"模拟方法","seq_id":packet[0]["method"][0][1:5]},
                    "metrics":{"text":"错误编号","seq_id":"S99999"}}])
        return "模拟解答 [S001] [S99888]"
    monkeypatch.setattr(assistant,"complete",fake_model)
    monkeypatch.setattr(visual,"complete",fake_model)
    url=f"/api/papers/{one}"
    answer=client.post(url+"/ask",json={**config,"question":"cavity","page_num":1,"use_ai":True}).raise_for_status().json()
    assert "模拟解答" in answer["answer"] and "S99888" not in answer["answer"]
    result=client.post("/api/compare",json={**config,"paper_ids":[one,two],"use_ai":True}).raise_for_status().json()
    assert result["rows"][0]["method"]["text"]=="模拟方法"
    assert result["rows"][0]["metrics"]["text"]!="错误编号"
    count=len(db.list_sentences(one))
    result=client.post(url+"/recognize",json={**config,"page_num":1,"kind":"formula","method":"vision","bbox":[.1,.1,.7,.2]}).raise_for_status()
    assert result.json()["content"]=="x^2"
    assert len(calls)==3 and len(db.list_sentences(one))==count
    assert "fixture-key" not in result.text


def test_legacy_heading_noise_and_multiline_recognition(tmp_path):
    blocks=[BlockItem(id=str(i),paper_id="p",page_num=(i//3)+1,block_index=i,block_type="heading",
        bbox=[0,0,200,22],source_text=txt)
        for i,txt in enumerate(("1. Introduction","Volume 1, April 2025","1. 摘要里的条件，",
                                "2. Structure","2.1 A sample ......... 14","References"))]
    items=extract_paper_outline(None,blocks,2)
    assert [e.title for e in items]==["1. Introduction","2. Structure","References"]


def test_old_schema_upgrade_is_idempotent(tmp_path):
    path=tmp_path/"lib.db"
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE papers(id TEXT PRIMARY KEY, file_hash TEXT, title TEXT, filename TEXT, file_path TEXT, page_count INTEGER, created_at TEXT, updated_at TEXT)")
        conn.execute("INSERT INTO papers VALUES('p','hash','原标题','paper.pdf','paper.pdf',4,'yesterday','today')")
    for _ in range(2):
        db=Database(path)
        row=db.get_paper_summary('p')
        assert row.title=="原标题" and row.tags==[] and row.reading_status=="unread"
        assert db.get_reading_state('p').updated_at is None


def test_lan_links_pair_one_browser_and_expire_after_restart(tmp_path):
    settings = build_settings(
        project_root=tmp_path, host="0.0.0.0", db_path=tmp_path/"data"/"library.db",
        data_dir=tmp_path/"data", exchange_dir=tmp_path/"exchange", zotero_dir=tmp_path/"mock",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app, client=("127.0.0.1", 3121), base_url="http://127.0.0.1:8765") as pc:
        info = pc.get("/api/network/lan-info")
        assert info.status_code == 200 and info.headers["cache-control"] == "no-store"
        pair = info.json()["pair_token"]
        assert pair
        sample=pc.post("/api/papers/load-sample").json()["paper"]
    with TestClient(app, client=("192.168.1.80", 3123), base_url="http://192.168.1.2:8765") as tablet:
        for path in ("/api/network/lan-info", "/api/health", "/api/papers", sample["pdf_url"]):
            assert tablet.get(path).status_code == 401
        assert tablet.post("/api/network/pair", headers={"X-PaperLens-Pair":"old"}).status_code==401
        assert tablet.post("/api/network/pair",headers={"X-PaperLens-Pair":pair}).status_code==200
        assert tablet.get("/api/network/lan-info").json()["pair_token"] is None
        assert tablet.get("/api/papers").json()["papers"][0]["id"]==sample["id"]
        assert tablet.get(sample["pdf_url"]).content.startswith(b"%PDF-")
        assert tablet.post("/api/papers/open-local-path",json={"path":"dummy.pdf"}).status_code==403
        assert tablet.get("/api/papers",headers={"Origin":"https://not-local.invalid"}).status_code==403
        saved=tablet.put(f"/api/papers/{sample['id']}/reading-state",json={"last_active_view":"reflow"})
        assert saved.status_code==200
    restarted = create_app(settings, enable_watcher=False)
    with TestClient(restarted, client=("192.168.1.80", 3123), base_url="http://192.168.1.2:8765") as tablet:
        assert tablet.post("/api/network/pair",headers={"X-PaperLens-Pair":pair}).status_code==401
    with TestClient(restarted, client=("127.0.0.1", 3021), base_url="http://127.0.0.1:8765") as pc:
        assert pc.get(f"/api/papers/{sample['id']}/reading-state").json()["last_active_view"]=="reflow"


def test_coordinate_reference_lines_work_without_api(tmp_path):
    from app.parser.references import reference_lines
    path = tmp_path / "links.pdf"
    with pymupdf.open() as doc:
        p = doc.new_page()
        p.insert_text((65, 80), "See Fig. 1 and Eq. (1), Table 2 and [3].", fontsize=11)
        p.insert_text((65, 115), "Ordinary text stays out of this index.", fontsize=11)
        p.set_rotation(90)
        doc.save(path)
    lines = reference_lines(path, 1)
    assert len(lines) == 1 and "Fig. 1" in lines[0]["text"]
    assert len(lines[0]["boxes"]) == len(lines[0]["text"])
    assert all(0 <= x < r <= 1 and 0 <= y < b <= 1 for x,y,r,b in lines[0]["boxes"])


def test_builtin_ocr_no_remote_calls_and_no_files_left(workspace, monkeypatch):
    client, db, (pid, _) = workspace
    if "en-US" not in visual.windows_languages():
        pytest.skip("Windows English OCR pack is not installed")
    async def forbidden(*args, **kwargs):
        pytest.fail("Windows OCR cannot access a model")
    monkeypatch.setattr(visual, "complete", forbidden)
    res = client.post(f"/api/papers/{pid}/recognize",
                      json={"page_num":1,"bbox":[.06,.03,.91,.27],"kind":"text","method":"windows"})
    assert res.status_code == 200
    assert "Introduction" in res.json()["content"]
    assert not list((db.data_dir/"tmp").glob("reader-ocr-*"))
    assert not client.get(f"/api/papers/{pid}/supplements").json()


def test_independent_card_appends_idempotence_and_full_text_conflict(workspace):
    client, db, (pid, other) = workspace
    api=f"/api/papers/{pid}/note"
    before=client.get(api).raise_for_status().json()["note"]
    with ThreadPoolExecutor(max_workers=6) as pool:
        operations=[f"message-{i:02d}" for i in range(10)]
        results=list(pool.map(lambda op:db.upsert_note(pid,op,append_id=op),operations+operations))
    assert all(results)
    live=client.get(api).json()["note"]
    assert all(live["content_md"].count(op)==1 for op in operations)
    duplicate=client.post(api+"/append",json={"entry_md":"message-04","operation_id":"message-04"})
    assert duplicate.json()["note"]==live
    assert client.put(api,json={"content_md":"stale","expected_updated_at":before["updated_at"]}).status_code==409
    assert client.get(api).json()["note"]==live
    body={"content_md":"edited","expected_updated_at":live["updated_at"]}
    edited=client.put(api,json=body).raise_for_status().json()["note"]
    assert edited["content_md"]=="edited" and edited["updated_at"]!=live["updated_at"]
    assert client.put(api,json=body).json()["note"]==edited
    assert db.get_note(other).content_md==""
    assert client.post(api+"/append",json={"entry_md":"  ","operation_id":"empty"}).status_code==400
    assert client.delete(f"/api/papers/{pid}").status_code==200
    with db.connect() as c:
        assert c.execute("SELECT count(*) FROM note_operations").fetchone()[0]==0

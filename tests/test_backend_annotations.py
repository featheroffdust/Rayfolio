"""Automated tests for Rayfolio V0.1 Stage 5 (PDF annotations & selected-text Q&A)."""

from __future__ import annotations

import json
from pathlib import Path
from unittest import mock

import fitz
import pytest
from fastapi.testclient import TestClient

from backend import db
from backend.main import app
from corecoder.llm import LLMResponse


def _make_sample_pdf() -> bytes:
    doc = fitz.open()
    for i in range(4):
        page = doc.new_page()
        page.insert_text(
            (72, 80),
            f"State Estimation Paper\nPage {i + 1}: The linear observation model may introduce nonlinear errors.",
        )
    raw = doc.tobytes()
    doc.close()
    return raw


@pytest.fixture()
def stage5_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    papers_dir = tmp_path / "papers"
    lib_dir = tmp_path / ".rayfolio_library"
    idx_dir = tmp_path / ".rayfolio_index"
    db_path = lib_dir / "workbench.db"

    papers_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("RAYFOLIO_PAPERS_DIR", str(papers_dir))
    monkeypatch.setenv("RAYFOLIO_LIBRARY_DIR", str(lib_dir))
    monkeypatch.setenv("RAYFOLIO_INDEX_DIR", str(idx_dir))
    monkeypatch.setenv("RAYFOLIO_DB_PATH", str(db_path))
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-stage5")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://api.deepseek.com")
    monkeypatch.setenv("RAYFOLIO_MODEL", "deepseek-flash")

    with TestClient(app) as client:
        yield client


def test_legacy_sticky_title_migration(tmp_path, monkeypatch):
    monkeypatch.setenv("RAYFOLIO_DB_PATH", str(tmp_path / "legacy.db"))
    with db.get_conn() as conn:
        conn.execute("CREATE TABLE annotations (id TEXT PRIMARY KEY, note TEXT)")
        conn.execute("INSERT INTO annotations VALUES ('old', '原有正文')")
    db.init_db()
    assert db.get_annotation("old")["title"] == ""
    db.update_annotation_fields("old", title="新标题")
    db.init_db()
    saved = db.get_annotation("old")
    assert saved["title"] == "新标题"
    assert saved["note"] == "原有正文"


def test_annotations_crud_lifecycle(stage5_client):
    client = stage5_client
    up = client.post(
        "/api/papers/upload",
        files={"file": ("Estimation.pdf", _make_sample_pdf(), "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    # Reject empty selection
    bad = client.post(
        "/api/annotations",
        json={"paperId": paper_id, "page": 3, "selectedText": "   ", "note": ""},
    )
    assert bad.status_code == 400

    # Create real annotation
    create_resp = client.post(
        "/api/annotations",
        json={
            "paperId": paper_id,
            "page": 3,
            "selectedText": "The linear observation model may introduce nonlinear errors.",
            "note": "需要引入残差网络补偿非线性误差",
        },
    )
    assert create_resp.status_code == 200
    ann = create_resp.json()
    ann_id = ann["id"]
    assert ann["page"] == 3
    assert ann["paperId"] == paper_id
    assert "State Estimation" in ann["paperTitle"]

    # List by paper_id
    listed = client.get("/api/annotations", params={"paper_id": paper_id})
    assert listed.status_code == 200
    assert len(listed.json()) == 1

    # Edit annotation note
    patched = client.patch(
        f"/api/annotations/{ann_id}",
        json={"note": "已更新：参考扩展卡尔曼滤波残差项"},
    )
    assert patched.status_code == 200
    assert "扩展卡尔曼滤波" in patched.json()["note"]

    # Delete annotation
    deleted = client.delete(f"/api/annotations/{ann_id}")
    assert deleted.status_code == 200
    assert client.get("/api/annotations").json() == []
    assert client.delete(f"/api/annotations/{ann_id}").status_code == 404


def test_selected_text_context_forwarded_and_persisted_in_chat(stage5_client):
    client = stage5_client
    up = client.post(
        "/api/papers/upload",
        files={"file": ("Estimation.pdf", _make_sample_pdf(), "application/pdf")},
    )
    paper_id = up.json()["id"]

    captured_prompt = {"user_content": ""}

    def _fake_llm_chat(self, messages, tools=None, on_token=None):
        captured_prompt["user_content"] = messages[-1]["content"]
        reply = "该句指出线性观测模型在非线性场景下会引入估计误差 [P3]。"
        if on_token:
            on_token(reply)
        return LLMResponse(content=reply, prompt_tokens=80, completion_tokens=20)

    with mock.patch("corecoder.llm.LLM.chat", new=_fake_llm_chat), mock.patch(
        "backend.services.rag_service.trigger_paper_index_background"
    ):
        with client.stream(
            "POST",
            "/api/chat/stream",
            json={
                "paperId": paper_id,
                "scope": "paper",
                "message": "请解释这段选中文本",
                "model": "deepseek-flash",
                "selectedContext": {
                    "paperId": paper_id,
                    "paperTitle": "State Estimation Paper",
                    "page": 3,
                    "text": "The linear observation model may introduce nonlinear errors.",
                },
            },
        ) as resp:
            assert resp.status_code == 200
            events = [
                json.loads(line[5:].strip())
                for line in resp.iter_lines()
                if line.startswith("data:")
            ]

    assert "The linear observation model" in captured_prompt["user_content"]
    assert "第 3 页" in captured_prompt["user_content"]

    session_id = next(e for e in events if e["type"] == "meta")["sessionId"]
    detail = client.get(f"/api/sessions/{session_id}").json()
    user_msg = detail["messages"][0]
    assert user_msg["selectedContext"]["page"] == 3
    assert "linear observation model" in user_msg["selectedContext"]["text"]


def test_outline_prefers_numbered_heading_over_body_mention(stage5_client):
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((310, 100), "The routing protocols used in this study")
        page.insert_text((50, 500), "2.2. Routing protocols")
        page.insert_text((50, 540), "2.2.1. AODV")
        doc.set_toc([[1, "Routing protocols", 1], [2, "AODV", 1]])
        pdf = doc.tobytes()
    paper = stage5_client.post("/api/papers/upload", files={"file": ("outline.pdf", pdf, "application/pdf")}).json()
    items = stage5_client.get(f"/api/papers/{paper['id']}/outline").json()
    assert [item["title"] for item in items] == ["2.2. Routing protocols", "2.2.1. AODV"]
    assert items[0]["rect"]["x"] < 0.2 and items[0]["rect"]["y"] > 0.5


def test_notability_highlight_underline_ink_sticky_and_outline(stage5_client):
    client = stage5_client
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text((72, 80), "I. INTRODUCTION\nDeep neural jamming detection.")
    p2 = doc.new_page()
    p2.insert_text((72, 80), "II. SYSTEM MODEL\nNonlinear Kalman filtering.")
    doc.set_toc([[1, "I. Introduction", 1], [1, "II. System Model", 2]])
    pdf_bytes = doc.tobytes()
    doc.close()

    up = client.post(
        "/api/papers/upload",
        files={"file": ("Notability_Test.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    # 1. Extract TOC / outline
    outline_resp = client.get(f"/api/papers/{paper_id}/outline")
    assert outline_resp.status_code == 200
    outline = outline_resp.json()
    assert len(outline) == 2
    assert outline[1]["title"] == "II. System Model"
    assert outline[1]["page"] == 2

    # 2. Text highlight with normalized rects & custom color
    hl_resp = client.post(
        "/api/annotations",
        json={
            "paperId": paper_id,
            "page": 1,
            "kind": "highlight",
            "color": "#34D399",
            "selectedText": "Deep neural jamming detection.",
            "rects": [{"x": 0.12, "y": 0.18, "w": 0.54, "h": 0.024}],
        },
    )
    assert hl_resp.status_code == 200
    hl = hl_resp.json()
    assert hl["kind"] == "highlight"
    assert hl["color"] == "#34D399"
    assert len(hl["rects"]) == 1

    # Switch highlight -> underline & change color via PATCH
    upd = client.patch(
        f"/api/annotations/{hl['id']}",
        json={"kind": "underline", "color": "#60A5FA"},
    )
    assert upd.status_code == 200
    assert upd.json()["kind"] == "underline"
    assert upd.json()["color"] == "#60A5FA"

    # 3. Freehand vector ink stroke
    ink_resp = client.post(
        "/api/annotations",
        json={
            "paperId": paper_id,
            "page": 2,
            "kind": "ink",
            "color": "#1E293B",
            "strokes": {
                "points": [[0.2, 0.3], [0.35, 0.32], [0.5, 0.3]],
                "widthRatio": 0.0038,
            },
        },
    )
    assert ink_resp.status_code == 200
    assert ink_resp.json()["kind"] == "ink"
    assert len(ink_resp.json()["strokes"]["points"]) == 3

    # 4. Sticky note pin
    sticky_resp = client.post(
        "/api/annotations",
        json={
            "paperId": paper_id,
            "page": 2,
            "kind": "sticky",
            "color": "#FACC15",
            "title": "  推导思路  ",
            "note": "推导公式 (4) 处协方差矩阵正定性条件",
            "rects": [{"x": 0.72, "y": 0.25, "w": 0.03, "h": 0.03}],
        },
    )
    assert sticky_resp.status_code == 200
    assert sticky_resp.json()["kind"] == "sticky"
    sticky = sticky_resp.json()
    assert sticky["title"] == "推导思路"
    url = f"/api/annotations/{sticky['id']}"
    renamed = client.patch(url, json={"title": "  协方差矩阵  "}).json()
    assert renamed["title"] == "协方差矩阵"
    assert renamed["note"] == sticky["note"]
    assert client.patch(url, json={"note": "补充说明"}).json()["title"] == "协方差矩阵"

    all_anns = client.get("/api/annotations", params={"paper_id": paper_id}).json()
    assert len(all_anns) == 3
    assert next(a for a in all_anns if a["id"] == sticky["id"])["title"] == "协方差矩阵"
    assert client.patch(url, json={"title": ""}).json()["title"] == ""


def test_deterministic_annotation_id_undo_and_outline_rects(stage5_client):
    """Verify deterministic client ID create+undo leaves 0 rows and outline returns normalized rects."""
    client = stage5_client
    doc = fitz.open()
    page1 = doc.new_page()
    page1.insert_text((72, 120), "I. INTRODUCTION\nActive RF sensing overview.")
    page1.insert_text((72, 340), "A. Problem Formulation\nClosed-loop control objective.")
    pdf_bytes = doc.tobytes()
    doc.close()

    up = client.post(
        "/api/papers/upload",
        files={"file": ("OutlineRect_Test.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    # Heuristic outline extraction must include normalized bounding boxes for vertical centering
    outline = client.get(f"/api/papers/{paper_id}/outline").json()
    assert len(outline) >= 2
    for item in outline:
        assert item["rect"] is not None
        assert 0.0 <= item["rect"]["x"] <= 1.0
        assert 0.0 <= item["rect"]["y"] <= 1.0
        assert 0.0 < item["rect"]["w"] <= 1.0
        assert 0.0 < item["rect"]["h"] <= 1.0

    # Deterministic client ID creation followed by Undo delete leaves zero residual records
    client_id = "ann_a1b2c3d4e5f6"
    created = client.post(
        "/api/annotations",
        json={
            "id": client_id,
            "paperId": paper_id,
            "page": 1,
            "kind": "highlight",
            "color": "#FACC15",
            "selectedText": "Active RF sensing overview.",
            "rects": [{"x": 0.1, "y": 0.2, "w": 0.4, "h": 0.02}],
        },
    )
    assert created.status_code == 200
    assert created.json()["id"] == client_id

    undone = client.delete(f"/api/annotations/{client_id}")
    assert undone.status_code == 200
    assert client.get("/api/annotations", params={"paper_id": paper_id}).json() == []


def test_chat_folders_archive_unarchive_and_clear(stage5_client):
    """Verify creating chat folders, archiving/unarchiving conversations, and clearing messages."""
    client = stage5_client

    # 1. Create a folder
    folder_resp = client.post("/api/chat-folders", json={"name": "6G抗干扰文献精读"})
    assert folder_resp.status_code == 200
    folder = folder_resp.json()
    folder_id = folder["id"]
    assert folder["name"] == "6G抗干扰文献精读"

    # 2. Create a conversation session and archive it into the folder
    sess_resp = client.post(
        "/api/sessions",
        json={"title": "RF-Agent 闭环感知讨论", "model": "deepseek-flash"},
    )
    assert sess_resp.status_code == 200
    session_id = sess_resp.json()["id"]

    archived = client.patch(
        f"/api/sessions/{session_id}",
        json={"folderId": folder_id},
    )
    assert archived.status_code == 200
    assert archived.json()["folderId"] == folder_id

    folders_list = client.get("/api/chat-folders").json()
    assert len(folders_list) == 1
    assert folders_list[0]["sessionCount"] == 1

    # 3. Clear session messages
    cleared = client.post(f"/api/sessions/{session_id}/clear")
    assert cleared.status_code == 200
    assert cleared.json()["messages"] == []

    # 4. Deleting folder preserves the session as unarchived (folderId -> None)
    del_folder = client.delete(f"/api/chat-folders/{folder_id}")
    assert del_folder.status_code == 200
    sessions_after = client.get("/api/sessions").json()
    matched = next(s for s in sessions_after if s["id"] == session_id)
    assert matched["folderId"] is None


"""Automated tests for Rayfolio V0.1 Stage 3 literature & PDF APIs."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend import db
from backend.services import paper_blocks


def _create_sample_pdf(title: str, pages: int = 3) -> bytes:
    doc = fitz.open()
    for idx in range(pages):
        page = doc.new_page()
        header = title if idx == 0 else f"Section {idx}"
        page.insert_text(
            (72, 80),
            f"{header}\nPage {idx + 1} content about neural networks and Kalman filtering.",
        )
    data = doc.tobytes()
    doc.close()
    return data


@pytest.fixture()
def isolated_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    papers_dir = tmp_path / "papers"
    lib_dir = tmp_path / ".rayfolio_library"
    idx_dir = tmp_path / ".rayfolio_index"
    db_path = lib_dir / "workbench.db"

    papers_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("RAYFOLIO_PAPERS_DIR", str(papers_dir))
    monkeypatch.setenv("RAYFOLIO_LIBRARY_DIR", str(lib_dir))
    monkeypatch.setenv("RAYFOLIO_INDEX_DIR", str(idx_dir))
    monkeypatch.setenv("RAYFOLIO_DB_PATH", str(db_path))

    with TestClient(app) as client:
        yield client, papers_dir, lib_dir


def test_auto_sync_existing_pdf_in_papers_dir(isolated_client):
    client, papers_dir, _ = isolated_client
    existing_pdf = papers_dir / "Existing_Survey.pdf"
    existing_pdf.write_bytes(
        _create_sample_pdf("Adaptive State Estimation in Wireless Systems", pages=4)
    )

    resp = client.get("/api/papers")
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == 1
    assert items[0]["fileName"] == "Existing_Survey.pdf"
    assert items[0]["pageCount"] == 4
    assert "Adaptive State Estimation" in items[0]["title"]


def test_paper_folder_lifecycle_preserves_documents(isolated_client):
    client, papers_dir, _ = isolated_client
    source = papers_dir / "Spectrum.pdf"
    original = _create_sample_pdf("Spectrum Sensing")
    source.write_bytes(original)
    paper_id = client.get("/api/papers").json()[0]["id"]
    path = "/api/papers/folders"
    move_path = f"/api/papers/{paper_id}/folder"

    assert client.get(path).json() == []
    assert client.post(path, json={"name": " "}).status_code == 422
    created = client.post(path, json={"name": " RF Experiments "})
    assert created.status_code == 201
    folder = created.json()[0]
    folder_id = folder["id"]
    assert folder["name"] == "RF Experiments"
    assert client.post(path, json={"name": "rf experiments"}).status_code == 409
    assert client.put(move_path, json={"folderId": "missing"}).status_code == 404
    assert client.put(move_path, json={"folderId": folder_id}).json()[0]["paperIds"] == [paper_id]
    assert client.put(move_path, json={"folderId": None}).json()[0]["paperIds"] == []
    assert client.put(move_path, json={"folderId": folder_id}).status_code == 200

    renamed = client.patch(f"{path}/{folder_id}", json={"name": "频谱感知"})
    assert renamed.json() == [{"id": folder_id, "name": "频谱感知", "paperIds": [paper_id]}]
    db.init_db()
    assert client.get(path).json() == renamed.json()
    assert client.delete(f"{path}/{folder_id}").json() == []
    assert client.get(f"/api/papers/{paper_id}/file").content == original
    assert source.is_file()


def test_lazy_blocks_column_order_and_normalization(isolated_client):
    client, papers, _ = isolated_client
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((40, 22), "Header")
        page.insert_text((45, 340), "Left second")
        page.insert_text((45, 155), "Left first inter-\nnational example")
        page.insert_text((330, 155), "Right first")
        page.insert_text((330, 370), "x = y")
        page.insert_text((40, 90), "Title " + "W" * 35, fontsize=14)
        page.insert_text((40, 730), "Fig. 1. " + "W" * 40)
        page.insert_text((40, 782), "1")
        doc.new_page()
        doc.save(papers / "columns.pdf")
    pid = client.get("/api/papers").json()[0]["id"]
    path = f"/api/papers/{pid}/blocks"
    blocks = client.get(path).json()
    assert [b["text"].split()[0] for b in blocks[:-1]] == [
        "Title", "Left", "Left", "Right", "x", "Fig."
    ]
    assert blocks[1]["text"] == "Left first international example"
    assert blocks[1]["norm_bbox"][0] == 0.075
    assert blocks[3]["norm_bbox"][0] == 0.55
    assert blocks[0]["block_type"] == "heading"
    assert blocks[4]["block_type"] == blocks[-1]["block_type"] == "formula_or_noise"
    assert blocks[5]["block_type"] == "caption"
    assert blocks[-1]["id"] == f"{pid}_p2_b0"
    assert client.get(path + "?page=1").json() == blocks[:-1]
    assert client.get(path + "?page=0").status_code == 422
    assert client.get(path + "?page=3").status_code == 404


def test_table_translation_and_layout_upgrade(isolated_client, monkeypatch):
    client, papers, _ = isolated_client
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((60, 80), "Unchanged paragraph.")
        for x in (60, 200, 340, 480):
            page.draw_line((x, 100), (x, 200))
        for y in (100, 125, 200):
            page.draw_line((60, y), (480, y))
        for y, row in [(117, ["State", "Action", "Report"]),
                       (142, ["42", "Acquire if", "Anomaly"]),
                       (155, ["", "permitted", ""]),
                       (180, ["25", "Stop", "Normal"])]:
            for j, text in enumerate(row):
                if text:
                    page.insert_text((65 + j * 140, y), text)
        doc.save(papers / "grid.pdf")
    pid = client.get("/api/papers").json()[0]["id"]
    base = f"/api/papers/{pid}"
    blocks = client.get(base + "/blocks").json()
    assert len(blocks) == 2
    assert blocks[1]["cells"][1] == ["42", "Acquire if permitted", "Anomaly"]
    with db.get_conn() as conn:
        conn.execute("UPDATE paper_blocks SET layout=NULL")
        conn.execute("""INSERT INTO paper_translations
            (block_id,paper_id,page_num,translated_text) VALUES (?,?,1,?)""",
            (blocks[0]["id"], pid, "正文"))
    def translate(batch, model):
        assert len(batch) == 7
        return {item["id"]: "译" + item["text"] for item in reversed(batch)}

    monkeypatch.setattr(paper_blocks, "_translate", translate)
    result = client.post(base + "/translate_page", json={"page_num": 1}).json()
    assert result[0]["translated_text"] == "正文"
    assert result[1]["translated_cells"][2] == ["25", "译Stop", "译Normal"]
    assert client.get(base + "/blocks?complete_only=true").json() == result


def test_page_translation_atomic_cache_and_missing_ids(isolated_client, monkeypatch):
    client, _, _ = isolated_client
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    with fitz.open() as doc:
        page = doc.new_page()
        for i, text in enumerate(["First line.", "Other paragraph.", "x = y"]):
            page.insert_text((70, 100 + 70 * i), text)
        pdf = doc.tobytes()
    pid = client.post("/api/papers/upload", files={
        "file": ("test.pdf", pdf, "application/pdf")
    }).json()["id"]
    base = f"/api/papers/{pid}"
    assert client.get(base + "/blocks?complete_only=true").json() == []
    with db.get_conn() as conn:
        assert conn.execute("SELECT COUNT(*) FROM paper_blocks").fetchone()[0] == 3
    batches = []

    def fake_chat(self, messages, tools):
        if len(batches) == 2:
            assert self.model == "test-full-translation"
        assert messages[0]["content"] == paper_blocks.TRANSLATION_PROMPT
        batch = json.loads(messages[1]["content"])
        batches.append(batch)
        result = [{"id": item["id"], "translated_text": "译" + item["text"]}
                  for item in reversed(batch)]
        return SimpleNamespace(content=json.dumps(result[1:] if len(batches) == 1 else result))

    monkeypatch.setattr(paper_blocks.LLM, "chat", fake_chat)
    monkeypatch.setattr(paper_blocks.LiteLLM, "chat", fake_chat)

    def translate():
        return client.post(base + "/translate_page", json={"page_num": 1})

    assert translate().status_code == 502
    assert all(b["translated_text"] is None for b in client.get(base + "/blocks").json())
    result = translate().json()
    assert [b["translated_text"] for b in result] == ["译First line.", "译Other paragraph.", None]
    db.init_db()
    assert client.get(base + "/blocks?page=1").json() == translate().json() == result
    assert len(batches) == 2 and len(batches[1]) == 2
    assert [item["id"] for item in batches[1]] == ["0", "1"]
    assert client.get(base + "/blocks?complete_only=true").json() == result
    with db.get_conn() as conn:
        conn.execute("DELETE FROM paper_translations WHERE block_id=?", (result[1]["id"],))
    assert client.get(base + "/blocks?complete_only=true").json() == []
    assert client.post(base + "/translate_page", json={
        "page_num": 1, "model": "test-full-translation"
    }).json() == result
    assert batches[2] == [batches[1][1]]


def test_upload_stream_update_search_and_delete_paper(isolated_client):
    client, papers_dir, _ = isolated_client

    # 1. Reject invalid non-PDF payload
    bad_resp = client.post(
        "/api/papers/upload",
        files={"file": ("fake.pdf", b"not a pdf file", "application/pdf")},
    )
    assert bad_resp.status_code == 400

    # 2. Upload real PDF (including traversal characters in filename to test sanitization)
    pdf_bytes = _create_sample_pdf("Deep Residual Compensation for Radar Tracking", pages=2)
    up_resp = client.post(
        "/api/papers/upload",
        files={"file": ("../../Radar_Tracking.pdf", pdf_bytes, "application/pdf")},
    )
    assert up_resp.status_code == 200
    paper = up_resp.json()
    paper_id = paper["id"]
    assert paper["fileName"] == "Radar_Tracking.pdf"
    assert paper["pageCount"] == 2
    assert (papers_dir / "Radar_Tracking.pdf").is_file()

    # 3. Stream PDF bytes back
    file_resp = client.get(f"/api/papers/{paper_id}/file")
    assert file_resp.status_code == 200
    assert file_resp.headers["content-type"].startswith("application/pdf")
    assert file_resp.content.startswith(b"%PDF-")

    # 4. Update metadata & lastOpenedPage
    patch_resp = client.patch(
        f"/api/papers/{paper_id}",
        json={
            "authors": "Zhang et al.",
            "year": "2026",
            "tags": ["radar", "kalman"],
            "lastOpenedPage": 2,
        },
    )
    assert patch_resp.status_code == 200
    updated = patch_resp.json()
    assert updated["authors"] == "Zhang et al."
    assert updated["tags"] == ["radar", "kalman"]
    assert updated["lastOpenedPage"] == 2

    # 5. Query filter
    q_resp = client.get("/api/papers", params={"query": "kalman"})
    assert q_resp.status_code == 200
    assert len(q_resp.json()) == 1
    empty_resp = client.get("/api/papers", params={"query": "nonexistent-keyword"})
    assert empty_resp.json() == []

    # 6. Delete record (keep file=false check)
    del_resp = client.delete(f"/api/papers/{paper_id}", params={"delete_file": "false"})
    assert del_resp.status_code == 200
    assert client.get("/api/papers").json() == []


def test_blocks_arbitrary_path_outside_papers_dir(isolated_client, tmp_path: Path):
    client, _, lib_dir = isolated_client
    outside_pdf = tmp_path / "secret_outside.pdf"
    outside_pdf.write_bytes(_create_sample_pdf("Outside Secret Document", pages=1))

    # Manually tamper catalog.json to point outside papers/
    catalog_dir = lib_dir / "medlib"
    catalog_dir.mkdir(parents=True, exist_ok=True)
    fake_id = "a" * 64
    (catalog_dir / "catalog.json").write_text(
        json.dumps(
            [
                {
                    "id": fake_id,
                    "title": "Secret",
                    "file_path": str(outside_pdf),
                    "file_name": "secret_outside.pdf",
                }
            ]
        ),
        encoding="utf-8",
    )

    # Listing ignores outside paths and direct file fetch returns 404/403 (never leaks bytes)
    assert client.get("/api/papers").json() == []
    resp = client.get(f"/api/papers/{fake_id}/file")
    assert resp.status_code in (403, 404)


def test_workspace_state_persistence(isolated_client):
    client, _, _ = isolated_client
    put_resp = client.put(
        "/api/workspace/state",
        json={
            "openPaperIds": ["p1", "p2"],
            "activePaperId": "p2",
            "paperPages": {"p1": 3, "p2": 7},
            "activeSessionId": "s1",
        },
    )
    assert put_resp.status_code == 200

    get_resp = client.get("/api/workspace/state")
    assert get_resp.status_code == 200
    assert get_resp.json()["activePaperId"] == "p2"
    assert get_resp.json()["paperPages"]["p2"] == 7

"""Automated tests for Rayfolio V0.1 Stage 4 (BGE-M3 RAG & SSE streaming chat)."""

from __future__ import annotations

import json
from pathlib import Path
from unittest import mock

import fitz
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.services import rag_service
from corecoder.llm import LLMResponse


def _make_two_topic_pdf() -> bytes:
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text(
        (72, 80),
        (
            "Adaptive Wireless Jamming Detection\n"
            "Page 1 introduces transformer attention mechanisms for spectrum sensing "
            "and physical layer interference classification in 6G MIMO systems."
        ),
    )
    p2 = doc.new_page()
    p2.insert_text(
        (72, 80),
        (
            "Section 2: Extended Kalman Filter State Estimation\n"
            "The nonlinear state transition equation updates the covariance matrix "
            "using recursive Bayesian Kalman gain compensation for trajectory tracking."
        ),
    )
    raw = doc.tobytes()
    doc.close()
    return raw


@pytest.fixture()
def rag_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    papers_dir = tmp_path / "papers"
    lib_dir = tmp_path / ".rayfolio_library"
    idx_dir = tmp_path / ".rayfolio_index"
    db_path = lib_dir / "workbench.db"

    papers_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("RAYFOLIO_PAPERS_DIR", str(papers_dir))
    monkeypatch.setenv("RAYFOLIO_LIBRARY_DIR", str(lib_dir))
    monkeypatch.setenv("RAYFOLIO_INDEX_DIR", str(idx_dir))
    monkeypatch.setenv("RAYFOLIO_DB_PATH", str(db_path))
    monkeypatch.setenv("RAYFOLIO_EMBED_MODEL", "BAAI/bge-m3")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-secret-key-do-not-expose")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://api.deepseek.com")
    monkeypatch.setenv("RAYFOLIO_MODEL", "deepseek-flash")
    monkeypatch.setenv("RAYFOLIO_ANSWER_MODEL", "deepseek-flash")

    with TestClient(app) as client:
        yield client, papers_dir, lib_dir, idx_dir


def test_model_status_hides_api_key_and_detects_bge_cache(rag_client):
    client, _, _, _ = rag_client
    resp = client.get("/api/models/status")
    assert resp.status_code == 200
    body = resp.json()
    assert body["configured"] is True
    assert body["defaultModel"] == "deepseek-flash"
    assert body["embedModel"] == "BAAI/bge-m3"
    assert body["embedCached"] is True
    # Ensure secret API key is never leaked in response payload
    assert "sk-test-secret-key-do-not-expose" not in json.dumps(body)


@pytest.mark.parametrize("skill_id", [None, "repro_experiment_design"])
def test_folder_import_and_chat_exclude_indexes_outside_folder(rag_client, monkeypatch, skill_id):
    client, _, _, idx_dir = rag_client

    def upload(filename, folder_name=None):
        with fitz.open() as doc:
            doc.new_page().insert_text((72, 80), filename + " experimental evidence")
            pdf = doc.tobytes()
        response = client.post(
            "/api/papers/upload",
            data={"folder_name": folder_name} if folder_name else {},
            files={"file": (filename, pdf, "application/pdf")},
        )
        assert response.status_code == 200
        return response.json()["id"]

    first = upload("First.pdf", "Matched papers")
    second = upload("Second.pdf", "Matched papers")
    outside = upload("Outside.pdf")
    (folder,) = client.get("/api/papers/folders").json()
    assert folder["name"] == "Matched papers"
    assert set(folder["paperIds"]) == {first, second}

    idx_dir.mkdir(exist_ok=True, parents=True)
    for paper_id, score in [(first, 0.4), (second, 0.6), (outside, 1.0)]:
        (idx_dir / f"{paper_id[:12]}.json").write_text(json.dumps([
            {"page": 1, "chunk_id": 0, "text": f"Evidence for {paper_id}", "embedding": [score, 0]},
        ]), encoding="utf8")
    embedder = mock.Mock()
    embedder.encode.return_value = np.array([[1.0, 0.0]])
    monkeypatch.setattr(rag_service, "get_shared_embed_model", lambda: embedder)
    monkeypatch.setattr(
        "corecoder.llm.LLM.chat",
        lambda *args, **kwargs: LLMResponse(content="Folder answer", prompt_tokens=0, completion_tokens=0),
    )
    request = {
        "scope": "folder", "folderId": folder["id"], "paperId": outside,
        "skill_id": skill_id, "message": "Compare performance.", "model": "deepseek-flash",
    }
    response = client.post("/api/chat/stream", json=request)
    events = [json.loads(line[5:]) for line in response.text.splitlines() if line.startswith("data:")]
    meta = next(event for event in events if event["type"] == "meta")
    assert {citation["paperId"] for citation in meta["citations"]} == {first, second}
    assert any(event["type"] == "done" for event in events)

    response = client.post("/api/chat/stream", json={**request, "folderId": "missing"})
    assert "error" in response.text and "citations" not in response.text


def test_real_bge_m3_indexing_and_semantic_search(rag_client):
    client, _, lib_dir, idx_dir = rag_client

    up = client.post(
        "/api/papers/upload",
        files={"file": ("Kalman_6G.pdf", _make_two_topic_pdf(), "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    # Build real BGE-M3 index offline synchronously
    chunk_count = rag_service.build_paper_index_sync(paper_id, "medlib")
    assert chunk_count >= 2
    assert (idx_dir / f"{paper_id[:12]}.json").is_file()
    assert (lib_dir / "medlib" / "index.faiss").is_file()

    status_resp = client.get(f"/api/papers/{paper_id}/index-status")
    assert status_resp.status_code == 200
    assert status_resp.json()["indexStatus"] == "ready"
    assert status_resp.json()["chunkCount"] == chunk_count

    # Semantic query about Kalman covariance should rank Page 2 first
    search_resp = client.post(
        "/api/papers/search",
        json={
            "query": "Kalman filter covariance matrix state transition",
            "paperId": paper_id,
            "topK": 2,
        },
    )
    assert search_resp.status_code == 200
    data = search_resp.json()
    assert data["indexStatus"] == "ready"
    assert len(data["results"]) >= 1
    assert data["results"][0]["page"] == 2
    assert data["results"][0]["score"] > 0.3


def test_sessions_and_sse_streaming_chat_persistence(rag_client):
    client, _, _, _ = rag_client

    up = client.post(
        "/api/papers/upload",
        files={"file": ("Kalman_6G.pdf", _make_two_topic_pdf(), "application/pdf")},
    )
    paper_id = up.json()["id"]
    rag_service.build_paper_index_sync(paper_id, "medlib")

    def _fake_llm_chat(self, messages, tools=None, on_token=None):
        parts = ["根据第 2 页证据，状态更新公式为 ", "$$x_k = F x_{k-1} + w_k$$", " [P2]。"]
        for tok in parts:
            if on_token:
                on_token(tok)
        return LLMResponse(
            content="".join(parts),
            prompt_tokens=120,
            completion_tokens=24,
        )

    with mock.patch("corecoder.llm.LLM.chat", new=_fake_llm_chat):
        with client.stream(
            "POST",
            "/api/chat/stream",
            json={
                "paperId": paper_id,
                "scope": "paper",
                "message": "请解释卡尔曼状态转移方程",
                "model": "deepseek-flash",
                "topK": 2,
            },
        ) as resp:
            assert resp.status_code == 200
            raw_lines = [
                line[5:].strip()
                for line in resp.iter_lines()
                if line.startswith("data:")
            ]

    events = [json.loads(item) for item in raw_lines]
    event_types = [e["type"] for e in events]
    assert "meta" in event_types
    assert "token" in event_types
    assert "done" in event_types

    meta_evt = next(e for e in events if e["type"] == "meta")
    session_id = meta_evt["sessionId"]
    assert len(meta_evt["citations"]) >= 1

    # Verify session & multi-turn messages + citations persisted in SQLite
    detail_resp = client.get(f"/api/sessions/{session_id}")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert len(detail["messages"]) == 2
    assert detail["messages"][0]["role"] == "user"
    assert detail["messages"][1]["role"] == "assistant"
    assert "$$x_k = F x_{k-1} + w_k$$" in detail["messages"][1]["content"]
    assert len(detail["messages"][1]["citations"]) >= 1

    # Clear messages & delete session
    cleared = client.post(f"/api/sessions/{session_id}/clear")
    assert cleared.status_code == 200
    assert cleared.json()["messages"] == []

    deleted = client.delete(f"/api/sessions/{session_id}")
    assert deleted.status_code == 200
    assert client.get(f"/api/sessions/{session_id}").status_code == 404


def test_translate_stream_sse_without_polluting_sessions(rag_client):
    client, _, _, _ = rag_client

    def _fake_translate_chat(self, messages, tools=None, on_token=None):
        parts = ["两个 Qwen3-8B 适配器共享 20,000 个配对公共状态", "（监督微调 SFT）。"]
        for tok in parts:
            if on_token:
                on_token(tok)
        return LLMResponse(
            content="".join(parts), prompt_tokens=60, completion_tokens=18
        )

    with mock.patch("corecoder.llm.LLM.chat", new=_fake_translate_chat):
        with client.stream(
            "POST",
            "/api/translate/stream",
            json={
                "text": "Two Qwen3-8B adapters share 20,000 paired public states.",
                "paperTitle": "RF-Agent",
                "page": 8,
                "model": "deepseek-flash",
            },
        ) as resp:
            assert resp.status_code == 200
            events = [
                json.loads(line[5:].strip())
                for line in resp.iter_lines()
                if line.startswith("data:")
            ]

    tokens = "".join(e["delta"] for e in events if e["type"] == "token")
    assert "Qwen3-8B" in tokens
    assert any(e["type"] == "done" for e in events)
    # In-place translation must not create or pollute chat_sessions
    assert client.get("/api/sessions").json() == []


@pytest.mark.parametrize("streamed,answer", [
    ("", "一次返回完整答案"),
    ("第一段", "第一段第二段"),
    ("全部正文", "全部正文"),
])
def test_chat_sends_complete_answer_once(rag_client, streamed, answer):
    client, *_ = rag_client

    def respond(self, messages, tools, on_token):
        if streamed:
            on_token(streamed)
        return LLMResponse(content=answer)

    with mock.patch("corecoder.llm.LLM.chat", respond):
        resp = client.post("/api/chat/stream", json={"message": "问题", "scope": "paper"})
    events = [json.loads(line[5:]) for line in resp.iter_lines() if line.startswith("data:")]
    assert "".join(e["delta"] for e in events if e["type"] == "token") == answer
    assert events[-1]["type"] == "done"


@pytest.mark.parametrize("failure", ["empty", "init", "timeout"])
def test_chat_reports_missing_reply(rag_client, failure, monkeypatch):
    import time
    from backend.services import chat_service

    client, *_ = rag_client

    def respond(**kwargs):
        if failure == "timeout":
            time.sleep(.35)
        return LLMResponse(content="  ")

    monkeypatch.setattr(chat_service, "CHAT_IDLE_SECONDS", .05)
    with mock.patch.object(chat_service, "LLM") as llm:
        if failure == "init":
            llm.side_effect = ValueError("模型初始化失败")
        llm.return_value.chat.side_effect = respond
        resp = client.post("/api/chat/stream", json={"message": "问题", "scope": "paper"})
    events = [json.loads(line[5:]) for line in resp.iter_lines() if line.startswith("data:")]
    assert events[-1]["type"] == "error"
    assert {"empty": "未返回正文", "init": "初始化失败", "timeout": "超时"}[failure] in events[-1]["message"]
    assert not any(e["type"] == "done" for e in events)

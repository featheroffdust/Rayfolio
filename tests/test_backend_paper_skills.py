"""Automated tests for Single-Paper Technical Proposal Skills architecture & hybrid retrieval."""

from __future__ import annotations

import json
import re
from pathlib import Path
from unittest import mock

import fitz
import pytest
from fastapi.testclient import TestClient

from backend import db
from backend.main import app
from backend.schemas import PaperOutlineItemOut
from backend.services import chat_service, rag_service
from backend.skills.paper_skills import PAPER_SKILLS, resolve_skill
from corecoder.llm import LLMResponse


def _make_structured_toc_pdf() -> bytes:
    """Create a 6-page academic PDF with embedded PDF TOC bookmarks across sections."""
    doc = fitz.open()
    pages_content = [
        (
            "1. Introduction\n"
            "Active radio-frequency spectrum sensing under receiver budget constraints requires "
            "closed-loop decision making and online evidence verification across channels."
        ),
        (
            "2. System Architecture and Framework\n"
            "Our hierarchical pipeline consists of Stage 1 Supervisory Planner, Stage 2 Deterministic "
            "RF Executor, and Stage 3 Trajectory Compliance Auditor modules."
        ),
        (
            "3. Problem Formulation and Assumptions\n"
            "We assume stationary channel coherence within each sensing slot and bounded noise variance. "
            "The optimization objective minimizes expected sensing cost subject to error bounds."
        ),
        (
            "4. Core Algorithm and Pseudocode\n"
            "Algorithm 1 updates belief state b_t using posterior log-likelihood ratios and selects "
            "the next sensing action until stopping threshold tau_stop is satisfied."
        ),
        (
            "5. Experimental Evaluation and Baselines\n"
            "We evaluate against greedy direct-action and random sensing baselines using joint success "
            "rate and acquisition cost metrics, without releasing proprietary raw RF waveforms."
        ),
        (
            "6. Limitations and Conclusion\n"
            "A key limitation is performance degradation under abrupt non-stationary jamming topology "
            "shifts and high-dimensional multi-node coordination overhead."
        ),
    ]
    for text in pages_content:
        page = doc.new_page()
        page.insert_text((72, 80), text)

    doc.set_toc(
        [
            [1, "1. Introduction", 1],
            [1, "2. System Architecture and Framework", 2],
            [1, "3. Problem Formulation and Assumptions", 3],
            [1, "4. Core Algorithm and Pseudocode", 4],
            [1, "5. Experimental Evaluation and Baselines", 5],
            [1, "6. Limitations and Conclusion", 6],
        ]
    )
    raw = doc.tobytes()
    doc.close()
    return raw


def _make_no_toc_pdf() -> bytes:
    """Create a multi-page PDF without any PDF TOC bookmarks or numbered section headings."""
    doc = fitz.open()
    chunks = [
        (
            "Wireless cognitive radio receiver observes noisy channel samples and iteratively refines "
            "posterior occupancy probabilities under strict energy constraints."
        ),
        (
            "Our proposed architecture pipeline couples a lightweight neural feature encoder with a "
            "recurrent belief tracker module and threshold controller for data flow processing."
        ),
        (
            "Training hyperparameters use learning rate 1e-4, batch size 32, and evaluation baselines "
            "compare rule-based threshold detection against learned policy networks on synthetic metrics."
        ),
        (
            "Computational complexity scales quadratically with antenna count, creating deployment "
            "overhead and edge case failure when SNR drops below -12 dB."
        ),
    ]
    for text in chunks:
        page = doc.new_page()
        page.insert_text((72, 80), text)
    raw = doc.tobytes()
    doc.close()
    return raw


def _parse_sse_events(raw_text: str) -> list[dict]:
    events: list[dict] = []
    for block in raw_text.split("\n\n"):
        for line in block.splitlines():
            stripped = line.strip()
            if stripped.startswith("data:"):
                payload = stripped[5:].strip()
                if payload:
                    events.append(json.loads(payload))
    return events


@pytest.fixture()
def skills_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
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
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-skills-key")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://api.deepseek.com")
    monkeypatch.setenv("RAYFOLIO_MODEL", "deepseek-flash")
    monkeypatch.setenv("RAYFOLIO_ANSWER_MODEL", "deepseek-flash")

    with TestClient(app) as client:
        yield client


def test_scenario1_three_skill_buttons_pass_skill_id_and_prompts(skills_client: TestClient):
    """Scenario 1: All 3 one-click skill_ids resolve their dedicated System Prompt, TOC chunks,
    and stream structured output in ascending (page_num, chunk_index) order."""
    up = skills_client.post(
        "/api/papers/upload",
        files={"file": ("RF_Agent_TOC.pdf", _make_structured_toc_pdf(), "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    rag_service.build_paper_index_sync(paper_id, "medlib")

    button_cases = [
        ("tech_roadmap", "生成核心技术路线与模块拆解", "首席技术架构师", "### 1. 核心问题与系统输入/输出边界\n系统架构拆解 [p.2]。"),
        ("method_critique", "分析模型假设与方法局限性", "严苛的顶会审稿人", "### 1. 显式与隐式前置假设清单\n静态信道假设【原文依据 p.3】【审稿人批判性补充】。"),
        ("repro_experiment_design", "请从论文中提炼核心算法流程与模块机制；由于我本地没有该论文的数据集，请基于论文任务设定，为我设计一套可落地的合成仿真数据方案和 Baseline 对比实验。", "通信与人工智能领域的资深算法工程师", "### 1. 核心算法到底是怎么跑的（原理与伪代码）\n伪代码流程【原文依据 p.4】【工程补充设计】。"),
    ]

    for skill_id, button_title, expected_role_phrase, fake_answer in button_cases:
        captured_messages: list[dict] = []

        def _fake_chat(self, messages, tools=None, on_token=None, _ans=fake_answer):
            captured_messages.extend(messages)
            if on_token:
                on_token(_ans)
            return LLMResponse(content=_ans, prompt_tokens=120, completion_tokens=60)

        with mock.patch("backend.services.chat_service.LLM.chat", new=_fake_chat):
            resp = skills_client.post(
                "/api/chat/stream",
                json={
                    "paperId": paper_id,
                    "scope": "paper",
                    "message": button_title,
                    "skill_id": skill_id,
                    "model": "deepseek-flash",
                },
            )

        assert resp.status_code == 200
        events = _parse_sse_events(resp.text)
        meta_ev = next(e for e in events if e["type"] == "meta")
        assert meta_ev["skillId"] == skill_id

        # Verify recalled chunks are strictly sorted by (page, chunkId)
        cits = meta_ev["citations"]
        assert len(cits) >= 3
        keys = [(c["page"], c["chunkId"]) for c in cits]
        assert keys == sorted(keys)

        # Verify dedicated Skill System Prompt was injected
        assert [m for m in captured_messages if m["role"] == "system"] == [captured_messages[0]]
        assert captured_messages[-1]["content"].endswith(button_title)
        assert expected_role_phrase in captured_messages[0]["content"]
        assert captured_messages[0]["content"] == PAPER_SKILLS[skill_id].system_prompt

        streamed_text = "".join(e["delta"] for e in events if e["type"] == "token")
        assert streamed_text == fake_answer


def test_scenario2_missing_toc_falls_back_to_hybrid_probe_retrieval(skills_client: TestClient):
    """Scenario 2: When a paper has no TOC outline, Skill retrieval seamlessly falls back
    to BGE-M3 Dense + BM25 Sparse hybrid retrieval with window_expand=1 and ascending order."""
    up = skills_client.post(
        "/api/papers/upload",
        files={"file": ("No_TOC_Paper.pdf", _make_no_toc_pdf(), "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    rag_service.build_paper_index_sync(paper_id, "medlib")

    # Confirm outline is empty (or force empty outline) to verify missing-TOC fallback
    spec = PAPER_SKILLS["tech_roadmap"]
    search_resp = rag_service.search_paper_for_skill(
        skill=spec,
        user_query=spec.name,
        paper_id=paper_id,
        library_name="medlib",
        outline_override=[],
    )
    assert search_resp.indexStatus == "ready"
    assert len(search_resp.results) >= 3

    # Verify ascending (page_num, chunk_index) ordering and deduplication
    seen_pairs = [(c.page, c.chunkId) for c in search_resp.results]
    assert seen_pairs == sorted(seen_pairs)
    assert len(seen_pairs) == len(set(seen_pairs))
    # Page 2 contains "architecture pipeline ... recurrent belief tracker module ... data flow"
    assert any(c.page == 2 for c in search_resp.results)


def test_scenario3_free_query_no_dataset_routes_to_repro_experiment_design(skills_client: TestClient):
    """Scenario 3: Free-text input '没有数据集怎么设计对比实验' (with skill_id=null) automatically
    routes to `repro_experiment_design` and suppresses prior refusal pollution."""
    routed = resolve_skill(None, "没有数据集怎么设计对比实验")
    assert routed is not None
    assert routed.id == "repro_experiment_design"

    # Also verify general questions stay on generic RAG (None)
    assert resolve_skill(None, "公式 (3) 中的符号 tau 代表什么物理含义？") is None

    up = skills_client.post(
        "/api/papers/upload",
        files={"file": ("RF_NoData.pdf", _make_structured_toc_pdf(), "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    rag_service.build_paper_index_sync(paper_id, "medlib")

    # Seed a session containing an old refusal turn to verify anti-refusal isolation
    sess = db.create_chat_session(
        session_id="sess_refusal_check",
        title="旧对话",
        model="deepseek-flash",
        paper_id=paper_id,
    )
    db.add_chat_message(
        message_id="msg_old_u",
        session_id=sess["id"],
        role="user",
        content="怎么复现实验？",
    )
    db.add_chat_message(
        message_id="msg_old_a",
        session_id=sess["id"],
        role="assistant",
        content="当前检索到的 5 个片段不足以支撑本次提问，信息不足无法复现。",
    )

    captured_messages: list[dict] = []
    expected_design_reply = (
        "### 1. 核心算法到底是怎么跑的（原理与伪代码）\n基于信念状态更新【原文依据 p.4】。\n\n"
        "### 3. 无公开数据时的替代数据 / 仿真构建方案【工程补充设计】\n构建轻量合成信道生成器。\n\n"
        "### 4. Baseline 与算法对比实验设计【工程补充设计】\n"
        "| 方法名称 | 核心改动 / 控制变量 | 预期关键指标变化趋势 | 验证的核心假设 |\n"
        "| --- | --- | --- | --- |\n"
        "| Rule-Baseline | 固定阈值 | 成功率较低 | 验证闭环增益 |"
    )

    def _fake_chat(self, messages, tools=None, on_token=None):
        captured_messages.extend(messages)
        if on_token:
            on_token(expected_design_reply)
        return LLMResponse(content=expected_design_reply, prompt_tokens=200, completion_tokens=110)

    with mock.patch("backend.services.chat_service.LLM.chat", new=_fake_chat):
        resp = skills_client.post(
            "/api/chat/stream",
            json={
                "sessionId": sess["id"],
                "paperId": paper_id,
                "scope": "paper",
                "message": "没有数据集怎么设计对比实验",
                "skill_id": None,
                "model": "deepseek-flash",
            },
        )

    assert resp.status_code == 200
    events = _parse_sse_events(resp.text)
    meta_ev = next(e for e in events if e["type"] == "meta")
    assert meta_ev["skillId"] == "repro_experiment_design"

    # System prompt must be REPRO_EXPERIMENT_DESIGN_PROMPT with anti-refusal directive
    assert "严禁以“片段未给出”为由拒绝设计" in captured_messages[0]["content"]
    # Old refusal assistant message must have been filtered out of prompt history
    assert all("不足以支撑本次提问" not in m["content"] for m in captured_messages)

    streamed = "".join(e["delta"] for e in events if e["type"] == "token")
    assert "【工程补充设计】" in streamed


def test_repro_balances_context_even_when_late_pages_rank_highest(monkeypatch, tmp_path):
    skill = PAPER_SKILLS["repro_experiment_design"]
    outline = [
        PaperOutlineItemOut(title=title, page=page, level=level)
        for title, page, level in [
            ("Introduction", 1, 1),
            ("1) We develop an architecture", 1, 3),
            ("III. System Model", 3, 1),
            ("IV. RF-AGENT ARCHITECTURE", 4, 1),
            ("V. Experiments", 6, 1),
            ("A. Experimental Setup", 6, 2),
            ("B. Evaluation Protocol", 7, 2),
            ("C. Results", 9, 2),
            ("VI. Conclusion", 11, 1),
        ]
    ]
    records = [
        {"page": page, "chunk_id": chunk, "text": f"sample {page}-{chunk}"}
        for page in range(11, 0, -1)
        for chunk in range(5, -1, -1)
    ]
    records.append(records[-18].copy())
    monkeypatch.setattr(rag_service.paper_service, "get_paper", lambda *_: mock.Mock(id="id", title="RF"))
    monkeypatch.setattr(rag_service.paper_service, "get_paper_pdf_path", lambda *_: tmp_path)
    monkeypatch.setattr(rag_service, "_index_file_for_paper", lambda _: tmp_path / "missing")
    monkeypatch.setattr(rag_service, "get_paper_index_status", lambda *_: mock.Mock(indexStatus="indexing"))
    monkeypatch.setattr(rag_service, "_extract_unindexed_paper_records", lambda _: records)
    monkeypatch.setattr(
        rag_service, "_compute_bm25_sparse_scores",
        lambda texts, _: rag_service.np.arange(len(texts), dtype=float),
    )

    hits = rag_service.search_paper_for_skill(skill, "test", "id", outline_override=outline).results
    messages = chat_service._build_rag_messages([], "test", "RF", hits, None, skill)
    keys = [
        (int(page), int(chunk))
        for page, chunk in re.findall(r"页码: p\.(\d+) \| 切片: #(\d+)", messages[-1]["content"])
    ]
    assert len(keys) == 16
    assert keys == sorted(set(keys))
    assert {page for page, _ in keys[:8]} == {3, 4, 5}
    assert {page for page, _ in keys[8:]} == {6, 7, 8}
    assert keys[-2:] == [(8, 4), (8, 5)]


@pytest.mark.parametrize("multiple", [False, True])
def test_method_fusion_uses_selected_papers(skills_client, multiple):
    ids = [skills_client.post("/api/papers/upload", files={"file": (name, pdf, "application/pdf")}).json()["id"]
           for name, pdf in [("a.pdf", _make_structured_toc_pdf()), ("b.pdf", _make_no_toc_pdf())]]
    references = {"fusionPaperId": ids[1]}
    if multiple:
        with fitz.open() as doc:
            doc.new_page().insert_text((72, 80), "Third method. " * 7)
            pdf = doc.tobytes()
        ids.append(skills_client.post("/api/papers/upload", files={"file": ("third.pdf", pdf, "application/pdf")}).json()["id"])
        references = {"fusionPaperIds": ids[1:]}
    with mock.patch("backend.services.chat_service.LLM.chat", return_value=LLMResponse(content="融合方案")), \
         mock.patch.object(rag_service, "trigger_paper_index_background"):
        resp = skills_client.post("/api/chat/stream", json={
            "paperId": ids[0], **references, "message": "融合所选论文",
            "skill_id": "method_fusion", "scope": "paper",
        })
    events = _parse_sse_events(resp.text)
    assert events[-1]["type"] == "done", events[-1]
    assert {c["paperId"] for e in events if e["type"] == "meta" for c in e["citations"]} == set(ids)

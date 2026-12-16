"""Multi-turn streaming RAG conversation service reusing `corecoder.config` & `corecoder.llm`."""

from __future__ import annotations

import asyncio
import json
import logging
import queue
import threading
import time
import uuid
from typing import AsyncIterator

from corecoder.branding import rayfolio_env

from fastapi import HTTPException

from corecoder.config import Config
from corecoder.llm import LLM, LiteLLM
from backend import db
from backend.schemas import (
    ChatFolderCreateRequest,
    ChatFolderOut,
    ChatMessageOut,
    ChatSessionDetailOut,
    ChatSessionSummaryOut,
    ChatStreamRequest,
    CitationOut,
    CreateSessionRequest,
    ModelOptionOut,
    ModelStatusOut,
    SelectedContextIn,
    TranslateStreamRequest,
    UpdateSessionRequest,
)
from backend.services import paper_folders, paper_service, rag_service
from backend.skills.paper_skills import SkillSpec, resolve_skill


CHAT_IDLE_SECONDS = 180
logger = logging.getLogger("rayfolio.chat")


def _is_reasoning_model(model_name: str) -> bool:
    low = (model_name or "").strip().lower()
    return any(
        tag in low
        for tag in ("reasoner", "v4-pro", "-pro", "thinking", "deepseek-r1", "/r1", "o1", "o3", "o4")
    )


class _GenerationCancelled(Exception):
    """Raised inside `on_token` when the client aborts SSE generation."""


def _load_fresh_config() -> Config:
    return Config.from_env()


def get_default_answer_model(config: Config | None = None) -> str:
    cfg = config or _load_fresh_config()
    return (
        rayfolio_env("ANSWER_MODEL")
        or cfg.model
        or "deepseek-flash"
    ).strip()


def get_model_status() -> ModelStatusOut:
    cfg = _load_fresh_config()
    default_model = get_default_answer_model(cfg)

    preset_options = [
        ModelOptionOut(id="deepseek-flash", label="DeepSeek Flash"),
        ModelOptionOut(id="deepseek-v4-pro", label="DeepSeek V4 Pro"),
    ]
    if not any(m.id == default_model for m in preset_options):
        preset_options.insert(
            0, ModelOptionOut(id=default_model, label=default_model)
        )

    embed_name = rag_service.get_configured_embed_model_name()
    return ModelStatusOut(
        configured=bool(cfg.api_key and cfg.api_key.strip()),
        provider=cfg.provider,
        baseUrl=cfg.base_url or "https://api.openai.com/v1",
        defaultModel=default_model,
        availableModels=preset_options,
        embedModel=embed_name,
        embedCached=rag_service.is_embed_model_cached(embed_name),
        embedLoaded=rag_service.is_embed_model_loaded(),
    )


def _row_to_session_summary(row: dict) -> ChatSessionSummaryOut:
    return ChatSessionSummaryOut(
        id=row["id"],
        title=row["title"],
        paperId=row.get("paper_id"),
        folderId=row.get("folder_id"),
        libraryName=row.get("library_name") or "medlib",
        model=row["model"],
        createdAt=row["created_at"],
        updatedAt=row["updated_at"],
    )


def _row_to_message_out(
    row: dict, paper_id_hint: str = "", paper_title_hint: str = ""
) -> ChatMessageOut:
    selected_ctx = None
    if row.get("selected_text"):
        raw_page = row.get("selected_page")
        is_chat_quote = raw_page == 0
        selected_ctx = SelectedContextIn(
            paperId=paper_id_hint,
            paperTitle=paper_title_hint,
            page=0 if is_chat_quote else int(raw_page or 1),
            source="chat" if is_chat_quote else "pdf",
            text=str(row["selected_text"]),
        )
    raw_cits = row.get("citations") or []
    citations = [
        CitationOut(**c)
        for c in raw_cits
        if isinstance(c, dict) and "paperId" in c and "page" in c
    ]
    return ChatMessageOut(
        id=row["id"],
        skillId=row.get("skill_id"),
        paperId=row.get("paper_id"),
        role=row["role"],
        content=row["content"],
        createdAt=row["created_at"],
        selectedContext=selected_ctx,
        citations=citations,
    )


def list_sessions(
    paper_id: str | None = None, limit: int = 30
) -> list[ChatSessionSummaryOut]:
    rows = db.list_chat_sessions(paper_id=paper_id, limit=limit)
    return [_row_to_session_summary(r) for r in rows]


def create_session(req: CreateSessionRequest) -> ChatSessionDetailOut:
    session_id = f"sess_{uuid.uuid4().hex[:12]}"
    model = (req.model or "").strip() or get_default_answer_model()
    if req.folderId and not db.get_chat_folder(req.folderId):
        raise HTTPException(status_code=404, detail="目标文件夹不存在。")
    row = db.create_chat_session(
        session_id=session_id,
        title=req.title.strip() or "新研究对话",
        model=model,
        paper_id=req.paperId,
        library_name=req.libraryName,
        folder_id=req.folderId,
    )
    summary = _row_to_session_summary(row)
    return ChatSessionDetailOut(**summary.model_dump(), messages=[])


def update_session(
    session_id: str, req: UpdateSessionRequest
) -> ChatSessionSummaryOut:
    if not db.get_chat_session(session_id):
        raise HTTPException(status_code=404, detail="对话会话不存在。")

    kwargs: dict = {}
    if req.title is not None and req.title.strip():
        kwargs["title"] = req.title.strip()
    if "folderId" in req.model_fields_set:
        if req.folderId is not None and not db.get_chat_folder(req.folderId):
            raise HTTPException(status_code=404, detail="目标文件夹不存在。")
        kwargs["folder_id"] = req.folderId

    updated = db.update_chat_session(session_id, **kwargs)
    if not updated:
        raise HTTPException(status_code=404, detail="对话会话不存在。")
    return _row_to_session_summary(updated)


def list_folders() -> list[ChatFolderOut]:
    rows = db.list_chat_folders()
    return [
        ChatFolderOut(
            id=r["id"],
            name=r["name"],
            sessionCount=int(r.get("session_count") or 0),
            createdAt=r["created_at"],
            updatedAt=r["updated_at"],
        )
        for r in rows
    ]


def create_folder(req: ChatFolderCreateRequest) -> ChatFolderOut:
    clean_name = req.name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="文件夹名称不能为空。")
    folder_id = f"fld_{uuid.uuid4().hex[:10]}"
    row = db.create_chat_folder(folder_id=folder_id, name=clean_name)
    return ChatFolderOut(
        id=row["id"],
        name=row["name"],
        sessionCount=0,
        createdAt=row["created_at"],
        updatedAt=row["updated_at"],
    )


def delete_folder(folder_id: str) -> dict[str, str]:
    ok = db.delete_chat_folder(folder_id)
    if not ok:
        raise HTTPException(status_code=404, detail="文件夹不存在。")
    return {"status": "ok", "id": folder_id}


def get_session_detail(session_id: str) -> ChatSessionDetailOut:
    row = db.get_chat_session(session_id)
    if not row:
        raise HTTPException(status_code=404, detail="对话会话不存在。")
    summary = _row_to_session_summary(row)
    paper_title = ""
    if summary.paperId:
        try:
            paper_title = paper_service.get_paper(
                summary.paperId, summary.libraryName
            ).title
        except Exception:
            paper_title = ""

    msg_rows = db.list_chat_messages(session_id)
    messages = [
        _row_to_message_out(m, summary.paperId or "", paper_title)
        for m in msg_rows
    ]
    return ChatSessionDetailOut(**summary.model_dump(), messages=messages)


def clear_session(session_id: str) -> ChatSessionDetailOut:
    if not db.get_chat_session(session_id):
        raise HTTPException(status_code=404, detail="对话会话不存在。")
    db.clear_chat_messages(session_id)
    return get_session_detail(session_id)


def delete_session(session_id: str) -> dict[str, str]:
    db.delete_chat_session(session_id)
    return {"status": "ok", "id": session_id}


def _sse_frame(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _build_rag_messages(
    history_rows: list[dict],
    current_question: str,
    paper_title: str | None,
    citations: list[CitationOut],
    selected_context: SelectedContextIn | None,
    skill: SkillSpec | None = None,
) -> list[dict]:
    if skill is not None:
        system_text = skill.system_prompt
    else:
        system_text = (
            "你是 Rayfolio，面向研究生的专业 AI 科研论文阅读与实验分析助手。\n"
            "请严格依据检索到的论文原文片段与用户选中的段落回答问题：\n"
            "1. 结构清晰、学术严谨，不编造论文中未出现的实验数据或结论；若证据不足请明确指出。\n"
            "2. 提及论文具体方法、公式或结论时，请在句末用 `[P页码]` 标注出处（例如 `[P4]`）。\n"
            "3. 数学公式请统一使用标准 LaTeX 语法：行内公式用 `$...$`，独立公式块用 `$$...$$`。\n"
            "4. 默认使用中文回答（专业术语与符号保留英文原名）。"
        )
    messages: list[dict] = [{"role": "system", "content": system_text}]

    # Append recent history (excluding the brand-new user turn at the end).
    # Enforce strict user/assistant alternation so failed turns or filtered refusal turns
    # never leave consecutive `user` messages (which break DeepSeek reasoning endpoints).
    prior_turns = history_rows[:-1][-6:] if skill is not None else history_rows[:-1][-10:]
    if skill is not None and history_rows:
        paper_id = history_rows[-1].get("paper_id")
        # Filter whole pairs so an excluded reply cannot attach to another question.
        pairs = zip(prior_turns, prior_turns[1:])
        prior_turns = [
            row for pair in pairs
            if pair[0].get("role") == "user" and pair[1].get("role") == "assistant"
            and all(item.get("paper_id") in (None, paper_id) for item in pair)
            and all(c.get("paperId") == paper_id for c in pair[1].get("citations") or [])
            and not pair[1].get("content", "").rstrip().endswith("*(已停止生成)*")
            for row in pair
        ]
    cleaned_history: list[dict] = []
    for row in prior_turns:
        role = row.get("role")
        content = str(row.get("content") or "").strip()
        if role not in ("user", "assistant") or not content:
            continue
        if role == "user":
            if cleaned_history and cleaned_history[-1]["role"] == "user":
                cleaned_history[-1] = {"role": "user", "content": content}
            else:
                cleaned_history.append({"role": "user", "content": content})
        else:
            if (
                skill is not None
                and ("不足以支撑本次提问" in content or "信息不足" in content)
            ):
                if cleaned_history and cleaned_history[-1]["role"] == "user":
                    cleaned_history.pop()
                continue
            if cleaned_history and cleaned_history[-1]["role"] == "user":
                cleaned_history.append({"role": "assistant", "content": content})

    if cleaned_history and cleaned_history[-1]["role"] == "user":
        cleaned_history.pop()
    if skill is not None:
        # Retain one complete same-paper exchange, including the final decisions.
        cleaned_history = cleaned_history[-2:]
        for message in cleaned_history:
            text = message["content"]
            if len(text) > 1200:
                message["content"] = text[:600] + "\n…\n" + text[-600:]
    messages.extend(cleaned_history)

    context_blocks: list[str] = []
    if paper_title:
        context_blocks.append(f"当前聚焦论文：《{paper_title}》")

    if selected_context and selected_context.text.strip():
        if selected_context.source == "chat" or selected_context.page <= 0:
            context_blocks.append(
                "用户在对话流中选中并引用的上文片段（请重点围绕该引用内容回应用户的追问）：\n"
                f"\"\"\"\n{selected_context.text.strip()}\n\"\"\""
            )
        else:
            context_blocks.append(
                f"用户在第 {selected_context.page} 页划词选中的原文段落：\n"
                f"\"\"\"\n{selected_context.text.strip()}\n\"\"\""
            )

    if citations:
        ev_lines = []
        for idx, cit in enumerate(citations, start=1):
            if skill is not None:
                ev_lines.append(
                    f"[片段 {idx} | 论文: {cit.paperTitle} | 页码: p.{cit.page} | 切片: #{cit.chunkId}]\n"
                    f"{cit.snippet}"
                )
            else:
                ev_lines.append(
                    f"[证据 {idx} | 论文: {cit.paperTitle} | 页码: P{cit.page} | 相似度: {cit.score:.3f}]\n"
                    f"{cit.snippet}"
                )
        header_label = (
            "按论文逻辑正序排列（page_num, chunk_index）的章节定向与探针检索片段：\n"
            if skill is not None
            else "检索到的论文相关证据片段：\n"
        )
        context_blocks.append(header_label + "\n\n---\n\n".join(ev_lines))
    else:
        context_blocks.append("（当前未检索到论文片段，请如实说明并基于已知上下文辅助分析。）")

    enriched_user_prompt = (
        "\n\n".join(context_blocks)
        + f"\n\n用户问题：\n{current_question.strip()}"
    )
    messages.append({"role": "user", "content": enriched_user_prompt})
    return messages


async def stream_chat_sse(
    req: ChatStreamRequest,
    is_client_disconnected,
) -> AsyncIterator[str]:
    cfg = _load_fresh_config()
    if not cfg.api_key or not cfg.api_key.strip():
        yield _sse_frame(
            {
                "type": "error",
                "message": "未配置 API Key，请在项目根目录 .env 中设置 OPENAI_API_KEY。",
            }
        )
        return

    question = req.message.strip()
    if not question:
        yield _sse_frame({"type": "error", "message": "提问内容不能为空。"})
        return

    folder_ids: set[str] | None = None
    if req.scope == "folder":
        if not req.folderId:
            yield _sse_frame({"type": "error", "message": "请先选择要检索的文献文件夹。"})
            return
        try:
            folder_ids = await asyncio.to_thread(paper_folders.folder_paper_ids, req.libraryName, req.folderId)
        except HTTPException as exc:
            yield _sse_frame({"type": "error", "message": str(exc.detail)})
            return
        if not folder_ids:
            yield _sse_frame({"type": "error", "message": "所选文件夹暂无论文。"})
            return

    try:
        active_skill = resolve_skill(req.skill_id or req.skillId, question)
    except HTTPException as exc:
        yield _sse_frame({"type": "error", "message": str(exc.detail)})
        return

    active_model = (req.model or "").strip() or get_default_answer_model(cfg)

    # Ensure or create SQLite chat session
    session_row = (
        db.get_chat_session(req.sessionId) if req.sessionId else None
    )
    short_title = question.replace("\n", " ")[:28]
    if not session_row:
        session_id = f"sess_{uuid.uuid4().hex[:12]}"
        session_row = db.create_chat_session(
            session_id=session_id,
            title=short_title,
            model=active_model,
            paper_id=req.paperId,
            library_name=req.libraryName,
        )
    else:
        session_id = session_row["id"]
        prior_msgs = db.list_chat_messages(session_id)
        new_title = (
            short_title
            if (not prior_msgs and session_row["title"] == "新研究对话")
            else None
        )
        db.update_chat_session(
            session_id,
            title=new_title,
            model=active_model,
            paper_id=req.paperId,
        )

    user_msg_id = f"msg_{uuid.uuid4().hex[:12]}"
    selected_page_val: int | None = None
    if req.selectedContext:
        selected_page_val = (
            0
            if (req.selectedContext.source == "chat" or req.selectedContext.page <= 0)
            else req.selectedContext.page
        )
    db.add_chat_message(
        message_id=user_msg_id,
        paper_id=req.paperId,
        skill_id=active_skill.id if active_skill else None,
        session_id=session_id,
        role="user",
        content=question,
        selected_text=req.selectedContext.text if req.selectedContext else None,
        selected_page=selected_page_val,
    )

    if active_skill and req.proposalModel:
        active_model = req.proposalModel

    retrieval_start = time.monotonic()
    # Resolve paper context & run BGE-M3 semantic retrieval in worker thread
    paper_title: str | None = None
    citations: list[CitationOut] = []
    index_mode = "none"

    try:
        search_target_paper_id = (
            req.paperId if req.scope == "paper" and req.paperId else None
        )
        if req.paperId and folder_ids is None:
            paper_obj = paper_service.get_paper(req.paperId, req.libraryName)
            paper_title = paper_obj.title

        retrieval_query = question
        if req.selectedContext and req.selectedContext.text.strip():
            retrieval_query = f"{question}\n{req.selectedContext.text[:240]}"

        if active_skill and active_skill.id == "method_fusion":
            references = req.fusionPaperIds or ([req.fusionPaperId] if req.fusionPaperId else [])
            if not req.paperId or not references or req.paperId in references or not all(references):
                raise ValueError("请选择主论文和至少一篇不同的参考论文")
            resolved = set()
            for pid in dict.fromkeys([req.paperId, *references]):
                result = await asyncio.to_thread(
                    rag_service.search_paper_for_skill, active_skill, retrieval_query, pid, req.libraryName
                )
                if not result.results or result.results[0].paperId in resolved:
                    raise ValueError("请确认所选论文各不相同且均有可检索正文")
                resolved.add(result.results[0].paperId)
                citations.extend(result.results[:8])
            index_mode = "library"
        elif folder_ids is not None:
            if active_skill is not None:
                search_resp = await asyncio.to_thread(
                    rag_service.search_paper_for_skill, active_skill, retrieval_query,
                    library_name=req.libraryName, allowed_paper_ids=folder_ids,
                )
            else:
                search_resp = await asyncio.to_thread(
                    rag_service.search_paper_semantic, retrieval_query,
                    library_name=req.libraryName, top_k=req.topK, allowed_paper_ids=folder_ids,
                )
            citations = search_resp.results
            index_mode = search_resp.indexStatus
            if not citations:
                yield _sse_frame({"type": "error", "message": "该文件夹暂无可检索的索引，请先为其中的论文构建索引。"})
                return
        elif active_skill is not None:
            skill_target_paper = req.paperId if req.paperId else search_target_paper_id
            if skill_target_paper or req.scope == "library":
                search_resp = await asyncio.to_thread(
                    rag_service.search_paper_for_skill,
                    active_skill,
                    retrieval_query,
                    skill_target_paper,
                    req.libraryName,
                )
                citations = search_resp.results
                index_mode = search_resp.indexStatus
        elif search_target_paper_id or req.scope == "library":
            search_resp = await asyncio.to_thread(
                rag_service.search_paper_semantic,
                retrieval_query,
                search_target_paper_id,
                req.libraryName,
                req.topK,
            )
            citations = search_resp.results
            index_mode = search_resp.indexStatus
    except Exception as exc:
        if active_skill and active_skill.id == "method_fusion":
            yield _sse_frame({"type": "error", "message": f"方法融合检索失败：{exc}"})
            return
        if folder_ids is not None:
            yield _sse_frame({"type": "error", "message": f"文件夹检索失败：{exc}"})
            return
        yield _sse_frame(
            {
                "type": "status",
                "message": f"文献检索提示：{exc}",
            }
        )

    retrieval_seconds = time.monotonic() - retrieval_start
    assistant_msg_id = f"msg_{uuid.uuid4().hex[:12]}"
    yield _sse_frame(
        {
            "type": "meta",
            "sessionId": session_id,
            "userMessageId": user_msg_id,
            "assistantMessageId": assistant_msg_id,
            "model": active_model,
            "skillId": active_skill.id if active_skill else None,
            "indexStatus": index_mode,
            "citations": [c.model_dump() for c in citations],
        }
    )

    history_rows = db.list_chat_messages(session_id)
    llm_messages = _build_rag_messages(
        history_rows=history_rows,
        current_question=question,
        paper_title=paper_title,
        citations=citations,
        selected_context=req.selectedContext,
        skill=active_skill,
    )

    token_queue: queue.Queue[tuple[str, object]] = queue.Queue()
    stop_event = threading.Event()
    collected_chunks: list[str] = []
    streamed_from_worker = [False]
    target_max_tokens = (
        max(int(cfg.max_tokens or 4096), 16384)
        if (active_skill is not None or _is_reasoning_model(active_model))
        else cfg.max_tokens
    )

    def _run_llm():
        last_reasoning_emit = [0.0]

        def _on_token(tok: str):
            if stop_event.is_set():
                raise _GenerationCancelled()
            if tok and tok.strip():
                streamed_from_worker[0] = True
            token_queue.put(("token", tok))

        def _on_reasoning(tok: str):
            if stop_event.is_set():
                raise _GenerationCancelled()
            now_ts = time.monotonic()
            if now_ts - last_reasoning_emit[0] >= 0.4:
                last_reasoning_emit[0] = now_ts
                token_queue.put(("reasoning", len(tok)))

        try:
            llm_cls = LiteLLM if cfg.provider == "litellm" else LLM
            t0 = time.monotonic()
            llm = llm_cls(
                model=active_model,
                api_key=cfg.api_key,
                base_url=cfg.base_url,
                temperature=0.2,
                max_tokens=target_max_tokens,
                timeout=CHAT_IDLE_SECONDS,
                on_reasoning=_on_reasoning,
            )

            resp = llm.chat(messages=llm_messages, tools=[], on_token=_on_token)
            reasoning_text = getattr(resp, "reasoning_content", "") or ""
            finish_reason = getattr(resp, "finish_reason", "") or ""

            if (
                not (resp.content or "").strip()
                and not streamed_from_worker[0]
                and not stop_event.is_set()
            ):
                logger.warning(
                    "Chat empty body on attempt 1: model=%s skill=%s finish=%s reasoning_chars=%d prompt_tok=%d comp_tok=%d elapsed=%.2fs; retrying once",
                    active_model,
                    active_skill.id if active_skill else "none",
                    finish_reason or "unknown",
                    len(reasoning_text),
                    resp.prompt_tokens,
                    resp.completion_tokens,
                    time.monotonic() - t0,
                )
                retry_messages = list(llm_messages)
                retry_max_tokens = target_max_tokens
                if reasoning_text:
                    retry_max_tokens = max(int(target_max_tokens or 16384) * 2, 32768)
                    last_msg = dict(retry_messages[-1])
                    last_msg["content"] = (
                        str(last_msg["content"])
                        + "\n\n【重要输出要求】：请控制内部思考篇幅，立即直接输出完整、结构化的 Markdown 正文报告，切勿返回空正文。"
                    )
                    retry_messages[-1] = last_msg
                elif CHAT_IDLE_SECONDS >= 1.0:
                    time.sleep(0.5)

                llm_retry = llm_cls(
                    model=active_model,
                    api_key=cfg.api_key,
                    base_url=cfg.base_url,
                    temperature=0.2,
                    max_tokens=retry_max_tokens,
                    timeout=CHAT_IDLE_SECONDS,
                    on_reasoning=_on_reasoning,
                )
                resp = llm_retry.chat(messages=retry_messages, tools=[], on_token=_on_token)
                reasoning_text = getattr(resp, "reasoning_content", "") or reasoning_text
                finish_reason = getattr(resp, "finish_reason", "") or finish_reason

            token_queue.put(
                (
                    "done",
                    {
                        "content": resp.content,
                        "promptTokens": resp.prompt_tokens,
                        "completionTokens": resp.completion_tokens,
                        "reasoningChars": len(reasoning_text),
                        "finishReason": finish_reason,
                    },
                )
            )
        except _GenerationCancelled:
            token_queue.put(("cancelled", None))
        except Exception as err:
            logger.error(
                "Chat LLM error: model=%s skill=%s err=%s",
                active_model,
                active_skill.id if active_skill else "none",
                err,
            )
            token_queue.put(("error", str(err)))

    worker = threading.Thread(
        target=_run_llm, name=f"llm-stream-{session_id[:8]}", daemon=True
    )
    model_start = time.monotonic()
    first_text_at = None
    worker.start()
    last_token = last_notice = time.monotonic()
    reasoning_started_at: float | None = None

    while True:
        if await is_client_disconnected():
            stop_event.set()
            if collected_chunks:
                db.add_chat_message(
                    message_id=assistant_msg_id,
                    session_id=session_id,
                    role="assistant",
                    content="".join(collected_chunks) + "\n\n*(已停止生成)*",
                    citations=[c.model_dump() for c in citations],
                )
            else:
                db.delete_chat_message(user_msg_id)
            break

        try:
            kind, payload = await asyncio.to_thread(token_queue.get, True, 0.15)
        except queue.Empty:
            now = time.monotonic()
            if now - last_token > CHAT_IDLE_SECONDS:
                stop_event.set()
                if not collected_chunks:
                    db.delete_chat_message(user_msg_id)
                yield _sse_frame({"type": "error", "message": "等待模型回复超时，请重试或切换模型。"})
                break
            if not worker.is_alive() and token_queue.empty():
                if not collected_chunks:
                    db.delete_chat_message(user_msg_id)
                yield _sse_frame({"type": "error", "message": "回答生成中断，请重试。"})
                break
            if now - last_notice >= 12:
                last_notice = now
                if reasoning_started_at is not None and not collected_chunks:
                    yield _sse_frame(
                        {
                            "type": "status",
                            "message": f"模型正在深度思考技术方案（已推理 {int(now - reasoning_started_at)} 秒），即将输出正文…",
                        }
                    )
                else:
                    yield _sse_frame({"type": "status", "message": f"正在等待模型回复，已等待 {int(now - last_token)} 秒…"})
            continue

        if kind == "reasoning":
            now = time.monotonic()
            last_token = now
            if reasoning_started_at is None and not collected_chunks:
                reasoning_started_at = now
                last_notice = now
                yield _sse_frame({"type": "status", "message": "模型正在深度思考并拆解论文证据…"})
            elif not collected_chunks and now - last_notice >= 12:
                last_notice = now
                yield _sse_frame(
                    {
                        "type": "status",
                        "message": f"模型正在深度思考技术方案（已推理 {int(now - reasoning_started_at)} 秒），即将输出正文…",
                    }
                )
        elif kind == "token":
            last_token = last_notice = time.monotonic()
            delta = str(payload)
            if first_text_at is None and delta.strip():
                first_text_at = last_token
            collected_chunks.append(delta)
            yield _sse_frame({"type": "token", "delta": delta})
        elif kind == "done":
            info = payload if isinstance(payload, dict) else {}
            finished_at = time.monotonic()
            first_text_at = first_text_at or finished_at
            timings = {
                "retrieval": round(retrieval_seconds, 2),
                "firstToken": round(first_text_at - model_start, 2),
                "generation": round(finished_at - first_text_at, 2),
            }
            logger.info("Chat model=%s timings_seconds=%s", active_model, timings)
            streamed = "".join(collected_chunks)
            final_text = str(info.get("content") or "")
            if not final_text.startswith(streamed) and streamed.strip():
                final_text = streamed
            if not final_text.strip():
                db.delete_chat_message(user_msg_id)
                if int(info.get("reasoningChars") or 0) > 0:
                    err_msg = "模型未返回正文（思考过程耗尽输出长度上限），请重试或切换为 DeepSeek Flash。"
                else:
                    err_msg = "模型未返回正文，请重试或切换模型。"
                yield _sse_frame({"type": "error", "message": err_msg})
                break
            # Some providers only return a final answer, or skip the trailing chunk.
            if final_text != streamed:
                suffix = final_text[len(streamed):] if final_text.startswith(streamed) else final_text
                yield _sse_frame({"type": "token", "delta": suffix})
            db.add_chat_message(
                message_id=assistant_msg_id,
                session_id=session_id,
                role="assistant",
                content=final_text,
                paper_id=req.paperId,
                skill_id=active_skill.id if active_skill else None,
                citations=[c.model_dump() for c in citations],
            )
            yield _sse_frame(
                {
                    "type": "done",
                    "timings": timings,
                    "sessionId": session_id,
                    "assistantMessageId": assistant_msg_id,
                    "promptTokens": info.get("promptTokens", 0),
                    "completionTokens": info.get("completionTokens", 0),
                }
            )
            break
        elif kind == "cancelled":
            if collected_chunks:
                db.add_chat_message(
                    message_id=assistant_msg_id,
                    session_id=session_id,
                    role="assistant",
                    content="".join(collected_chunks) + "\n\n*(已停止生成)*",
                    citations=[c.model_dump() for c in citations],
                )
            else:
                db.delete_chat_message(user_msg_id)
            break
        elif kind == "error":
            if not collected_chunks:
                db.delete_chat_message(user_msg_id)
            yield _sse_frame(
                {
                    "type": "error",
                    "message": f"模型调用失败：{payload}",
                }
            )
            break


async def stream_translate_sse(
    req: TranslateStreamRequest,
    is_client_disconnected,
) -> AsyncIterator[str]:
    """Zero-RAG lightweight academic translation stream for in-place PDF popover."""
    cfg = _load_fresh_config()
    if not cfg.api_key or not cfg.api_key.strip():
        yield _sse_frame(
            {
                "type": "error",
                "message": "未配置 API Key，请在项目根目录 .env 中设置 OPENAI_API_KEY。",
            }
        )
        return

    source_text = req.text.strip()
    if not source_text:
        yield _sse_frame({"type": "error", "message": "待翻译文本不能为空。"})
        return

    active_model = (req.model or "").strip() or get_default_answer_model(cfg)

    system_prompt = (
        "你是专业的学术论文精准翻译助手。请将用户选中的英文科研论文段落翻译为流畅、严谨的学术中文"
        "（若原文为中文，则译为地道学术英文）。\n"
        "严格遵循以下输出规范：\n"
        "1. 直接输出译文正文，不要加“译文如下”等寒暄前缀。\n"
        "2. 保留所有数学变量、公式符号与文献标号（如 `[15]`），行内数学表达式用 `$...$` 包裹。\n"
        "3. 关键专业术语或缩写在首次出现时用括号保留英文原词，如“监督微调（SFT）”。\n"
        "4. 若句中包含 1~3 个核心领域缩写/难点术语，可在译文下方空一行，用极简列表（`- **术语**：一句话释义`）给出术语速查；简单句无需附加列表。"
    )

    title_hint = f"论文标题：《{req.paperTitle.strip()}》（第 {req.page} 页）\n" if req.paperTitle.strip() else ""
    user_prompt = f"{title_hint}待翻译原文：\n{source_text}"
    llm_messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]

    token_queue: queue.Queue[tuple[str, object]] = queue.Queue()
    stop_event = threading.Event()

    def _run_translate():
        llm_cls = LiteLLM if cfg.provider == "litellm" else LLM
        llm = llm_cls(
            model=active_model,
            api_key=cfg.api_key,
            base_url=cfg.base_url,
            temperature=0.1,
            max_tokens=1200,
        )

        def _on_token(tok: str):
            if stop_event.is_set():
                raise _GenerationCancelled()
            token_queue.put(("token", tok))

        try:
            resp = llm.chat(messages=llm_messages, tools=[], on_token=_on_token)
            token_queue.put(("done", resp.content))
        except _GenerationCancelled:
            token_queue.put(("cancelled", None))
        except Exception as err:
            token_queue.put(("error", str(err)))

    worker = threading.Thread(
        target=_run_translate, name="llm-translate", daemon=True
    )
    worker.start()

    while True:
        if await is_client_disconnected():
            stop_event.set()
            break

        try:
            kind, payload = await asyncio.to_thread(token_queue.get, True, 0.12)
        except queue.Empty:
            if not worker.is_alive():
                break
            continue

        if kind == "token":
            yield _sse_frame({"type": "token", "delta": str(payload)})
        elif kind == "done":
            yield _sse_frame({"type": "done"})
            break
        elif kind == "cancelled":
            break
        elif kind == "error":
            yield _sse_frame(
                {
                    "type": "error",
                    "message": f"翻译请求失败：{payload}",
                }
            )
            break

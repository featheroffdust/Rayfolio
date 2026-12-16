"""Research notebook storage and on-demand drafting."""

from __future__ import annotations

import json
import logging
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field, field_validator

from backend import db
from backend.services.chat_service import get_default_answer_model
from backend.skills.note_skills import NOTE_SKILLS, NoteCommand
from corecoder.config import Config
from corecoder.llm import LLM, LiteLLM

router = APIRouter(prefix="/api/research-notes", tags=["research-notes"])
logger = logging.getLogger(__name__)

SourceKind = Literal["manual", "conversation", "generated"]


class NoteText(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(min_length=1, max_length=200_000)

    @field_validator("title", "body", mode="before")
    @classmethod
    def trim_text(cls, value):
        return value.strip() if isinstance(value, str) else value


class CreateNote(NoteText):
    sourceKind: SourceKind = "manual"


class ResearchNoteOut(CreateNote):
    id: str
    createdAt: str
    updatedAt: str


class OrganizeRequest(BaseModel):
    noteIds: list[str] = Field(min_length=1, max_length=50)
    command: NoteCommand
    instructions: str = Field(default="", max_length=2000)
    model: str | None = None


def _note(row) -> ResearchNoteOut:
    return ResearchNoteOut(
        id=row["id"], title=row["title"], body=row["body"],
        sourceKind=row["source_kind"], createdAt=row["created_at"], updatedAt=row["updated_at"],
    )


@router.get("", response_model=list[ResearchNoteOut])
def list_notes():
    with db.get_conn() as conn:
        rows = conn.execute("SELECT * FROM research_notes ORDER BY updated_at DESC, rowid DESC")
        return [_note(row) for row in rows]


@router.post("", status_code=201, response_model=ResearchNoteOut)
def create_note(body: CreateNote):
    note_id, now = uuid4().hex, db.utc_now()
    with db.get_conn() as conn:
        conn.execute(
            """INSERT INTO research_notes (id, title, body, source_kind, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (note_id, body.title, body.body, body.sourceKind, now, now),
        )
    return ResearchNoteOut(**body.model_dump(), id=note_id, createdAt=now, updatedAt=now)


@router.post("/organize", response_model=NoteText)
def organize_notes(body: OrganizeRequest):
    ids = list(dict.fromkeys(body.noteIds))
    placeholders = ", ".join("?" for _ in ids)
    with db.get_conn() as conn:
        rows = conn.execute(
            f"SELECT id, title, body FROM research_notes WHERE id IN ({placeholders})", ids,
        ).fetchall()
    by_id = {row["id"]: {"title": row["title"], "body": row["body"]} for row in rows}
    if len(by_id) != len(ids):
        raise HTTPException(404, "部分源笔记已不存在，请刷新后重新选择。")
    source = json.dumps([by_id[note_id] for note_id in ids], ensure_ascii=False)
    if len(source) > 80_000:
        raise HTTPException(422, "所选笔记过长，请分批整理。")

    config = Config.from_env()
    if not config.api_key or not config.api_key.strip():
        raise HTTPException(503, "请先配置模型 API Key。")
    skill = NOTE_SKILLS[body.command]
    model_name = (body.model or "").strip() or get_default_answer_model(config)
    llm_class = LiteLLM if config.provider == "litellm" else LLM
    instructions = (
        f"目标：{body.command}。补充要求：{body.instructions.strip() or '无'}\n"
        f"所选资料（JSON）：\n{source}"
    )
    for attempt, budget in enumerate((16384, 32768)):
        try:
            model = llm_class(
                model=model_name, api_key=config.api_key, base_url=config.base_url,
                temperature=0.2, timeout=150, max_tokens=budget,
            )
            result = model.chat(messages=[
                {"role": "system", "content": skill.system_prompt},
                {"role": "user", "content": instructions},
            ], tools=[])
        except Exception as exc:
            status = getattr(exc, "status_code", None)
            logger.warning("Note skill=%s model=%s error=%s status=%s",
                           skill.id, model_name, type(exc).__name__, status)
            if isinstance(exc, TimeoutError) or "timeout" in type(exc).__name__.lower():
                raise HTTPException(504, "模型响应超时，请重试或切换模型。") from exc
            detail = {
                400: "模型拒绝了请求，请检查模型参数和输入长度。",
                401: "模型认证失败，请检查 API Key。",
                402: "模型服务余额不足，请检查账户额度。",
                403: "当前账户无权使用该模型，请检查权限。",
                404: "模型或接口不存在，请检查模型名称和服务地址。",
                429: "模型请求受限，请检查额度或稍后重试。",
            }.get(status, "模型服务调用失败，请检查服务连接或切换模型。")
            raise HTTPException(502, detail) from exc

        content = (result.content or "").strip()
        finish = getattr(result, "finish_reason", "")
        if finish == "content_filter":
            raise HTTPException(502, "模型服务过滤了本次输出，请检查所选资料。")
        if content and finish not in ("length", "max_tokens"):
            return NoteText(title=f"{by_id[ids[0]]['title'][:120]} · {body.command}", body=content)
        logger.warning("Note skill=%s model=%s attempt=%d finish=%s body_chars=%d reasoning_chars=%d",
                       skill.id, model_name, attempt + 1, finish, len(content),
                       len(getattr(result, "reasoning_content", "") or ""))
        if attempt:
            detail = ("输出达到长度上限，精简重试后仍被截断，请分批生成。"
                      if finish in ("length", "max_tokens")
                      else "模型重试后仍未返回正文，请切换模型再试。")
            raise HTTPException(502, detail)
        instructions += "\n请控制思考篇幅，直接生成精简的完整草稿，保留所有章节，正文控制在 1500 字以内。"


@router.put("/{note_id}", response_model=ResearchNoteOut)
def update_note(note_id: str, body: NoteText):
    with db.get_conn() as conn:
        row = conn.execute(
            """UPDATE research_notes SET title = ?, body = ?, updated_at = ? WHERE id = ?
               RETURNING *""",
            (body.title, body.body, db.utc_now(), note_id),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "研究笔记不存在。")
        return _note(row)


@router.delete("/{note_id}", status_code=204, response_class=Response)
def delete_note(note_id: str):
    with db.get_conn() as conn:
        deleted = conn.execute("DELETE FROM research_notes WHERE id = ?", (note_id,))
        if not deleted.rowcount:
            raise HTTPException(404, "研究笔记不存在。")
    return Response(status_code=204)

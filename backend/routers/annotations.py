"""PDF text-selection & Notability-style markup CRUD routes."""

from __future__ import annotations

import re
import uuid
from fastapi import APIRouter, HTTPException, Query

from backend import db
from backend.schemas import (
    AnnotationCreateRequest,
    AnnotationOut,
    AnnotationUpdateRequest,
    NormalizedRect,
    StrokePayload,
)
from backend.services import paper_service

router = APIRouter(prefix="/api/annotations", tags=["annotations"])


def _build_annotation_out(
    row: dict, title_map: dict[str, str]
) -> AnnotationOut:
    pid = str(row["paper_id"])
    raw_rects = row.get("rects") or []
    rects = [
        NormalizedRect(**r)
        for r in raw_rects
        if isinstance(r, dict) and {"x", "y", "w", "h"}.issubset(r.keys())
    ]
    raw_strokes = row.get("strokes") or {}
    strokes = (
        StrokePayload(**raw_strokes)
        if isinstance(raw_strokes, dict) and raw_strokes.get("points")
        else None
    )
    return AnnotationOut(
        id=str(row["id"]),
        paperId=pid,
        paperTitle=title_map.get(pid, ""),
        page=int(row["page"]),
        kind=row.get("kind") or "highlight",
        color=str(row.get("color") or "#FACC15"),
        selectedText=str(row.get("selected_text") or ""),
        title=str(row.get("title") or ""),
        note=str(row.get("note") or ""),
        rects=rects,
        strokes=strokes,
        createdAt=str(row["created_at"]),
    )


def _paper_title_map(library_name: str = "medlib") -> dict[str, str]:
    return {
        p.id: p.title for p in paper_service.list_papers(library_name=library_name)
    }


@router.get("", response_model=list[AnnotationOut])
def api_list_annotations(
    paper_id: str | None = Query(default=None),
    library_name: str = Query(default="medlib"),
) -> list[AnnotationOut]:
    titles = _paper_title_map(library_name)
    target_pid = paper_id
    if paper_id:
        paper = paper_service.get_paper(paper_id, library_name)
        target_pid = paper.id
        titles[paper.id] = paper.title
    rows = db.list_annotations(paper_id=target_pid)
    return [_build_annotation_out(r, titles) for r in rows]


@router.post("", response_model=AnnotationOut)
def api_create_annotation(payload: AnnotationCreateRequest) -> AnnotationOut:
    selected = payload.selectedText.strip()
    note = payload.note.strip()
    has_strokes = bool(payload.strokes and len(payload.strokes.points) >= 2)
    has_rects = len(payload.rects) > 0

    if payload.kind in ("ink", "free_highlight"):
        if not has_strokes:
            raise HTTPException(status_code=400, detail="手写或涂抹笔迹点序列不能为空。")
    elif payload.kind == "sticky":
        if not note and not has_rects:
            raise HTTPException(status_code=400, detail="便签内容或坐标不能为空。")
    else:
        if not selected and not has_rects:
            raise HTTPException(status_code=400, detail="批注选中的原文不能为空。")

    paper = paper_service.get_paper(payload.paperId, payload.libraryName)
    resolved_rects = list(payload.rects)
    if (
        not resolved_rects
        and selected
        and payload.kind in ("highlight", "underline", "strikethrough")
    ):
        resolved_rects = paper_service.locate_normalized_text_rects(
            paper_id=paper.id,
            page_number=payload.page,
            selected_text=selected,
            library_name=payload.libraryName,
        )

    requested_id = (payload.id or "").strip()
    if (
        requested_id
        and re.match(r"^ann_[A-Za-z0-9_-]{8,32}$", requested_id)
        and not db.get_annotation(requested_id)
    ):
        ann_id = requested_id
    else:
        ann_id = f"ann_{uuid.uuid4().hex[:12]}"
    row = db.create_annotation(
        annotation_id=ann_id,
        paper_id=paper.id,
        page=payload.page,
        kind=payload.kind,
        color=payload.color.strip() or "#FACC15",
        selected_text=selected,
        title=payload.title.strip(),
        note=note,
        rects=[r.model_dump() for r in resolved_rects],
        strokes=payload.strokes.model_dump() if payload.strokes else {},
    )
    return _build_annotation_out(row, {paper.id: paper.title})


@router.patch("/{annotation_id}", response_model=AnnotationOut)
def api_update_annotation(
    annotation_id: str,
    payload: AnnotationUpdateRequest,
    library_name: str = Query(default="medlib"),
) -> AnnotationOut:
    updated = db.update_annotation_fields(
        annotation_id,
        title=payload.title.strip() if payload.title is not None else None,
        note=payload.note.strip() if payload.note is not None else None,
        color=payload.color.strip() if payload.color is not None else None,
        kind=payload.kind,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="批注不存在。")
    return _build_annotation_out(updated, _paper_title_map(library_name))


@router.delete("/{annotation_id}")
def api_delete_annotation(annotation_id: str) -> dict[str, str]:
    ok = db.delete_annotation(annotation_id)
    if not ok:
        raise HTTPException(status_code=404, detail="批注不存在。")
    return {"status": "ok", "id": annotation_id}

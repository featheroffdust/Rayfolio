"""Paper management and secure PDF streaming routes."""

from __future__ import annotations

import json
from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Query, Request, Response, UploadFile
from backend import db
from pydantic import BaseModel, Field
from fastapi.responses import FileResponse

from backend.schemas import (
    PaperIndexStatusOut,
    PaperOut,
    PaperOutlineItemOut,
    PaperSearchRequest,
    PaperSearchResponse,
    PaperUpdateRequest,
)
from backend.services import handoff, paper_blocks, paper_folders, paper_service, rag_service

router = APIRouter(prefix="/api/papers", tags=["papers"])


@router.post("/{paper_id}/handoff")
def api_handoff(paper_id: str, body: handoff.HandoffRequest, request: Request):
    # A sync endpoint runs in FastAPI's worker pool. Restrict local process
    # launches separately from CORS, which only controls reading responses.
    origin = request.headers.get("origin")
    if request.url.hostname not in {"localhost", "127.0.0.1", "::1", "testserver"} or (
        origin and origin not in request.app.state.workbench_origins
    ) or request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(403, "仅允许本地工作台交付实验。")
    return handoff.handoff(paper_id, body)


@router.get("/{paper_id}/experiments")
def experiments(paper_id: str, run: str | None = None):
    with db.get_conn() as conn:
        runs = conn.execute(
            "SELECT id,target,created_at FROM experiment_runs WHERE paper_id=? ORDER BY rowid DESC",
            (paper_id,),
        ).fetchall()
        selected = run or (runs[0]["id"] if runs else None)
        if selected and not any(row["id"] == selected for row in runs):
            raise HTTPException(404, "未找到该论文的交付记录")
        rows = conn.execute(
            "SELECT id,kind,label,metrics,created_at FROM experiment_events WHERE run_id=? ORDER BY id DESC",
            (selected,),
        ).fetchall()
    return {"runs": [dict(r) for r in runs], "selected": selected,
            "events": [dict(r, metrics=json.loads(r["metrics"] or "{}")) for r in rows]}


@router.get("/{paper_id}/experiments/charts/{event_id}")
def experiment_chart(paper_id: str, event_id: int):
    with db.get_conn() as conn:
        row = conn.execute(
            """SELECT chart FROM experiment_events e JOIN experiment_runs r ON r.id=e.run_id
               WHERE r.paper_id=? AND e.id=? AND kind='chart'""", (paper_id, event_id),
        ).fetchone()
    if not row:
        raise HTTPException(404, "未找到图表")
    return Response(row["chart"], media_type="image/png", headers={"X-Content-Type-Options": "nosniff"})


@router.get("", response_model=list[PaperOut])
def api_list_papers(
    library_name: str = Query(default="medlib"),
    query: str = Query(default=""),
) -> list[PaperOut]:
    return paper_service.list_papers(library_name=library_name, query=query)


@router.post("/upload", response_model=PaperOut)
async def api_upload_paper(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    library_name: str = Form(default="medlib"),
    folder_name: str | None = Form(default=None, max_length=255),
) -> PaperOut:
    if folder_name is not None:
        folder_name = folder_name.strip()
        if not folder_name:
            raise HTTPException(422, "文献文件夹名称不能为空。")
    paper = await paper_service.save_uploaded_paper(upload=file, library_name=library_name)
    if folder_name:
        paper_folders.assign_folder_import(library_name, folder_name, paper.id)
    background_tasks.add_task(paper_blocks.prepare_upload, paper.id, library_name)
    return paper


@router.get("/folders", response_model=list[paper_folders.PaperFolder])
def api_list_paper_folders(library_name: str = "medlib"):
    return paper_folders.list_folders(library_name)


@router.post("/folders", response_model=list[paper_folders.PaperFolder], status_code=201)
def api_create_paper_folder(body: paper_folders.FolderName, library_name: str = "medlib"):
    return paper_folders.save_folder(library_name, body.name)


@router.patch("/folders/{folder_id}", response_model=list[paper_folders.PaperFolder])
def api_rename_paper_folder(folder_id: str, body: paper_folders.FolderName, library_name: str = "medlib"):
    return paper_folders.save_folder(library_name, body.name, folder_id)


@router.delete("/folders/{folder_id}", response_model=list[paper_folders.PaperFolder])
def api_delete_paper_folder(folder_id: str, library_name: str = "medlib"):
    return paper_folders.delete_folder(library_name, folder_id)


@router.put("/{paper_id}/folder", response_model=list[paper_folders.PaperFolder])
def api_move_paper(paper_id: str, body: paper_folders.MovePaper, library_name: str = "medlib"):
    return paper_folders.move_paper(library_name, paper_id, body.folderId)


class TranslatePageRequest(BaseModel):
    page_num: int = Field(ge=1)
    model: str | None = None


@router.get("/{paper_id}/blocks")
def api_blocks(paper_id: str, page: int | None = Query(None, ge=1),
               library_name: str = "medlib", complete_only: bool = False):
    if complete_only:
        return paper_blocks.completed_blocks(paper_id, library_name)
    return paper_blocks.get_blocks(paper_id, library_name, page)


@router.post("/{paper_id}/translate_page")
def api_translate_page(paper_id: str, body: TranslatePageRequest,
                       library_name: str = "medlib"):
    return paper_blocks.translate_page(paper_id, library_name, body.page_num, body.model)


@router.get("/{paper_id}", response_model=PaperOut)
def api_get_paper(
    paper_id: str,
    library_name: str = Query(default="medlib"),
) -> PaperOut:
    return paper_service.get_paper(paper_id=paper_id, library_name=library_name)


@router.get("/{paper_id}/file")
def api_get_paper_file(
    paper_id: str,
    library_name: str = Query(default="medlib"),
) -> FileResponse:
    pdf_path = paper_service.get_paper_pdf_path(
        paper_id=paper_id, library_name=library_name
    )
    return FileResponse(
        path=pdf_path,
        media_type="application/pdf",
        filename=pdf_path.name,
        content_disposition_type="inline",
    )


@router.patch("/{paper_id}", response_model=PaperOut)
def api_update_paper(paper_id: str, payload: PaperUpdateRequest) -> PaperOut:
    return paper_service.update_paper(paper_id=paper_id, req=payload)


@router.delete("/{paper_id}")
def api_delete_paper(
    paper_id: str,
    library_name: str = Query(default="medlib"),
    delete_file: bool = Query(default=False),
) -> dict[str, str]:
    return paper_service.remove_paper(
        paper_id=paper_id,
        library_name=library_name,
        delete_file=delete_file,
    )


@router.post("/search", response_model=PaperSearchResponse)
def api_search_papers(payload: PaperSearchRequest) -> PaperSearchResponse:
    return rag_service.search_paper_semantic(
        query=payload.query,
        paper_id=payload.paperId,
        library_name=payload.libraryName,
        top_k=payload.topK,
    )


@router.post("/{paper_id}/index", response_model=PaperIndexStatusOut)
def api_trigger_paper_index(
    paper_id: str,
    library_name: str = Query(default="medlib"),
) -> PaperIndexStatusOut:
    return rag_service.trigger_paper_index_background(
        paper_id=paper_id, library_name=library_name
    )


@router.get("/{paper_id}/index-status", response_model=PaperIndexStatusOut)
def api_get_paper_index_status(
    paper_id: str,
    library_name: str = Query(default="medlib"),
) -> PaperIndexStatusOut:
    return rag_service.get_paper_index_status(
        paper_id=paper_id, library_name=library_name
    )


@router.get("/{paper_id}/outline", response_model=list[PaperOutlineItemOut])
def api_get_paper_outline(
    paper_id: str,
    library_name: str = Query(default="medlib"),
) -> list[PaperOutlineItemOut]:
    return paper_service.extract_paper_outline(
        paper_id=paper_id, library_name=library_name
    )

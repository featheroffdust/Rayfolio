"""Paper management & secure PDF access service.

Wraps `corecoder.tools.paper_library` and `corecoder.tools.read_paper` without
duplicating catalog storage or breaking CLI/Streamlit compatibility.
"""

from __future__ import annotations

import hashlib
import math
import unicodedata
import json
import re
from pathlib import Path
from typing import Any

from corecoder.branding import data_directory, rayfolio_env

from fastapi import HTTPException, UploadFile

from corecoder.tools import paper_library
from corecoder.tools.read_paper import ReadPaperTool
from backend import db
from backend.schemas import (
    NormalizedRect,
    PaperOut,
    PaperOutlineItemOut,
    PaperUpdateRequest,
)

PROJECT_ROOT = Path(__file__).resolve().parents[2]
_ILLEGAL_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')
_READ_PAPER_HELPER = ReadPaperTool()


def get_papers_dir() -> Path:
    configured = rayfolio_env("PAPERS_DIR")
    if configured:
        p = Path(configured)
        return p if p.is_absolute() else PROJECT_ROOT / p
    p = paper_library.PAPERS_DIR
    return p if p.is_absolute() else PROJECT_ROOT / p


def get_index_dir() -> Path:
    configured = rayfolio_env("INDEX_DIR")
    if configured:
        p = Path(configured)
        return p if p.is_absolute() else PROJECT_ROOT / p
    return data_directory(PROJECT_ROOT, "index")


def sanitize_pdf_filename(raw_name: str | None) -> str:
    base = (raw_name or "paper.pdf").replace("\\", "/").split("/")[-1].strip()
    base = _ILLEGAL_FILENAME_CHARS.sub("_", base).strip(" .")
    if not base:
        base = "paper.pdf"
    if not base.lower().endswith(".pdf"):
        base = f"{base}.pdf"
    return base


def inspect_pdf_metadata(pdf_path: Path) -> tuple[int, str]:
    """Return (page_count, candidate_title) using PyMuPDF metadata and ReadPaperTool."""
    try:
        import fitz
    except ImportError:
        return 0, pdf_path.stem

    meta_title = ""
    try:
        with fitz.open(str(pdf_path)) as doc:
            page_count = len(doc)
            raw_meta_title = str((doc.metadata or {}).get("title") or "").strip()
            low_meta = raw_meta_title.lower()
            if (
                8 <= len(raw_meta_title) <= 220
                and not low_meta.startswith("untitled")
                and not low_meta.startswith("microsoft word")
                and not low_meta.endswith((".tex", ".dvi", ".doc", ".docx", ".pdf"))
            ):
                meta_title = re.sub(r"\s+", " ", raw_meta_title)

            sample_pages = min(2, page_count)
            sample_text = "\n".join(
                doc[i].get_text("text") for i in range(sample_pages)
            ).strip()
    except Exception:
        return 0, pdf_path.stem

    if meta_title:
        return page_count, meta_title

    cleaned_lines = []
    boilerplate = (
        "received ",
        "revised ",
        "accepted ",
        "date of publication",
        "digital object identifier",
        "copyright",
        "issn ",
        "open journal of",
        "ieee ",
    )
    for line in sample_text.splitlines():
        s = line.strip()
        if s and not any(b in s.lower() for b in boilerplate):
            cleaned_lines.append(s)

    filtered_sample = "\n".join(cleaned_lines)
    detected = (
        _READ_PAPER_HELPER._extract_title(filtered_sample)
        if filtered_sample
        else "Not detected"
    )
    if not detected or detected == "Not detected":
        return page_count, pdf_path.stem
    return page_count, detected


def _resolve_safe_paper_path(stored_file_path: str) -> Path:
    """Resolve stored file path and strictly enforce containment inside papers/."""
    papers_root = get_papers_dir().resolve()
    raw = Path(stored_file_path)
    candidate = raw.resolve() if raw.is_absolute() else (PROJECT_ROOT / raw).resolve()

    if not candidate.is_relative_to(papers_root):
        raise HTTPException(
            status_code=403,
            detail="禁止读取 papers 目录范围之外的文件路径。",
        )
    if candidate.suffix.lower() != ".pdf":
        raise HTTPException(status_code=400, detail="仅允许访问 PDF 文件。")
    return candidate


def _sync_local_papers_dir(library_name: str) -> list[dict[str, Any]]:
    """Discover existing PDFs in `papers/` and register any missing ones in catalog."""
    papers_dir = get_papers_dir()
    papers_dir.mkdir(parents=True, exist_ok=True)

    # Ensure corecoder paper_library points to current library root
    paper_library.LIB_DIR = db.get_library_root()

    catalog = paper_library._load_catalog(library_name)
    known_paths: set[Path] = set()
    valid_records: list[dict[str, Any]] = []

    for rec in catalog:
        try:
            resolved = _resolve_safe_paper_path(str(rec.get("file_path", "")))
        except HTTPException:
            continue
        if resolved.is_file():
            known_paths.add(resolved)
            valid_records.append(rec)

    ignored = set(db.get_workspace_value("ignored_paper_files", []) or [])
    added_any = False
    for pdf_file in sorted(papers_dir.glob("*.pdf")):
        resolved = pdf_file.resolve()
        if not resolved.is_file() or resolved in known_paths or resolved.name in ignored:
            continue
        page_count, detected_title = inspect_pdf_metadata(resolved)
        try:
            rel_path = resolved.relative_to(PROJECT_ROOT)
            path_str = str(rel_path)
        except ValueError:
            path_str = str(resolved)

        record = paper_library.upsert_paper_record(
            file_path=path_str,
            library_name=library_name,
            title=detected_title,
            copy_file=False,
        )
        db.upsert_paper_state(
            record["id"],
            page_count=page_count,
            detected_title=detected_title,
        )
        added_any = True

    if added_any:
        catalog = paper_library._load_catalog(library_name)
        valid_records = []
        for rec in catalog:
            try:
                resolved = _resolve_safe_paper_path(str(rec.get("file_path", "")))
            except HTTPException:
                continue
            if resolved.is_file():
                valid_records.append(rec)

    return valid_records


def _build_paper_out(
    record: dict[str, Any], state_map: dict[str, dict[str, Any]]
) -> PaperOut:
    paper_id = str(record["id"])
    state = state_map.get(paper_id)
    resolved = _resolve_safe_paper_path(str(record.get("file_path", "")))

    if state is None or state.get("page_count", 0) <= 0:
        page_count, detected_title = inspect_pdf_metadata(resolved)
        state = db.upsert_paper_state(
            paper_id,
            page_count=page_count,
            detected_title=detected_title,
        )

    # Sync index status if single-paper index JSON already exists on disk
    index_status = state.get("index_status", "unindexed")
    chunk_count = int(state.get("chunk_count", 0) or 0)
    single_index_file = get_index_dir() / f"{paper_id[:12]}.json"
    if single_index_file.is_file() and index_status == "unindexed":
        try:
            chunks = json.loads(single_index_file.read_text(encoding="utf-8"))
            chunk_count = len(chunks) if isinstance(chunks, list) else 0
        except Exception:
            chunk_count = 0
        state = db.upsert_paper_state(
            paper_id, index_status="ready", chunk_count=chunk_count
        )
        index_status = "ready"

    raw_title = str(record.get("title") or "").strip()
    stem = resolved.stem
    display_title = (
        state.get("detected_title")
        if (not raw_title or raw_title == stem) and state.get("detected_title")
        else (raw_title or stem)
    )

    return PaperOut(
        id=paper_id,
        title=display_title,
        fileName=record.get("file_name") or resolved.name,
        authors=str(record.get("authors") or ""),
        year=str(record.get("year") or ""),
        tags=list(record.get("tags") or []),
        notes=str(record.get("notes") or ""),
        pageCount=int(state.get("page_count", 0) or 0),
        sizeBytes=int(record.get("size_bytes") or resolved.stat().st_size),
        indexStatus=index_status,
        chunkCount=chunk_count,
        indexError=str(state.get("index_error") or ""),
        lastOpenedPage=max(1, int(state.get("last_opened_page", 1) or 1)),
        addedAt=str(record.get("added_at") or ""),
        updatedAt=str(record.get("updated_at") or ""),
    )


def list_papers(library_name: str = "medlib", query: str = "") -> list[PaperOut]:
    records = _sync_local_papers_dir(library_name)
    state_map = db.get_all_paper_states()
    items = [_build_paper_out(rec, state_map) for rec in records]

    q = query.strip().lower()
    if q:
        items = [
            p
            for p in items
            if q in p.title.lower()
            or q in p.fileName.lower()
            or q in p.authors.lower()
            or q in p.notes.lower()
            or any(q in tag.lower() for tag in p.tags)
        ]

    # Sort most recently updated/added first
    items.sort(key=lambda p: (p.updatedAt, p.addedAt, p.fileName), reverse=True)
    return items


def find_paper_record(paper_id: str, library_name: str = "medlib") -> dict[str, Any]:
    if not paper_id or len(paper_id.strip()) < 8:
        raise HTTPException(status_code=400, detail="无效的论文 ID。")
    records = _sync_local_papers_dir(library_name)
    matches = [r for r in records if str(r.get("id", "")).startswith(paper_id)]
    if not matches:
        raise HTTPException(status_code=404, detail=f"未找到论文：{paper_id}")
    if len(matches) > 1:
        raise HTTPException(status_code=400, detail="论文 ID 前缀匹配到多条记录。")
    return matches[0]


def get_paper(paper_id: str, library_name: str = "medlib") -> PaperOut:
    record = find_paper_record(paper_id, library_name)
    return _build_paper_out(record, db.get_all_paper_states())


def get_paper_pdf_path(paper_id: str, library_name: str = "medlib") -> Path:
    record = find_paper_record(paper_id, library_name)
    pdf_path = _resolve_safe_paper_path(str(record.get("file_path", "")))
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="PDF 源文件不存在。")
    return pdf_path


async def save_uploaded_paper(
    upload: UploadFile, library_name: str = "medlib"
) -> PaperOut:
    safe_name = sanitize_pdf_filename(upload.filename)
    content = await upload.read()
    if not content:
        raise HTTPException(status_code=400, detail="上传的文件为空。")
    if b"%PDF-" not in content[:1024]:
        raise HTTPException(
            status_code=400, detail="文件内容不是有效的 PDF 文档（缺少 %PDF- 头部）。"
        )

    digest = hashlib.sha256(content).hexdigest()
    papers_dir = get_papers_dir()
    papers_dir.mkdir(parents=True, exist_ok=True)

    target_path = (papers_dir / safe_name).resolve()
    if not target_path.is_relative_to(papers_dir.resolve()):
        raise HTTPException(status_code=400, detail="非法的文件名。")

    if target_path.exists():
        existing_digest = hashlib.sha256(target_path.read_bytes()).hexdigest()
        if existing_digest != digest:
            stem = Path(safe_name).stem
            target_path = (papers_dir / f"{stem}_{digest[:6]}.pdf").resolve()
            target_path.write_bytes(content)
    else:
        target_path.write_bytes(content)

    # Clear from ignored list if previously unlinked without deleting file
    ignored = set(db.get_workspace_value("ignored_paper_files", []) or [])
    if target_path.name in ignored:
        ignored.discard(target_path.name)
        db.set_workspace_value("ignored_paper_files", sorted(ignored))

    page_count, detected_title = inspect_pdf_metadata(target_path)
    paper_library.LIB_DIR = db.get_library_root()

    try:
        rel_path = target_path.relative_to(PROJECT_ROOT)
        stored_str = str(rel_path)
    except ValueError:
        stored_str = str(target_path)

    record = paper_library.upsert_paper_record(
        file_path=stored_str,
        library_name=library_name,
        title=detected_title,
        copy_file=False,
    )
    db.upsert_paper_state(
        record["id"],
        page_count=page_count,
        detected_title=detected_title,
    )
    return _build_paper_out(record, db.get_all_paper_states())


def update_paper(paper_id: str, req: PaperUpdateRequest) -> PaperOut:
    record = find_paper_record(paper_id, req.libraryName)
    full_id = str(record["id"])
    paper_library.LIB_DIR = db.get_library_root()

    tags_str: str | None = None
    if isinstance(req.tags, list):
        tags_str = ", ".join(req.tags)
    elif isinstance(req.tags, str):
        tags_str = req.tags

    if any(
        v is not None for v in (req.title, req.authors, req.year, tags_str, req.notes)
    ):
        tool = paper_library.UpdatePaperMetadataTool()
        result = tool.execute(
            paper_id=full_id,
            library_name=req.libraryName,
            title=req.title,
            authors=req.authors,
            year=req.year,
            tags=tags_str,
            notes=req.notes,
        )
        if result.startswith("Error:"):
            raise HTTPException(status_code=400, detail=result)

    if req.title is not None or req.lastOpenedPage is not None:
        db.upsert_paper_state(
            full_id,
            detected_title=req.title if req.title is not None else None,
            last_opened_page=req.lastOpenedPage,
        )

    return get_paper(full_id, req.libraryName)


def remove_paper(
    paper_id: str, library_name: str = "medlib", delete_file: bool = True
) -> dict[str, str]:
    record = find_paper_record(paper_id, library_name)
    full_id = str(record["id"])
    resolved = _resolve_safe_paper_path(str(record.get("file_path", "")))
    if not delete_file:
        ignored = set(db.get_workspace_value("ignored_paper_files", []) or [])
        ignored.add(resolved.name)
        db.set_workspace_value("ignored_paper_files", sorted(ignored))

    paper_library.LIB_DIR = db.get_library_root()
    tool = paper_library.RemovePaperRecordTool()
    msg = tool.execute(
        paper_id=full_id, library_name=library_name, delete_file=delete_file
    )
    if msg.startswith("Error:"):
        raise HTTPException(status_code=400, detail=msg)
    db.delete_paper_state(full_id)
    return {"status": "ok", "id": full_id, "message": msg}


_HEADING_RE = re.compile(
    r"^(?:"
    r"(?:[IVX]{1,6}\.|[0-9]{1,2}\.(?:[0-9]{1,2}\.?){0,2}|[A-H]\.|[1-9]\)|[a-h]\))\s+[A-Z][A-Za-z0-9 ,:\-/()&]{3,92}"
    r"|(?:ABSTRACT|INTRODUCTION|RELATED WORK|METHODOLOGY|METHODS|EXPERIMENTS|RESULTS|DISCUSSION|CONCLUSION|REFERENCES)"
    r")$"
)

_RUNIN_SUBHEADING_RE = re.compile(
    r"^((?:[1-9]\)|[a-h]\))\s+[A-Z][A-Za-z0-9 ,\-/()&]{4,78}):\s+\S"
)


def _clamp01(val: float) -> float:
    return round(min(1.0, max(0.0, val)), 5)


def _bbox_to_norm_rect(
    x0: float, y0: float, x1: float, y1: float, pw: float, ph: float
) -> NormalizedRect | None:
    if pw <= 0 or ph <= 0 or x1 <= x0 or y1 <= y0:
        return None
    return NormalizedRect(
        x=_clamp01(x0 / pw),
        y=_clamp01(y0 / ph),
        w=_clamp01((x1 - x0) / pw),
        h=_clamp01((y1 - y0) / ph),
    )


_CHINESE_NUMBER = r"[零〇一二三四五六七八九十百千万两\d]+"
_HEADING_PREFIX = re.compile(
    rf"^(第{_CHINESE_NUMBER}[章节篇部]|[一二三四五六七八九十百]+、|\({_CHINESE_NUMBER}\)"
    r"|\d{1,3}(?:\.\d{1,3})+\.?(?![\d.])|\d{1,3}[.、]?(?=\s|[\u4e00-\u9fff])"
    r"|[IVXLCDM]+\.(?=\s)|[A-Z]\.(?=\s))\s*"
)


def _clean_heading(text):
    text = " ".join(unicodedata.normalize("NFKC", text).split())
    text = re.sub(r"(?<=\d)\s*\.\s*(?=\d)", ".", text)
    text = re.sub(r"^第\s*([零〇一二三四五六七八九十百千万两\d\s]+?)\s*([章节篇部])",
                  lambda m: "第" + m[1].replace(" ", "") + m[2], text)
    return re.sub(r"(?<=[\u4e00-\u9fff]) +(?=[\u4e00-\u9fff])", "", text)


def _heading_lines(page):
    import fitz
    # Chinese journal PDFs often put the number and title in separate text runs.
    groups = []
    for block in page.get_text("dict", flags=0)["blocks"]:
        for line in block.get("lines", []):
            text = _clean_heading("".join(span["text"] for span in line["spans"]))
            if not text:
                continue
            box = fitz.Rect(line["bbox"])
            size = max(span["size"] for span in line["spans"])
            if groups:
                prev, bounds, prev_size = groups[-1]
                if (abs(bounds.y0 - box.y0) < size * .35 and abs(prev_size - size) < 1.5
                        and -1 <= box.x0 - bounds.x1 <= size * 2.5
                        and (_HEADING_PREFIX.fullmatch(prev + " ") or re.fullmatch(r"\d+|[引摘目结]", prev))):
                    groups[-1] = (_clean_heading(prev + " " + text), bounds | box, max(size, prev_size))
                    continue
            if re.match(r"^\(\d+\)", text) and not any(
                span["flags"] & 16 or re.search("bold|hei|htjw", span["font"], re.I)
                for span in line["spans"]
            ):
                continue
            groups.append((text, box, size))
    return groups


def _heading_key(title):
    return re.sub(r"[\W_]+", "", _clean_heading(title)).casefold()


def _page_rect(page, box):
    import fitz
    rotated = fitz.Rect(box) * page.rotation_matrix & page.rect
    return _bbox_to_norm_rect(*rotated, page.rect.width, page.rect.height)


def _bookmark_heading(page, lines, title, dest_point):
    target_y = getattr(dest_point, "y", None)
    if target_y is not None and not math.isfinite(target_y):
        target_y = None
    key = _heading_key(title)
    plain = _heading_key(_HEADING_PREFIX.sub("", title))
    matches = []
    for i, (text, box, size) in enumerate(lines):
        if re.search(r"[·.……]{3,}", text):
            continue
        for count in range(2):
            candidate, bounds = text, box
            if count:
                if i + 1 >= len(lines):
                    break
                other, following, _ = lines[i + 1]
                if not 0 < following.y0 - box.y0 < size * 2.1 or abs(following.x0 - box.x0) > page.rect.width * .3:
                    continue
                candidate, bounds = _clean_heading(text + " " + other), box | following
            exact = _heading_key(candidate) == key
            if not exact and (not plain or _heading_key(_HEADING_PREFIX.sub("", candidate)) != plain):
                continue
            distance = abs(bounds.y0 - target_y) if target_y is not None else 0
            header = bounds.y0 < page.cropbox.height * .075
            rank = (not exact, header, distance, -size)
            matches.append((rank, candidate, bounds))
    if matches:
        _, matched, box = min(matches, key=lambda item: item[0])
        if not _HEADING_PREFIX.match(title) and _HEADING_PREFIX.match(matched):
            title = matched
        return title, _page_rect(page, box)
    hits = page.search_for(title)
    if hits:
        anchor = min(hits, key=lambda box: abs(box.y0 - target_y)) if target_y is not None else hits[0]
        return title, _page_rect(page, anchor)
    if target_y is not None and lines:
        nearest = min(lines, key=lambda item: abs(item[1].y0 - target_y))
        if abs(nearest[1].y0 - target_y) < 36:
            return title, _page_rect(page, nearest[1])
    return title, None


def _numbered_heading(text):
    if len(text) > 110 or re.search(r"[。；，！？=,;]|[·.…]{3,}|[,:;!?]$", text):
        return None
    if text in {"摘要", "目录", "引言", "绪论", "结论", "结束语", "参考文献", "致谢", "附录"}:
        return 1, text
    prefix = _HEADING_PREFIX.match(text)
    if not prefix:
        return None
    number = prefix[1]
    rest = text[prefix.end():]
    if not rest or not re.match(r"[A-Z\u4e00-\u9fff]", rest):
        return None
    if number[0].isdigit() and not re.search(r"[\u4e00-\u9fff]", rest):
        if len(number.split(".")[0]) > 2 or len(rest.split()) > 10 or rest.endswith(".") or (number.isdigit() and len(rest) < 7):
            return None
    if number.startswith("(") and not re.search(r"[\u4e00-\u9fff]", rest):
        return None
    if number.startswith("(") or number.endswith("节"):
        level = 2
    elif number[0].isdigit():
        level = number.rstrip(".").count(".") + 1
    else:
        level = 1 if number.startswith("第") or number.endswith("、") or re.fullmatch(r"[IVX]+\.", number) else 2
    return level, f"{number} {rest}"


def extract_paper_outline(
    paper_id: str, library_name: str = "medlib"
) -> list[PaperOutlineItemOut]:
    """Extract PDF bookmarks (TOC) or academic headings with exact normalized bounding boxes."""
    pdf_path = get_paper_pdf_path(paper_id, library_name)
    try:
        import fitz
    except ImportError:
        return []

    items: list[PaperOutlineItemOut] = []
    with fitz.open(str(pdf_path)) as doc:
        toc = doc.get_toc(simple=False) or []
        if toc:
            cached_page = None
            for level, raw_title, number, info in toc:
                title = _clean_heading(raw_title)
                if not title or not 1 <= number <= len(doc):
                    continue
                if number != cached_page:
                    page = doc[number - 1]
                    lines = _heading_lines(page)
                    cached_page = number
                title, rect = _bookmark_heading(page, lines, title, info.get("to"))
                numbered = _numbered_heading(title)
                if numbered:
                    title = numbered[1]
                items.append(PaperOutlineItemOut(level=max(1, level), title=title, page=number, rect=rect))
            if items and not any(re.search(r"[\u4e00-\u9fff]", item.title) for item in items):
                return items

        # Some Chinese PDFs bookmark chapters only. Supplement explicit section numbers
        # from the body, while keeping authoritative bookmark destinations.
        has_bookmarks = bool(items)
        bookmarked = {(item.page, _heading_key(item.title)) for item in items}
        chapter_numbers = {
            prefix[1] for item in items
            if (prefix := _HEADING_PREFIX.match(item.title)) and prefix[1].startswith("第")
        }
        for page in doc:
            lines = _heading_lines(page)
            if sum(bool(re.search(r"[·.…]{4,}", text)) for text, _, _ in lines) >= 3:
                continue
            seen = set()
            skip_next = False
            for index, (text, box, size) in enumerate(lines):
                if skip_next:
                    skip_next = False
                    continue
                if has_bookmarks and (not re.match(r"^(?:第|\d+\.)", text)
                                      or not re.search(r"[\u4e00-\u9fff]", text)
                                      or box.y0 < page.cropbox.height * .075):
                    continue
                runin = _RUNIN_SUBHEADING_RE.match(text)
                numbered = _numbered_heading(text)
                if runin:
                    level, title = 3, runin[1].strip()
                elif numbered:
                    level, title = numbered
                    if title.split(" ", 1)[0] in chapter_numbers:
                        continue
                elif _HEADING_RE.match(text):
                    title = text
                    level = 3 if re.match(r"^[a-z0-9]\)", text) else 1
                else:
                    continue
                if title.isupper() and index + 1 < len(lines):
                    following, bounds, other_size = lines[index + 1]
                    if (following.isupper() and 0 < bounds.y0 - box.y0 < 1.65 * size
                            and abs(bounds.x0 - box.x0) < page.rect.width * .25
                            and abs(size - other_size) < 1 and not _HEADING_PREFIX.match(following)
                            and not _HEADING_RE.match(following)):
                        title += " " + following
                        box = box | bounds
                        skip_next = True
                key = _heading_key(title)
                if key in seen or (page.number + 1, key) in bookmarked:
                    continue
                seen.add(key)
                items.append(PaperOutlineItemOut(
                    level=level, title=title, page=page.number + 1, rect=_page_rect(page, box),
                ))
        if has_bookmarks and len(items) > len(bookmarked):
            items.sort(key=lambda item: (item.page, item.rect.y if item.rect else 0))
    return items


def locate_normalized_text_rects(
    paper_id: str,
    page_number: int,
    selected_text: str,
    library_name: str = "medlib",
) -> list[NormalizedRect]:
    """Locate normalized bounding boxes for `selected_text` on `page_number` via PyMuPDF."""
    query = re.sub(r"\s+", " ", selected_text).strip()
    if not query:
        return []
    pdf_path = get_paper_pdf_path(paper_id, library_name)
    try:
        import fitz
    except ImportError:
        return []

    rects: list[NormalizedRect] = []
    with fitz.open(str(pdf_path)) as doc:
        if page_number < 1 or page_number > len(doc):
            return []
        page = doc[page_number - 1]
        pw, ph = float(page.rect.width), float(page.rect.height)
        if pw <= 0 or ph <= 0:
            return []

        hits = page.search_for(query[:140])
        if not hits and len(query) > 36:
            hits = page.search_for(query[:48])
        for r in hits[:24]:
            rects.append(
                NormalizedRect(
                    x=round(max(0.0, r.x0 / pw), 5),
                    y=round(max(0.0, r.y0 / ph), 5),
                    w=round(min(1.0, (r.x1 - r.x0) / pw), 5),
                    h=round(min(1.0, (r.y1 - r.y0) / ph), 5),
                )
            )
    return rects

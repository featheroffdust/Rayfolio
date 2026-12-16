"""Page-ordered PDF blocks and persistent, page-batched Chinese translations."""

import json
import logging
import re
import threading
from urllib.parse import urlparse
from statistics import median
from weakref import WeakValueDictionary

from fastapi import HTTPException

from backend import db
from backend.services import paper_service
from corecoder.config import Config
from corecoder.llm import LLM, LiteLLM

TRANSLATION_PROMPT = """你是通信与人工智能领域的专业学术论文翻译专家。请将输入的 JSON 数组中的英文论文段落准确、流畅地翻译为简体中文。
严格遵守以下规则：
1. 必须原样返回 JSON 数组结构（[{"id": "...", "translated_text": "..."}]），一一对应每个 block 的 id，严禁合并或遗漏。
2. 行内公式（$...$）、数学符号、变量名、代码标识符及参考文献标号（如 [12]）必须原样保留，绝不改写或删除。
3. 首次出现的专业缩写或核心概念采用“中文译名（English Term）”格式（如“认知无线电（Cognitive Radio）”），后续出现可直接使用中文译名。
4. 译文必须符合中文学术表达习惯，杜绝生硬直译与翻译腔。"""

_locks = WeakValueDictionary()
_guard = threading.Lock()


def _lock(key):
    with _guard:
        return _locks.setdefault(key, threading.Lock())


def _classify(text, size, body_size):
    if re.match(r"^(?:fig(?:ure)?\.?|table|algorithm)\s*[\dIVX]+\b", text, re.I):
        return "caption"
    words = re.findall(r"[A-Za-z]{2,}", text)
    if not words or len(text) < 3 or (
        len(words) < 4 and re.search(r"[=∑∫≤≥≈∈∉∏∝±]|\\frac", text)
    ):
        return "formula_or_noise"
    if len(text) < 150 and (
        size > body_size * 1.12 or text.isupper()
        or re.match(r"^(?:Abstract$|References$|(?:[IVX]+|[A-Z]|\d+(?:\.\d+)*)\.?\s+[A-Z])", text)
    ):
        return "heading"
    return "paragraph"


def _column_groups(lines, mid):
    # MuPDF can put two separate columns into one block when their baselines match.
    left = [line for line in lines if line["bbox"][2] <= mid]
    right = [line for line in lines if line["bbox"][0] >= mid]
    if left and right and len(left) + len(right) == len(lines):
        def vertical_range(group):
            return min(l["bbox"][1] for l in group), max(l["bbox"][3] for l in group)

        top_l, bottom_l = vertical_range(left)
        top_r, bottom_r = vertical_range(right)
        if max(top_l, top_r) < min(bottom_l, bottom_r):
            return [left, right]
    return [lines]


def _inside(box, rect):
    x, y = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    return rect[0] <= x < rect[2] and rect[1] <= y < rect[3]


def _table_rows(table, lines):
    # A three-rule table can have many logical records inside one ruled row.
    rows = []
    for row, values in zip(table.rows, table.extract()):
        cells = [" ".join((v or "").split()) for v in values]
        if "\n" not in (values[0] or "") or any(c is None for c in row.cells):
            rows.append(cells)
            continue
        entries = []
        for line in lines:
            box = line["bbox"]
            for col, rect in enumerate(row.cells):
                if _inside(box, rect):
                    text = "".join(s["text"] for s in line["spans"]).strip()
                    if text:
                        entries.append(((box[1]+box[3])/2, col, box[0], text))
                    break
        # Only split at baselines shared by the key column and another cell.
        bands = []
        for y, col, x, text in sorted(entries):
            if not bands or y - bands[-1][0] > 3:
                bands.append((y, [""] * len(cells)))
            band = bands[-1][1]
            band[col] = (band[col] + " " + text).strip()
        records = []
        for _, band in bands:
            if not records or (band[0] and any(band[1:])):
                records.append(band)
            else:
                records[-1] = [(a + " " + b).strip() for a, b in zip(records[-1], band)]
        rows.extend(records if len(records) > 1 else [cells])
    # MuPDF sometimes detects empty spacer columns between ruled cells.
    columns = [i for i, col in enumerate(zip(*rows)) if any(col)]
    return [[row[i] for i in columns] for row in rows]


def _tables(page, lines):
    if not lines or not page.get_drawings():
        return []
    found = []
    try:
        for table in page.find_tables().tables:
            if table.col_count < 2:
                continue
            rows = _table_rows(table, lines)
            if len(rows) >= 2 and sum(bool(c) for c in rows[0]) >= 2:
                found.append((table.bbox, rows))
    except Exception:
        logging.exception("Table detection failed on page %s", page.number + 1)
    return found


def extract_page(page, paper_id):
    import fitz

    width, height = page.rect.width, page.rect.height
    # PDF.js renders rotated pages. Keep column detection and boxes in that same space.
    rotation = page.rotation_matrix
    raw = page.get_text("dict", flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)
    lines = [line for b in raw["blocks"] for line in b.get("lines", [])]
    body = median([s["size"] for line in lines for s in line["spans"]] or [10])
    blocks = []

    def add(box, text, size=0, layout="text"):
        rect = fitz.Rect(box) * rotation & page.rect
        if rect.is_empty or rect.y1 < height * .05 or rect.y0 > height * .95:
            return
        bbox = [round(v / d, 4) for v, d in zip(rect, (width, height, width, height))]
        kind = "paragraph" if layout == "table" else _classify(text, size, body)
        blocks.append(dict(text=text, norm_bbox=bbox, block_type=kind, layout=layout))

    tables = _tables(page, lines)
    for box, rows in tables:
        add(box, json.dumps(rows, ensure_ascii=False), layout="table")

    for b in raw["blocks"]:
        remaining = [line for line in b.get("lines", [])
                     if not any(_inside(line["bbox"], box) for box, _ in tables)]
        for group in _column_groups(remaining, page.cropbox.width / 2):
            spans = [s for line in group for s in line["spans"]]
            if not spans:
                continue
            box = fitz.Rect()
            for line in group:
                box |= fitz.Rect(line["bbox"])
            text = "\n".join("".join(s["text"] for s in line["spans"]).strip()
                             for line in group)
            text = re.sub(r"(?<=[a-zA-Z])-\n(?=[a-zA-Z])", "", text)
            add(box, " ".join(text.split()), max(s["size"] for s in spans))
    for image in page.get_image_info():
        if fitz.Rect(image["bbox"]).get_area() > width * height * .015:
            add(image["bbox"], "")
    if not blocks:
        add(page.rect * page.derotation_matrix, "")

    def order(block):
        x0, y0, x1, y1 = block["norm_bbox"]
        if x1 - x0 > .65:
            group = 0 if y0 + y1 < 1 else 3
        else:
            group = 1 if x0 + x1 < 1 else 2
        return group, y0, x0

    number = page.number + 1
    for idx, block in enumerate(sorted(blocks, key=order)):
        yield (f"{paper_id}_p{number}_b{idx}", paper_id, number, idx,
               block["block_type"], block["text"], json.dumps(block["norm_bbox"]), block["layout"])


def _ensure_blocks(paper_id, library):
    with _lock(paper_id):
        with db.get_conn() as conn:
            if conn.execute("SELECT 1 FROM paper_blocks WHERE paper_id=? AND layout IS NOT NULL LIMIT 1",
                            (paper_id,)).fetchone():
                return
        path = paper_service.get_paper_pdf_path(paper_id, library)
        try:
            import fitz
            with fitz.open(path) as doc:
                rows = [row for page in doc for row in extract_page(page, paper_id)]
        except Exception as exc:
            raise HTTPException(422, "无法提取该 PDF 的文本块。") from exc
        with db.get_conn() as conn:
            # Reuse unchanged paragraphs when upgrading pre-table PDF caches.
            old = conn.execute("""SELECT b.page_num,b.text,b.norm_bbox,t.translated_text
                FROM paper_blocks b JOIN paper_translations t ON t.block_id=b.id
                WHERE b.paper_id=? AND b.layout IS NULL""", (paper_id,))
            cached = {(r[0], r[1], r[2]): r[3] for r in old}
            conn.execute("DELETE FROM paper_blocks WHERE paper_id=? AND layout IS NULL", (paper_id,))
            conn.executemany(
                """INSERT OR IGNORE INTO paper_blocks
                   (id,paper_id,page_num,block_index,block_type,text,norm_bbox,layout)
                   VALUES (?,?,?,?,?,?,?,?)""", rows)
            conn.executemany("""INSERT OR IGNORE INTO paper_translations
                (block_id,paper_id,page_num,translated_text) VALUES (?,?,?,?)""",
                [(r[0], paper_id, r[2], cached[key]) for r in rows
                 if r[7] == "text" and (key := (r[2], r[5], r[6])) in cached])


def prepare_upload(paper_id, library):
    try:
        _ensure_blocks(paper_id, library)
    except Exception:
        logging.exception("Block extraction deferred for %s", paper_id)


def _read(paper_id, page):
    sql = """SELECT b.*, t.translated_text FROM paper_blocks b
             LEFT JOIN paper_translations t ON t.block_id=b.id WHERE b.paper_id=?"""
    args = [paper_id]
    if page is not None:
        sql += " AND b.page_num=?"
        args.append(page)
    with db.get_conn() as conn:
        rows = conn.execute(sql + " ORDER BY b.page_num,b.block_index", args).fetchall()
    if page is not None and not rows:
        raise HTTPException(404, "页码超出论文范围。")
    blocks = [dict(row, norm_bbox=json.loads(row["norm_bbox"])) for row in rows]
    for block in blocks:
        if block.pop("layout") == "table":
            block["block_type"] = "table"
            for field, matrix in (("text", "cells"), ("translated_text", "translated_cells")):
                if block[field]:
                    block[matrix] = json.loads(block[field])
                    block[field] = "\n".join("\t".join(row) for row in block[matrix])
    return blocks


def get_blocks(paper_id, library, page=None):
    full_id = paper_service.find_paper_record(paper_id, library)["id"]
    _ensure_blocks(full_id, library)
    return _read(full_id, page)


def completed_blocks(paper_id, library):
    """Read-only cache probe. Opening an original PDF must not start extraction."""
    full_id = paper_service.find_paper_record(paper_id, library)["id"]
    with db.get_conn() as conn:
        total, translated = conn.execute(
            """SELECT COUNT(*), COUNT(CASE WHEN b.layout IS NOT NULL THEN NULLIF(TRIM(t.translated_text), '') END)
               FROM paper_blocks b LEFT JOIN paper_translations t ON t.block_id=b.id
               WHERE b.paper_id=? AND b.block_type!='formula_or_noise'""",
            (full_id,),
        ).fetchone()
    return _read(full_id, None) if total and total == translated else []


def _translate(batch, model_name=None):
    cfg = Config.from_env()
    if not cfg.api_key:
        raise HTTPException(503, "请先配置翻译模型的 API Key。")
    try:
        model = LiteLLM if cfg.provider == "litellm" else LLM
        selected = (model_name or "").strip() or "deepseek-flash"
        options = {}
        if selected == "deepseek-flash" and urlparse(cfg.base_url or "").hostname == "api.deepseek.com":
            options["extra_body"] = {"thinking": {"type": "disabled"}}
        llm = model(model=selected, api_key=cfg.api_key, **options,
                    base_url=cfg.base_url, temperature=0.1,
                    timeout=90, max_tokens=max(4096, cfg.max_tokens or 0))
        response = llm.chat(messages=[
            {"role": "system", "content": TRANSLATION_PROMPT},
            {"role": "user", "content": json.dumps(batch, ensure_ascii=False)},
        ], tools=[])
        raw = response.content.strip()
        if raw.startswith("```"):
            raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.I)
        items = json.loads(raw)
        expected = {item["id"] for item in batch}
        if not isinstance(items, list) or len(items) != len(batch):
            raise ValueError("Wrong batch length")
        result = {}
        for item in items:
            text = item["translated_text"]
            if not isinstance(text, str) or not text.strip():
                raise ValueError("Missing translation")
            result[item["id"]] = text.strip()
        if set(result) != expected:
            raise ValueError("Mismatched IDs")
        return result
    except Exception as exc:
        if getattr(exc, "status_code", None) == 429 or "rate_limit" in str(exc).lower():
            raise HTTPException(429, "模型限流，已降低并发，请稍后重试失败页。") from exc
        raise HTTPException(502, "翻译失败或模型返回的段落不完整，请重试。") from exc


def translate_page(paper_id, library, page, model_name=None):
    full_id = paper_service.find_paper_record(paper_id, library)["id"]
    _ensure_blocks(full_id, library)
    # Check the cache inside the page lock, without holding a DB connection during inference.
    with _lock((full_id, page)):
        blocks = _read(full_id, page)
        # The model only needs page-local keys. Avoid generating a 64-character
        # paper hash for each paragraph, and retain the original IDs in SQLite.
        missing = {str(b["block_index"]): b for b in blocks
                   if b["block_type"] != "formula_or_noise" and not (b["translated_text"] or "").strip()}
        if not missing:
            return blocks
        result = {}
        tables = {}
        tasks = {}
        for key, block in missing.items():
            if "cells" not in block:
                tasks[key] = block["text"]
                continue
            tables[key] = [row.copy() for row in block["cells"]]
            for i, row in enumerate(block["cells"]):
                for j, cell in enumerate(row):
                    if re.search(r"[A-Za-z]{3,}", cell):
                        tasks[f"{key}:{i}:{j}"] = cell
        batch = []
        size = 0
        for key, text in tasks.items():
            if batch and (size + len(text) > 6000 or len(batch) >= 40):
                result.update(_translate(batch, model_name))
                batch, size = [], 0
            batch.append({"id": key, "text": text})
            size += len(text)
        if batch:
            result.update(_translate(batch, model_name))
        for key, cells in tables.items():
            for i, row in enumerate(cells):
                for j, cell in enumerate(row):
                    row[j] = result.pop(f"{key}:{i}:{j}", cell)
            result[key] = json.dumps(cells, ensure_ascii=False)
        with db.get_conn() as conn:
            conn.executemany(
                """INSERT OR IGNORE INTO paper_translations
                   (block_id,paper_id,page_num,translated_text) VALUES (?,?,?,?)""",
                [(missing[key]["id"], full_id, page, value) for key, value in result.items()])
        return _read(full_id, page)


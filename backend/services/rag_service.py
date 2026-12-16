"""RAG indexing and semantic retrieval service reusing existing Rayfolio modules.

Reuses:
- Local Hugging Face cache (`BAAI/bge-m3`) via offline snapshot resolution (zero re-download).
- `corecoder.tools.paper_index` chunking & `.rayfolio_index/<id>.json` format.
- `corecoder.tools.paper_library_langchain` FAISS `.rayfolio_library/<lib>` format
  via a shared singleton `Embeddings` wrapper so BGE-M3 weights are loaded only once in RAM.
"""

from __future__ import annotations

import json
import math
import os
import re
import threading
from collections import Counter
from pathlib import Path
from typing import Any

from corecoder.branding import rayfolio_env

import numpy as np
from fastapi import HTTPException

from corecoder.tools import paper_index
from backend import db
from backend.schemas import CitationOut, PaperIndexStatusOut, PaperSearchResponse
from backend.services import paper_service
from backend.skills.paper_skills import SkillSpec

_MODEL_LOCK = threading.Lock()
_INDEX_TASKS_LOCK = threading.Lock()
_ACTIVE_INDEXING_IDS: set[str] = set()


def get_configured_embed_model_name() -> str:
    return (
        rayfolio_env("EMBED_MODEL")
        or os.getenv("PAPERAGENT_EMBED_MODEL")
        or "BAAI/bge-m3"
    ).strip()


def resolve_local_hf_snapshot(model_name: str) -> Path | None:
    """If `model_name` exists in local Hugging Face cache, return its local snapshot path.

    Passing the local directory directly to SentenceTransformer avoids any HTTPS
    metadata check to huggingface.co and guarantees offline loading with zero re-download.
    """
    direct = Path(model_name)
    if direct.exists():
        return direct.resolve()

    if "/" not in model_name:
        return None

    try:
        from huggingface_hub import constants

        cache_root = Path(constants.HF_HUB_CACHE)
    except Exception:
        cache_root = Path.home() / ".cache" / "huggingface" / "hub"

    repo_dir = cache_root / f"models--{model_name.replace('/', '--')}"
    snapshots_dir = repo_dir / "snapshots"
    if not snapshots_dir.is_dir():
        return None

    ref_main = repo_dir / "refs" / "main"
    if ref_main.is_file():
        rev = ref_main.read_text(encoding="utf-8").strip()
        candidate = snapshots_dir / rev
        if (candidate / "config.json").is_file():
            return candidate

    for snap in sorted(snapshots_dir.iterdir(), reverse=True):
        if snap.is_dir() and (snap / "config.json").is_file():
            return snap

    return None


def is_embed_model_cached(model_name: str | None = None) -> bool:
    target = model_name or get_configured_embed_model_name()
    return resolve_local_hf_snapshot(target) is not None


def is_embed_model_loaded() -> bool:
    return paper_index._EMBED_MODEL is not None


def get_shared_embed_model():
    """Load and cache the SentenceTransformer singleton, sharing it with corecoder.tools.paper_index."""
    if paper_index._EMBED_MODEL is not None:
        return paper_index._EMBED_MODEL

    with _MODEL_LOCK:
        if paper_index._EMBED_MODEL is not None:
            return paper_index._EMBED_MODEL

        from sentence_transformers import SentenceTransformer

        model_name = get_configured_embed_model_name()
        local_snap = resolve_local_hf_snapshot(model_name)
        if local_snap is not None:
            model = SentenceTransformer(str(local_snap), local_files_only=True)
        else:
            model = SentenceTransformer(model_name)

        # Cap max_seq_length to 448 (~1800 chars) so CPU self-attention stays fast without losing content
        current_max = getattr(model, "max_seq_length", 448)
        if isinstance(current_max, int) and current_max > 448:
            model.max_seq_length = 448

        paper_index._EMBED_MODEL = model
        return model


try:
    from langchain_core.embeddings import Embeddings as _BaseEmbeddings
except ImportError:
    _BaseEmbeddings = object  # type: ignore[misc,assignment]


class _SharedLangChainEmbeddings(_BaseEmbeddings):
    """Thin LangChain Embeddings adapter reusing the shared SentenceTransformer singleton."""

    def __init__(self, model):
        self._model = model

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        vecs = self._model.encode(
            texts, batch_size=8, normalize_embeddings=True, show_progress_bar=False
        )
        return vecs.tolist()

    def embed_query(self, text: str) -> list[float]:
        vec = self._model.encode(
            [text], batch_size=1, normalize_embeddings=True, show_progress_bar=False
        )[0]
        return vec.tolist()

    def __call__(self, text: str) -> list[float]:
        return self.embed_query(text)


def _index_file_for_paper(paper_id: str) -> Path:
    idx_dir = paper_service.get_index_dir()
    idx_dir.mkdir(parents=True, exist_ok=True)
    return idx_dir / f"{paper_id[:12]}.json"


def _sync_chunks_to_faiss_library(
    records: list[dict[str, Any]],
    pdf_path: Path,
    paper_id: str,
    paper_title: str,
    library_name: str,
    model,
) -> None:
    """Update `.rayfolio_library/<library_name>` FAISS store reusing shared embeddings."""
    try:
        from langchain_core.documents import Document
        from langchain_community.vectorstores import FAISS
    except ImportError:
        return

    docs = [
        Document(
            page_content=r["text"],
            metadata={
                "paper_id": paper_id,
                "paper_name": paper_title,
                "file_path": str(pdf_path),
                "page": r["page"],
                "chunk_id": r["chunk_id"],
            },
        )
        for r in records
    ]
    if not docs:
        return

    embeddings = _SharedLangChainEmbeddings(model)
    save_path = db.get_library_root() / library_name
    precomputed = [(r["text"], r["embedding"]) for r in records]
    metadatas = [d.metadata for d in docs]

    try:
        if (save_path / "index.faiss").is_file():
            store = FAISS.load_local(
                str(save_path),
                embeddings,
                allow_dangerous_deserialization=True,
            )
            # Avoid duplicating chunks for the same paper_id if re-indexed
            existing_ids_to_delete = [
                doc_id
                for doc_id, doc_obj in store.docstore._dict.items()
                if doc_obj.metadata.get("paper_id") == paper_id
                or doc_obj.metadata.get("file_path") == str(pdf_path)
            ]
            if existing_ids_to_delete:
                try:
                    store.delete(existing_ids_to_delete)
                except Exception:
                    pass
            store.add_embeddings(precomputed, metadatas=metadatas)
        else:
            store = FAISS.from_embeddings(precomputed, embeddings, metadatas=metadatas)

        save_path.mkdir(parents=True, exist_ok=True)
        store.save_local(str(save_path))
    except Exception:
        # Dimension mismatch with an older FAISS index: rebuild cleanly for current model
        store = FAISS.from_embeddings(precomputed, embeddings, metadatas=metadatas)
        save_path.mkdir(parents=True, exist_ok=True)
        store.save_local(str(save_path))


def build_paper_index_sync(paper_id: str, library_name: str = "medlib") -> int:
    """Synchronously build BGE-M3 index for one paper and sync to FAISS library."""
    paper = paper_service.get_paper(paper_id, library_name)
    full_id = paper.id
    pdf_path = paper_service.get_paper_pdf_path(full_id, library_name)

    import fitz

    db.upsert_paper_state(full_id, index_status="indexing", index_error="")

    try:
        with fitz.open(str(pdf_path)) as doc:
            total_pages = len(doc)
            chunk_sz = 1800 if total_pages > 25 else 1200
            records: list[dict[str, Any]] = []
            for page_idx in range(total_pages):
                text = doc[page_idx].get_text("text")
                for chunk_id, chunk in enumerate(
                    paper_index._chunk_text(text, chunk_size=chunk_sz, overlap=200)
                ):
                    if len(chunk.strip()) < 50:
                        continue
                    records.append(
                        {
                            "page": page_idx + 1,
                            "chunk_id": chunk_id,
                            "text": chunk,
                        }
                    )

        if not records:
            raise ValueError("未能从该 PDF 提取到可索引的文本层内容（可能为纯扫描图片 PDF）。")

        model = get_shared_embed_model()
        texts = [r["text"] for r in records]
        step = 16
        encoded_parts: list[np.ndarray] = []
        for start in range(0, len(texts), step):
            batch_vecs = model.encode(
                texts[start : start + step],
                batch_size=8,
                normalize_embeddings=True,
                show_progress_bar=False,
            )
            encoded_parts.append(batch_vecs)
            db.upsert_paper_state(
                full_id,
                index_status="indexing",
                chunk_count=min(start + step, len(texts)),
                index_error="",
            )

        embeddings = np.vstack(encoded_parts)
        for rec, emb in zip(records, embeddings):
            rec["embedding"] = emb.tolist()

        out_path = _index_file_for_paper(full_id)
        tmp_path = out_path.with_suffix(".json.tmp")
        tmp_path.write_text(
            json.dumps(records, ensure_ascii=False), encoding="utf-8"
        )
        tmp_path.replace(out_path)

        _sync_chunks_to_faiss_library(
            records=records,
            pdf_path=pdf_path,
            paper_id=full_id,
            paper_title=paper.title,
            library_name=library_name,
            model=model,
        )

        db.upsert_paper_state(
            full_id,
            index_status="ready",
            chunk_count=len(records),
            index_error="",
        )
        return len(records)
    except Exception as exc:
        db.upsert_paper_state(
            full_id,
            index_status="failed",
            index_error=str(exc),
        )
        raise
    finally:
        with _INDEX_TASKS_LOCK:
            _ACTIVE_INDEXING_IDS.discard(full_id)


def trigger_paper_index_background(
    paper_id: str, library_name: str = "medlib"
) -> PaperIndexStatusOut:
    """Start background BGE-M3 indexing if not already running."""
    paper = paper_service.get_paper(paper_id, library_name)
    full_id = paper.id

    with _INDEX_TASKS_LOCK:
        if full_id in _ACTIVE_INDEXING_IDS:
            return get_paper_index_status(full_id, library_name)
        _ACTIVE_INDEXING_IDS.add(full_id)

    db.upsert_paper_state(full_id, index_status="indexing", index_error="")

    def _worker():
        try:
            build_paper_index_sync(full_id, library_name)
        except Exception:
            pass

    thread = threading.Thread(
        target=_worker, name=f"bge-index-{full_id[:8]}", daemon=True
    )
    thread.start()
    return get_paper_index_status(full_id, library_name)


def get_paper_index_status(
    paper_id: str, library_name: str = "medlib"
) -> PaperIndexStatusOut:
    paper = paper_service.get_paper(paper_id, library_name)
    state = db.get_paper_state(paper.id) or {}
    return PaperIndexStatusOut(
        paperId=paper.id,
        indexStatus=state.get("index_status") or paper.indexStatus,
        chunkCount=int(state.get("chunk_count") or paper.chunkCount or 0),
        indexError=str(state.get("index_error") or ""),
        embedModel=get_configured_embed_model_name(),
    )


def fast_lexical_fallback_chunks(
    paper_id: str,
    query: str,
    library_name: str = "medlib",
    top_k: int = 5,
) -> list[CitationOut]:
    """Fast PyMuPDF lexical retrieval used only while background BGE-M3 indexing is still in progress."""
    paper = paper_service.get_paper(paper_id, library_name)
    pdf_path = paper_service.get_paper_pdf_path(paper.id, library_name)

    import fitz

    terms = [
        t.lower()
        for t in re.findall(r"[\u4e00-\u9fff]{2,}|[A-Za-z0-9_\-]{2,}", query)
    ]
    scored: list[tuple[float, int, int, str]] = []

    with fitz.open(str(pdf_path)) as doc:
        for page_idx in range(len(doc)):
            text = doc[page_idx].get_text("text")
            for chunk_id, chunk in enumerate(paper_index._chunk_text(text)):
                if len(chunk.strip()) < 50:
                    continue
                low = chunk.lower()
                hits = sum(low.count(term) for term in terms) if terms else 0
                lead_bonus = 0.25 if page_idx < 2 else 0.0
                scored.append((float(hits) + lead_bonus, page_idx + 1, chunk_id, chunk))

    scored.sort(key=lambda x: (-x[0], x[1], x[2]))
    return [
        CitationOut(
            paperId=paper.id,
            paperTitle=paper.title,
            page=page,
            chunkId=chunk_id,
            score=round(score, 4),
            snippet=text[:480],
        )
        for score, page, chunk_id, text in scored[:top_k]
    ]


def search_paper_semantic(
    query: str,
    paper_id: str | None = None,
    library_name: str = "medlib",
    top_k: int = 5,
    *,
    allowed_paper_ids: set[str] | None = None,
) -> PaperSearchResponse:
    """Semantic search using BGE-M3 across a specific paper or all indexed papers."""
    if not query.strip():
        raise HTTPException(status_code=400, detail="检索词不能为空。")

    if allowed_paper_ids is not None and (
        (paper_id and paper_id not in allowed_paper_ids)
        or not any(_index_file_for_paper(pid).is_file() for pid in allowed_paper_ids)
    ):
        return PaperSearchResponse(query=query, indexStatus="library", results=[])

    model = get_shared_embed_model()
    query_emb = model.encode(
        [query], batch_size=1, normalize_embeddings=True, show_progress_bar=False
    )[0].astype(np.float32)

    if paper_id:
        paper = paper_service.get_paper(paper_id, library_name)
        idx_file = _index_file_for_paper(paper.id)
        status_info = get_paper_index_status(paper.id, library_name)

        if not idx_file.is_file():
            if status_info.indexStatus != "indexing":
                trigger_paper_index_background(paper.id, library_name)
            return PaperSearchResponse(
                query=query,
                indexStatus="indexing",
                results=fast_lexical_fallback_chunks(
                    paper.id, query, library_name=library_name, top_k=top_k
                ),
            )

        records = json.loads(idx_file.read_text(encoding="utf-8"))
        if not records or len(records[0].get("embedding", [])) != len(query_emb):
            trigger_paper_index_background(paper.id, library_name)
            return PaperSearchResponse(
                query=query,
                indexStatus="indexing",
                results=fast_lexical_fallback_chunks(
                    paper.id, query, library_name=library_name, top_k=top_k
                ),
            )

        mat = np.array([r["embedding"] for r in records], dtype=np.float32)
        scores = mat @ query_emb
        top_indices = np.argsort(scores)[::-1][:top_k]

        citations = [
            CitationOut(
                paperId=paper.id,
                paperTitle=paper.title,
                page=int(records[idx]["page"]),
                chunkId=int(records[idx].get("chunk_id", idx)),
                score=round(float(scores[idx]), 4),
                snippet=str(records[idx]["text"]),
            )
            for idx in top_indices
        ]
        return PaperSearchResponse(
            query=query,
            indexStatus="ready",
            results=citations,
        )

    # Search ready indexes for the selected folder or library.
    all_papers = paper_service.list_papers(library_name=library_name)
    pooled: list[CitationOut] = []

    for p in all_papers:
        if allowed_paper_ids is not None and p.id not in allowed_paper_ids:
            continue
        idx_file = _index_file_for_paper(p.id)
        if not idx_file.is_file():
            continue
        try:
            records = json.loads(idx_file.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not records or len(records[0].get("embedding", [])) != len(query_emb):
            continue
        mat = np.array([r["embedding"] for r in records], dtype=np.float32)
        scores = mat @ query_emb
        local_top = np.argsort(scores)[::-1][:top_k]
        for idx in local_top:
            pooled.append(
                CitationOut(
                    paperId=p.id,
                    paperTitle=p.title,
                    page=int(records[idx]["page"]),
                    chunkId=int(records[idx].get("chunk_id", idx)),
                    score=round(float(scores[idx]), 4),
                    snippet=str(records[idx]["text"]),
                )
            )

    pooled.sort(key=lambda c: c.score, reverse=True)
    return PaperSearchResponse(
        query=query,
        indexStatus="library",
        results=pooled[:top_k],
    )


_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]{2,}|[a-z0-9_]{2,}")
_REF_HEADING_RE = re.compile(r"\b(references|bibliography|acknowledg)", re.IGNORECASE)
_BIB_ENTRY_RE = re.compile(r"\[\d{1,3}\]\s+[A-Z]")


def _is_heavy_bibliography_chunk(text: str) -> bool:
    stripped = text.strip()
    if not stripped:
        return False
    first_line = stripped.splitlines()[0].strip()
    if re.match(r"^(?:[IVX]+\.\s*|\d+\.?\s*)?(?:references|bibliography)\s*$", first_line, re.IGNORECASE):
        return True
    bib_hits = len(_BIB_ENTRY_RE.findall(stripped))
    return bib_hits >= 5 and (bib_hits / max(1.0, len(stripped) / 300.0)) >= 1.3


def _compute_bm25_sparse_scores(texts: list[str], query_text: str) -> np.ndarray:
    """Compute normalized [0, 1] Okapi BM25 sparse lexical scores for `query_text` over `texts`."""
    n_docs = len(texts)
    if n_docs == 0:
        return np.zeros(0, dtype=np.float32)

    q_tokens = _TOKEN_RE.findall(query_text.lower())
    if not q_tokens:
        return np.zeros(n_docs, dtype=np.float32)

    doc_counters: list[Counter[str]] = []
    doc_lens = np.zeros(n_docs, dtype=np.float32)
    df: Counter[str] = Counter()
    q_unique = set(q_tokens)

    for i, txt in enumerate(texts):
        toks = _TOKEN_RE.findall(txt.lower())
        doc_lens[i] = float(len(toks))
        cnt = Counter(toks)
        doc_counters.append(cnt)
        for qt in q_unique:
            if qt in cnt:
                df[qt] += 1

    avgdl = float(np.mean(doc_lens)) if n_docs > 0 and np.sum(doc_lens) > 0 else 1.0
    k1 = 1.5
    b = 0.75
    scores = np.zeros(n_docs, dtype=np.float32)

    for qt in q_tokens:
        doc_freq = df.get(qt, 0)
        if doc_freq == 0:
            continue
        idf = math.log((n_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0)
        for i, cnt in enumerate(doc_counters):
            tf = cnt.get(qt, 0)
            if tf <= 0:
                continue
            denom = tf + k1 * (1.0 - b + b * (doc_lens[i] / max(1.0, avgdl)))
            scores[i] += float(idf * (tf * (k1 + 1.0)) / max(1e-6, denom))

    max_val = float(np.max(scores)) if n_docs > 0 else 0.0
    if max_val > 1e-6:
        scores = scores / max_val
    return scores


def _extract_unindexed_paper_records(pdf_path: Path) -> list[dict[str, Any]]:
    import fitz

    records: list[dict[str, Any]] = []
    with fitz.open(str(pdf_path)) as doc:
        total_pages = len(doc)
        chunk_sz = 1800 if total_pages > 25 else 1200
        for page_idx in range(total_pages):
            text = doc[page_idx].get_text("text")
            for chunk_id, chunk in enumerate(
                paper_index._chunk_text(text, chunk_size=chunk_sz, overlap=200)
            ):
                if len(chunk.strip()) < 50:
                    continue
                records.append(
                    {
                        "page": page_idx + 1,
                        "chunk_id": chunk_id,
                        "text": chunk,
                    }
                )
    return records


def _select_toc_section_chunks(
    records: list[dict[str, Any]],
    outline_items: list[Any],
    toc_pattern: str,
    probe_hybrid_scores: np.ndarray,
    quota: int,
    match_level: int | None = None,
) -> list[int]:
    """Route 1: Select sequential chunks from TOC chapters matching `toc_pattern`.

    Returns an empty list when `outline_items` is empty or no TOC section matches `toc_pattern`,
    signaling the caller to fall back to BGE-M3 Dense + Sparse hybrid retrieval.
    """
    if not outline_items or not records or quota <= 0:
        return []

    toc_re = re.compile(toc_pattern, re.IGNORECASE)
    matched_entry_indices = [
        idx
        for idx, item in enumerate(outline_items)
        if (match_level is None or item.level == match_level)
        and toc_re.search(str(getattr(item, "title", "")))
        and not _REF_HEADING_RE.search(str(getattr(item, "title", "")))
    ]
    if not matched_entry_indices:
        return []

    max_page = max(int(r["page"]) for r in records)
    section_buckets: list[list[int]] = []
    seen_global: set[int] = set()

    for entry_idx in matched_entry_indices:
        item = outline_items[entry_idx]
        start_page = int(getattr(item, "page", 1))
        lvl = int(getattr(item, "level", 1))
        end_page = min(max_page, start_page + 3)

        for next_idx in range(entry_idx + 1, len(outline_items)):
            nxt = outline_items[next_idx]
            nxt_lvl = int(getattr(nxt, "level", 1))
            nxt_title = str(getattr(nxt, "title", ""))
            nxt_page = int(getattr(nxt, "page", start_page))
            if nxt_lvl <= lvl or _REF_HEADING_RE.search(nxt_title):
                if nxt_page > start_page:
                    nxt_rect = getattr(nxt, "rect", None)
                    nxt_y = float(getattr(nxt_rect, "y", 0.0)) if nxt_rect is not None else 0.0
                    # Include boundary page if next heading starts well below top of page (and isn't References)
                    if nxt_y > 0.35 and not _REF_HEADING_RE.search(nxt_title):
                        end_page = min(max_page, nxt_page)
                    else:
                        end_page = min(max_page, nxt_page - 1)
                else:
                    end_page = start_page
                break

        bucket = [
            g_idx
            for g_idx, rec in enumerate(records)
            if start_page <= int(rec["page"]) <= end_page
            and g_idx not in seen_global
            and not _is_heavy_bibliography_chunk(str(rec["text"]))
        ]
        if bucket:
            seen_global.update(bucket)
            section_buckets.append(bucket)

    all_toc_candidates = [g for b in section_buckets for g in b]
    if not all_toc_candidates:
        return []

    if len(all_toc_candidates) <= quota:
        return sorted(all_toc_candidates)

    # Distribute `quota` slots across matched TOC sections while preserving reading order
    selected: set[int] = set()
    # First ensure the opening chunk of each matched section is represented
    for bucket in section_buckets:
        if len(selected) >= quota:
            break
        selected.add(bucket[0])

    if len(selected) < quota:
        remaining_pool = [g for g in all_toc_candidates if g not in selected]
        remaining_pool.sort(key=lambda g: float(probe_hybrid_scores[g]), reverse=True)
        for g in remaining_pool[: quota - len(selected)]:
            selected.add(g)

    return sorted(selected)


def _select_repro_chunks(
    records: list[dict[str, Any]],
    outline_items: list[Any],
    skill: SkillSpec,
    probe_scores: np.ndarray,
    semantic_scores: np.ndarray,
) -> list[int]:
    """Reserve half the context for each topic before any global backfill."""
    quota = skill.top_k // 2

    def candidates(pattern: str) -> list[int]:
        # Prefer chapters over numbered contributions mistaken for TOC headings.
        matches = [item for item in outline_items if re.search(pattern, item.title, re.I)]
        if not matches:
            return []
        level = min(item.level for item in matches)
        def at_level(depth: int) -> list[int]:
            return _select_toc_section_chunks(
                records, outline_items, pattern, probe_scores, len(records), match_level=depth
            )

        indices = at_level(level)
        # Prefer matching Setup/Evaluation subsections within a broad
        # Experiments chapter over the later results and discussion pages.
        if any(item.level == level + 1 for item in matches):
            focused = set(at_level(level + 1)).intersection(indices)
            if len(focused) >= quota:
                return sorted(focused)
        return indices

    def page_order(indices: list[int]) -> list[int]:
        # Take consecutive pairs across pages so a dense first page cannot
        # crowd out the rest of a chapter. Restore reading order after selection.
        by_page: dict[int, list[int]] = {}
        for i in indices:
            by_page.setdefault(int(records[i]["page"]), []).append(i)
        return [
            i
            for offset in range(0, max(map(len, by_page.values()), default=0), 2)
            for page in by_page.values()
            for i in page[offset : offset + 2]
        ]

    methods = candidates(skill.toc_pattern)
    experiments = candidates(r"experiment|setup|baseline|evaluation")
    # Give the experiments heading its own start page even when the
    # preceding chapter ends partway down that page.
    shared = set(methods).intersection(experiments)
    exclusive = [i for i in methods if i not in shared]
    selected = set(page_order(exclusive if len(exclusive) >= quota else methods)[:quota])
    available = page_order([i for i in experiments if i not in selected])
    selected.update(available[:quota - 2])
    # Keep semantic supplements inside the experiment chapter when possible.
    supplements = sorted(available[quota - 2:], key=semantic_scores.__getitem__, reverse=True)
    selected.update(supplements[:2])
    return sorted(selected)


def search_paper_for_skill(
    skill: SkillSpec,
    user_query: str,
    paper_id: str | None = None,
    library_name: str = "medlib",
    outline_override: list[Any] | None = None,
    *,
    allowed_paper_ids: set[str] | None = None,
) -> PaperSearchResponse:
    """Two-route Skill retrieval:
    Reproduction uses fixed method/experiment quotas. Other skills use:
    1. Route 1: TOC section page-range extraction (reserving `top_k - 4` slots),
       falling back automatically to BGE-M3 Dense + Sparse hybrid retrieval with `english_probe`
       when the paper lacks TOC or has no matching TOC sections.
    2. Route 2: Semantic vector retrieval with `user_query + english_probe` to fill remaining slots,
       plus `window_expand` (`chunk_index ± 1`) neighbor expansion.
    3. Final assembly: deduplicated and sorted strictly in ascending `(page_num, chunk_index)` order.
    """
    combined_query = f"{user_query.strip()}\n{skill.english_probe}".strip()

    if not paper_id or allowed_paper_ids is not None:
        resp = search_paper_semantic(
            query=combined_query,
            paper_id=None,
            library_name=library_name,
            top_k=skill.top_k,
            allowed_paper_ids=allowed_paper_ids,
        )
        ordered = sorted(
            resp.results, key=lambda c: (c.paperId, int(c.page), int(c.chunkId))
        )
        return PaperSearchResponse(
            query=combined_query,
            indexStatus=resp.indexStatus,
            results=ordered,
        )

    paper = paper_service.get_paper(paper_id, library_name)
    idx_file = _index_file_for_paper(paper.id)
    status_info = get_paper_index_status(paper.id, library_name)

    has_dense = False
    records: list[dict[str, Any]] = []
    if idx_file.is_file():
        try:
            loaded = json.loads(idx_file.read_text(encoding="utf-8"))
            if isinstance(loaded, list) and loaded and loaded[0].get("embedding"):
                records = loaded
                has_dense = True
        except Exception:
            records = []

    index_status = "ready" if has_dense else "indexing"
    if not has_dense:
        if status_info.indexStatus != "indexing":
            trigger_paper_index_background(paper.id, library_name)
        pdf_path = paper_service.get_paper_pdf_path(paper.id, library_name)
        records = _extract_unindexed_paper_records(pdf_path)

    if not records:
        return PaperSearchResponse(
            query=combined_query, indexStatus=index_status, results=[]
        )

    # Ensure records are ordered strictly by (page_num, chunk_index)
    records = sorted(
        records, key=lambda r: (int(r["page"]), int(r.get("chunk_id", 0)))
    )
    if skill.id == "repro_experiment_design":
        records = list({(int(r["page"]), int(r["chunk_id"])): r for r in records}.values())
    texts = [str(r["text"]) for r in records]
    n_chunks = len(records)

    bib_penalty = np.array(
        [0.35 if _is_heavy_bibliography_chunk(t) else 1.0 for t in texts],
        dtype=np.float32,
    )
    probe_sparse = _compute_bm25_sparse_scores(texts, skill.english_probe)
    combined_sparse = _compute_bm25_sparse_scores(texts, combined_query)

    if has_dense:
        model = get_shared_embed_model()
        mat = np.array([r["embedding"] for r in records], dtype=np.float32)
        if mat.ndim == 2 and mat.shape[0] == n_chunks:
            q_vecs = model.encode(
                [skill.english_probe, combined_query],
                batch_size=2,
                normalize_embeddings=True,
                show_progress_bar=False,
            ).astype(np.float32)
            raw_probe_dense = mat @ q_vecs[0]
            raw_combined_dense = mat @ q_vecs[1]

            p_min, p_max = float(np.min(raw_probe_dense)), float(np.max(raw_probe_dense))
            norm_probe_dense = (
                (raw_probe_dense - p_min) / (p_max - p_min)
                if (p_max - p_min) > 1e-6
                else np.clip(raw_probe_dense, 0.0, 1.0)
            )
            probe_hybrid = (0.65 * norm_probe_dense + 0.35 * probe_sparse) * bib_penalty
            semantic_scores = (0.80 * raw_combined_dense + 0.20 * combined_sparse) * bib_penalty
        else:
            probe_hybrid = probe_sparse * bib_penalty
            semantic_scores = combined_sparse * bib_penalty
    else:
        probe_hybrid = probe_sparse * bib_penalty
        semantic_scores = combined_sparse * bib_penalty

    # Route 1: Structured TOC extraction (at least `top_k - 4` quota), or fallback to BGE-M3 Dense + Sparse hybrid
    route1_quota = max(1, skill.top_k - 4)
    if outline_override is not None:
        outline_items = outline_override
    else:
        try:
            outline_items = paper_service.extract_paper_outline(paper.id, library_name)
        except Exception:
            outline_items = []

    if skill.id == "repro_experiment_design":
        route1_indices = _select_repro_chunks(
            records, outline_items, skill, probe_hybrid, semantic_scores
        )
    else:
        route1_indices = _select_toc_section_chunks(
            records=records,
            outline_items=outline_items,
            toc_pattern=skill.toc_pattern,
            probe_hybrid_scores=probe_hybrid,
            quota=route1_quota,
        )

    if not route1_indices:
        # Missing TOC or no matching TOC section -> seamless BGE-M3 Hybrid (Dense + Sparse) fallback
        hybrid_order = np.argsort(probe_hybrid)[::-1]
        route1_indices = sorted(
            int(idx) for idx in hybrid_order[: min(route1_quota, n_chunks)]
        )

    selected_primary: set[int] = set(route1_indices)

    # Route 2: Semantic supplementary retrieval (`user_query + english_probe`) for remaining slots
    remaining_slots = max(0, skill.top_k - len(selected_primary))

    sem_order = [
        int(idx)
        for idx in np.argsort(semantic_scores)[::-1]
        if int(idx) not in selected_primary
    ]
    route2_hits = sem_order[:remaining_slots]
    selected_primary.update(route2_hits)

    # Neighbor context expansion (`window_expand = 1` -> `chunk_index ± 1`)
    expanded_indices: set[int] = set(selected_primary)
    if skill.window_expand > 0:
        max_expanded_budget = skill.top_k + 8
        # Expand around Route 2 semantic hits first, then Route 1 hits
        expansion_seeds = list(route2_hits) + list(route1_indices)
        for seed in expansion_seeds:
            for delta in range(1, skill.window_expand + 1):
                for neighbor in (seed - delta, seed + delta):
                    if len(expanded_indices) >= max_expanded_budget:
                        break
                    if (
                        0 <= neighbor < n_chunks
                        and neighbor not in expanded_indices
                        and not _is_heavy_bibliography_chunk(texts[neighbor])
                    ):
                        expanded_indices.add(neighbor)

    # Sort all recalled chunks strictly by `(page_num, chunk_index)` in ascending paper order
    ordered_indices = sorted(
        expanded_indices,
        key=lambda g: (int(records[g]["page"]), int(records[g].get("chunk_id", g)), g),
    )

    citations = [
        CitationOut(
            paperId=paper.id,
            paperTitle=paper.title,
            page=int(records[g]["page"]),
            chunkId=int(records[g].get("chunk_id", g)),
            score=round(float(max(semantic_scores[g], probe_hybrid[g])), 4),
            snippet=texts[g],
        )
        for g in ordered_indices
    ]

    return PaperSearchResponse(
        query=combined_query,
        indexStatus=index_status,
        results=citations,
    )

import {
  AlertCircle,
  ArrowRight,
  BookmarkPlus,
  Check,
  Copy,
  Highlighter,
  Languages,
  ListTree,
  Loader2,
  Quote,
  RefreshCw,
  Sparkles,
  Strikethrough,
  Trash2,
  Underline,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { StickyNoteEditor } from "./StickyNoteEditor";
import { PdfPageMarkupOverlay } from "@/components/pdf/PdfPageMarkupOverlay";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import { streamTranslateSelection, type PaperBlock } from "@/services/api";
import { TranslationReader } from "./TranslationReader";
import type { ReadingMode } from "./NotabilityToolbar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  NOTABILITY_COLORS,
  type AnnotationItem,
  type AnnotationPatch,
  type AnnotationKind,
  type NormalizedRect,
  type PaperOutlineItem,
  type PaperToneMode,
  type PdfMarkupTool,
  type MarkupCreateInput,
} from "@/types/workbench";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

export interface PageJumpRequest {
  blockId?: string;
  selection?: { text: string; rects: NormalizedRect[] };
  page: number;
  seq: number;
  resetView?: boolean;
  resumeTranslation?: boolean;
  centerRect?: NormalizedRect | null;
  outlineTitle?: string;
}

export interface PdfSelectionPayload {
  page: number;
  text: string;
}

interface PopupAnchor {
  page: number;
  rect: NormalizedRect;
}

interface FloatingSelectionState extends PopupAnchor {
  text: string;
  rects: NormalizedRect[];
}

interface ActiveMarkupPopoverState extends PopupAnchor {
  annotation: AnnotationItem;
}

interface StickyState extends PopupAnchor {
  existing?: AnnotationItem;
}

interface PdfReaderProps {
  translationResults?: Map<number, PaperBlock[]>;
  onDismissOutlineFocus: () => void;
  readingMode: ReadingMode;
  onAnchor: (mode: ReadingMode, target: Omit<PageJumpRequest, "seq">) => void;
  paperId: string;
  paperTitle?: string;
  selectedModel?: string;
  fileUrl: string;
  initialPage: number;
  zoomPercent: number;
  fitWidth: boolean;
  searchQuery: string;
  jumpRequest: PageJumpRequest | null;
  annotations: AnnotationItem[];
  outlineItems: PaperOutlineItem[];
  isOutlineLoading?: boolean;
  outlineOpen: boolean;
  activeTool: PdfMarkupTool;
  activeColor: string;
  strokeSizeIndex: 0 | 1 | 2;
  eraserSizeIndex: 0 | 1 | 2;
  showMarkups: boolean;
  paperTone: PaperToneMode;
  onCloseOutline: () => void;
  onFallbackOutlineDetected?: (items: PaperOutlineItem[]) => void;
  onJumpToPage: (page: number) => void;
  onJumpToOutlineItem?: (item: PaperOutlineItem) => void;
  onDocumentLoaded: (numPages: number) => void;
  onVisiblePageChange: (page: number) => void;
  onSearchMatchesChange: (pagesWithMatches: number[], searching: boolean) => void;
  onExplainSelection: (sel: PdfSelectionPayload) => void;
  onQuoteSelection: (sel: PdfSelectionPayload) => void;
  onCreateMarkup: (payload: Omit<MarkupCreateInput, "paperId">) => Promise<AnnotationItem | null>;
  onUpdateMarkup: (
    id: string,
    payload: AnnotationPatch
  ) => Promise<void> | void;
  onDeleteMarkup: (id: string) => Promise<void> | void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function locateHeadingRectOnPage(
  pdf: PDFDocumentProxy | null,
  pageNumber: number,
  headingTitle: string
): Promise<NormalizedRect | null> {
  if (!pdf || !headingTitle.trim()) return null;
  try {
    const page = await pdf.getPage(pageNumber);
    const vp = page.getViewport({ scale: 1 });
    if (vp.width <= 0 || vp.height <= 0) return null;
    const tc = await page.getTextContent();

    interface LineBucket {
      pdfY: number;
      parts: string[];
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
    const buckets: LineBucket[] = [];

    for (const item of tc.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const tr = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
      const tx = Number(tr[4] || 0);
      const ty = Number(tr[5] || 0);
      const itemW = Math.max(4, Number(("width" in item ? item.width : 0) || 12));
      const itemH = Math.max(
        8,
        Number(("height" in item ? item.height : 0) || Math.abs(Number(tr[3] || 10)))
      );
      const [vx1, vy1, vx2, vy2] = vp.convertToViewportRectangle([
        tx,
        ty,
        tx + itemW,
        ty + itemH,
      ]);
      const left = Math.min(vx1, vx2);
      const right = Math.max(vx1, vx2);
      const top = Math.min(vy1, vy2);
      const bottom = Math.max(vy1, vy2);

      const bucket = buckets.find((b) => Math.abs(b.pdfY - ty) < 3.8);
      if (bucket) {
        bucket.parts.push(item.str);
        bucket.minX = Math.min(bucket.minX, left);
        bucket.minY = Math.min(bucket.minY, top);
        bucket.maxX = Math.max(bucket.maxX, right);
        bucket.maxY = Math.max(bucket.maxY, bottom);
      } else {
        buckets.push({
          pdfY: ty,
          parts: [item.str],
          minX: left,
          minY: top,
          maxX: right,
          maxY: bottom,
        });
      }
    }

    const normalize = (text: string) => text.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    const normTarget = normalize(headingTitle);
    if (!normTarget) return null;
    const shortTarget = normTarget.slice(0, 28);
    const matched =
      buckets.find(
        (b) =>
          normalize(b.parts.join("")) ===
          normTarget
      ) ??
      buckets.find((b) => {
        const joined = normalize(b.parts.join(""));
        return (
          joined.includes(normTarget) ||
          (shortTarget.length >= 4 && joined.startsWith(shortTarget))
        );
      });

    if (!matched) return null;
    const x = Math.max(0, Math.min(0.96, matched.minX / vp.width));
    const y = Math.max(0, Math.min(0.97, matched.minY / vp.height));
    const w = Math.max(0.08, Math.min(1 - x, (matched.maxX - matched.minX) / vp.width));
    const h = Math.max(0.014, Math.min(0.18, (matched.maxY - matched.minY) / vp.height));
    return {
      x: Number(x.toFixed(5)),
      y: Number(y.toFixed(5)),
      w: Number(w.toFixed(5)),
      h: Number(h.toFixed(5)),
    };
  } catch {
    return null;
  }
}

function findPageSlotElement(
  node: Node | null,
  boundary: HTMLElement
): HTMLElement | null {
  let el: HTMLElement | null =
    node instanceof HTMLElement ? node : node?.parentElement ?? null;
  while (el && el !== boundary) {
    if (el.dataset.pageNumber) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

/**
 * Compute normalized (0..1) line-merged rectangles relative to the PDF page box
 * so highlights and underlines remain pixel-aligned across any zoom level.
 */
function computeNormalizedSelectionRects(
  range: Range,
  pageEl: HTMLElement
): NormalizedRect[] {
  const pageBox = pageEl.getBoundingClientRect();
  if (pageBox.width <= 0 || pageBox.height <= 0) return [];

  const rawRects = Array.from(range.getClientRects())
    .filter((r) => r.width >= 2 && r.height >= 2)
    .map((r) => {
      const left = Math.max(pageBox.left, r.left);
      const right = Math.min(pageBox.right, r.right);
      const top = Math.max(pageBox.top, r.top);
      const bottom = Math.min(pageBox.bottom, r.bottom);
      return {
        left,
        top,
        width: right - left,
        height: bottom - top,
      };
    })
    .filter((r) => r.width > 1.5 && r.height > 1.5);

  if (rawRects.length === 0) return [];

  // Sort top-to-bottom, left-to-right and merge fragments belonging to the same line
  rawRects.sort((a, b) =>
    Math.abs(a.top - b.top) > 4 ? a.top - b.top : a.left - b.left
  );

  const merged: typeof rawRects = [];
  for (const r of rawRects) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const prevMidY = prev.top + prev.height / 2;
      const currMidY = r.top + r.height / 2;
      const sameLine =
        Math.abs(prevMidY - currMidY) < Math.max(prev.height, r.height) * 0.55;
      const closeHorizontally = r.left <= prev.left + prev.width + 10;
      if (sameLine && closeHorizontally) {
        const newLeft = Math.min(prev.left, r.left);
        const newTop = Math.min(prev.top, r.top);
        const newRight = Math.max(prev.left + prev.width, r.left + r.width);
        const newBottom = Math.max(prev.top + prev.height, r.top + r.height);
        prev.left = newLeft;
        prev.top = newTop;
        prev.width = newRight - newLeft;
        prev.height = newBottom - newTop;
        continue;
      }
    }
    merged.push({ ...r });
  }

  return merged.map((r) => ({
    x: Number(((r.left - pageBox.left) / pageBox.width).toFixed(5)),
    y: Number(((r.top - pageBox.top) / pageBox.height).toFixed(5)),
    w: Number((r.width / pageBox.width).toFixed(5)),
    h: Number((r.height / pageBox.height).toFixed(5)),
  }));
}

export function PdfReader({
  translationResults,
  onDismissOutlineFocus,
  readingMode,
  onAnchor,
  paperId,
  paperTitle,
  selectedModel,
  fileUrl,
  initialPage,
  zoomPercent,
  fitWidth,
  searchQuery,
  jumpRequest,
  annotations,
  outlineItems,
  isOutlineLoading,
  outlineOpen,
  activeTool,
  activeColor,
  strokeSizeIndex,
  eraserSizeIndex,
  showMarkups,
  paperTone,
  onCloseOutline,
  onFallbackOutlineDetected,
  onJumpToPage,
  onJumpToOutlineItem,
  onDocumentLoaded,
  onVisiblePageChange,
  onSearchMatchesChange,
  onExplainSelection,
  onQuoteSelection,
  onCreateMarkup,
  onUpdateMarkup,
  onDeleteMarkup,
}: PdfReaderProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isHand = activeTool === "hand";
  const lastResetRef = useRef<number | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const pageSlotRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pdfProxyRef = useRef<PDFDocumentProxy | null>(null);
  const initialScrolledRef = useRef(false);
  const lastTranslation = useRef<{ paperId: string; mode: Exclude<ReadingMode, "原版"> }>();
  const translationActive = readingMode !== "原版";
  const translationMode = translationActive
    ? readingMode
    : lastTranslation.current?.paperId === paperId ? lastTranslation.current.mode : undefined;
  useLayoutEffect(() => {
    if (readingMode !== "原版") lastTranslation.current = { paperId, mode: readingMode };
  }, [paperId, readingMode]);
  const outlineItemsRef = useRef<PaperOutlineItem[]>(outlineItems);
  outlineItemsRef.current = outlineItems;
  const isOutlineLoadingRef = useRef<boolean>(Boolean(isOutlineLoading));
  isOutlineLoadingRef.current = Boolean(isOutlineLoading);

  const [numPages, setNumPages] = useState(0);
  const [pageAspectRatio, setPageAspectRatio] = useState(1.294);
  const [containerWidth, setContainerWidth] = useState(760);
  const [nearPages, setNearPages] = useState<Set<number>>(
    () => new Set([1, 2, 3])
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [selectionBox, setSelectionBox] =
    useState<FloatingSelectionState | null>(null);
  const [editingMarkupBox, setEditingMarkupBox] =
    useState<ActiveMarkupPopoverState | null>(null);
  const [sticky, setSticky] = useState<StickyState | null>(null);
  const [noteInputOpen, setNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [copiedSelection, setCopiedSelection] = useState<FloatingSelectionState | null>(null);
  const [highlightedPage, setHighlightedPage] = useState<number | null>(null);
  const [focusedOutlineHeading, setFocusedOutlineHeading] = useState<{
    page: number;
    rect: NormalizedRect;
    title: string;
  } | null>(null);

  // Scheme A: in-place streaming academic translation popover states
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translatedText, setTranslatedText] = useState("");
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [translatedCopied, setTranslatedCopied] = useState(false);
  const [translatedSaved, setTranslatedSaved] = useState(false);
  const translateAbortRef = useRef<AbortController | null>(null);

  const abortActiveTranslation = useCallback(() => {
    if (translateAbortRef.current) {
      translateAbortRef.current.abort();
      translateAbortRef.current = null;
    }
    setIsTranslating(false);
  }, []);

  useEffect(() => {
    return () => {
      abortActiveTranslation();
    };
  }, [abortActiveTranslation]);

  // Popovers live outside the clipped page slots. Measure the actual panel,
  // including wrapped controls, against the currently visible part of the PDF.
  const popup = sticky ?? selectionBox ?? editingMarkupBox;
  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const panel = popoverRef.current;
    const page = popup && pageSlotRefs.current.get(popup.page);
    if (!popup || !viewport || !panel || !page) return;
    const place = (scrolling = false) => {
      const view = viewport.getBoundingClientRect();
      const box = page.getBoundingClientRect();
      const { x, y, w, h } = popup.rect;
      const gap = 8;
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      const anchorLeft = box.left - view.left + box.width * x;
      const anchorTop = box.top - view.top + box.height * y;
      const anchorRight = anchorLeft + box.width * w;
      const anchorBottom = anchorTop + box.height * h;
      // Keep the tools in reach while the anchor is visible, then let them
      // scroll away with the page instead of covering the next passage.
      if (scrolling && (anchorBottom < 0 || anchorTop > height || anchorRight < 0 || anchorLeft > width)) return;
      const anchorX = (anchorLeft + anchorRight) / 2;
      const above = anchorTop - panel.offsetHeight - gap;
      const below = anchorBottom + gap;
      const maxY = height - panel.offsetHeight - gap;
      const preferBelow = sticky || translateOpen;
      const top = above < gap || (preferBelow && below <= maxY) ? below : above;
      const left = Math.min(anchorX - panel.offsetWidth / 2, width - panel.offsetWidth - gap);
      panel.style.left = `${viewport.scrollLeft + Math.max(gap, left)}px`;
      panel.style.top = `${viewport.scrollTop + Math.max(gap, Math.min(top, maxY))}px`;
    };
    place();
    const observer = new ResizeObserver(() => place());
    observer.observe(viewport);
    observer.observe(panel);
    observer.observe(page);
    const onScroll = () => place(true);
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", onScroll);
    };
  }, [popup, sticky, translateOpen, noteInputOpen]);

  const annotationsByPage = useMemo(() => {
    const grouped = new Map<number, AnnotationItem[]>();
    for (const ann of annotations) {
      const list = grouped.get(ann.page) ?? [];
      list.push(ann);
      grouped.set(ann.page, list);
    }
    return grouped;
  }, [annotations]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let resizeTimer: number | null = null;
    // Measure immediately on first mount so initial width has zero delay
    if (el.clientWidth > 0) {
      setContainerWidth(el.clientWidth);
    }
    const ro = new ResizeObserver(() => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      // Debounce PDF.js canvas re-rasterization while dragging panel splitters
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        if (el.clientWidth > 0) {
          setContainerWidth((prev) =>
            Math.abs(prev - el.clientWidth) >= 4 ? el.clientWidth : prev
          );
        }
      }, 110);
    });
    ro.observe(el);
    return () => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    initialScrolledRef.current = false;
    setNumPages(0);
    setLoadError(null);
    setSticky(null);
    setSelectionBox(null);
    setEditingMarkupBox(null);
    setNoteInputOpen(false);
    setNoteDraft("");
    abortActiveTranslation();
    setTranslateOpen(false);
    setTranslatedText("");
    setTranslateError(null);
    setHighlightedPage(null);
    setFocusedOutlineHeading(null);
    pdfProxyRef.current = null;
    const start = Math.max(1, initialPage);
    setNearPages(new Set([Math.max(1, start - 1), start, start + 1]));
  }, [paperId, reloadToken]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clear floating popovers when user switches tool mode
  useEffect(() => {
    setSticky(null);
    setSelectionBox(null);
    setEditingMarkupBox(null);
    setNoteInputOpen(false);
    abortActiveTranslation();
    setTranslateOpen(false);
  }, [activeTool, readingMode, abortActiveTranslation]);

  const baseWidth = fitWidth
    ? Math.max(320, Math.min(1040, containerWidth - 48))
    : 740;
  const targetPageWidth = Math.round(baseWidth * (zoomPercent / 100));
  const estimatedPageHeight = Math.round(targetPageWidth * pageAspectRatio);

  // Give fitted pages room to move sideways. Wide pages use their own overflow.
  const panFittedPage = isHand && targetPageWidth <= containerWidth - 40;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !numPages) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [numPages, panFittedPage, containerWidth, targetPageWidth]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !isHand) return;
    let drag: { id: number; x: number; y: number } | null = null;
    const start = (event: PointerEvent) => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      if ((event.target as Element).closest("button, input, textarea, a, .pdf-sticky-note")) return;
      event.preventDefault();
      el.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      el.classList.add("pdf-dragging");
      setFocusedOutlineHeading(null);
    };
    const move = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      el.scrollBy(drag.x - event.clientX, drag.y - event.clientY);
      drag.x = event.clientX;
      drag.y = event.clientY;
    };
    const stop = (event?: PointerEvent) => {
      if (!drag || (event && drag.id !== event.pointerId)) return;
      if (el.hasPointerCapture(drag.id)) el.releasePointerCapture(drag.id);
      drag = null;
      el.classList.remove("pdf-dragging");
    };
    el.addEventListener("pointerdown", start);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", stop);
    el.addEventListener("pointercancel", stop);
    el.addEventListener("lostpointercapture", stop);
    return () => {
      stop();
      el.removeEventListener("pointerdown", start);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", stop);
      el.removeEventListener("pointercancel", stop);
      el.removeEventListener("lostpointercapture", stop);
    };
  }, [isHand, paperId]);

  // Lazy mount nearby pages & track centered visible page
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || numPages <= 0 || readingMode !== "原版") return;

    const preloadObserver = new IntersectionObserver(
      (entries) => {
        setNearPages((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const p = Number(
              (entry.target as HTMLElement).dataset.pageNumber || 0
            );
            if (!p) continue;
            if (entry.isIntersecting && !next.has(p)) {
              next.add(p);
              changed = true;
            } else if (!entry.isIntersecting && next.has(p) && next.size > 5) {
              next.delete(p);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: "900px 0px" }
    );

    const activePageObserver = new IntersectionObserver(
      (entries) => {
        let bestPage = 0;
        let bestRatio = 0;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= bestRatio) {
            const p = Number(
              (entry.target as HTMLElement).dataset.pageNumber || 0
            );
            if (p > 0) {
              bestRatio = entry.intersectionRatio;
              bestPage = p;
            }
          }
        }
        if (bestPage > 0) {
          onVisiblePageChange(bestPage);
        }
      },
      {
        root,
        rootMargin: "-30% 0px -45% 0px",
        threshold: [0, 0.25, 0.5, 0.75],
      }
    );

    pageSlotRefs.current.forEach((node) => {
      preloadObserver.observe(node);
      activePageObserver.observe(node);
    });

    return () => {
      preloadObserver.disconnect();
      activePageObserver.disconnect();
    };
  }, [numPages, targetPageWidth, onVisiblePageChange, readingMode]);

  const scrollPageSlotIntoContainer = useCallback(
    (targetPage: number, behavior: ScrollBehavior) => {
      const container = scrollRef.current;
      const slot = pageSlotRefs.current.get(targetPage);
      if (!container || !slot) return;
      const containerBox = container.getBoundingClientRect();
      const slotBox = slot.getBoundingClientRect();
      const desiredTop = Math.max(
        0,
        container.scrollTop + (slotBox.top - containerBox.top) - 8
      );
      if (Math.abs(container.scrollTop - desiredTop) > 2) {
        container.scrollTo({ top: desiredTop, behavior });
      }
    },
    []
  );

  // Restore initial page position once document finishes loading (never scroll ancestor document!)
  useEffect(() => {
    if (numPages <= 0 || initialScrolledRef.current) return;
    initialScrolledRef.current = true;
    if (initialPage > 1 && initialPage <= numPages) {
      requestAnimationFrame(() => {
        scrollPageSlotIntoContainer(initialPage, "auto");
      });
    }
  }, [numPages, initialPage, scrollPageSlotIntoContainer]);

  // Execute explicit page jumps & outline section centering with Apple-glass spotlight
  useEffect(() => {
    if (!jumpRequest?.outlineTitle || readingMode !== "原版") setFocusedOutlineHeading(null);
    if (!jumpRequest || numPages <= 0 || readingMode !== "原版") return;
    const target = Math.min(Math.max(1, jumpRequest.page), numPages);
    if (jumpRequest.resetView) {
      const el = scrollRef.current;
      if (!el || lastResetRef.current === jumpRequest.seq) return;
      lastResetRef.current = jumpRequest.seq;
      setHighlightedPage(null);
      setFocusedOutlineHeading(null);
      el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
      if (target === 1) el.scrollTop = 0;
      else scrollPageSlotIntoContainer(target, "auto");
      return;
    }
    setSticky(null);
    setSelectionBox(null);
    setEditingMarkupBox(null);
    setNoteInputOpen(false);
    abortActiveTranslation();
    setTranslateOpen(false);
    setNearPages((prev) => {
      const next = new Set(prev);
      next.add(Math.max(1, target - 1));
      next.add(target);
      next.add(Math.min(numPages, target + 1));
      return next;
    });

    let cancelled = false;
    const timers: number[] = [];

    if (jumpRequest.blockId && jumpRequest.centerRect) {
      setFocusedOutlineHeading(null);
      setHighlightedPage(null);
      const rect = jumpRequest.centerRect;
      const centerBlock = () => {
        const root = scrollRef.current;
        const slot = pageSlotRefs.current.get(target);
        if (!root || !slot) return;
        const box = (slot.querySelector(".react-pdf__Page") ?? slot).getBoundingClientRect();
        const viewport = root.getBoundingClientRect();
        root.scrollTo({
          top: root.scrollTop + box.top - viewport.top + (rect.y + rect.h / 2) * box.height - root.clientHeight / 2,
          left: root.scrollLeft + box.left - viewport.left + (rect.x + rect.w / 2) * box.width - root.clientWidth / 2,
          behavior: "smooth",
        });
      };
      const frame = requestAnimationFrame(centerBlock);
      const retry = window.setTimeout(centerBlock, 350);
      return () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(retry);
      };
    }

    if (jumpRequest.outlineTitle) {
      setHighlightedPage(null);

      const centerHeadingInViewport = (rect: NormalizedRect) => {
        const container = scrollRef.current;
        const slot = pageSlotRefs.current.get(target);
        if (!container || !slot) return;
        const containerBox = container.getBoundingClientRect();
        const slotBox = slot.getBoundingClientRect();
        const pageBox = slot.querySelector(".react-pdf__Page")?.getBoundingClientRect() ?? slotBox;
        const pageHeight = pageBox.height || estimatedPageHeight;
        const slotContentTop =
          container.scrollTop + (pageBox.top - containerBox.top);
        const yCenter = rect.y + rect.h / 2;
        const desiredTop = Math.max(
          0,
          slotContentTop + yCenter * pageHeight - container.clientHeight / 2
        );
        const desiredLeft = container.scrollLeft + pageBox.left - containerBox.left
          + (rect.x + rect.w / 2) * pageBox.width - container.clientWidth / 2;
        container.scrollTo({ top: desiredTop, left: Math.max(0, desiredLeft), behavior: "auto" });
      };

      const applyOutlineSpotlightAndScroll = (resolvedRect: NormalizedRect) => {
        if (cancelled) return;
        setFocusedOutlineHeading({
          page: target,
          rect: resolvedRect,
          title: jumpRequest.outlineTitle!,
        });
        centerHeadingInViewport(resolvedRect);
        timers.push(
          window.setTimeout(() => centerHeadingInViewport(resolvedRect), 120)
        );
        timers.push(
          window.setTimeout(() => centerHeadingInViewport(resolvedRect), 280)
        );
      };

      if (jumpRequest.centerRect) {
        applyOutlineSpotlightAndScroll(jumpRequest.centerRect);
      } else {
        void locateHeadingRectOnPage(
          pdfProxyRef.current,
          target,
          jumpRequest.outlineTitle
        ).then((found) => {
          if (cancelled) return;
          if (found) applyOutlineSpotlightAndScroll(found);
          else scrollPageSlotIntoContainer(target, "auto");
        });
      }

      return () => {
        cancelled = true;
        timers.forEach((id) => window.clearTimeout(id));
      };
    }

    const scrollToTarget = () => {
      scrollPageSlotIntoContainer(target, "smooth");
    };
    scrollToTarget();
    const retryTimer = window.setTimeout(scrollToTarget, 90);

    setHighlightedPage(target);
    const clearHighlight = window.setTimeout(() => {
      setHighlightedPage((curr) => (curr === target ? null : curr));
    }, 2200);

    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.clearTimeout(clearHighlight);
    };
  }, [
    jumpRequest,
    readingMode,
    numPages,
    estimatedPageHeight,
    abortActiveTranslation,
    scrollPageSlotIntoContainer,
  ]);

  const clearSelectionUi = useCallback(() => {
    abortActiveTranslation();
    setSticky(null);
    setSelectionBox(null);
    setEditingMarkupBox(null);
    setNoteInputOpen(false);
    setNoteDraft("");
    setTranslateOpen(false);
    setTranslatedText("");
    setTranslateError(null);
    setTranslatedCopied(false);
    setTranslatedSaved(false);
    window.getSelection()?.removeAllRanges();
  }, [abortActiveTranslation]);

  // The copy confirmation belongs only to the selection that started it.
  useEffect(() => {
    if (!copiedSelection || copiedSelection !== selectionBox || translateOpen || noteInputOpen) return;
    const timer = window.setTimeout(clearSelectionUi, 550);
    return () => window.clearTimeout(timer);
  }, [copiedSelection, selectionBox, translateOpen, noteInputOpen, clearSelectionUi]);

  // Capture text selection -> instant markup (in highlight/underline/strikethrough tool modes) or floating menu (in select mode)
  const evaluatePdfTextSelection = useCallback(() => {
    if (
      activeTool === "hand" ||
      activeTool === "pen" ||
      activeTool === "free_highlight" ||
      activeTool === "eraser" ||
      activeTool === "sticky"
    ) {
      return;
    }

    const container = scrollRef.current;
    if (!container) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (!noteInputOpen && !translateOpen) {
        setSelectionBox(null);
      }
      return;
    }

    const anchor = sel.anchorNode;
    const focus = sel.focusNode;
    if (
      (!anchor || !container.contains(anchor)) &&
      (!focus || !container.contains(focus))
    ) {
      return;
    }
    if (
      popoverRef.current &&
      ((anchor && popoverRef.current.contains(anchor)) ||
        (focus && popoverRef.current.contains(focus)))
    ) {
      return;
    }

    const cleaned = sel.toString().replace(/\s+/g, " ").trim();
    if (cleaned.length < 2) {
      if (!noteInputOpen && !translateOpen) {
        setSelectionBox(null);
      }
      return;
    }

    const pageEl =
      findPageSlotElement(anchor, container) ??
      findPageSlotElement(focus, container);
    const detectedPage = pageEl
      ? Number.parseInt(pageEl.dataset.pageNumber || "1", 10) || 1
      : 1;

    const range = sel.getRangeAt(0);
    const rects = pageEl ? computeNormalizedSelectionRects(range, pageEl) : [];

    // Notability instant text-markup modes: apply directly on mouse release!
    if (
      activeTool === "highlight" ||
      activeTool === "underline" ||
      activeTool === "strikethrough"
    ) {
      const markupColor =
        activeColor === "#1E293B" ? "#FACC15" : activeColor;
      const bandScale =
        activeTool === "highlight"
          ? strokeSizeIndex === 0
            ? 0.8
            : strokeSizeIndex === 2
              ? 1.18
              : 1.0
          : 1.0;
      const adjustedRects =
        bandScale === 1.0
          ? rects
          : rects.map((r) => {
              const nh = Math.min(0.25, Number((r.h * bandScale).toFixed(5)));
              const ny = Math.max(
                0,
                Number((r.y + (r.h - nh) / 2).toFixed(5))
              );
              return { ...r, y: ny, h: nh };
            });
      void onCreateMarkup({
        page: detectedPage,
        kind: activeTool,
        color: markupColor,
        selectedText: cleaned.slice(0, 1600),
        rects: adjustedRects,
      });
      window.getSelection()?.removeAllRanges();
      setSelectionBox(null);
      return;
    }

    if (!pageEl) return;
    const rect = range.getBoundingClientRect();
    const pageBox = pageEl.getBoundingClientRect();
    if (!pageBox.width || !pageBox.height || (!rect.width && !rect.height)) return;

    abortActiveTranslation();
    setTranslateOpen(false);
    setTranslatedText("");
    setTranslateError(null);
    setNoteInputOpen(false);
    setEditingMarkupBox(null);
    setSelectionBox({
      page: detectedPage,
      text: cleaned.slice(0, 1600),
      rects,
      rect: {
        x: (rect.left - pageBox.left) / pageBox.width,
        y: (rect.top - pageBox.top) / pageBox.height,
        w: rect.width / pageBox.width,
        h: rect.height / pageBox.height,
      },
    });
    setCopiedSelection(null);
  }, [
    activeTool,
    activeColor,
    strokeSizeIndex,
    noteInputOpen,
    translateOpen,
    abortActiveTranslation,
    onCreateMarkup,
  ]);

  // In select mode, clicking an already-highlighted / underlined line opens quick recolor/delete menu
  const handlePageClickHitTest = (
    e: React.MouseEvent<HTMLDivElement>,
    pageNumber: number
  ) => {
    if (activeTool !== "select" || !showMarkups) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    if (popoverRef.current && popoverRef.current.contains(e.target as Node)) {
      return;
    }

    const pageEl = pageSlotRefs.current.get(pageNumber);
    const container = scrollRef.current;
    if (!pageEl || !container) return;

    const pageBox = pageEl.getBoundingClientRect();
    if (pageBox.width <= 0 || pageBox.height <= 0) return;

    const nx = (e.clientX - pageBox.left) / pageBox.width;
    const ny = (e.clientY - pageBox.top) / pageBox.height;

    const pageAnns = annotationsByPage.get(pageNumber) ?? [];
    const hit = pageAnns.find(
      (a) =>
        (a.kind === "highlight" ||
          a.kind === "underline" ||
          a.kind === "strikethrough") &&
        a.rects.some(
          (r) =>
            nx >= r.x - 0.006 &&
            nx <= r.x + r.w + 0.006 &&
            ny >= r.y - 0.006 &&
            ny <= r.y + r.h + 0.006
        )
    );

    if (!hit) {
      setEditingMarkupBox(null);
      return;
    }

    setSelectionBox(null);
    setEditingMarkupBox({
      annotation: hit,
      page: pageNumber,
      rect: { x: nx, y: ny, w: 0, h: 0 },
    });
  };

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || popoverRef.current?.contains(e.target)) return;
      if (sticky && e.target.closest(".pdf-sticky-pin, [aria-label='标注颜色选择']")) return;
      setSticky(null);
      setSelectionBox(null);
      if (noteInputOpen || translateOpen) {
        abortActiveTranslation();
        setTranslateOpen(false);
        setTranslatedText("");
        setTranslateError(null);
        setNoteInputOpen(false);
        setNoteDraft("");
      }
      if (editingMarkupBox) {
        setEditingMarkupBox(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [sticky, noteInputOpen, translateOpen, editingMarkupBox, abortActiveTranslation]);

  // Full-document text search
  useEffect(() => {
    const q = searchQuery.trim().toLowerCase();
    const pdf = pdfProxyRef.current;
    if (!q || !pdf || numPages <= 0) {
      onSearchMatchesChange([], false);
      return;
    }

    let cancelled = false;
    onSearchMatchesChange([], true);

    const timer = window.setTimeout(async () => {
      const matchedPages: number[] = [];
      for (let p = 1; p <= pdf.numPages; p += 1) {
        if (cancelled) return;
        try {
          const page = await pdf.getPage(p);
          const content = await page.getTextContent();
          const joined = content.items
            .map((item) => ("str" in item ? item.str : ""))
            .join(" ")
            .toLowerCase();
          if (joined.includes(q)) {
            matchedPages.push(p);
          }
        } catch {
          // skip unreadable page
        }
      }
      if (!cancelled) {
        onSearchMatchesChange(matchedPages, false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, numPages, onSearchMatchesChange]);

  const customTextRenderer = useCallback(
    ({ str }: { str: string }) => {
      const q = searchQuery.trim();
      if (!q) return escapeHtml(str);
      const regex = new RegExp(`(${escapeRegExp(q)})`, "gi");
      return escapeHtml(str).replace(
        regex,
        '<mark class="bg-amber-300/75 text-inherit rounded-sm">$1</mark>'
      );
    },
    [searchQuery]
  );

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages]
  );

  const effectiveUrl =
    reloadToken > 0
      ? `${fileUrl}${fileUrl.includes("?") ? "&" : "?"}_r=${reloadToken}`
      : fileUrl;

  const handleQuickTextMarkup = async (
    kind: "highlight" | "underline" | "strikethrough",
    colorHex: string
  ) => {
    if (!selectionBox) return;
    await onCreateMarkup({
      page: selectionBox.page,
      kind,
      color: colorHex,
      selectedText: selectionBox.text,
      rects: selectionBox.rects,
    });
    clearSelectionUi();
  };

  const handleSaveAnnotatedNote = async () => {
    if (!selectionBox) return;
    const hlColor = activeColor === "#1E293B" ? "#FACC15" : activeColor;
    await onCreateMarkup({
      page: selectionBox.page,
      kind: "highlight",
      color: hlColor,
      selectedText: selectionBox.text,
      note: noteDraft.trim(),
      rects: selectionBox.rects,
    });
    clearSelectionUi();
  };

  const handleStartTranslation = useCallback(async () => {
    if (!selectionBox) return;
    abortActiveTranslation();
    setTranslateOpen(true);
    setTranslatedText("");
    setTranslateError(null);
    setTranslatedCopied(false);
    setTranslatedSaved(false);

    const controller = new AbortController();
    translateAbortRef.current = controller;
    setIsTranslating(true);

    try {
      await streamTranslateSelection(
        {
          text: selectionBox.text,
          paperTitle: paperTitle ?? "",
          page: selectionBox.page,
          model: selectedModel,
        },
        {
          onToken: (delta) => {
            if (!controller.signal.aborted) setTranslatedText((prev) => prev + delta);
          },
          onError: (msg) => {
            if (!controller.signal.aborted) setTranslateError(msg);
          },
        },
        controller.signal
      );
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return;
      }
      setTranslateError(
        err instanceof Error ? err.message : "翻译服务请求失败"
      );
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
        setIsTranslating(false);
      }
    }
  }, [selectionBox, paperTitle, selectedModel, abortActiveTranslation]);

  const handleSaveTranslationAsNote = async () => {
    if (!selectionBox || !translatedText.trim() || translatedSaved) return;
    const hlColor = activeColor === "#1E293B" ? "#FACC15" : activeColor;
    await onCreateMarkup({
      page: selectionBox.page,
      kind: "highlight",
      color: hlColor,
      selectedText: selectionBox.text,
      note: `【译文】${translatedText.trim()}`,
      rects: selectionBox.rects,
    });
    setTranslatedSaved(true);
  };

  const highlightSwatches = NOTABILITY_COLORS.filter((c) => !c.penOnly);

  return (
    <div
      className={cn(
        "relative flex-1 min-h-0 grid grid-rows-[minmax(0,1fr)] grid-cols-[0_minmax(0,1fr)] overflow-hidden",
        outlineOpen && "grid-cols-[auto_minmax(0,1fr)]",
        paperTone === "night" && "pdf-dark-mode",
        paperTone === "sepia" && "pdf-sepia-mode"
      )}
    >
      {/* Collapsible Chapter Outline Drawer */}
      {outlineOpen && (
        <aside className="col-start-1 row-start-1 min-h-0 w-56 font-serif border-r border-border bg-panel-inspector flex flex-col overflow-hidden z-20">
          <div className="h-8 px-2.5 border-b border-border flex items-center justify-between text-xs font-semibold text-foreground bg-panel-toolbar">
            <span className="flex items-center gap-1.5">
              <ListTree className="h-3.5 w-3.5 text-primary" />
              <span>章节目录大纲</span>
            </span>
            <button
              type="button"
              onClick={onCloseOutline}
              className="text-muted-foreground hover:text-foreground"
              title="收起目录"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {isOutlineLoading && outlineItems.length === 0 ? (
              <div className="p-4 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                <span>正在解析章节目录...</span>
              </div>
            ) : outlineItems.length === 0 ? (
              <div className="p-3 text-[11px] text-muted-foreground text-center leading-relaxed">
                未检测到章节书签或标准章节标题。
              </div>
            ) : (
              outlineItems.map((item, idx) => {
                const isFocusedItem =
                  jumpRequest?.page === item.page &&
                  jumpRequest.outlineTitle === item.title;
                return (
                  <button
                    key={`${item.page}-${item.title}-${idx}`}
                    type="button"
                    onClick={() =>
                      onJumpToOutlineItem
                        ? onJumpToOutlineItem(item)
                        : onJumpToPage(item.page)
                    }
                    style={{ paddingLeft: `${Math.max(8, item.level * 10)}px` }}
                    className={cn(
                      "w-full text-left rounded px-2 py-1 text-[11.5px] flex items-center justify-between gap-1.5 transition-colors border",
                      isFocusedItem
                        ? "glass-selected font-semibold"
                        : "border-transparent inactive-label text-muted-foreground hover:bg-muted/80 hover:text-selected-foreground"
                    )}
                    title={item.title}
                  >
                    <span className="truncate">{item.title}</span>
                    <span className="text-[10px] text-subtle-foreground shrink-0">
                      P{item.page}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Hide the inactive reader without discarding its scroll position. */}
      {translationResults && translationMode && (
        <TranslationReader key={paperId} mode={translationMode} active={translationActive}
          fullResults={translationResults}
          onDismissOutlineFocus={onDismissOutlineFocus}
          jump={jumpRequest} zoom={zoomPercent} onVisible={onVisiblePageChange}
          onOriginal={(block) => {
            const [x, y, right, bottom] = block.norm_bbox;
            onAnchor("原版", { page: block.page_num, blockId: block.id,
              centerRect: { x, y, w: right - x, h: bottom - y } });
          }} />
      )}

      {/* Keep the PDF document mounted so search, zoom and annotations survive mode changes. */}
      <div
        ref={scrollRef}
        aria-hidden={readingMode !== "原版"}
        onMouseDown={() => {
          if (jumpRequest?.outlineTitle) onDismissOutlineFocus();
        }}
        onMouseUp={() => {
          requestAnimationFrame(evaluatePdfTextSelection);
        }}
        onKeyUp={(e) => {
          if (!popoverRef.current?.contains(e.target as Node)) {
            requestAnimationFrame(evaluatePdfTextSelection);
          }
        }}
        className={cn(
          "pdf-scroll-container relative col-start-2 row-start-1 min-h-0 min-w-0 overflow-auto px-5 py-5 transition-colors duration-200",
          translationActive && "invisible",
          isHand ? "pdf-hand touch-none select-none cursor-grab" : "select-text"
        )}
      >
        {/* Floating Page Jump Toast */}
        {highlightedPage !== null && (
          <div className="sticky top-0 z-20 flex justify-end pointer-events-none mb-1">
            <span className="rounded-md border border-softblue-border bg-softblue-bg px-2.5 py-1 text-[11px] font-medium text-softblue-fg shadow-xs">
              已定位至第 {highlightedPage} 页
            </span>
          </div>
        )}

        {sticky && (
          <div
            ref={popoverRef}
            style={{ "--note-color": sticky.existing?.color ?? activeColor } as React.CSSProperties}
            className="pdf-popover optical-glass pdf-sticky-note"
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
          >
            <StickyNoteEditor
              key={sticky.existing?.id ?? "new"}
              page={sticky.page}
              existing={sticky.existing}
              onCancel={() => setSticky(null)}
              onDelete={(id) => {
                setSticky(null);
                void onDeleteMarkup(id);
              }}
              onSave={(title, note) => {
                if (sticky.existing) {
                  void onUpdateMarkup(sticky.existing.id, { title, note });
                } else {
                  void onCreateMarkup({
                    page: sticky.page,
                    kind: "sticky",
                    color: activeColor === "#1E293B" ? "#FACC15" : activeColor,
                    title,
                    note,
                    rects: [sticky.rect],
                  });
                }
                setSticky(null);
              }}
            />
          </div>
        )}

        {/* 1. Floating Popover for Fresh Text Selection (Notability Markups + AI) */}
        {selectionBox && (
          <div
            ref={popoverRef}
            onMouseDown={(e) => {
              e.stopPropagation();
            }}
            onMouseUp={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
            }}
            className="pdf-popover optical-glass p-1.5"
          >
            {translateOpen ? (
              <div className="w-[356px] max-w-full p-1 space-y-2">
                {/* In-place Academic Translation Header */}
                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-border">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Languages className="h-3.5 w-3.5 text-primary" />
                    <span>学术翻译</span>
                    <span className="rounded bg-muted px-1.5 py-0.2 font-mono text-[10px] font-normal text-muted-foreground">
                      P{selectionBox.page}
                    </span>
                    {isTranslating && (
                      <Loader2 className="h-3 w-3 animate-spin text-primary" />
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={clearSelectionUi}
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    title="关闭译文浮窗"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Streaming Translation Body */}
                <div className="max-h-[210px] overflow-y-auto pr-1 select-text">
                  {translateError ? (
                    <div className="space-y-2 py-1 text-xs text-red-600">
                      <p>{translateError}</p>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void handleStartTranslation()}
                      >
                        <RefreshCw className="h-3 w-3" />
                        重试翻译
                      </Button>
                    </div>
                  ) : translatedText ? (
                    <MarkdownMessage content={translatedText} />
                  ) : (
                    <div className="py-3 flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      <span>正在生成精准学术译文...</span>
                    </div>
                  )}
                </div>

                {/* Footer: Copy / Save as Highlight Note / Escalate to Full-Paper RAG Explain */}
                <div className="pt-1.5 border-t border-border flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={!translatedText.trim()}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(
                            translatedText.trim()
                          );
                          setTranslatedCopied(true);
                          window.setTimeout(
                            () => setTranslatedCopied(false),
                            1500
                          );
                        } catch {
                          // ignore
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 transition-colors"
                      title="复制译文内容"
                    >
                      {translatedCopied ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>复制译文</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={!translatedText.trim() || isTranslating}
                      onClick={() => void handleSaveTranslationAsNote()}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 transition-colors"
                      title="高亮原文并将译文存入批注笔记"
                    >
                      {translatedSaved ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" />
                          <span>已存批注</span>
                        </>
                      ) : (
                        <>
                          <BookmarkPlus className="h-3 w-3" />
                          <span>存为批注</span>
                        </>
                      )}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      const snapshot = {
                        page: selectionBox.page,
                        text: selectionBox.text,
                      };
                      clearSelectionUi();
                      onExplainSelection(snapshot);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-softblue-border bg-softblue-bg px-2 py-1 text-[11px] font-medium text-softblue-fg hover:bg-softblue-hover transition-colors"
                    title="调取 BGE-M3 全文上下文在右侧深度解析该段落中的专有概念与公式"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>结合全文解释</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ) : !noteInputOpen ? (
              <div className="space-y-1">
                {/* Row 1: Notability 1-Click Color Highlight, Underline & Strikethrough */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 px-1 pb-1 border-b border-border/70">
                  <div className="flex items-center gap-1.5">
                    <Highlighter className="h-3 w-3 text-muted-foreground" />
                    {highlightSwatches.map((swatch) => (
                      <button
                        key={swatch.hex}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                          void handleQuickTextMarkup("highlight", swatch.hex)
                        }
                        title={`荧光高亮：${swatch.label}`}
                        aria-label={`荧光高亮：${swatch.label}`}
                        className="h-4 w-4 rounded-full hover:scale-125 transition-transform border border-black/15"
                        style={{ backgroundColor: swatch.hex }}
                      />
                    ))}
                  </div>

                  <div className="flex items-center gap-0.5 pl-1 border-l border-border">
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        void handleQuickTextMarkup(
                          "underline",
                          activeColor === "#1E293B" ? "#60A5FA" : activeColor
                        )
                      }
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
                      title="添加下划线"
                    >
                      <Underline className="h-3 w-3" />
                      <span>下划线</span>
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        void handleQuickTextMarkup(
                          "strikethrough",
                          activeColor === "#1E293B" ? "#F472B6" : activeColor
                        )
                      }
                      className="inline-flex items-center rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      title="添加删除线"
                    >
                      <Strikethrough className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Row 2: Scheme A Academic Translate (in-place) / Quote Follow-up (right Agent) / Note / Copy */}
                <div className="flex flex-wrap items-center gap-0.5">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      void handleStartTranslation();
                    }}
                    className="inline-flex items-center gap-1 rounded border border-softblue-border bg-softblue-bg px-2 py-1 text-[11.5px] font-medium text-softblue-fg hover:bg-softblue-hover transition-colors"
                    title="原位弹出学术中译与关键术语对照（不打断右侧对话流）"
                  >
                    <Languages className="h-3 w-3" />
                    <span>学术翻译</span>
                  </button>

                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onQuoteSelection({
                        page: selectionBox.page,
                        text: selectionBox.text,
                      });
                      clearSelectionUi();
                    }}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11.5px] text-foreground hover:bg-muted transition-colors"
                    title="将选中段落引用到右侧输入框，自定义问题进行追问"
                  >
                    <Quote className="h-3 w-3 text-primary" />
                    <span>引用提问</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setNoteInputOpen(true);
                      setNoteDraft("");
                    }}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11.5px] text-foreground hover:bg-muted transition-colors"
                    title="高亮并添加文字批注"
                  >
                    <BookmarkPlus className="h-3 w-3 text-primary" />
                    <span>添加批注</span>
                  </button>
                  {translationResults && <button type="button"
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11.5px] text-foreground hover:bg-muted"
                    onClick={() => {
                      const { page, text, rects } = selectionBox;
                      clearSelectionUi();
                      onAnchor("双语", { page, selection: { text, rects } });
                    }}>
                    <Languages className="h-3 w-3 text-primary" />
                    译文定位
                  </button>}

                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(selectionBox.text);
                        setCopiedSelection(selectionBox);
                      } catch {
                        // ignore clipboard error
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11.5px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                    title="复制选中文本"
                  >
                    {copiedSelection === selectionBox ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <div className="w-64 max-w-full p-1 space-y-2">
                <div className="text-[11px] font-medium text-foreground flex items-center justify-between">
                  <span>高亮并添加批注</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    P{selectionBox.page}
                  </span>
                </div>
                <p className="text-[10.5px] text-muted-foreground line-clamp-2 border-l-2 border-primary/50 pl-1.5">
                  {selectionBox.text}
                </p>
                <input
                  type="text"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleSaveAnnotatedNote();
                    } else if (e.key === "Escape") {
                      clearSelectionUi();
                    }
                  }}
                  placeholder="输入批注想法（可留空，回车保存）..."
                  autoFocus
                  className="w-full h-7 rounded border border-input bg-surface px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                />
                <div className="flex justify-end gap-1.5">
                  <Button variant="ghost" size="xs" onClick={clearSelectionUi}>
                    取消
                  </Button>
                  <Button
                    size="xs"
                    onClick={() => void handleSaveAnnotatedNote()}
                  >
                    保存批注
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 2. Floating Quick-Edit Bar when Clicking an Existing Highlight / Underline */}
        {editingMarkupBox && (
          <div
            ref={popoverRef}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="pdf-popover optical-glass px-2 py-1.5 flex flex-wrap items-center gap-1.5"
          >
            {highlightSwatches.map((swatch) => (
              <button
                key={swatch.hex}
                type="button"
                onClick={() => {
                  void onUpdateMarkup(editingMarkupBox.annotation.id, {
                    color: swatch.hex,
                  });
                  setEditingMarkupBox((prev) =>
                    prev
                      ? {
                          ...prev,
                          annotation: { ...prev.annotation, color: swatch.hex },
                        }
                      : null
                  );
                }}
                title={`切换为 ${swatch.label}`}
                className={cn(
                  "h-3.5 w-3.5 rounded-full transition-transform",
                  editingMarkupBox.annotation.color.toUpperCase() ===
                    swatch.hex.toUpperCase()
                    ? "scale-125 ring-2 ring-primary ring-offset-1 ring-offset-surface"
                    : "opacity-80 hover:opacity-100"
                )}
                style={{ backgroundColor: swatch.hex }}
              />
            ))}

            <span className="h-3.5 w-px bg-border mx-0.5" />

            <button
              type="button"
              onClick={() => {
                const nextKind: AnnotationKind =
                  editingMarkupBox.annotation.kind === "highlight"
                    ? "underline"
                    : "highlight";
                void onUpdateMarkup(editingMarkupBox.annotation.id, {
                  kind: nextKind,
                });
                setEditingMarkupBox(null);
              }}
              className="rounded px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
              title="在荧光高亮与下划线之间切换"
            >
              {editingMarkupBox.annotation.kind === "highlight"
                ? "转下划线"
                : "转荧光笔"}
            </button>

            {editingMarkupBox.annotation.selectedText && (
              <button
                type="button"
                onClick={() => {
                  onExplainSelection({
                    page: editingMarkupBox.annotation.page,
                    text: editingMarkupBox.annotation.selectedText,
                  });
                  setEditingMarkupBox(null);
                }}
                className="rounded p-1 text-primary hover:bg-muted"
                title="AI 解释该标注句子"
              >
                <Sparkles className="h-3 w-3" />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                void onDeleteMarkup(editingMarkupBox.annotation.id);
                setEditingMarkupBox(null);
              }}
              className="rounded p-1 text-muted-foreground hover:text-red-600 hover:bg-muted"
              title="删除此标注"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        )}

        {loadError ? (
          <div className="h-full min-h-[280px] flex items-center justify-center">
            <div className="max-w-md rounded-md border border-border bg-surface p-5 text-center space-y-3">
              <AlertCircle className="h-5 w-5 text-red-500 mx-auto" />
              <div className="text-xs font-medium text-foreground">
                PDF 文档加载失败
              </div>
              <p className="text-[11.5px] text-muted-foreground break-all">
                {loadError}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setLoadError(null);
                  setReloadToken((n) => n + 1);
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重新加载
              </Button>
            </div>
          </div>
        ) : (
          <Document
            key={`${paperId}-${reloadToken}`}
            file={effectiveUrl}
            loading={
              <div className="h-64 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>正在通过 PDF.js 加载论文页面...</span>
              </div>
            }
            onLoadSuccess={async (pdf: PDFDocumentProxy) => {
              pdfProxyRef.current = pdf;
              setNumPages(pdf.numPages);
              onDocumentLoaded(pdf.numPages);
              try {
                const firstPage = await pdf.getPage(1);
                const vp = firstPage.getViewport({ scale: 1 });
                if (vp.width > 0 && vp.height > 0) {
                  setPageAspectRatio(vp.height / vp.width);
                }
              } catch {
                // keep default letter aspect ratio
              }

              // Client-side PDF.js outline fallback ONLY when backend outline is empty and not loading
              if (
                onFallbackOutlineDetected &&
                outlineItemsRef.current.length === 0 &&
                !isOutlineLoadingRef.current
              ) {
                try {
                  const rawOutline = await pdf.getOutline();
                  const extracted: PaperOutlineItem[] = [];
                  if (rawOutline && rawOutline.length > 0) {
                    const walk = async (
                      nodes: typeof rawOutline,
                      lvl: number
                    ) => {
                      for (const node of nodes) {
    
                        let pageNum = 0;
                        try {
                          const dest =
                            typeof node.dest === "string"
                              ? await pdf.getDestination(node.dest)
                              : node.dest;
                          if (Array.isArray(dest) && dest[0] != null) {
                            pageNum = typeof dest[0] === "number" ? dest[0] + 1 : (await pdf.getPageIndex(dest[0])) + 1;
                          }
                        } catch {
                          pageNum = 1;
                        }
                        if (node.title?.trim() && pageNum > 0 && pageNum <= pdf.numPages) {
                          extracted.push({
                            level: lvl,
                            title: node.title.trim(),
                            page: pageNum,
                          });
                        }
                        if (node.items && node.items.length > 0) {
                          await walk(node.items, lvl + 1);
                        }
                      }
                    };
                    await walk(rawOutline, 1);
                  }
                  if (extracted.length === 0) {
                    const headingRe =
                      /^(?:(?:[IVX]{1,6}\.|[0-9]{1,2}\.(?:[0-9]{1,2}\.?){0,2}|[A-H]\.)\s+[A-Z][A-Za-z0-9 ,:\-/()&]{3,90}|(?:ABSTRACT|INTRODUCTION|RELATED WORK|METHODOLOGY|METHODS|EXPERIMENTS|RESULTS|DISCUSSION|CONCLUSION|REFERENCES))$/;
                    const seen = new Set<string>();
                    for (let p = 1; p <= pdf.numPages; p += 1) {
                      const pg = await pdf.getPage(p);
                      const tc = await pg.getTextContent();
                      // Reconstruct visual lines by grouping items with similar Y transform
                      const lineBuckets: Array<{ y: number; parts: string[] }> = [];
                      for (const item of tc.items) {
                        if (!("str" in item) || !item.str.trim()) continue;
                        const y = Array.isArray(item.transform)
                          ? Number(item.transform[5] || 0)
                          : 0;
                        const bucket = lineBuckets.find(
                          (b) => Math.abs(b.y - y) < 3.5
                        );
                        if (bucket) {
                          bucket.parts.push(item.str);
                        } else {
                          lineBuckets.push({ y, parts: [item.str] });
                        }
                      }
                      for (const b of lineBuckets) {
                        const line = b.parts.join(" ").normalize("NFKC").replace(/\s+/g, " ")
                          .replace(/(\d)\s*\.\s*(?=\d)/g, "$1.").trim();
                        const chinese = /^(第\s*[零〇一二三四五六七八九十百千万两\d]+\s*[章节]|[一二三四五六七八九十]+、|\d+(?:\.\d+)*\.?)\s*[\u4e00-\u9fff][^，。；,;=]{0,65}$/u.exec(line);
                        if (
                          line.length >= 2 &&
                          line.length <= 96 &&
                          (headingRe.test(line) || chinese) &&
                          !seen.has(line.toLowerCase())
                        ) {
                          seen.add(line.toLowerCase());
                          const isSub = /^(?:[0-9]{1,2}\.[0-9]{1,2}|[A-H]\.)/.test(
                            line
                          );
                          extracted.push({
                            level: chinese ? chinese[1].replace(/\.$/, "").split(".").length : isSub ? 2 : 1,
                            title: line,
                            page: p,
                          });

                        }
                      }

                    }
                  }
                  if (extracted.length > 0) {
                    onFallbackOutlineDetected(extracted);
                  }
                } catch {
                  // ignore outline fallback errors
                }
              }
            }}
            onLoadError={(err: Error) => {
              setLoadError(err.message || "无法读取 PDF 文件流");
            }}
            className={cn(
              "flex w-max flex-col items-center gap-4",
              panFittedPage ? "min-w-[150%]" : "min-w-full"
            )}
          >
            {pageNumbers.map((pageNumber) => {
              const shouldRender = nearPages.has(pageNumber);
              const isJumpHighlighted = highlightedPage === pageNumber;
              const pageAnnotations = annotationsByPage.get(pageNumber) ?? [];

              return (
                <div
                  key={pageNumber}
                  data-page-number={pageNumber}
                  onClick={(e) => handlePageClickHitTest(e, pageNumber)}
                  ref={(node) => {
                    if (node) {
                      pageSlotRefs.current.set(pageNumber, node);
                    } else {
                      pageSlotRefs.current.delete(pageNumber);
                    }
                  }}
                  style={{
                    width: targetPageWidth,
                    minHeight: estimatedPageHeight,
                  }}
                  className={cn(
                    "pdf-page-wrapper relative bg-white border rounded-sm overflow-hidden shrink-0 isolate transition-shadow shadow-[0_1px_4px_rgba(15,23,42,0.06)]",
                    isJumpHighlighted
                      ? "border-softblue-border ring-2 ring-softblue-border"
                      : "border-border/80"
                  )}
                >
                  {shouldRender ? (
                    <>
                      <div className="pdf-page-canvas relative" style={{ width: targetPageWidth }}>
                        <Page
                          pageNumber={pageNumber}
                          width={targetPageWidth}
                          renderTextLayer={true}
                          renderAnnotationLayer={false}
                          customTextRenderer={
                            searchQuery.trim() ? customTextRenderer : undefined
                          }
                          loading={
                            <div
                              style={{ height: estimatedPageHeight }}
                              className="flex items-center justify-center text-[11px] text-muted-foreground bg-transparent"
                            >
                              第 {pageNumber} 页渲染中...
                            </div>
                          }
                        />
                        {jumpRequest?.blockId && jumpRequest.page === pageNumber && jumpRequest.centerRect && (
                          <div key={jumpRequest.seq} data-block-id={jumpRequest.blockId}
                            className="paper-anchor-flash absolute z-20 pointer-events-none"
                            style={{
                              left: `${jumpRequest.centerRect.x * 100}%`,
                              top: `${jumpRequest.centerRect.y * 100}%`,
                              width: `${jumpRequest.centerRect.w * 100}%`,
                              height: `${jumpRequest.centerRect.h * 100}%`,
                            }} />
                        )}
                      </div>

                      {focusedOutlineHeading &&
                        focusedOutlineHeading.page === pageNumber && (
                          <div
                            data-testid="outline-heading-spotlight"
                            title={`当前定位章节：${focusedOutlineHeading.title}（点击页面任意处取消高亮）`}
                            style={{
                              left: `calc(${focusedOutlineHeading.rect.x * 100}% - 10px)`,
                              top: `calc(${focusedOutlineHeading.rect.y * 100}% - 6px)`,
                              width: `calc(${focusedOutlineHeading.rect.w * 100}% + 20px)`,
                              height: `calc(${focusedOutlineHeading.rect.h * 100}% + 12px)`,
                              minHeight: "22px",
                            }}
                            className="absolute z-20 pointer-events-none apple-glass-heading-spotlight"
                          />
                        )}

                      <PdfPageMarkupOverlay
                        pageNumber={pageNumber}
                        annotations={pageAnnotations}
                        activeTool={activeTool}
                        activeColor={activeColor}
                        strokeSizeIndex={strokeSizeIndex}
                        eraserSizeIndex={eraserSizeIndex}
                        showMarkups={showMarkups}
                        nightTone={paperTone === "night"}
                        onCreateFreehandStroke={(p, kind, stroke) => {
                          void onCreateMarkup({
                            page: p,
                            kind,
                            color: activeColor,
                            strokes: stroke,
                          });
                        }}
                        onOpenSticky={(rect, existing) => {
                          clearSelectionUi();
                          if (!existing || existing.id !== sticky?.existing?.id) {
                            setSticky({ page: pageNumber, rect, existing });
                          }
                        }}
                        onEraseAnnotation={(id) => {
                          void onDeleteMarkup(id);
                        }}
                      />
                    </>
                  ) : (
                    <div
                      style={{ height: estimatedPageHeight }}
                      className="flex items-center justify-center text-[11px] font-mono text-muted-foreground/60 bg-transparent"
                    >
                      Page {pageNumber}
                    </div>
                  )}

                  <div
                    className={cn(
                      "absolute bottom-1.5 right-2.5 pointer-events-none rounded px-1.5 py-0.5 font-mono text-[10px] z-20",
                      paperTone === "night"
                        ? "bg-white/10 text-neutral-400"
                        : "bg-black/5 text-neutral-500"
                    )}
                  >
                    {pageNumber} / {numPages}
                  </div>
                </div>
              );
            })}
          </Document>
        )}
      </div>
    </div>
  );
}

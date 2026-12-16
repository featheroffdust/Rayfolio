import {
  FileText,
  Loader2,
  PanelLeftOpen,
  PanelRightOpen,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PdfToolbar } from "@/components/pdf/PdfToolbar";
import { useFullTranslation } from "./FullTranslation";
import { NotabilityToolbar, type ReadingMode } from "@/components/pdf/NotabilityToolbar";
import {
  PdfReader,
  type PageJumpRequest,
  type PdfSelectionPayload,
} from "@/components/pdf/PdfReader";
import { fetchPaperOutline, getPaperPdfUrl } from "@/services/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  AnnotationItem,
  AnnotationPatch,
  MarkupCreateInput,
  PaperItem,
  PaperOutlineItem,
  PaperToneMode,
  PdfMarkupTool,
  SelectedPdfContext,
} from "@/types/workbench";

type UndoAction =
  | {
      type: "create";
      createdId: string;
      payload: MarkupCreateInput;
    }
  | {
      type: "delete";
      snapshot: AnnotationItem;
    }
  | {
      type: "update";
      id: string;
      before: AnnotationPatch;
      after: AnnotationPatch;
    };

function generateClientAnnotationId(): string {
  const chars = "0123456789abcdef";
  let suffix = "";
  for (let i = 0; i < 12; i += 1) {
    suffix += chars[Math.floor(Math.random() * 16)];
  }
  return `ann_${suffix}`;
}

interface PdfWorkspaceProps {
  openTabs: PaperItem[];
  activePaperId: string | null;
  selectedModel?: string;
  paperPages: Record<string, number>;
  annotations: AnnotationItem[];
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  isUploading: boolean;
  externalJump?: { paperId: string; page: number; seq: number; original?: boolean } | null;
  visible?: boolean;
  onSelectTab: (paperId: string) => void;
  onCloseTab: (paperId: string) => void;
  onPageChange: (paperId: string, page: number) => void;
  onExpandLeft: () => void;
  onExpandRight: () => void;
  onRequestImport: (files: FileList) => void;
  onExplainSelection: (ctx: SelectedPdfContext) => void;
  onQuoteSelection: (ctx: SelectedPdfContext) => void;
  onCreateAnnotation: (payload: MarkupCreateInput) => Promise<AnnotationItem | null>;
  onUpdateAnnotation: (
    id: string,
    payload: AnnotationPatch
  ) => Promise<void> | void;
  onDeleteAnnotation: (id: string) => Promise<void> | void;
}

const TONE_ORDER: PaperToneMode[] = ["white", "sepia", "night"];

export function PdfWorkspace({
  openTabs,
  activePaperId,
  selectedModel,
  paperPages,
  annotations,
  leftCollapsed,
  rightCollapsed,
  isUploading,
  externalJump,
  visible = true,
  onSelectTab,
  onCloseTab,
  onPageChange,
  onExpandLeft,
  onExpandRight,
  onRequestImport,
  onExplainSelection,
  onQuoteSelection,
  onCreateAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
}: PdfWorkspaceProps) {
  const [zoomPercent, setZoomPercent] = useState(100);
  const [fitWidth, setFitWidth] = useState(true);
  const [searchText, setSearchText] = useState("");
  const [matchedPages, setMatchedPages] = useState<number[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [isSearchingPdf, setIsSearchingPdf] = useState(false);
  const [loadedPageCounts, setLoadedPageCounts] = useState<
    Record<string, number>
  >({});
  const [jumpRequest, setJumpRequest] = useState<PageJumpRequest | null>(null);
  const [readingMode, setReadingMode] = useState<ReadingMode>("原版");

  // Notability reading & markup toolbar states
  const [activeTool, setActiveTool] = useState<PdfMarkupTool>("select");
  const [activeColor, setActiveColor] = useState<string>("#FACC15");
  const [strokeSizeIndex, setStrokeSizeIndex] = useState<0 | 1 | 2>(1);
  const [eraserSizeIndex, setEraserSizeIndex] = useState<0 | 1 | 2>(1);
  const [showMarkups, setShowMarkups] = useState(true);
  const [paperTone, setPaperTone] = useState<PaperToneMode>("white");
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [isOutlineLoading, setIsOutlineLoading] = useState(false);
  const [outlinesByPaper, setOutlinesByPaper] = useState<
    Record<string, PaperOutlineItem[]>
  >({});

  // Synchronous ref-backed Undo / Redo stacks so rapid highlight -> Undo never loses sync
  const undoStackRef = useRef<UndoAction[]>([]);
  const redoStackRef = useRef<UndoAction[]>([]);
  const pendingCreateIdsRef = useRef<Set<string>>(new Set());
  const [stackVersion, setStackVersion] = useState(0);
  const annotationsRef = useRef<AnnotationItem[]>(annotations);
  annotationsRef.current = annotations;

  const bumpStack = useCallback(() => {
    setStackVersion((v) => v + 1);
  }, []);

  // Prune undo "create" actions whose target annotation was manually deleted in the right-hand 批注 tab
  useEffect(() => {
    const liveIds = new Set(annotations.map((a) => a.id));
    const beforeLen = undoStackRef.current.length;
    undoStackRef.current = undoStackRef.current.filter((act) =>
      act.type === "create"
        ? liveIds.has(act.createdId) ||
          pendingCreateIdsRef.current.has(act.createdId)
        : true
    );
    if (undoStackRef.current.length !== beforeLen) {
      bumpStack();
    }
  }, [annotations, bumpStack]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jumpSeqRef = useRef(1);
  const handledExternalJumpRef = useRef<number>();

  const activePaper =
    openTabs.find((t) => t.id === activePaperId) ?? openTabs[0] ?? null;
  const translation = useFullTranslation(activePaper, "deepseek-flash");

  const currentPage = activePaper
    ? paperPages[activePaper.id] ?? activePaper.lastOpenedPage ?? 1
    : 1;
  const totalPages = activePaper
    ? loadedPageCounts[activePaper.id] || activePaper.pageCount || 0
    : 0;

  const activeAnnotations = useMemo(
    () =>
      activePaper
        ? annotations.filter((a) => a.paperId === activePaper.id)
        : [],
    [annotations, activePaper]
  );

  // Load paper chapter outline lazily
  useEffect(() => {
    if (!activePaper) return;
    const cached = outlinesByPaper[activePaper.id];
    if (cached && cached.length > 0) return;
    if (cached && !outlineOpen) return;

    let cancelled = false;
    setIsOutlineLoading(true);
    void fetchPaperOutline(activePaper.id)
      .then((items) => {
        if (!cancelled) {
          setOutlinesByPaper((prev) => ({
            ...prev,
            [activePaper.id]: items.length > 0 ? items : prev[activePaper.id] ?? [],
          }));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          setIsOutlineLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePaper, outlineOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const triggerJump = useCallback(
    (page: number) => {
      if (!activePaper) return;
      jumpSeqRef.current += 1;
      setJumpRequest({ page, seq: jumpSeqRef.current });
      onPageChange(activePaper.id, page);
    },
    [activePaper, onPageChange]
  );

  const triggerOutlineItemJump = useCallback(
    (item: PaperOutlineItem) => {
      if (!activePaper) return;
      jumpSeqRef.current += 1;
      setJumpRequest({
        page: item.page,
        seq: jumpSeqRef.current,
        centerRect: item.rect ?? null,
        outlineTitle: item.title,
      });
      onPageChange(activePaper.id, item.page);
    },
    [activePaper, onPageChange]
  );

  useEffect(() => {
    setReadingMode("原版");
    setJumpRequest(null);
  }, [activePaper?.id]);

  const openPaperId = activePaper?.id;
  useEffect(() => {
    if (!externalJump || externalJump.paperId !== openPaperId ||
      handledExternalJumpRef.current === externalJump.seq) return;
    handledExternalJumpRef.current = externalJump.seq;
    if (externalJump.original) setReadingMode("原版");
    jumpSeqRef.current += 1;
    setJumpRequest({ page: externalJump.page, seq: jumpSeqRef.current });
    onPageChange(openPaperId, externalJump.page);
  }, [externalJump, openPaperId, onPageChange]);

  useEffect(() => {
    setMatchedPages([]);
    setActiveMatchIdx(0);
    setIsSearchingPdf(false);
  }, [activePaper?.id]);

  const handleSelectTool = useCallback((tool: PdfMarkupTool) => {
    setActiveTool(tool);
    if (tool !== "pen") {
      setActiveColor((curr) => (curr === "#1E293B" ? "#FACC15" : curr));
    }
  }, []);

  const handleCreateMarkupWithUndo = useCallback(
    async (payload: Omit<MarkupCreateInput, "paperId">) => {
      if (!activePaper) return null;
      const clientId = payload.id || generateClientAnnotationId();
      const fullPayload: MarkupCreateInput = {
        ...payload,
        id: clientId,
        paperId: activePaper.id,
      };
      pendingCreateIdsRef.current.add(clientId);
      undoStackRef.current = [
        ...undoStackRef.current.slice(-39),
        { type: "create", createdId: clientId, payload: fullPayload },
      ];
      redoStackRef.current = [];
      bumpStack();

      try {
        const created = await onCreateAnnotation(fullPayload);
        if (!created) {
          // Roll back undo entry if creation failed or was already undone
          undoStackRef.current = undoStackRef.current.filter(
            (a) => !(a.type === "create" && a.createdId === clientId)
          );
          bumpStack();
        }
        return created;
      } finally {
        pendingCreateIdsRef.current.delete(clientId);
      }
    },
    [activePaper, onCreateAnnotation, bumpStack]
  );

  const handleUpdateMarkupWithUndo = useCallback(
    async (
      id: string,
      payload: AnnotationPatch
    ) => {
      const existing = annotationsRef.current.find((a) => a.id === id);
      if (existing) {
        undoStackRef.current = [
          ...undoStackRef.current.slice(-39),
          {
            type: "update",
            id,
            before: {
              title: existing.title,
              note: existing.note,
              color: existing.color,
              kind: existing.kind,
            },
            after: payload,
          },
        ];
        redoStackRef.current = [];
        bumpStack();
      }
      await onUpdateAnnotation(id, payload);
    },
    [onUpdateAnnotation, bumpStack]
  );

  const handleDeleteMarkupWithUndo = useCallback(
    async (id: string) => {
      const existing = annotationsRef.current.find((a) => a.id === id);
      if (existing) {
        undoStackRef.current = [
          ...undoStackRef.current.slice(-39),
          { type: "delete", snapshot: existing },
        ];
        redoStackRef.current = [];
        bumpStack();
      }
      await onDeleteAnnotation(id);
    },
    [onDeleteAnnotation, bumpStack]
  );

  const handleUndo = useCallback(async () => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const last = stack[stack.length - 1];
    undoStackRef.current = stack.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current, last];
    bumpStack();

    if (last.type === "create") {
      await onDeleteAnnotation(last.createdId);
    } else if (last.type === "delete") {
      const s = last.snapshot;
      await onCreateAnnotation({
        id: s.id,
        paperId: s.paperId,
        page: s.page,
        kind: s.kind,
        color: s.color,
        selectedText: s.selectedText,
        title: s.title,
        note: s.note,
        rects: s.rects,
        strokes: s.strokes ?? null,
      });
    } else if (last.type === "update") {
      await onUpdateAnnotation(last.id, last.before);
    }
  }, [onCreateAnnotation, onUpdateAnnotation, onDeleteAnnotation, bumpStack]);

  const handleRedo = useCallback(async () => {
    const rStack = redoStackRef.current;
    if (rStack.length === 0) return;
    const next = rStack[rStack.length - 1];
    redoStackRef.current = rStack.slice(0, -1);
    undoStackRef.current = [...undoStackRef.current, next];
    bumpStack();

    if (next.type === "create") {
      pendingCreateIdsRef.current.add(next.createdId);
      try {
        await onCreateAnnotation(next.payload);
      } finally {
        pendingCreateIdsRef.current.delete(next.createdId);
      }
    } else if (next.type === "delete") {
      await onDeleteAnnotation(next.snapshot.id);
    } else if (next.type === "update") {
      await onUpdateAnnotation(next.id, next.after);
    }
  }, [onCreateAnnotation, onUpdateAnnotation, onDeleteAnnotation, bumpStack]);

  // Keyboard shortcuts for Notability tools & Undo/Redo
  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!activePaper) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isEditable) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          void handleRedo();
        } else {
          void handleUndo();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        void handleRedo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === "v" || key === "escape") handleSelectTool("select");
      else if (key === "g") handleSelectTool("hand");
      else if (key === "h") handleSelectTool("highlight");
      else if (key === "u") handleSelectTool("underline");
      else if (key === "s") handleSelectTool("strikethrough");
      else if (key === "m") handleSelectTool("free_highlight");
      else if (key === "p") handleSelectTool("pen");
      else if (key === "n") handleSelectTool("sticky");
      else if (key === "e") handleSelectTool("eraser");
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activePaper, handleSelectTool, handleUndo, handleRedo, visible]);

  const handleSearchMatchesChange = useCallback(
    (pages: number[], searching: boolean) => {
      setIsSearchingPdf(searching);
      setMatchedPages(pages);
      setActiveMatchIdx(0);
      if (!searching && pages.length > 0 && activePaper) {
        jumpSeqRef.current += 1;
        setJumpRequest({ page: pages[0], seq: jumpSeqRef.current });
        onPageChange(activePaper.id, pages[0]);
      }
    },
    [activePaper, onPageChange]
  );

  const handleStepSearchMatch = (delta: 1 | -1) => {
    if (matchedPages.length === 0) return;
    const nextIdx =
      (activeMatchIdx + delta + matchedPages.length) % matchedPages.length;
    setActiveMatchIdx(nextIdx);
    triggerJump(matchedPages[nextIdx]);
  };

  void stackVersion;
  const canUndo = undoStackRef.current.length > 0;
  const canRedo = redoStackRef.current.length > 0;

  return (
    <main className="pdf-pane h-full w-full min-w-0 flex flex-col bg-surface-canvas overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onRequestImport(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Top Multi-Paper Tab Strip & PDF Reader Toolbar */}
      <div className="h-9 shrink-0 border-b border-border bg-panel-tabbar px-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          {leftCollapsed && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onExpandLeft}
              title="展开左侧文献管理栏"
              className="h-6 w-6 shrink-0"
            >
              <PanelLeftOpen className="h-3.5 w-3.5" />
            </Button>
          )}

          {openTabs.length === 0 ? (
            <div className="inline-flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground">
              <FileText className="h-3.5 w-3.5" />
              <span>未打开论文标签页</span>
            </div>
          ) : (
            openTabs.map((tab) => {
              const isActive = tab.id === activePaper?.id;
              return (
                <div
                  key={tab.id}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs border transition-colors max-w-[230px] shrink-0",
                    isActive
                      ? "glass-selected font-semibold"
                      : "bg-transparent inactive-label text-muted-foreground border-transparent hover:bg-surface/60 hover:text-selected-foreground"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSelectTab(tab.id)}
                    aria-current={isActive ? "page" : undefined}
                    className="truncate text-left"
                    title={tab.title}
                  >
                    {tab.fileName}
                  </button>
                  <button
                    type="button"
                    onClick={() => onCloseTab(tab.id)}
                    className="text-subtle-foreground hover:text-selected-foreground transition-colors shrink-0"
                    title="关闭此标签页"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <PdfToolbar
            hasDocument={Boolean(activePaper)}
            currentPage={currentPage}
            totalPages={totalPages}
            zoomPercent={zoomPercent}
            fitWidth={fitWidth}
            searchText={searchText}
            searchMatchCount={matchedPages.length}
            activeSearchMatchIndex={activeMatchIdx}
            isSearchingPdf={isSearchingPdf}
            onPageJump={triggerJump}
            onZoomIn={() => setZoomPercent((z) => Math.min(240, z + 15))}
            onZoomOut={() => setZoomPercent((z) => Math.max(55, z - 15))}
            onToggleFitWidth={() => {
              setFitWidth((prev) => !prev);
              setZoomPercent(100);
            }}
            onSearchTextChange={setSearchText}
            onStepSearchMatch={handleStepSearchMatch}
          />

          {rightCollapsed && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onExpandRight}
              title="展开右侧 Research Agent 面板"
              className="h-6 w-6 ml-0.5"
            >
              <PanelRightOpen className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Notability-Inspired Markup & Reading Sub-Toolbar */}
      {activePaper && (
        <NotabilityToolbar
          translationAction={translation.action}
          readingMode={translation.results ? readingMode : "原版"}
          onReadingMode={(mode) => {
            if (mode === readingMode) return;
            setReadingMode(mode);
            const outline = jumpRequest?.outlineTitle && jumpRequest.page === currentPage
              ? jumpRequest
              : null;
            if (mode === "原版") {
              if (!outline) triggerJump(currentPage);
            } else {
              setJumpRequest({
                ...(outline ?? { page: currentPage }),
                seq: ++jumpSeqRef.current,
                resumeTranslation: true,
              });
            }
          }}
          activeTool={activeTool}
          activeColor={activeColor}
          strokeSizeIndex={strokeSizeIndex}
          eraserSizeIndex={eraserSizeIndex}
          showMarkups={showMarkups}
          paperTone={paperTone}
          outlineOpen={outlineOpen}
          canUndo={canUndo}
          canRedo={canRedo}
          onSelectTool={handleSelectTool}
          onResetView={() => {
            setFitWidth(true);
            setZoomPercent(100);
            setJumpRequest({ page: currentPage, seq: ++jumpSeqRef.current, resetView: true });
          }}
          onSelectColor={setActiveColor}
          onSelectStrokeSize={setStrokeSizeIndex}
          onSelectEraserSize={setEraserSizeIndex}
          onToggleShowMarkups={() => setShowMarkups((prev) => !prev)}
          onCyclePaperTone={() =>
            setPaperTone(
              (curr) =>
                TONE_ORDER[(TONE_ORDER.indexOf(curr) + 1) % TONE_ORDER.length]
            )
          }
          onToggleOutline={() => setOutlineOpen((prev) => !prev)}
          onUndo={() => void handleUndo()}
          onRedo={() => void handleRedo()}
        />
      )}

      <div className="relative h-0 shrink-0">
        {translation.panel}
      </div>
      {/* Real PDF.js Reader or Empty State */}
      {!activePaper ? (
        <div className="flex-1 overflow-y-auto p-6 flex items-center justify-center">
          <div className="max-w-md w-full rounded-md border border-border bg-surface p-6 text-center space-y-3">
            <div className="mx-auto h-9 w-9 rounded-md bg-muted flex items-center justify-center text-muted-foreground">
              {isUploading ? (
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
              ) : (
                <FileText className="h-4 w-4" strokeWidth={1.75} />
              )}
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">
                {isUploading ? "正在导入并解析 PDF..." : "未打开 PDF 文献"}
              </h2>
              <p className="text-xs text-muted-foreground leading-relaxed">
                从左侧文献列表点击任意已导入论文即可在此处通过 PDF.js
                渲染真实页面，或直接导入新的本地 PDF 文档。
              </p>
            </div>
            <div className="pt-1 flex items-center justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={isUploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                {isUploading ? "上传处理中..." : "导入本地 PDF"}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <PdfReader
          translationResults={translation.results}
          onDismissOutlineFocus={() => setJumpRequest(null)}
          readingMode={translation.results ? readingMode : "原版"}
          onAnchor={(mode, target) => {
            setReadingMode(mode);
            setJumpRequest({ ...target, seq: ++jumpSeqRef.current });
            onPageChange(activePaper.id, target.page);
          }}
          paperId={activePaper.id}
          paperTitle={activePaper.title}
          selectedModel={selectedModel}
          fileUrl={getPaperPdfUrl(activePaper.id)}
          initialPage={currentPage}
          zoomPercent={zoomPercent}
          fitWidth={fitWidth}
          searchQuery={searchText}
          jumpRequest={jumpRequest}
          annotations={activeAnnotations}
          outlineItems={outlinesByPaper[activePaper.id] ?? []}
          isOutlineLoading={isOutlineLoading}
          outlineOpen={outlineOpen}
          activeTool={activeTool}
          activeColor={activeColor}
          strokeSizeIndex={strokeSizeIndex}
          eraserSizeIndex={eraserSizeIndex}
          showMarkups={showMarkups}
          paperTone={paperTone}
          onCloseOutline={() => setOutlineOpen(false)}
          onFallbackOutlineDetected={(fallbackItems) => {
            setOutlinesByPaper((prev) => {
              if ((prev[activePaper.id] ?? []).length > 0) return prev;
              return { ...prev, [activePaper.id]: fallbackItems };
            });
          }}
          onJumpToPage={triggerJump}
          onJumpToOutlineItem={triggerOutlineItemJump}
          onDocumentLoaded={(count) => {
            setLoadedPageCounts((prev) =>
              prev[activePaper.id] === count
                ? prev
                : { ...prev, [activePaper.id]: count }
            );
          }}
          onVisiblePageChange={(page) => {
            if (page !== currentPage) {
              onPageChange(activePaper.id, page);
            }
          }}
          onSearchMatchesChange={handleSearchMatchesChange}
          onExplainSelection={(sel: PdfSelectionPayload) =>
            onExplainSelection({
              paperId: activePaper.id,
              paperTitle: activePaper.title,
              page: sel.page,
              text: sel.text,
            })
          }
          onQuoteSelection={(sel: PdfSelectionPayload) =>
            onQuoteSelection({
              paperId: activePaper.id,
              paperTitle: activePaper.title,
              page: sel.page,
              text: sel.text,
            })
          }
          onCreateMarkup={handleCreateMarkupWithUndo}
          onUpdateMarkup={handleUpdateMarkupWithUndo}
          onDeleteMarkup={handleDeleteMarkupWithUndo}
        />
      )}
    </main>
  );
}

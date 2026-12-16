import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Loader2,
  Quote,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { createResearchNote, type PaperFolder } from "@/services/api";
import type {
  ChatMessageItem,
  CitationItem,
  PaperItem,
  RetrievalScope,
  SelectedPdfContext,
} from "@/types/workbench";

interface ChatStreamProps {
  messages: ChatMessageItem[];
  activePaper: PaperItem | null;
  scope: RetrievalScope;
  paperFolders: PaperFolder[];
  retrievalFolderId: string;
  folderIndexLabel: string;
  isGenerating: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  onChangeScope: (scope: RetrievalScope) => void;
  onPickFolder: (folderId: string) => void;
  onTriggerIndex: (paperId: string) => void;
  onQuickPrompt: (prompt: string) => void;
  onRetryChat?: () => void;
  onNoteSaved: () => void;
  onDismissError: () => void;
  onJumpToCitation?: (citation: CitationItem) => void;
  onQuoteSelection?: (ctx: SelectedPdfContext) => void;
  onExplainQuote?: (ctx: SelectedPdfContext) => void;
}

interface ChatSelectionPopoverState {
  text: string;
  messageId: string;
  left: number;
  top: number;
}

const STARTER_PROMPTS = [
  "概括这篇论文的核心研究问题、方法框架与主要贡献",
  "梳理本文关键数学模型、核心公式及符号物理含义",
  "分析本文实验设计、主要结论以及现存局限性",
];
const SCOPE_OPTIONS: ReadonlyArray<{ value: RetrievalScope; label: string }> = [
  { value: "paper", label: "当前论文" },
  { value: "folder", label: "文件夹" },
  { value: "library", label: "全库" },
];

function findParentMessageElement(
  node: Node | null,
  boundary: HTMLElement
): HTMLElement | null {
  let el: HTMLElement | null =
    node instanceof HTMLElement ? node : node?.parentElement ?? null;
  while (el && el !== boundary) {
    if (el.dataset.chatMsgId) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

function CitationsBlock({
  citations,
  onJumpToCitation,
  onQuoteCitation,
}: {
  citations: CitationItem[];
  onJumpToCitation?: (citation: CitationItem) => void;
  onQuoteCitation?: (citation: CitationItem) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  // Deduplicate pill display by (paperId, page) while keeping full list in snippet view
  const uniquePageCitations: CitationItem[] = [];
  const seen = new Set<string>();
  for (const c of citations) {
    const key = `${c.paperId}:${c.page}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniquePageCitations.push(c);
    }
  }

  return (
    <div className="pt-2 border-t border-border space-y-1.5 text-[11px]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
      >
        <span>引用 {uniquePageCitations.length} 页 · 证据片段 {citations.length} 条</span>
        {expanded ? (
          <ChevronUp className="h-3 w-3" />
        ) : (
          <ChevronDown className="h-3 w-3" />
        )}
      </button>

      {expanded && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">引用：</span>
          {uniquePageCitations.map((cit, idx) => (
            <button
              key={`${cit.paperId}-${cit.page}-${idx}`}
              type="button"
              onClick={() => onJumpToCitation?.(cit)}
              title={`点击跳转至第 ${cit.page} 页`}
              className="inline-flex items-center gap-1 rounded bg-softblue-bg border border-softblue-border/75 px-1.5 py-0.5 text-softblue-fg hover:bg-softblue-hover transition-colors max-w-[200px]"
            >
              <span className="truncate">{cit.paperTitle}</span>
              <span className="font-mono shrink-0">· P{cit.page}</span>
            </button>
          ))}
        </div>
      )}

      {expanded && (
        <div className="space-y-1.5 pt-1">
          {citations.map((cit, idx) => (
            <div
              key={`${cit.paperId}-${cit.page}-${cit.chunkId ?? idx}`}
              className="rounded border border-border bg-surface p-2 space-y-1"
            >
              <div className="flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
                <button
                  type="button"
                  onClick={() => onJumpToCitation?.(cit)}
                  className="font-medium text-primary hover:underline truncate max-w-[210px]"
                >
                  {cit.paperTitle} · 第 {cit.page} 页
                </button>
                <div className="flex items-center gap-2 shrink-0">
                  {typeof cit.score === "number" && (
                    <span className="font-mono">
                      score {cit.score.toFixed(3)}
                    </span>
                  )}
                  {onQuoteCitation && cit.snippet && (
                    <button
                      type="button"
                      onClick={() => onQuoteCitation(cit)}
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-softblue-fg bg-softblue-bg border border-softblue-border/70 hover:bg-softblue-hover transition-colors"
                      title="引用该证据片段进行追问"
                    >
                      <Quote className="h-2.5 w-2.5" />
                      <span>引用提问</span>
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed line-clamp-3">
                {cit.snippet}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SaveConversationNote({ messages, answer, onSaved }: {
  messages: ChatMessageItem[];
  answer: ChatMessageItem;
  onSaved: () => void;
}) {
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");
  if (answer.isStreaming || !answer.content.trim()) return null;

  async function save() {
    const index = messages.findIndex((message) => message.id === answer.id);
    const question = messages[index - 1];
    const prompt = question?.role === "user" ? question.content : "";
    const sources = [...new Set(answer.citations?.map((item) =>
      item.paperTitle + " [p." + item.page + "]"))];
    const body = [
      prompt && "## 提问\n\n" + prompt,
      question?.selectedContext?.text && "## 引用内容\n\n" + question.selectedContext.text,
      "## 回答\n\n" + answer.content,
      sources.length ? "## 参考文献\n\n- " + sources.join("\n- ") : "",
    ].filter(Boolean).join("\n\n");
    setStatus("saving");
    setError("");
    try {
      await createResearchNote({
        title: (prompt || answer.content).trim().split("\n")[0].slice(0, 70),
        body, sourceKind: "conversation",
      });
      setStatus("saved");
      onSaved();
    } catch (err) {
      setStatus("idle");
      setError(err instanceof Error ? err.message : "保存失败，请重试");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <button type="button" className="rounded text-primary hover:underline disabled:text-muted-foreground"
        disabled={status !== "idle"} onClick={() => void save()}>
        {status === "saving" ? "保存中…" : status === "saved" ? "已存入研究笔记" : "存为笔记"}
      </button>
      {error && <span role="alert" className="text-red-600">{error}</span>}
    </div>
  );
}

export function ChatStream({
  messages,
  activePaper,
  scope,
  paperFolders,
  retrievalFolderId,
  folderIndexLabel,
  isGenerating,
  statusMessage,
  errorMessage,
  onChangeScope,
  onPickFolder,
  onTriggerIndex,
  onQuickPrompt,
  onRetryChat,
  onNoteSaved,
  onDismissError,
  onJumpToCitation,
  onQuoteSelection,
  onExplainQuote,
}: ChatStreamProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const questions = messages.filter(message => message.role === "user");
  const [showQuestions, setShowQuestions] = useState(false);
  const [currentQuestion, setCurrentQuestion] = useState("");
  const followReply = useRef(true);
  const latestQuestion = questions[questions.length - 1]?.id;
  const activeQuestion = questions.some(question => question.id === currentQuestion)
    ? currentQuestion : latestQuestion;
  const questionList = useRef<HTMLDivElement>(null);

  useEffect(() => {
    followReply.current = true;
    setShowQuestions(false);
    setCurrentQuestion(latestQuestion ?? "");
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [latestQuestion]);

  useEffect(() => {
    if (showQuestions) {
      questionList.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }, [showQuestions]);

  function updateProgress(el: HTMLDivElement) {
    const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop <= 5;
    followReply.current = atEnd;
    if (atEnd) {
      setCurrentQuestion(latestQuestion ?? "");
      return;
    }
    const line = el.getBoundingClientRect().top + el.clientHeight * 0.35;
    const nodes = el.querySelectorAll<HTMLElement>('[data-chat-msg-role="user"]');
    let index = 0;
    for (let i = 1; i < nodes.length; i++) {
      if (nodes[i].getBoundingClientRect().top > line) break;
      index = i;
    }
    setCurrentQuestion(nodes[index]?.dataset.chatMsgId ?? "");
  }
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const isPointerSelectingRef = useRef(false);
  const highlightTimerRef = useRef<number | null>(null);

  const [selectionPopover, setSelectionPopover] =
    useState<ChatSelectionPopoverState | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);

  const evaluateChatSelection = useCallback(() => {
    const wrapper = wrapperRef.current;
    const scroller = scrollContainerRef.current;
    if (!wrapper || !scroller) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPopover(null);
      return;
    }

    const rawText = sel
      .toString()
      .replace(/\r/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!rawText) {
      setSelectionPopover(null);
      return;
    }

    const anchorMsgEl = findParentMessageElement(sel.anchorNode, scroller);
    const focusMsgEl = findParentMessageElement(sel.focusNode, scroller);
    if (!anchorMsgEl || !focusMsgEl) {
      setSelectionPopover(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const rects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1
    );
    const firstRect = rects[0] ?? range.getBoundingClientRect();
    const lastRect = rects[rects.length - 1] ?? range.getBoundingClientRect();
    if (firstRect.width === 0 && firstRect.height === 0) {
      setSelectionPopover(null);
      return;
    }

    const wrapperRect = wrapper.getBoundingClientRect();
    if (
      lastRect.bottom < wrapperRect.top + 6 ||
      firstRect.top > wrapperRect.bottom - 6
    ) {
      setSelectionPopover(null);
      return;
    }

    const popW = popoverRef.current?.offsetWidth || 216;
    const popH = popoverRef.current?.offsetHeight || 34;

    const centerX = (firstRect.left + firstRect.right) / 2 - wrapperRect.left;
    const clampedLeft = Math.min(
      Math.max(8, Math.round(centerX - popW / 2)),
      Math.max(8, wrapperRect.width - popW - 8)
    );

    const aboveTop = Math.round(firstRect.top - wrapperRect.top - popH - 8);
    const belowTop = Math.round(lastRect.bottom - wrapperRect.top + 8);
    const clampedTop =
      aboveTop >= 6
        ? aboveTop
        : Math.min(belowTop, Math.max(6, wrapperRect.height - popH - 6));

    const trimmedText = rawText.slice(0, 1200);
    const messageId = anchorMsgEl.dataset.chatMsgId || "";

    setSelectionPopover((prev) => {
      if (prev?.text !== trimmedText) {
        setCopiedText(null);
      }
      return {
        text: trimmedText,
        messageId,
        left: clampedLeft,
        top: clampedTop,
      };
    });
  }, []);

  useEffect(() => {
    const handleWindowMouseUp = () => {
      const wasSelectingInChat = isPointerSelectingRef.current;
      isPointerSelectingRef.current = false;
      const scroller = scrollContainerRef.current;
      const sel = window.getSelection();
      const selInsideChat =
        Boolean(scroller && sel?.anchorNode && scroller.contains(sel.anchorNode));
      if (wasSelectingInChat || selInsideChat) {
        window.requestAnimationFrame(evaluateChatSelection);
      }
    };

    const handleSelectionChange = () => {
      if (isPointerSelectingRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectionPopover(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectionPopover(null);
      }
    };

    window.addEventListener("mouseup", handleWindowMouseUp);
    document.addEventListener("selectionchange", handleSelectionChange);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mouseup", handleWindowMouseUp);
      document.removeEventListener("selectionchange", handleSelectionChange);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [evaluateChatSelection]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (followReply.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, isGenerating, errorMessage]);

  const scrollToSourceMessage = (targetMsgId?: string) => {
    if (!targetMsgId || !scrollContainerRef.current) return;
    const targetEl = scrollContainerRef.current.querySelector<HTMLElement>(
      `[data-chat-msg-id="${CSS.escape(targetMsgId)}"]`
    );
    if (!targetEl) return;
    followReply.current = false;
    setShowQuestions(false);
    const viewport = scrollContainerRef.current;
    viewport.scrollTo({
      top: viewport.scrollTop + targetEl.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12,
      behavior: "smooth",
    });
    setHighlightedMsgId(targetMsgId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMsgId(null);
    }, 1500);
  };

  return (
    <div
      ref={wrapperRef}
      className="relative flex-1 min-h-0 flex flex-col overflow-hidden [container-type:size]"
    >
      {questions.length > 1 && (
        <nav aria-label="问题导航"
          className="absolute inset-y-0 right-2 z-20 my-auto flex h-fit max-h-[80%] items-center"
          onMouseEnter={() => setShowQuestions(true)}
          onMouseLeave={() => setShowQuestions(false)}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setShowQuestions(false);
          }}
          onKeyDown={event => {
            if (event.key === "Escape") setShowQuestions(false);
          }}>
          <button type="button" aria-label="查看全部问题" aria-expanded={showQuestions}
            className="flex w-5 flex-col items-center justify-center rounded py-2 hover:bg-muted"
            style={{ height: `min(${questions.length * 9 + 16}px, 64cqh)` }}
            onClick={() => setShowQuestions(true)}>
            {questions.map(question => (
              <span key={question.id} className="flex min-h-0 flex-1 items-center">
                <span className={cn("w-3 rounded-full border-t-[3px] border-solid",
                  activeQuestion === question.id ? "border-primary" : "border-muted-foreground/50")} />
              </span>
            ))}
          </button>
          {showQuestions && (
            <div ref={questionList} className="absolute right-full w-[min(19rem,calc(100cqw-2.5rem))] overflow-y-auto rounded-xl border border-border bg-surface p-1.5 shadow-xl"
              style={{ maxHeight: "min(70cqh, 26rem)" }}>
              {questions.map((question, index) => (
                <button key={question.id} type="button" title={question.content}
                  aria-current={activeQuestion === question.id ? "true" : undefined}
                  className={cn("block w-full truncate rounded-md px-2 py-2 text-left text-xs hover:bg-muted",
                    activeQuestion === question.id && "bg-softblue-bg text-softblue-fg")}
                  onClick={() => scrollToSourceMessage(question.id)}>
                  {question.content.trim() || `问题 ${index + 1}`}
                </button>
              ))}
            </div>
          )}
        </nav>
      )}
      {/* Floating Optical-Glass Selection Toolbar for "引用提问" inside Chat Messages */}
      {selectionPopover && (
        <div
          ref={popoverRef}
          role="toolbar"
          aria-label="对话划词引用工具栏"
          style={{
            left: `${selectionPopover.left}px`,
            top: `${selectionPopover.top}px`,
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className="optical-glass absolute z-30 flex items-center gap-0.5 rounded-lg p-1 shadow-md select-none"
        >
          <button
            type="button"
            onClick={() => {
              onQuoteSelection?.({
                paperId: activePaper?.id ?? "",
                paperTitle: activePaper?.title ?? "",
                page: 0,
                source: "chat",
                sourceMessageId: selectionPopover.messageId,
                text: selectionPopover.text,
              });
              window.getSelection()?.removeAllRanges();
              setSelectionPopover(null);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-softblue-border bg-softblue-bg px-2 py-1 text-[11.5px] font-medium text-softblue-fg hover:bg-softblue-hover transition-colors"
            title="将选中内容引用到下方输入框进行针对性提问"
          >
            <Quote className="h-3 w-3" />
            <span>引用提问</span>
          </button>

          {onExplainQuote && (
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => {
                onExplainQuote({
                  paperId: activePaper?.id ?? "",
                  paperTitle: activePaper?.title ?? "",
                  page: 0,
                  source: "chat",
                  sourceMessageId: selectionPopover.messageId,
                  text: selectionPopover.text,
                });
                window.getSelection()?.removeAllRanges();
                setSelectionPopover(null);
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-foreground hover:bg-muted transition-colors disabled:opacity-50"
              title="直接结合论文证据展开解释该选中内容"
            >
              <Sparkles className="h-3 w-3 text-primary" />
              <span>追问解释</span>
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(selectionPopover.text);
                setCopiedText(selectionPopover.text);
              } catch {
                // ignore clipboard failure
              }
            }}
            className="inline-flex items-center justify-center rounded-md px-1.5 py-1 text-[11.5px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            title="复制选中文本"
          >
            {copiedText === selectionPopover.text ? (
              <Check className="h-3 w-3 text-emerald-600" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onMouseDown={() => {
          isPointerSelectingRef.current = true;
        }}
        onKeyUp={() => {
          window.requestAnimationFrame(evaluateChatSelection);
        }}
        onScroll={(event) => {
          updateProgress(event.currentTarget);
          if (selectionPopover) {
            window.requestAnimationFrame(evaluateChatSelection);
          }
        }}
        className={cn("flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3 select-text",
          questions.length > 1 && "pr-8")}
      >
        {/* Context & BGE-M3 Index Status Bar */}
        <div className="rounded border border-border bg-surface-muted p-2 space-y-1.5 text-[11.5px]">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="flex items-center gap-1.5 text-foreground min-w-0 font-medium">
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate" title={scope === "paper" ? activePaper?.title : undefined}>
                {scope === "library"
                  ? "检索范围：全部已索引文献库"
                  : scope === "folder"
                    ? "按文件夹检索"
                    : activePaper?.title ?? "未选择论文"}
              </span>
            </span>

            <div className="inline-flex rounded border border-border bg-surface p-0.5 shrink-0 text-[10.5px]">
              {SCOPE_OPTIONS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scope === value}
                  onClick={() => onChangeScope(value)}
                  className={cn(
                    "rounded-sm px-1.5 py-0.5 transition-colors",
                    scope === value
                      ? "bg-softblue-bg text-selected-foreground font-medium"
                      : "inactive-label text-muted-foreground hover:text-foreground"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {scope === "folder" && (
            paperFolders.length ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <select aria-label="选择检索文件夹" value={retrievalFolderId}
                  onChange={(event) => onPickFolder(event.target.value)}
                  className="min-w-0 flex-1 rounded border border-input bg-surface px-1.5 py-0.5 text-xs text-foreground">
                  <option value="">选择文献文件夹</option>
                  {paperFolders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                </select>
                {retrievalFolderId && <span className="shrink-0 text-muted-foreground">{folderIndexLabel}</span>}
              </div>
            ) : <p className="text-muted-foreground">请在 Papers 新建或导入文献文件夹。</p>
          )}

          {/* Active Paper BGE-M3 Index Status */}
          {activePaper && (
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60 text-[11px]">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Database className="h-3 w-3 shrink-0" />
                <span>{scope === "folder" ? "当前论文索引" : "BGE-M3 向量索引"}</span>
                {activePaper.indexStatus === "ready" && (
                  <Badge variant="accent" className="text-[10px]">
                    已就绪 ({activePaper.chunkCount ?? 0} 片段)
                  </Badge>
                )}
                {activePaper.indexStatus === "indexing" && (
                  <span className="inline-flex items-center gap-1 text-primary font-medium">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    正在构建
                    {activePaper.chunkCount
                      ? ` (已编码 ${activePaper.chunkCount} 片段)`
                      : "..."}
                  </span>
                )}
                {activePaper.indexStatus === "unindexed" && (
                  <Badge variant="outline" className="text-[10px]">
                    未构建
                  </Badge>
                )}
                {activePaper.indexStatus === "failed" && (
                  <Badge
                    variant="outline"
                    className="text-[10px] border-red-300 text-red-600"
                    title={activePaper.indexError}
                  >
                    构建失败
                  </Badge>
                )}
              </span>

              {(activePaper.indexStatus === "unindexed" ||
                activePaper.indexStatus === "failed") && (
                <button
                  type="button"
                  onClick={() => onTriggerIndex(activePaper.id)}
                  className="text-[11px] font-medium text-primary hover:underline shrink-0"
                >
                  {activePaper.indexStatus === "failed" ? "重试索引" : "构建索引"}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Empty Conversation Welcome + Quick Academic Prompts */}
        {messages.length === 0 ? (
          <div className="rounded-md border border-dashed border-border bg-surface-muted/40 p-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              <span>基于论文证据的多轮对话</span>
            </div>
            <p className="text-[11.5px] text-muted-foreground leading-relaxed">
              直接输入研究问题，或点击下方快捷问题，Rayfolio 将使用本机{" "}
              <code className="font-mono">BAAI/bge-m3</code>{" "}
              检索相关段落并调用 DeepSeek 流式生成带页码引用的回答。
            </p>
            <div className="space-y-1.5 pt-0.5">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={isGenerating}
                  onClick={() => onQuickPrompt(prompt)}
                  className="w-full text-left rounded border border-border bg-surface px-2.5 py-1.5 text-[11.5px] text-muted-foreground dark:text-foreground/90 hover:bg-muted transition-colors disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {messages.map((msg) => {
              const isChatQuote =
                msg.selectedContext &&
                (msg.selectedContext.source === "chat" ||
                  msg.selectedContext.page <= 0);
              const isHighlighted = highlightedMsgId === msg.id;

              return (
                <div
                  key={msg.id}
                  data-chat-msg-id={msg.id}
                  data-chat-msg-role={msg.role}
                  className={cn(
                    "space-y-1.5",
                    msg.role === "user" ? "flex flex-col items-end" : ""
                  )}
                >
                  {msg.role === "user" ? (
                    <div
                      className={cn(
                        "max-w-[92%] rounded-lg border border-chat-user-border bg-chat-user px-3 py-2 text-[12.5px] font-normal text-chat-user-fg leading-relaxed transition-shadow",
                        isHighlighted && "ring-2 ring-softblue-border"
                      )}
                    >
                      {msg.selectedContext &&
                        (isChatQuote ? (
                          <div
                            onClick={() =>
                              scrollToSourceMessage(
                                msg.selectedContext?.sourceMessageId
                              )
                            }
                            role={
                              msg.selectedContext.sourceMessageId
                                ? "button"
                                : undefined
                            }
                            title={
                              msg.selectedContext.sourceMessageId
                                ? "点击定位至所引用的对话消息"
                                : "引用的对话片段"
                            }
                            className={cn(
                              "w-full text-left mb-1.5 rounded border-l-2 border-softblue-fg/65 bg-surface/80 px-2 py-1 text-[11px] text-muted-foreground line-clamp-2",
                              msg.selectedContext.sourceMessageId &&
                                "cursor-pointer hover:text-foreground transition-colors"
                            )}
                          >
                            引用对话：{msg.selectedContext.text}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              const targetPaperId =
                                msg.selectedContext?.paperId || activePaper?.id;
                              if (targetPaperId && msg.selectedContext) {
                                onJumpToCitation?.({
                                  paperId: targetPaperId,
                                  paperTitle:
                                    msg.selectedContext.paperTitle ||
                                    activePaper?.title ||
                                    "",
                                  page: msg.selectedContext.page,
                                  snippet: msg.selectedContext.text,
                                });
                              }
                            }}
                            title={`点击跳转至第 ${msg.selectedContext.page} 页选区原文`}
                            className="w-full text-left mb-1.5 rounded border-l-2 border-softblue-fg/65 bg-surface/80 px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors line-clamp-2"
                          >
                            引用 P{msg.selectedContext.page}：
                            {msg.selectedContext.text}
                          </button>
                        ))}
                      <div className="whitespace-pre-wrap break-words">
                        {msg.content}
                      </div>
                    </div>
                  ) : (
                    <div
                      className={cn(
                        "rounded-lg border border-chat-ai-border bg-chat-ai px-3 py-2.5 text-[12.5px] font-normal text-foreground leading-relaxed space-y-2 transition-shadow",
                        isHighlighted && "ring-2 ring-softblue-border"
                      )}
                    >
                      {msg.content ? (
                        <MarkdownMessage
                          content={msg.content}
                          onInlinePageClick={(page) => {
                            const matchedCit = msg.citations?.find(
                              (c) => c.page === page
                            );
                            const fallbackPaperId =
                              matchedCit?.paperId ||
                              msg.citations?.[0]?.paperId ||
                              activePaper?.id;
                            if (fallbackPaperId) {
                              onJumpToCitation?.({
                                paperId: fallbackPaperId,
                                paperTitle:
                                  matchedCit?.paperTitle ||
                                  msg.citations?.[0]?.paperTitle ||
                                  activePaper?.title ||
                                  "",
                                page,
                                snippet: matchedCit?.snippet || "",
                              });
                            }
                          }}
                        />
                      ) : msg.isStreaming ? (
                        <div className="flex items-center gap-2 text-muted-foreground py-1">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                          <span>{msg.citations?.length ? "已找到论文片段，正在生成回答…" : "正在准备回答…"}</span>
                        </div>
                      ) : null}

                      <SaveConversationNote messages={messages} answer={msg} onSaved={onNoteSaved} />
                      {msg.citations && msg.citations.length > 0 && (
                        <CitationsBlock
                          citations={msg.citations}
                          onJumpToCitation={onJumpToCitation}
                          onQuoteCitation={
                            onQuoteSelection
                              ? (cit) =>
                                  onQuoteSelection({
                                    paperId: cit.paperId,
                                    paperTitle: cit.paperTitle,
                                    page: cit.page,
                                    source: "pdf",
                                    text: cit.snippet,
                                  })
                              : undefined
                          }
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {statusMessage && (
          <div className="rounded-md border border-softblue-border bg-softblue-bg/75 px-3 py-1.5 text-[11px] text-softblue-fg">
            {statusMessage}
          </div>
        )}

        {errorMessage && (
          <div className="rounded-md border border-red-300 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-[11.5px] text-red-700 dark:text-red-300 flex items-start justify-between gap-2">
            <div className="flex items-start gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span className="break-words">{errorMessage}</span>
            </div>
            {onRetryChat && (
              <button type="button" onClick={onRetryChat} className="ml-auto shrink-0 underline">重试</button>
            )}
            <button
              type="button"
              onClick={onDismissError}
              className="shrink-0 opacity-75 hover:opacity-100"
              aria-label="关闭错误提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

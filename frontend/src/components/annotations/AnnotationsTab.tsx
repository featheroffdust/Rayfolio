import {
  ArrowUpRight,
  Bookmark,
  Check,
  Pencil,
  Quote,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  NOTABILITY_COLORS,
  type AnnotationItem,
  type AnnotationPatch,
  type AnnotationKind,
} from "@/types/workbench";

interface AnnotationsTabProps {
  annotations: AnnotationItem[];
  activePaperId: string | null;
  initialFilterMode?: "current" | "all";
  onJumpToAnnotation?: (annotation: AnnotationItem) => void;
  onQuoteAnnotation?: (annotation: AnnotationItem) => void;
  onExplainAnnotation?: (annotation: AnnotationItem) => void;
  onUpdateAnnotation?: (
    id: string,
    payload: AnnotationPatch
  ) => Promise<void> | void;
  onDeleteAnnotation?: (id: string) => void;
}

const KIND_LABELS: Record<AnnotationKind, string> = {
  highlight: "荧光高亮",
  underline: "下划线",
  strikethrough: "删除线",
  sticky: "页内便签",
  ink: "钢笔手写",
  free_highlight: "自由涂抹",
};

export function AnnotationsTab({
  annotations,
  activePaperId,
  initialFilterMode = "current",
  onJumpToAnnotation,
  onQuoteAnnotation,
  onExplainAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
}: AnnotationsTabProps) {
  const [filterMode, setFilterMode] = useState<"current" | "all">(initialFilterMode);
  const [selectedColor, setSelectedColor] = useState<string | null>(null);
  const [showStrokes, setShowStrokes] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editTitle, setEditTitle] = useState("");

  const scopedAnnotations = useMemo(
    () =>
      filterMode === "current" && activePaperId
        ? annotations.filter((a) => a.paperId === activePaperId)
        : annotations,
    [annotations, filterMode, activePaperId]
  );

  const strokeCount = useMemo(
    () =>
      scopedAnnotations.filter(
        (a) => a.kind === "ink" || a.kind === "free_highlight"
      ).length,
    [scopedAnnotations]
  );

  const visibleItems = useMemo(() => {
    return scopedAnnotations.filter((item) => {
      if (
        !showStrokes &&
        (item.kind === "ink" || item.kind === "free_highlight")
      ) {
        return false;
      }
      if (
        selectedColor &&
        item.color.toUpperCase() !== selectedColor.toUpperCase()
      ) {
        return false;
      }
      return true;
    });
  }, [scopedAnnotations, showStrokes, selectedColor]);

  const colorSwatches = NOTABILITY_COLORS.filter((c) => !c.penOnly);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Top Filter & Color Swatch Filter Bar */}
      <div className="px-3.5 py-2 border-b border-border space-y-2 text-[11px] bg-surface-muted/30">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">
            显示 {visibleItems.length} 条记录
          </span>
          <div className="inline-flex rounded border border-border bg-surface p-0.5 text-[10.5px]">
            <button
              type="button"
              onClick={() => setFilterMode("current")}
              className={cn(
                "rounded-sm px-1.5 py-0.5 transition-colors",
                filterMode === "current"
                  ? "glass-selected font-semibold"
                  : "inactive-label text-muted-foreground hover:text-foreground"
              )}
            >
              当前论文
            </button>
            <button
              type="button"
              onClick={() => setFilterMode("all")}
              className={cn(
                "rounded-sm px-1.5 py-0.5 transition-colors",
                filterMode === "all"
                  ? "glass-selected font-semibold"
                  : "inactive-label text-muted-foreground hover:text-foreground"
              )}
            >
              全部 ({annotations.length})
            </button>
          </div>
        </div>

        {/* Color & Ink Filter Row */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedColor(null)}
              className={cn(
                "rounded px-1.5 py-0.5 text-[10.5px] transition-colors",
                selectedColor === null
                  ? "glass-selected font-semibold"
                  : "inactive-label text-muted-foreground hover:text-foreground"
              )}
            >
              全色
            </button>
            {colorSwatches.map((swatch) => {
              const active =
                selectedColor?.toUpperCase() === swatch.hex.toUpperCase();
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  onClick={() =>
                    setSelectedColor(active ? null : swatch.hex)
                  }
                  title={`按 ${swatch.label} 筛选`}
                  className={cn(
                    "h-3.5 w-3.5 rounded-full transition-transform",
                    active
                      ? "scale-125 ring-2 ring-primary ring-offset-1 ring-offset-surface"
                      : "opacity-75 hover:opacity-100"
                  )}
                  style={{ backgroundColor: swatch.hex }}
                />
              );
            })}
          </div>

          {strokeCount > 0 && (
            <button
              type="button"
              onClick={() => setShowStrokes((prev) => !prev)}
              className={cn(
                "text-[10.5px] rounded px-1.5 py-0.5 border transition-colors",
                showStrokes
                  ? "glass-selected font-semibold"
                  : "border-border inactive-label text-muted-foreground hover:text-foreground"
              )}
            >
              {showStrokes ? `隐藏笔迹 (${strokeCount})` : `手写笔迹 (${strokeCount})`}
            </button>
          )}
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <div className="flex-1 overflow-y-auto p-4">
          <div className="rounded-md border border-dashed border-border bg-surface-muted/40 p-4 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Bookmark className="h-3.5 w-3.5 text-primary" />
              <span>暂无符合筛选条件的标注</span>
            </div>
            <p className="text-[11.5px] text-muted-foreground leading-relaxed">
              可使用阅读区顶部 Notability 工具栏进行
              <span className="font-medium text-foreground">
                「荧光高亮 (H)」「下划线 (U)」「手写钢笔 (P)」「页内便签 (N)」
              </span>
              ，或划词点击彩色圆点快速标记重点。
            </p>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5 select-text">
          {visibleItems.map((item) => {
            const isEditing = editingId === item.id;
            const isStroke =
              item.kind === "ink" || item.kind === "free_highlight";

            return (
              <div
                key={item.id}
                style={{ borderLeftColor: item.color }}
                className="rounded-md border border-border border-l-4 bg-surface p-2.5 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => onJumpToAnnotation?.(item)}
                      className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline shrink-0"
                      title="点击跳转到 PDF 对应页码"
                    >
                      <span>第 {item.page} 页</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                    <Badge variant="muted" className="text-[10px]">
                      {KIND_LABELS[item.kind] ?? "批注"}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {!isStroke && (
                      <div className="hidden sm:flex items-center gap-1 mr-1">
                        {colorSwatches.map((sw) => (
                          <button
                            key={sw.hex}
                            type="button"
                            onClick={() =>
                              void onUpdateAnnotation?.(item.id, {
                                color: sw.hex,
                              })
                            }
                            title={`改为 ${sw.label}`}
                            className={cn(
                              "h-2.5 w-2.5 rounded-full",
                              item.color.toUpperCase() === sw.hex.toUpperCase()
                                ? "ring-1 ring-foreground scale-110"
                                : "opacity-55 hover:opacity-100"
                            )}
                            style={{ backgroundColor: sw.hex }}
                          />
                        ))}
                      </div>
                    )}

                    {onQuoteAnnotation && (item.selectedText || item.note) && (
                      <button
                        type="button"
                        onClick={() => onQuoteAnnotation(item)}
                        className="rounded p-0.5 text-muted-foreground hover:text-primary transition-colors"
                        title="引用该标注内容进行提问"
                      >
                        <Quote className="h-3 w-3" />
                      </button>
                    )}

                    {onExplainAnnotation && item.selectedText && (
                      <button
                        type="button"
                        onClick={() => onExplainAnnotation(item)}
                        className="rounded p-0.5 text-muted-foreground hover:text-primary transition-colors"
                        title="交给 AI 解释该标注段落"
                      >
                        <Sparkles className="h-3 w-3" />
                      </button>
                    )}

                    {!isStroke && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(item.id);
                          setEditTitle(item.title ?? "");
                          setEditDraft(item.note);
                        }}
                        className="rounded p-0.5 text-muted-foreground hover:text-foreground transition-colors"
                        title="编辑批注笔记"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    )}

                    {onDeleteAnnotation && (
                      <button
                        type="button"
                        onClick={() => onDeleteAnnotation(item.id)}
                        className="rounded p-0.5 text-muted-foreground hover:text-red-600 transition-colors"
                        title="删除此标注"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {filterMode === "all" && item.paperTitle && (
                  <div className="text-[10.5px] text-muted-foreground truncate">
                    文献：{item.paperTitle}
                  </div>
                )}

                {item.kind === "sticky" && !isEditing && item.title && (
                  <div className="font-semibold break-words">{item.title}</div>
                )}

                {item.selectedText && (
                  <blockquote className="border-l-2 border-border bg-surface-muted/60 px-2 py-1 text-[11px] text-muted-foreground leading-relaxed line-clamp-4">
                    {item.selectedText}
                  </blockquote>
                )}

                {isStroke && (
                  <div className="text-[11px] text-muted-foreground">
                    页面矢量笔迹（共 {item.strokes?.points.length ?? 0} 个采样点）
                  </div>
                )}

                {isEditing ? (
                  <form
                    className="flex items-center gap-1 pt-0.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void onUpdateAnnotation?.(item.id, {
                        note: editDraft.trim(),
                        ...(item.kind === "sticky" && { title: editTitle.trim() }),
                      });
                      setEditingId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape") setEditingId(null);
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        e.currentTarget.requestSubmit();
                      }
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      {item.kind === "sticky" && (
                        <input
                          aria-label="便签标题"
                          placeholder="便签标题"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="w-full rounded border border-input bg-surface px-2 py-1 font-semibold"
                        />
                      )}
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        placeholder="补充批注笔记..."
                        autoFocus
                        rows={item.kind === "sticky" ? 3 : 1}
                        className="block w-full rounded border border-input bg-surface px-2 py-1 text-[11.5px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={item.kind === "sticky" && !editTitle.trim() && !editDraft.trim()}
                      className="p-1 text-emerald-600 hover:opacity-80 disabled:opacity-40"
                      title="保存笔记"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="p-1 text-muted-foreground hover:text-foreground"
                      title="取消"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : item.note ? (
                  <p className="whitespace-pre-wrap break-words text-[11.5px] text-foreground leading-relaxed">
                    {item.note}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

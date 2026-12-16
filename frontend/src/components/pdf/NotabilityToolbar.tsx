import {
  Eraser,
  Eye,
  EyeOff,
  Hand,
  Highlighter,
  ListTree,
  MousePointer2,
  Paintbrush,
  Palette,
  PenTool,
  Redo2,
  RotateCcw,
  StickyNote,
  Strikethrough,
  Underline,
  Undo2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  NOTABILITY_COLORS,
  type PaperToneMode,
  type PdfMarkupTool,
} from "@/types/workbench";

export type ReadingMode = "原版" | "双语" | "译文";

interface NotabilityToolbarProps {
  translationAction: React.ReactNode;
  readingMode: ReadingMode;
  onReadingMode: (mode: ReadingMode) => void;
  activeTool: PdfMarkupTool;
  activeColor: string;
  strokeSizeIndex: 0 | 1 | 2;
  eraserSizeIndex: 0 | 1 | 2;
  showMarkups: boolean;
  paperTone: PaperToneMode;
  outlineOpen: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onSelectTool: (tool: PdfMarkupTool) => void;
  onResetView: () => void;
  onSelectColor: (hex: string) => void;
  onSelectStrokeSize: (idx: 0 | 1 | 2) => void;
  onSelectEraserSize: (idx: 0 | 1 | 2) => void;
  onToggleShowMarkups: () => void;
  onCyclePaperTone: () => void;
  onToggleOutline: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const TOOL_ITEMS: Array<{
  key: PdfMarkupTool;
  shortLabel: string;
  label: string;
  shortcut: string;
  icon: typeof MousePointer2;
}> = [
  { key: "hand", shortLabel: "手型", label: "手型拖拽", shortcut: "G", icon: Hand },
  { key: "select", shortLabel: "选择", label: "选择文本", shortcut: "V", icon: MousePointer2 },
  { key: "highlight", shortLabel: "荧光", label: "文本荧光笔（划词即高亮）", shortcut: "H", icon: Highlighter },
  { key: "underline", shortLabel: "划线", label: "文本下划线（划词即划线）", shortcut: "U", icon: Underline },
  { key: "strikethrough", shortLabel: "删线", label: "文本删除线", shortcut: "S", icon: Strikethrough },
  { key: "free_highlight", shortLabel: "涂抹", label: "自由荧光涂抹（按住 Shift 拉直线）", shortcut: "M", icon: Paintbrush },
  { key: "pen", shortLabel: "钢笔", label: "手写钢笔（按住 Shift 画直线）", shortcut: "P", icon: PenTool },
  { key: "sticky", shortLabel: "便签", label: "页内便签批注（点击页面放置）", shortcut: "N", icon: StickyNote },
  { key: "eraser", shortLabel: "橡皮", label: "触碰橡皮擦（划过即擦除）", shortcut: "E", icon: Eraser },
];

const PAPER_TONE_LABELS: Record<PaperToneMode, string> = {
  white: "原稿白",
  sepia: "护眼暖纸",
  night: "夜读深色",
};

const STROKE_SIZE_OPTIONS: Array<{ idx: 0 | 1 | 2; label: string; dotPx: number }> = [
  { idx: 0, label: "细", dotPx: 4.5 },
  { idx: 1, label: "中", dotPx: 7.5 },
  { idx: 2, label: "粗", dotPx: 10.5 },
];

const ERASER_SIZE_OPTIONS: Array<{
  idx: 0 | 1 | 2;
  label: string;
  desc: string;
  ringPx: number;
}> = [
  { idx: 0, label: "小", desc: "精细单笔擦除", ringPx: 7.5 },
  { idx: 1, label: "中", desc: "标准橡皮擦除", ringPx: 11 },
  { idx: 2, label: "大", desc: "大范围快速擦除", ringPx: 14.5 },
];

export function NotabilityToolbar({
  translationAction,
  activeTool,
  activeColor,
  strokeSizeIndex,
  eraserSizeIndex,
  showMarkups,
  paperTone,
  readingMode,
  onReadingMode,
  outlineOpen,
  canUndo,
  canRedo,
  onSelectTool,
  onResetView,
  onSelectColor,
  onSelectStrokeSize,
  onSelectEraserSize,
  onToggleShowMarkups,
  onCyclePaperTone,
  onToggleOutline,
  onUndo,
  onRedo,
}: NotabilityToolbarProps) {
  const toolbarWrapperRef = useRef<HTMLDivElement | null>(null);
  const rowScrollRef = useRef<HTMLDivElement | null>(null);
  const subCapsuleRef = useRef<HTMLDivElement | null>(null);
  const toolBtnRefs = useRef<Partial<Record<PdfMarkupTool, HTMLButtonElement | null>>>({});

  const [subBarCollapsed, setSubBarCollapsed] = useState(false);
  const [subBarPos, setSubBarPos] = useState<{
    left: number;
    caretX: number;
    ready: boolean;
  }>({ left: 64, caretX: 48, ready: false });

  useEffect(() => {
    if (activeTool !== "select") {
      setSubBarCollapsed(false);
    }
  }, [activeTool]);

  const hasColorOptions =
    activeTool === "highlight" ||
    activeTool === "underline" ||
    activeTool === "strikethrough" ||
    activeTool === "free_highlight" ||
    activeTool === "pen" ||
    activeTool === "sticky";

  const hasStrokeSizeOptions =
    activeTool === "highlight" ||
    activeTool === "underline" ||
    activeTool === "strikethrough" ||
    activeTool === "free_highlight" ||
    activeTool === "pen";

  const isEraser = activeTool === "eraser";
  const besideOutline = activeTool === "hand" && outlineOpen;
  const showSubBar = activeTool !== "select" && !subBarCollapsed;

  const visibleSwatches = NOTABILITY_COLORS.filter(
    (c) => !c.penOnly || activeTool === "pen"
  );

  // Dynamically anchor the sub-bar directly underneath the currently selected tool button
  const updateAnchorPosition = useCallback(() => {
    if (!showSubBar) return;
    const wrapper = toolbarWrapperRef.current;
    const btn = toolBtnRefs.current[activeTool];
    const capsule = subCapsuleRef.current;
    if (!wrapper || !btn) return;

    const wrapperRect = wrapper.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const capsuleWidth = capsule?.offsetWidth || 210;

    const btnCenterX = btnRect.left - wrapperRect.left + btnRect.width / 2;
    const minLeft = besideOutline ? 224 + 8 : 8;
    const maxLeft = Math.max(8, wrapperRect.width - capsuleWidth - 8);
    const clampedLeft = Math.min(
      Math.max(minLeft, Math.round(btnCenterX - capsuleWidth / 2)),
      maxLeft
    );
    const caretX = Math.min(
      Math.max(14, Math.round(btnCenterX - clampedLeft)),
      Math.max(14, capsuleWidth - 14)
    );

    setSubBarPos((prev) =>
      prev.left === clampedLeft && prev.caretX === caretX && prev.ready
        ? prev
        : { left: clampedLeft, caretX, ready: true }
    );
  }, [activeTool, showSubBar, besideOutline]);

  useLayoutEffect(() => {
    updateAnchorPosition();
  }, [updateAnchorPosition, visibleSwatches.length]);

  useEffect(() => {
    if (!showSubBar) return;
    const wrapper = toolbarWrapperRef.current;
    const scroller = rowScrollRef.current;
    const ro = wrapper ? new ResizeObserver(updateAnchorPosition) : null;
    if (wrapper && ro) {
      ro.observe(wrapper);
    }
    scroller?.addEventListener("scroll", updateAnchorPosition, { passive: true });
    window.addEventListener("resize", updateAnchorPosition);
    return () => {
      ro?.disconnect();
      scroller?.removeEventListener("scroll", updateAnchorPosition);
      window.removeEventListener("resize", updateAnchorPosition);
    };
  }, [showSubBar, updateAnchorPosition]);

  return (
    <div
      ref={toolbarWrapperRef}
      className="relative z-30 shrink-0 bg-panel-toolbar border-b border-border [container-type:inline-size]"
    >
      {/* Row 1: Primary Tool Strip + Undo/Redo & Paper View Controls */}
      <div
        className="h-9 px-2.5 flex items-center justify-between gap-2"
        role="toolbar"
        aria-label="Notability 风格论文精读标注工具栏"
      >
        {/* Left: Outline Toggle + Tool Buttons */}
        <div ref={rowScrollRef} className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:thin]">
          <Button
            variant="ghost"
            size="xs"
            onClick={onToggleOutline}
            title="展开/收起论文章节目录大纲"
            aria-expanded={outlineOpen}
            className={cn(
              "gap-1 px-1.5 text-[11.5px] font-semibold",
              outlineOpen ? "glass-selected" : "inactive-label"
            )}
          >
            <ListTree className="h-3.5 w-3.5" />
            <span>目录</span>
          </Button>

          <span className="h-4 w-px bg-border mx-0.5" />

          <div className="pdf-tools flex shrink-0 items-center gap-0.5 rounded-md bg-surface-muted p-0.5 border border-border/70">
            {TOOL_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTool === item.key;
              return (
                <button
                  key={item.key}
                  ref={(el) => {
                    toolBtnRefs.current[item.key] = el;
                  }}
                  type="button"
                  onClick={() => {
                    if (isActive && item.key !== "select") {
                      setSubBarCollapsed((prev) => !prev);
                    } else {
                      onSelectTool(item.key);
                    }
                  }}
                  title={
                    isActive && item.key !== "select"
                      ? `${item.label}（再次点击可收起/展开属性浮栏）`
                      : `${item.label} (${item.shortcut})`
                  }
                  aria-label={item.label}
                  aria-pressed={isActive}
                  className={cn(
                    "relative h-6 px-1.5 rounded inline-flex items-center gap-1 text-[11.5px] font-semibold transition-colors",
                    isActive
                      ? "glass-selected"
                      : "inactive-label text-muted-foreground hover:bg-muted hover:text-selected-foreground"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.85} />
                  <span className="pdf-tool-label">{item.shortLabel}</span>
                  {isActive && hasColorOptions && (
                    <span
                      className="h-1.5 w-1.5 rounded-full border border-black/15 shrink-0 ml-0.5"
                      style={{ backgroundColor: activeColor }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Undo/Redo, Hide Markups, Eye-Care Paper Tone */}
        <div className="flex items-center gap-0.5 shrink-0">
          <Button
            variant="ghost"
            size="icon"
            disabled={!canUndo}
            onClick={onUndo}
            title="撤销上一步标注 (Ctrl+Z)"
            className="h-6 w-6"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={!canRedo}
            onClick={onRedo}
            title="重做标注 (Ctrl+Y)"
            className="h-6 w-6"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </Button>

          <span className="h-3.5 w-px bg-border mx-1" />

          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleShowMarkups}
            title={showMarkups ? "暂时隐藏页面标注以查看原图" : "显示页面标注"}
            className={cn(
              "h-6 w-6",
              !showMarkups && "glass-selected"
            )}
          >
            {showMarkups ? (
              <Eye className="h-3.5 w-3.5" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" />
            )}
          </Button>

          <Button
            variant="ghost"
            size="xs"
            onClick={onCyclePaperTone}
            title="切换论文纸张护眼底色（原稿白 / 护眼暖纸 / 夜读深色）"
            className={cn(
              "gap-1 px-1.5 text-[11px] font-semibold",
              paperTone !== "white" ? "glass-selected" : "inactive-label"
            )}
          >
            <Palette className="h-3 w-3" />
            <span className="pdf-tool-label">
              {PAPER_TONE_LABELS[paperTone]}
            </span>
          </Button>
          {translationAction ?? <div role="group" aria-label="阅读模式" className="ml-1 flex rounded-md bg-muted p-0.5">
            {(["原版", "双语", "译文"] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={readingMode === mode}
                onClick={() => onReadingMode(mode)}
                className={cn("rounded px-2 py-1 text-[11px] leading-none transition-colors",
                  readingMode === mode ? "bg-surface text-primary shadow-sm" : "inactive-label text-muted-foreground hover:text-foreground")}>
                {mode}
              </button>
            ))}
          </div>}
        </div>
      </div>

      {/* Contextual Floating Sub-Bar: Dynamically follows the horizontal position of the active tool */}
      {showSubBar && (
        <div
          ref={subCapsuleRef}
          style={{
            left: `${subBarPos.left}px`,
            opacity: subBarPos.ready ? 1 : 0,
          }}
          className="optical-glass absolute top-full mt-1.5 z-30 h-8 max-w-[calc(100%-16px)] px-2.5 rounded-lg flex items-center gap-2.5 text-[11px] whitespace-nowrap transition-[left,opacity] duration-150 ease-out"
          role="region"
          aria-label="当前标注工具属性栏"
        >
          {/* Upward Pointer Caret aligned to the active tool button center */}
          <span
            aria-hidden="true"
            hidden={besideOutline}
            style={{ left: `${subBarPos.caretX}px` }}
            className="pointer-events-none absolute -top-[5px] -translate-x-1/2 h-2.5 w-2.5 rotate-45 border-l border-t border-border bg-surface transition-[left] duration-150 ease-out"
          />

          {activeTool === "hand" && (
            <button
              type="button"
              onClick={onResetView}
              title="恢复 100% 适宽，居中并回到当前页顶部"
              className="inline-flex items-center gap-1.5 rounded px-1.5 py-1 font-semibold text-foreground hover:bg-muted"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              复原视图
            </button>
          )}

          {/* Color Swatches (Highlighter / Underline / Strikethrough / Freehand / Pen / Sticky) */}
          {hasColorOptions && (
            <div
              className="flex items-center gap-1.5"
              aria-label="标注颜色选择"
            >
              {visibleSwatches.map((swatch) => {
                const selected =
                  activeColor.toUpperCase() === swatch.hex.toUpperCase();
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    onClick={() => onSelectColor(swatch.hex)}
                    title={swatch.label}
                    aria-label={swatch.label}
                    className={cn(
                      "h-4 w-4 rounded-full transition-transform border border-black/10",
                      selected
                        ? "scale-110 ring-2 ring-offset-1 ring-primary ring-offset-surface"
                        : "opacity-80 hover:opacity-100 hover:scale-105"
                    )}
                    style={{ backgroundColor: swatch.hex }}
                  />
                );
              })}
            </div>
          )}

          {hasColorOptions && hasStrokeSizeOptions && (
            <span className="h-3.5 w-px bg-border" />
          )}

          {/* Pen / Highlighter Stroke Size Selector */}
          {hasStrokeSizeOptions && (
            <div
              className="inline-flex items-center gap-0.5 rounded-md bg-surface-muted p-0.5 border border-border/80"
              aria-label="笔触大小选择"
            >
              {STROKE_SIZE_OPTIONS.map((opt) => {
                const active = strokeSizeIndex === opt.idx;
                return (
                  <button
                    key={opt.idx}
                    type="button"
                    onClick={() => onSelectStrokeSize(opt.idx)}
                    title={`${opt.label}笔触`}
                    className={cn(
                      "h-5 px-1.5 rounded inline-flex items-center gap-1 transition-colors border",
                      active
                        ? "glass-selected font-semibold"
                        : "border-transparent inactive-label text-muted-foreground hover:bg-muted hover:text-selected-foreground"
                    )}
                  >
                    <span
                      className="rounded-full bg-current shrink-0"
                      style={{ width: opt.dotPx, height: opt.dotPx }}
                    />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Eraser Size Selector ("橡皮应出现大小") */}
          {isEraser && (
            <div
              className="inline-flex items-center gap-0.5 rounded-md bg-surface-muted p-0.5 border border-border/80"
              aria-label="橡皮擦大小选择"
            >
              {ERASER_SIZE_OPTIONS.map((opt) => {
                const active = eraserSizeIndex === opt.idx;
                return (
                  <button
                    key={opt.idx}
                    type="button"
                    onClick={() => onSelectEraserSize(opt.idx)}
                    title={opt.desc}
                    className={cn(
                      "h-5 px-2 rounded inline-flex items-center gap-1.5 transition-colors border",
                      active
                        ? "glass-selected font-semibold"
                        : "border-transparent inactive-label text-muted-foreground hover:bg-muted hover:text-selected-foreground"
                    )}
                  >
                    <span
                      className="rounded-full border-[1.5px] border-current bg-background/60 shrink-0"
                      style={{ width: opt.ringPx, height: opt.ringPx }}
                    />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

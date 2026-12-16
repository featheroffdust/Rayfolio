import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Maximize2,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface PdfToolbarProps {
  hasDocument: boolean;
  currentPage: number;
  totalPages: number;
  zoomPercent: number;
  fitWidth: boolean;
  searchText: string;
  searchMatchCount: number;
  activeSearchMatchIndex: number;
  isSearchingPdf: boolean;
  onPageJump: (page: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onToggleFitWidth: () => void;
  onSearchTextChange: (q: string) => void;
  onStepSearchMatch: (delta: 1 | -1) => void;
}

export function PdfToolbar({
  hasDocument,
  currentPage,
  totalPages,
  zoomPercent,
  fitWidth,
  searchText,
  searchMatchCount,
  activeSearchMatchIndex,
  isSearchingPdf,
  onPageJump,
  onZoomIn,
  onZoomOut,
  onToggleFitWidth,
  onSearchTextChange,
  onStepSearchMatch,
}: PdfToolbarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [pageInput, setPageInput] = useState("");

  const handlePageSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasDocument || totalPages <= 0) return;
    const parsed = Number.parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      const clamped = Math.min(Math.max(1, parsed), totalPages);
      onPageJump(clamped);
    }
    setPageInput("");
  };

  return (
    <div className="flex items-center gap-1 shrink-0">
      {/* Page Navigation */}
      <div className="flex items-center gap-0.5 pr-1.5 border-r border-border">
        <Button
          variant="ghost"
          size="icon"
          disabled={!hasDocument || currentPage <= 1}
          onClick={() => onPageJump(currentPage - 1)}
          title={hasDocument ? "上一页" : "打开 PDF 后可翻页"}
          className="h-6 w-6"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </Button>

        <form onSubmit={handlePageSubmit} className="flex items-center gap-1">
          <input
            type="text"
            inputMode="numeric"
            disabled={!hasDocument}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            placeholder={hasDocument ? String(currentPage) : "-"}
            title={hasDocument ? "输入页码按回车跳转" : "未打开 PDF"}
            aria-label="页码输入"
            className="w-9 h-6 rounded border border-border bg-surface text-center font-mono text-[11px] text-foreground placeholder:text-foreground disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-ring"
          />
          <span className="text-[11px] font-mono text-subtle-foreground">
            / {hasDocument && totalPages > 0 ? totalPages : "-"}
          </span>
        </form>

        <Button
          variant="ghost"
          size="icon"
          disabled={!hasDocument || currentPage >= totalPages}
          onClick={() => onPageJump(currentPage + 1)}
          title={hasDocument ? "下一页" : "打开 PDF 后可翻页"}
          className="h-6 w-6"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Zoom & Fit-Width Controls */}
      <div className="flex items-center gap-0.5 pr-1.5 border-r border-border">
        <Button
          variant="ghost"
          size="icon"
          disabled={!hasDocument}
          onClick={onZoomOut}
          title="缩小"
          className="h-6 w-6"
        >
          <ZoomOut className="h-3.5 w-3.5" />
        </Button>
        <span className="min-w-[40px] text-center font-mono text-[11px] text-muted-foreground">
          {zoomPercent}%
        </span>
        <Button
          variant="ghost"
          size="icon"
          disabled={!hasDocument}
          onClick={onZoomIn}
          title="放大"
          className="h-6 w-6"
        >
          <ZoomIn className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={!hasDocument}
          onClick={onToggleFitWidth}
          aria-pressed={hasDocument && fitWidth}
          title={fitWidth ? "当前已适应宽度（点击重置为标准宽度）" : "适应阅读区宽度"}
          className={cn(
            "h-6 w-6",
            hasDocument && fitWidth && "glass-selected"
          )}
        >
          <Maximize2 className="h-3 w-3" />
        </Button>
      </div>

      {/* In-PDF Full-Text Search */}
      {searchOpen ? (
        <div className="flex items-center gap-1 rounded border border-border bg-surface px-1.5 h-6">
          <Search className="h-3 w-3 text-muted-foreground shrink-0" />
          <input
            type="text"
            value={searchText}
            onChange={(e) => onSearchTextChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && searchMatchCount > 0) {
                e.preventDefault();
                onStepSearchMatch(e.shiftKey ? -1 : 1);
              }
            }}
            placeholder={hasDocument ? "搜索 PDF 原文..." : "打开论文后可搜索"}
            disabled={!hasDocument}
            autoFocus
            className="w-28 bg-transparent text-[11px] text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
          />
          {searchText.trim().length > 0 && (
            <span className="font-mono text-[10px] text-muted-foreground whitespace-nowrap">
              {isSearchingPdf
                ? "..."
                : searchMatchCount > 0
                  ? `${activeSearchMatchIndex + 1}/${searchMatchCount}`
                  : "0/0"}
            </span>
          )}
          {searchMatchCount > 0 && (
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => onStepSearchMatch(-1)}
                className="p-0.5 text-muted-foreground hover:text-foreground"
                title="上一处匹配"
              >
                <ChevronUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onStepSearchMatch(1)}
                className="p-0.5 text-muted-foreground hover:text-foreground"
                title="下一处匹配"
              >
                <ChevronDown className="h-3 w-3" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              onSearchTextChange("");
              setSearchOpen(false);
            }}
            className="text-muted-foreground hover:text-foreground"
            title="关闭原文搜索"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <Button
          variant="ghost"
          size="icon"
          disabled={!hasDocument}
          onClick={() => setSearchOpen(true)}
          title="在 PDF 原文中搜索关键词"
          className="h-6 w-6"
        >
          <Search className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

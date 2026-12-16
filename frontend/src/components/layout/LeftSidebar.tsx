import {
  AlertCircle,
  ChevronRight,
  FileText,
  FlaskConical,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitMerge,
  Library,
  Loader2,
  PanelLeftClose,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { PaperFolder } from "@/services/api";
import type { PaperItem, WorkspaceNavSection } from "@/types/workbench";
import { PaperFolderDialog, type FolderAction } from "./PaperFolderDialog";

interface LeftSidebarProps {
  activeSection: WorkspaceNavSection;
  onSelectSection: (section: WorkspaceNavSection) => void;
  papers: PaperItem[];
  activePaperId: string | null;
  isLoadingPapers: boolean;
  isUploading: boolean;
  apiError: string | null;
  onRetryLoad: () => void;
  onSelectPaper: (paperId: string) => void;
  onRemovePaper: (paperId: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onImportFiles: (files: FileList, folderName?: string) => void;
  folders?: PaperFolder[];
  folderError: boolean;
  onReloadFolders: () => void;
  onFoldersChange: (folders: PaperFolder[]) => void;
  onCollapse: () => void;
  statusNotice: string | null;
  onDismissNotice: () => void;
}

const NAV_ITEMS: Array<{
  key: WorkspaceNavSection;
  label: string;
  icon: typeof Folder;
}> = [
  { key: "my-research", label: "我的研究", icon: Folder },
  { key: "library", label: "文献库", icon: Library },
  { key: "notes", label: "研究笔记", icon: FileText },
  { key: "method-fusion", label: "方法融合", icon: GitMerge },
  { key: "experiments", label: "实验中心", icon: FlaskConical },
];

const paperActionClass =
  "shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-selected-foreground group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100";
const paperHeaderActionClass =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

export function LeftSidebar({
  activeSection,
  onSelectSection,
  papers,
  activePaperId,
  isLoadingPapers,
  isUploading,
  apiError,
  onRetryLoad,
  onSelectPaper,
  onRemovePaper,
  searchQuery,
  onSearchChange,
  onImportFiles,
  folders,
  folderError,
  onReloadFolders,
  onFoldersChange,
  onCollapse,
  statusNotice,
  onDismissNotice,
}: LeftSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const directoryInputRef = useRef<HTMLInputElement>(null);
  const [importOptionsOpen, setImportOptionsOpen] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [folderAction, setFolderAction] = useState<FolderAction | null>(null);
  const searching = Boolean(searchQuery.trim());

  const filteredPapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return papers;
    return papers.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.fileName.toLowerCase().includes(q) ||
        (p.authors ?? "").toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [papers, searchQuery]);

  const { folderPapers, unfiledPapers, folderCounts } = useMemo(() => {
    const byPaper = new Map(folders?.flatMap((folder) =>
      folder.paperIds.map((id) => [id, folder.id] as const)));
    const counts = new Map<string, number>();
    for (const paper of papers) {
      const folderId = byPaper.get(paper.id);
      if (folderId) counts.set(folderId, (counts.get(folderId) ?? 0) + 1);
    }
    const grouped = new Map<string, PaperItem[]>();
    const unfiled: PaperItem[] = [];
    for (const paper of filteredPapers) {
      const folderId = byPaper.get(paper.id);
      if (!folderId) {
        unfiled.push(paper);
      } else {
        if (!grouped.has(folderId)) grouped.set(folderId, []);
        grouped.get(folderId)!.push(paper);
      }
    }
    return { folderPapers: grouped, unfiledPapers: unfiled, folderCounts: counts };
  }, [folders, papers, filteredPapers]);

  function setFolderCollapsed(folderId: string, collapsed: boolean) {
    setCollapsedFolders((previous) => {
      const next = new Set(previous);
      if (collapsed) next.add(folderId);
      else next.delete(folderId);
      return next;
    });
  }

  function renderPaper(paper: PaperItem, folderId: string | null) {
    const isSelected = paper.id === activePaperId;
    return (
      <div
        key={paper.id}
        className={cn(
          "group relative rounded-md px-2 py-1.5 transition-colors border",
          isSelected
            ? "glass-selected"
            : "border-transparent inactive-label text-muted-foreground hover:bg-muted/80 hover:text-selected-foreground"
        )}
      >
        <div className="flex items-start justify-between gap-1">
          <button
            type="button"
            onClick={() => onSelectPaper(paper.id)}
            aria-current={isSelected ? "page" : undefined}
            className="flex-1 min-w-0 text-left"
            title={`${paper.title}\n文件：${paper.fileName}`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <FileText
                className="h-3.5 w-3.5 shrink-0"
              />
              <span
                className={cn(
                  "truncate text-xs",
                  isSelected && "font-semibold"
                )}
              >
                {paper.fileName}
              </span>
            </div>
            <div className="pl-5 flex items-center justify-between gap-1 mt-0.5">
              <span className="truncate text-[11px] text-muted-foreground">
                {paper.title}
              </span>
              <span className="shrink-0 inline-flex items-center gap-1 font-mono text-[10px] text-subtle-foreground">
                {paper.indexStatus === "ready" && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                    title={`BGE-M3 向量索引已就绪 (${paper.chunkCount ?? 0} 片段)`}
                  />
                )}
                {paper.indexStatus === "indexing" && (
                  <Loader2
                    className="h-2.5 w-2.5 animate-spin text-primary"
                    aria-label="索引构建中"
                  />
                )}
                {paper.pageCount > 0 && (
                  <span>{paper.pageCount}p</span>
                )}
              </span>
            </div>
          </button>

          {folders?.length ? (
            <button type="button" title="移动到文件夹" aria-label={`移动 ${paper.fileName}`}
              onClick={() => setFolderAction({ kind: "move", paper, folderId })}
              className={cn(paperActionClass, "opacity-100")}>
              <FolderInput className="h-3 w-3" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onRemovePaper(paper.id)}
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 rounded p-0.5 text-muted-foreground hover:text-red-600 transition-opacity shrink-0 mt-0.5"
            title="从文献列表中移除"
            aria-label={`移除 ${paper.fileName}`}
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>
    );  }

  return (
    <aside className="sidebar-left h-full w-full flex flex-col bg-panel-sidebar overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onImportFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />
      <input ref={directoryInputRef} type="file" {...{ webkitdirectory: "" }} multiple className="hidden"
        onChange={(event) => {
          const files = event.currentTarget.files;
          if (files?.length) {
            const path = files[0].webkitRelativePath ?? "";
            onImportFiles(files, path.includes("/") ? path.split("/")[0].trim() : "");
          }
          event.currentTarget.value = "";
        }} />

      <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-4">
        {/* WORKSPACE Section */}
        <section>
          <div className="flex items-center justify-between px-1.5 mb-1.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-selected-foreground">
              WORKSPACE
            </span>
            <button
              type="button"
              onClick={onCollapse}
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              title="折叠左侧栏"
              aria-label="折叠左侧栏"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>

          <nav className="space-y-0.5" aria-label="工作台导航">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onSelectSection(item.key)}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "w-full flex items-center justify-between rounded-md px-2 py-1.5 text-[12.5px] transition-colors border",
                    isActive
                      ? "glass-selected font-semibold"
                      : "border-transparent font-medium inactive-label text-muted-foreground hover:bg-muted/70 hover:text-selected-foreground"
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={isActive ? 2 : 1.75}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          {statusNotice && (
            <div className="mt-2 rounded-md border border-border bg-surface p-2 text-[11px] text-muted-foreground leading-relaxed">
              <div className="flex items-start justify-between gap-1.5">
                <span>{statusNotice}</span>
                <button
                  type="button"
                  onClick={onDismissNotice}
                  className="text-muted-foreground hover:text-foreground shrink-0"
                  aria-label="关闭提示"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </section>

        <div className="border-t border-border" />

        {folders && folderAction && (
          <PaperFolderDialog action={folderAction} folders={folders}
            onClose={() => setFolderAction(null)}
            onSaved={(items, revealId) => {
              onFoldersChange(items);
              if (revealId) setFolderCollapsed(revealId, false);
              setFolderAction(null);
            }}
          />
        )}

        {/* PAPERS Section */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-1 px-1.5">
            <span className="whitespace-nowrap text-[10.5px] font-bold uppercase tracking-wider text-selected-foreground">
              PAPERS {papers.length > 0 ? `(${papers.length})` : ""}
            </span>
            <div className="flex shrink-0 items-center">
              <button type="button" disabled={!folders} className={paperHeaderActionClass}
                title="新建文献文件夹" aria-label="新建文献文件夹"
                onClick={() => setFolderAction({ kind: "create" })}>
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button type="button" disabled={isUploading} className={paperHeaderActionClass}
                title={isUploading ? "正在导入…" : "导入论文"}
                aria-label={isUploading ? "正在导入论文" : "导入论文"}
                aria-expanded={importOptionsOpen}
                onClick={() => setImportOptionsOpen((open) => !open)}>
                {isUploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {importOptionsOpen && (
            <div className="space-y-0.5 rounded-md border border-border bg-surface p-1"
              onKeyDown={(event) => { if (event.key === "Escape") setImportOptionsOpen(false); }}>
              <Button variant="ghost" size="xs" type="button" className="w-full justify-start"
                onClick={() => {
                  setImportOptionsOpen(false);
                  fileInputRef.current?.click();
                }}>
                <FileText className="h-3.5 w-3.5 shrink-0" />导入 PDF
              </Button>
              <Button variant="ghost" size="xs" type="button" className="w-full justify-start"
                onClick={() => {
                  setImportOptionsOpen(false);
                  directoryInputRef.current?.click();
                }}>
                <Folder className="h-3.5 w-3.5 shrink-0" />导入文件夹
              </Button>
            </div>
          )}

          {folderError && (
            <div className="flex items-center justify-between gap-1 px-1 text-[11px] text-muted-foreground">
              <span>文件夹加载失败</span>
              <button type="button" className="text-primary" onClick={onReloadFolders}>重试</button>
            </div>
          )}

          {/* Literature Search Input */}
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索论文标题或文件名..."
              className="w-full h-7 rounded-md border border-input bg-surface pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                aria-label="清空搜索"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Papers List States: Error / Loading / Empty / Real List */}
          {apiError ? (
            <div className="rounded-md border border-red-300/70 bg-surface p-2.5 space-y-2 text-[11px]">
              <div className="flex items-center gap-1.5 text-red-600 font-medium">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>文献服务连接失败</span>
              </div>
              <p className="text-muted-foreground break-words">{apiError}</p>
              <Button
                variant="outline"
                size="xs"
                onClick={onRetryLoad}
                className="w-full"
              >
                <RefreshCw className="h-3 w-3" />
                重试连接
              </Button>
            </div>
          ) : isLoadingPapers ? (
            <div className="py-6 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              <span>正在同步本地文献库...</span>
            </div>
          ) : papers.length === 0 && !folders?.length ? (
            <div className="rounded-md border border-dashed border-border bg-surface/60 px-2.5 py-3 text-center space-y-2">
              <div className="text-[11.5px] font-medium text-foreground/80">
                文献库为空
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                尚未导入任何 PDF 论文，点击下方按钮从本地导入真实 PDF 文档。
              </p>
              <Button
                variant="outline"
                size="xs"
                disabled={isUploading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full"
              >
                <Upload className="h-3 w-3" />
                导入论文 PDF
              </Button>
            </div>
          ) : filteredPapers.length === 0 && searching ? (
            <div className="px-2 py-3 text-center text-[11.5px] text-muted-foreground">
              未找到匹配“{searchQuery}”的论文
            </div>
          ) : (
            <div className="space-y-1">
              {folders?.map((folder) => {
                const items = folderPapers.get(folder.id) ?? [];
                if (searching && items.length === 0) return null;
                const expanded = searching || !collapsedFolders.has(folder.id);
                const FolderIcon = expanded ? FolderOpen : Folder;
                return (
                  <div key={folder.id} className="space-y-0.5">
                    <div className="group flex items-center gap-0.5 rounded-md px-1 hover:bg-muted/60">
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs"
                        aria-expanded={expanded} disabled={searching} title={folder.name}
                        onClick={() => setFolderCollapsed(folder.id, expanded)}>
                        <ChevronRight className={cn("h-3 w-3 shrink-0 text-muted-foreground", expanded && "rotate-90")} />
                        <FolderIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
                        <span className="truncate font-medium">{folder.name}</span>
                        <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{folderCounts.get(folder.id) ?? 0}</span>
                      </button>
                      <button type="button" className={paperActionClass} title="重命名"
                        aria-label={`重命名 ${folder.name}`} onClick={() => setFolderAction({ kind: "rename", folder })}>
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button type="button" className={cn(paperActionClass, "hover:text-red-600")} title="删除文件夹"
                        aria-label={`删除文件夹 ${folder.name}`} onClick={() => setFolderAction({ kind: "delete", folder })}>
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    {expanded && items.length > 0 && (
                      <div className="ml-2.5 space-y-0.5 border-l border-border pl-1.5">
                        {items.map((paper) => renderPaper(paper, folder.id))}
                      </div>
                    )}
                  </div>
                );
              })}
              {!!folders?.length && unfiledPapers.length > 0 && (
                <div className="px-2 pt-1 text-[10.5px] font-medium text-muted-foreground">未归类</div>
              )}
              {unfiledPapers.map((paper) => renderPaper(paper, null))}
            </div>
          )}
        </section>

        <div className="border-t border-border" />

        {/* RECENT EXPERIMENTS Section */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-1.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-selected-foreground">
              RECENT EXPERIMENTS
            </span>
            <Badge variant="outline" className="text-[10px] shrink-0 text-disabled-foreground">
              MCP
            </Badge>
          </div>
          <div className="px-1.5 text-[11px] text-subtle-foreground leading-relaxed">
            打开底部实验控制台，查看当前论文各批次的日志、指标和图表。
          </div>
        </section>
      </div>
    </aside>
  );
}

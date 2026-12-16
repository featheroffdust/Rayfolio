import { FileText, FolderOpen, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { PaperFolder } from "@/services/api";
import type { PaperItem } from "@/types/workbench";

interface Props {
  papers: PaperItem[];
  folders: PaperFolder[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpenPaper: (paperId: string) => void;
}

export function LibraryWorkspace({ papers, folders, loading, error, onRetry, onOpenPaper }: Props) {
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState("");
  const folder = folders.find((item) => item.id === selection);
  const folderFilter = selection === "unfiled" ? selection : folder?.id ?? "";

  const rows = useMemo(() => {
    const folderByPaper = new Map(folders.flatMap((item) =>
      item.paperIds.map((paperId) => [paperId, item] as const)));
    const term = query.trim().toLowerCase();
    return papers.flatMap((paper) => {
      const group = folderByPaper.get(paper.id);
      if (folderFilter === "unfiled" && group) return [];
      if (folderFilter && folderFilter !== "unfiled" && group?.id !== folderFilter) return [];
      const matches = [paper.title, paper.fileName, paper.authors, ...paper.tags, group?.name]
        .some((value) => value?.toLowerCase().includes(term));
      return matches ? [{ paper, group }] : [];
    });
  }, [folders, papers, query, folderFilter]);

  return (
    <section aria-labelledby="library-title" className="flex h-full min-h-0 flex-col bg-panel-inspector">
      <header className="space-y-3 border-b border-border bg-panel-toolbar px-4 py-3 sm:px-6">
        <div className="flex items-baseline justify-between gap-3">
          <h1 id="library-title" className="text-base font-semibold">文献库</h1>
          <span className="shrink-0 text-xs text-muted-foreground">{rows.length} / {papers.length} 篇</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-[10rem] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
              aria-label="搜索文献库" placeholder="搜索标题、作者或文件名"
              className="h-8 w-full rounded-md border border-input bg-surface pl-8 pr-2 text-xs" />
          </label>
          <select aria-label="按文献文件夹筛选" value={folderFilter}
            onChange={(event) => setSelection(event.target.value)}
            className="h-8 max-w-full rounded-md border border-input bg-surface px-2 text-xs">
            <option value="">全部文献</option>
            {folders.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            <option value="unfiled">未归类</option>
          </select>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {error ? (
          <div role="status" className="space-y-2 text-xs">
            <p className="text-muted-foreground">暂时无法加载文献库。</p>
            <Button type="button" variant="outline" size="xs" onClick={onRetry}>重试</Button>
          </div>
        ) : loading ? (
          <p role="status" className="text-xs text-muted-foreground">正在加载文献…</p>
        ) : rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {papers.length === 0 ? "在左侧 Papers 中导入 PDF 或文件夹后，文献会显示在这里。" : "没有符合筛选条件的论文。"}
          </p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-md border border-border bg-surface">
            {rows.map(({ paper, group }) => (
              <li key={paper.id}>
                <button type="button" onClick={() => onOpenPaper(paper.id)}
                  className="flex w-full items-start gap-2.5 px-3 py-3 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring">
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block break-words text-sm font-medium">{paper.title}</span>
                    <span className="block truncate text-xs text-muted-foreground" title={paper.fileName}>
                      {paper.fileName}{paper.authors ? ` · ${paper.authors}` : ""}
                    </span>
                  </span>
                  {group && (
                    <span title={group.name} className="flex max-w-[30%] items-center gap-1 text-xs text-muted-foreground">
                      <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{group.name}</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

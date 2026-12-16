import {
  ChevronDown,
  ChevronUp,
  TerminalSquare,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { ConsoleTabKey } from "@/types/workbench";

interface Results {
  runs: { id: string; target: string; created_at: string }[];
  selected: string | null;
  events: {
    id: number; label: string; created_at: string;
    kind: "metrics" | "chart" | "log"; metrics: Record<string, number>;
  }[];
}

interface ExperimentConsoleProps {
  paperId?: string;
  collapsed: boolean;
  height: number;
  onToggleCollapse: () => void;
}

export function ExperimentConsole({
  paperId,
  collapsed,
  height,
  onToggleCollapse,
}: ExperimentConsoleProps) {
  const [activeTab, setActiveTab] = useState<ConsoleTabKey>("logs");

  const [run, setRun] = useState("");
  const [data, setData] = useState<Results>();
  const [failed, setFailed] = useState(false);
  const base = paperId ? `/api/papers/${encodeURIComponent(paperId)}/experiments` : "";
  useEffect(() => {
    if (!base) return;
    const abort = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const response = await fetch(run ? base + "?run=" + encodeURIComponent(run) : base,
          { signal: abort.signal });
        if (!response.ok) throw new Error();
        const result: Results = await response.json();
        if (!abort.signal.aborted) {
          setData(result);
          setFailed(false);
        }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      } finally {
        if (!abort.signal.aborted) timer = window.setTimeout(refresh, collapsed ? 12000 : 3000);
      }
    }
    void refresh();
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [base, run, collapsed]);

  const events = data?.events ?? [];
  const metrics = events.filter(e => e.kind === "metrics");
  const charts = events.filter(e => e.kind === "chart");
  const keys = [...new Set(metrics.flatMap(e => Object.keys(e.metrics)))];
  const status = !paperId ? "请先打开论文" : failed ? "读取失败，正在重试" : !data ? "正在读取实验记录…" :
    !data.selected ? "请在 Research Agent 中交付实验方案" :
    !events.length ? "已交付方案，等待 Agent 回填" : `${metrics.length} 组指标 · ${charts.length} 张图表`;

  return (
    <section
      style={{ height: collapsed ? 26 : height }}
      className="bottom-statusbar shrink-0 bg-panel-console flex flex-col overflow-hidden"
      aria-label="底部实验控制台"
    >
      {/* Console Header Bar (doubles as compact 26px single-line status bar when collapsed) */}
      <div
        className={cn(
          "shrink-0 px-3 flex items-center justify-between bg-panel-header/75",
          collapsed ? "h-[26px]" : "h-[28px] border-b border-border/70"
        )}
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="inline-flex items-center gap-1.5 text-xs font-semibold inactive-label text-foreground hover:text-primary transition-colors shrink-0"
            title={collapsed ? "展开实验控制台" : "折叠实验控制台"}
          >
            <TerminalSquare className="h-3.5 w-3.5 text-muted-foreground" />
            <span>实验控制台</span>
          </button>

          <div className="flex items-center gap-1 text-xs shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveTab("logs");
                if (collapsed) onToggleCollapse();
              }}
              className={cn(
                "rounded px-2 py-0.5 transition-colors font-semibold",
                activeTab === "logs" && !collapsed
                  ? "glass-selected"
                  : "inactive-label text-muted-foreground hover:text-selected-foreground"
              )}
            >
              运行日志
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("charts");
                if (collapsed) onToggleCollapse();
              }}
              className={cn(
                "rounded px-2 py-0.5 transition-colors font-semibold",
                activeTab === "charts" && !collapsed
                  ? "glass-selected"
                  : "inactive-label text-muted-foreground hover:text-selected-foreground"
              )}
            >
              结果图表
            </button>
          </div>

          {collapsed && (
            <span className="hidden md:inline-block text-[11px] font-mono text-muted-foreground truncate border-l border-border pl-3">
              {status}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Badge variant="outline" className="text-[10px] py-0 h-4 text-disabled-foreground">
            MCP · {failed ? "读取失败" : events.length ? "已有回填" : "暂无回填"}
          </Badge>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-selected-foreground transition-colors"
            title={collapsed ? "展开实验控制台" : "收起实验控制台"}
            aria-label={collapsed ? "展开实验控制台" : "收起实验控制台"}
          >
            {collapsed ? (
              <>
                <span className="text-[10.5px]">展开</span>
                <ChevronUp className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                <span className="text-[10.5px]">收起</span>
                <ChevronDown className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Expanded Body */}
      {!collapsed && (
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-2.5 text-xs">
          {!!data?.runs.length && (
            <div className="mb-2 flex items-center gap-3">
              <select aria-label="交付批次" value={run} className="rounded border bg-surface px-2 py-1"
                onChange={e => { setRun(e.target.value); setData(undefined); }}>
                <option value="">跟随最新交付</option>
                {data.runs.map(r => <option key={r.id} value={r.id}>
                  {r.target} · {new Date(r.created_at).toLocaleString()} · {r.id.slice(0, 6)}
                </option>)}
              </select>
              <span className="text-muted-foreground">{status}</span>
            </div>
          )}
          {!data?.runs.length ? <p>{status}</p> : activeTab === "logs" ? (
            <div className="font-mono text-[11.5px] space-y-1">
              {events.map(e => <div key={e.id} className="break-words">
                <time className="mr-2 text-muted-foreground">{new Date(e.created_at).toLocaleTimeString()}</time>
                {e.kind === "chart" ? "图表 · " : e.kind === "metrics" ? "指标 · " : ""}{e.label}
              </div>)}
            </div>
          ) : (
            <>
              {!metrics.length && !charts.length && <p>等待 Agent 提交实测指标或 PNG 图表。</p>}
              {!!metrics.length && <div className="overflow-x-auto">
                <table className="w-full text-right tabular-nums">
                  <thead className="bg-muted"><tr><th className="p-2 text-left">方法 / 数据集</th>
                    {keys.map(k => <th className="px-2" key={k}>{k}</th>)}</tr></thead>
                  <tbody>{metrics.map(e => <tr key={e.id} className="border-b">
                    <td className="p-2 text-left">{e.label}</td>
                    {keys.map(k => <td className="px-2" key={k}>{Object.prototype.hasOwnProperty.call(e.metrics, k) ? e.metrics[k] : "—"}</td>)}
                  </tr>)}</tbody>
                </table>
              </div>}
              <div className="mt-2 flex flex-wrap gap-3">
                {charts.map(e => <a key={e.id} target="_blank" rel="noreferrer"
                  href={base + "/charts/" + e.id} className="rounded border bg-surface p-2">
                  <img loading="lazy" alt={e.label} className="mb-1 max-h-48" src={base + "/charts/" + e.id} />
                  {e.label}
                </a>)}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

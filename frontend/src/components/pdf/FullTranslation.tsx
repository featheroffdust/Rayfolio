import { useEffect, useRef, useState } from "react";
import { Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchPaperBlocks, translatePaperPage, type PaperBlock } from "@/services/api";
import type { PaperItem } from "@/types/workbench";
import "./fullTranslation.css";

type Plan = {
  id: string;
  title: string;
  model?: string;
  totalPages: number;
  totalBlocks: number;
  missingCounts: Map<number, number>;
  queue: number[];
  results: Map<number, PaperBlock[]>;
  tokens: number;
};

type Job = Plan & {
  concurrency: number;
  resumeAt?: number;
  status: "running" | "paused" | "failed" | "done";
  failures: number[];
  lastError?: string;
};

function planTranslation(paper: PaperItem, blocks: PaperBlock[], model?: string): Plan {
  const pages = new Map<number, PaperBlock[]>();
  for (const block of blocks) {
    if (!pages.has(block.page_num)) pages.set(block.page_num, []);
    pages.get(block.page_num)!.push(block);
  }
  const valid = blocks.filter(b => b.block_type !== "formula_or_noise");
  const missing = valid.filter(b => !b.translated_text?.trim());
  const missingCounts = new Map<number, number>();
  for (const b of missing) missingCounts.set(b.page_num, (missingCounts.get(b.page_num) ?? 0) + 1);
  const queue = [...missingCounts.keys()].sort((a, b) => a - b);
  // Approximate English input + Chinese output, two JSON envelopes and per-page instructions.
  const tokens = missing.reduce((sum, b) =>
    sum + b.text.length * 0.7 + 26, queue.length * 240);
  return {
    id: paper.id, title: paper.title, model, queue, results: pages,
    totalPages: pages.size, totalBlocks: valid.length,
    missingCounts, tokens: Math.ceil(tokens),
  };
}

function ConfirmTranslation({ paper, model, close, start }: {
  paper: PaperItem;
  model?: string;
  close: () => void;
  start: (plan: Plan) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<Plan>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const modal = dialog.current!;
    modal.showModal();
    fetchPaperBlocks(paper.id, abort.signal).then(blocks => {
      if (abort.signal.aborted) return;
      const plan = planTranslation(paper, blocks, model);
      if (plan.totalBlocks && !plan.queue.length) start(plan);
      else setPlan(plan);
    }).catch(err => {
      if (!abort.signal.aborted) setError(err.message);
    });
    return () => { abort.abort(); modal.close(); };
  }, [paper.id]); // The model is pinned to the confirmation shown.

  return <dialog ref={dialog} onCancel={close} aria-labelledby="full-translation-title"
    className="m-auto w-[390px] max-w-[92vw] rounded-xl border border-border bg-surface p-5 text-foreground shadow-xl backdrop:bg-black/30">
    <h2 id="full-translation-title" className="text-base font-semibold">确认全文翻译</h2>
    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{paper.title}</p>
    {plan ? <>
      <dl className="my-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg bg-muted p-3 text-xs [&>dd]:text-right [&>dd]:font-medium">
        <dt>论文总页数</dt><dd>{plan.totalPages} 页</dd>
        <dt>已缓存或无需翻译</dt><dd>{plan.totalPages - plan.queue.length} 页</dd>
        <dt>待翻译</dt><dd>{plan.queue.length} 页 · {[...plan.missingCounts.values()].reduce((a,b) => a+b, 0)} 个区块</dd>
        <dt>预计输入与输出</dt><dd>约 {plan.tokens.toLocaleString()} Token</dd>
        <dt>翻译模型</dt><dd className="break-all">{plan.model || "后端默认模型"}</dd>
      </dl>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {!plan.totalBlocks ? "没有可翻译的文本。" : !plan.queue.length ? "全文已翻译，直接使用缓存即可。" :
          "仅将未缓存的段落发送给模型，实际用量以服务商计费为准。切换论文可继续翻译，关闭或刷新后可重新确认续译。暂停或取消后，已提交的页面仍可能计费。"}
      </p>
    </> : <p className="my-5 text-sm">{error || "正在检查翻译缓存…"}</p>}
    <div className="mt-5 flex justify-end gap-2">
      <Button variant="outline" onClick={close}>{plan && !plan.queue.length ? "关闭" : "取消"}</Button>
      {plan && plan.queue.length > 0 && <Button onClick={() => start(plan)}>确认全文翻译</Button>}
    </div>
  </dialog>;
}

function ProgressIcon({ percent }: { percent: number }) {
  return <span className="translation-marker" style={{ left: percent + "%" }} aria-hidden="true">
    <span className="translation-dove">
      <svg className="dove-back" viewBox="0 0 24 24">
        <path fill="#e2edff" d="M10 14Q10 8 16 3Q17 9 14 14Z" />
      </svg>
      <svg viewBox="0 0 24 24">
        <path d="M1 13L7 14Q11 15 15 10C17 7 20 8 21 10L23 11L20 12Q16 19 9 17L3 20L5 16Z" />
        <circle cx="18.7" cy="10.5" r=".8" fill="#345583" stroke="none" />
      </svg>
      <svg className="dove-wing" viewBox="0 0 24 24">
        <path d="M14 14Q13 7 3 3Q4 8 7 10L5 10Q7 15 12 15" />
      </svg>
    </span>
    <svg className="translation-star" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 1C13.5 9 15 10.5 23 12C15 13.5 13.5 15 12 23C10.5 15 9 13.5 1 12C9 10.5 10.5 9 12 1Z" />
    </svg>
  </span>;
}

export function useFullTranslation(paper: PaperItem | null, model?: string) {
  const [confirm, setConfirm] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const active = job && job.id === paper?.id ? job : null;
  const [cached, setCached] = useState<Plan | null>(null);
  const inFlight = useRef(new Map<number, AbortController>());
  const results = cached?.id === paper?.id ? cached?.results : undefined;

  useEffect(() => {
    setConfirm(false);
    if (!paper) return;
    const abort = new AbortController();
    fetchPaperBlocks(paper.id, abort.signal, true).then(blocks => {
      if (!blocks.length || abort.signal.aborted) return;
      const plan = planTranslation(paper, blocks);
      if (plan.totalBlocks && !plan.queue.length) setCached(plan);
    }).catch(() => { /* Explicit translation still checks the cache on demand. */ });
    return () => abort.abort();
  }, [paper?.id]);

  function cancelRequests() {
    for (const controller of inFlight.current.values()) controller.abort();
    inFlight.current.clear();
  }

  useEffect(() => cancelRequests, []);

  // Reserve pages synchronously. Pausing drains existing requests but starts no new ones.
  useEffect(() => {
    if (!job || job.status !== "running") return;
    if (job.resumeAt && job.resumeAt > Date.now()) {
      const timer = window.setTimeout(() => setJob(prev => prev && ({ ...prev, resumeAt: undefined })),
        job.resumeAt - Date.now());
      return () => window.clearTimeout(timer);
    }
    for (const page of job.queue) {
      if (inFlight.current.size >= job.concurrency) break;
      if (inFlight.current.has(page)) continue;
      const controller = new AbortController();
      inFlight.current.set(page, controller);
      const timer = window.setTimeout(() => controller.abort(), 180000);
      function finish(blocks?: PaperBlock[], error?: string, limited = false) {
        window.clearTimeout(timer);
        if (inFlight.current.get(page) !== controller) return;
        inFlight.current.delete(page);
        setJob(prev => {
          if (!prev || prev.id !== job?.id || !prev.queue.includes(page)) return prev;
          const failures = blocks ? prev.failures : [...prev.failures, page];
          const queue = prev.queue.filter(n => n !== page);
          return {
            ...prev, failures, queue,
            concurrency: limited ? Math.max(1, prev.concurrency - 1) : prev.concurrency,
            resumeAt: limited ? Date.now() + 15000 : prev.resumeAt,
            status: queue.length ? prev.status : failures.length ? "failed" : "done",
            lastError: error ?? prev.lastError,
            results: blocks ? new Map(prev.results).set(page, blocks) : prev.results,
          };
        });
      }
      translatePaperPage(job.id, page, controller.signal, job.model).then(blocks => {
        const expected = job.results.get(page)!;
        if (blocks.length !== expected.length || blocks.some((b, i) =>
          b.id !== expected[i].id || (b.block_type !== "formula_or_noise" && !b.translated_text?.trim())
        )) finish(undefined, "本页译文不完整");
        else finish(blocks);
      }, err => finish(undefined, controller.signal.aborted ? "本页翻译超时" : err.message, err.status === 429));
    }
  }, [job]);

  useEffect(() => {
    if (job?.status !== "done") return;
    if (active) setCached(job);
    const timeout = window.setTimeout(() => setJob(null), 2700);
    return () => window.clearTimeout(timeout);
  }, [job, active]);

  const done = job?.status === "done";
  const running = job?.status === "running";
  const failed = job?.status === "failed";
  const completed = job ? job.totalPages - job.queue.length - job.failures.length : 0;
  // A partially cached page contributes only its missing blocks when it finishes.
  const translated = job ? job.totalBlocks - [...job.queue, ...job.failures].reduce(
    (n, page) => n + (job.missingCounts.get(page) ?? 0), 0) : 0;
  const percent = job ? Math.floor(100 * translated / job.totalBlocks) : 0;
  const title = done ? "全文已翻译" : failed ?
    job.failures.map(n => "P" + n).join("、") + " · " + (job.lastError || "翻译失败") :
    running ? "正在翻译第 " + job.queue.slice(0, job.concurrency).join("、") + " 页" : "全文翻译已暂停";

  return {
    results,
    action: results ? null : <Button size="xs" variant="ghost" className="ml-1 gap-1 whitespace-nowrap px-1.5 text-primary"
      disabled={!!job} title={job ? job.title + " · " + title : "估算用量并确认全文翻译"}
      onClick={() => setConfirm(true)}>
      <Languages size={13} />全文翻译
    </Button>,
    panel: <>
      {paper && confirm && <ConfirmTranslation key={paper.id} paper={paper} model={model}
        close={() => setConfirm(false)} start={plan => {
          setConfirm(false);
          if (!plan.queue.length) setCached(plan);
          else setJob({ ...plan, status: "running", concurrency: 3, failures: [] });
        }} />}
      {job && <div className="translation-progress" data-status={job.status}>
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="min-w-0 flex-1 truncate" role="status"
            title={job.title + " · " + title}>
            {running ? (job.resumeAt && job.resumeAt > Date.now() ? "限流等待中" : "正在翻译…") : title + (!active ? " · " + job.title : "")}
          </span>
          <span className="tabular-nums">{completed}/{job.totalPages} 页 · {percent}%</span>
          {!done && <button type="button" className="text-primary"
            onClick={() => setJob(prev => prev && ({
              ...prev, status: running ? "paused" : "running",
              queue: failed ? prev.failures : prev.queue,
              failures: failed ? [] : prev.failures,
            }))}>{failed ? "重试失败页" : running ? "暂停" : "继续"}</button>}
          {!done && <button type="button" onClick={() => {
            cancelRequests();
            setJob(null);
          }}>
            {failed ? "关闭" : "取消"}
          </button>}
        </div>
        <div className="translation-track" role="progressbar" aria-label="全文翻译进度"
          aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="translation-fill" style={{ width: percent + "%" }} />
          {running && <ProgressIcon percent={percent} />}
        </div>
      </div>}
    </>,
  };
}


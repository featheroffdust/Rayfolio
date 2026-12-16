import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Loader2, Settings2, X } from "lucide-react";
import { handoffPaper, type HandoffTarget } from "@/services/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const ROOT_KEY = "rayfolio.experimentRoot";
const DEFAULT_ROOT = "./workspace_experiments";
const agentPathKey = (target: HandoffTarget) => `rayfolio.agentPath.${target}`;
const targets = [
  ["codex", "在 Codex 中实现"],
  ["antigravity", "在 Antigravity 中实现"],
] as const;

interface Props {
  paperId?: string;
  sessionId: string | null;
  assistantMessageId?: string;
  paperTitle?: string;
  generating: boolean;
  placement: "chat" | "proposal" | "hidden";
}

export function HandoffButton({ paperId, sessionId, assistantMessageId, paperTitle, generating, placement }: Props) {
  const [root, setRoot] = useState(() => localStorage.getItem(ROOT_KEY) || "");
  const [draft, setDraft] = useState("");
  const [agentPaths, setAgentPaths] = useState({ codex: "", antigravity: "" });
  const [menu, setMenu] = useState(false);
  const [pending, setPending] = useState<HandoffTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; path?: string; warning: boolean; prompt?: string }>();
  const [copyStatus, setCopyStatus] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const group = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMenu(false);
    dialog.current?.close();
  }, [paperId, sessionId, placement]);

  useEffect(() => {
    if (!menu) return;
    function outside(event: PointerEvent) {
      if (!group.current?.contains(event.target as Node)) setMenu(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") setMenu(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);

  useEffect(() => {
    if (!notice || notice.warning || notice.prompt) return;
    const timeout = window.setTimeout(() => setNotice(undefined), 12000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const disabled = !paperId || generating || busy;
  async function submit(target: HandoffTarget, outputRoot: string,
    agentPath = localStorage.getItem(agentPathKey(target)) ?? "") {
    if (!paperId || disabled) return;
    setMenu(false);
    setBusy(true);
    setNotice(undefined);
    setCopyStatus("");
    try {
      const result = await handoffPaper(paperId, sessionId, target, outputRoot, agentPath, assistantMessageId);
      setNotice({ text: result.status, path: result.taskPath, warning: !result.launched, prompt: result.agentPrompt });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : "交付失败，请检查本地后端。", warning: true });
    } finally {
      setBusy(false);
    }
  }

  function configure(target: HandoffTarget | null) {
    setMenu(false);
    setPending(target);
    setDraft(root || DEFAULT_ROOT);
    setAgentPaths({
      codex: localStorage.getItem(agentPathKey("codex")) ?? "",
      antigravity: localStorage.getItem(agentPathKey("antigravity")) ?? "",
    });
    dialog.current?.showModal();
  }

  return (
    <>
      <div ref={group} className={cn("relative flex items-center shrink-0", placement === "hidden" && "hidden")}>
        <Button size="xs" disabled={disabled} aria-expanded={menu}
          title={!paperId ? "请先打开论文" : generating ? "请等待本轮回答完成" : "整理当前论文的技术方案与定稿讨论"}
          onClick={() => setMenu(!menu)}>
          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
          {busy ? "整理规格书…" : "交付编码 Agent"}
          {!busy && <ChevronDown className="h-3 w-3" />}
        </Button>
        <Button variant="ghost" size="xs" title="交付设置" aria-label="交付设置"
          disabled={busy} onClick={() => configure(null)}>
          <Settings2 className="h-3.5 w-3.5" />
        </Button>
        {menu && (
          <div className={cn("absolute right-0 z-50 w-60 rounded-lg border bg-surface p-1 shadow-lg text-xs",
            placement === "proposal" ? "bottom-full mb-1" : "top-full mt-1")}>
            {targets.map(([target, label]) => (
              <button key={target} type="button" className="w-full rounded px-2 py-2 text-left hover:bg-muted"
                onClick={() => root ? void submit(target, root) : configure(target)}>
                {label}
              </button>
            ))}
            {paperTitle && <p className="px-2 py-1 break-words">交付论文 · {paperTitle}</p>}
            <p className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
              随方案配置本地 MCP。Agent 可查阅当前论文，回填的指标和图表会显示在实验控制台。Antigravity 会将启动指令写入剪贴板。
            </p>
          </div>
        )}
      </div>
      {createPortal(
        <>
          <dialog ref={dialog} className="m-auto w-[26rem] max-w-[92vw] rounded-xl border bg-surface p-5 text-foreground shadow-xl backdrop:bg-black/30">
            <form className="space-y-3" onSubmit={(event) => {
              event.preventDefault();
              const path = draft.trim();
              if (!path) return;
              localStorage.setItem(ROOT_KEY, path);
              for (const [target] of targets) {
                localStorage.setItem(agentPathKey(target), agentPaths[target].trim());
              }
              setRoot(path);
              dialog.current?.close();
              if (pending) void submit(pending, path, agentPaths[pending].trim());
            }}>
              <label htmlFor="experiment-root" className="block font-semibold">实验代码输出根目录</label>
              <input id="experiment-root" className="w-full rounded border bg-background px-2 py-1.5 text-xs"
                value={draft} onChange={(event) => setDraft(event.target.value)} required />
              <p className="text-xs leading-relaxed">相对路径从 Rayfolio 项目目录开始。每篇论文会创建独立子目录，重复交付将更新其中的 TASK_SPEC.md。</p>
              {targets.map(([target]) => (
                <label key={target} className="block space-y-1 text-xs">
                  <span>{target === "codex" ? "Codex 启动文件" : "Antigravity 启动文件"}</span>
                  <input className="block w-full rounded border bg-background px-2 py-1.5"
                    placeholder="留空则自动查找" value={agentPaths[target]}
                    onChange={event => setAgentPaths(paths => ({ ...paths, [target]: event.target.value }))} />
                </label>
              ))}
              <p className="text-xs leading-relaxed">如果自动查找失败，请粘贴对应 .exe、.cmd 或 .bat 文件的完整路径。设置保存在当前浏览器。</p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" type="button" onClick={() => dialog.current?.close()}>取消</Button>
                <Button type="submit" disabled={!draft.trim() || (!!pending && disabled)}>
                  {pending ? "保存并交付" : "保存设置"}
                </Button>
              </div>
            </form>
          </dialog>
          {notice && (
            <div role="status" className="fixed bottom-5 right-5 z-[100] w-96 max-w-[90vw] rounded-lg border bg-surface p-4 pr-9 text-xs text-foreground shadow-xl">
              <button aria-label="关闭交付提示" onClick={() => setNotice(undefined)} className="absolute right-3 top-3">
                <X className="h-4 w-4" />
              </button>
              <p className={cn("font-medium", notice.warning && "text-amber-600")}>{notice.text}</p>
              {notice.path && <p className="mt-2 select-text break-all font-mono">{notice.path}</p>}
              {notice.prompt && (
                <button type="button" className="mr-3 mt-2 text-primary underline" onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(notice.prompt ?? "");
                    setCopyStatus("已复制本次启动指令");
                  } catch {
                    setCopyStatus("剪贴板不可用");
                  }
                }}>
                  {copyStatus || "复制启动指令"}
                </button>
              )}
              {notice.prompt && copyStatus === "剪贴板不可用" && (
                <textarea aria-label="本次启动指令" readOnly value={notice.prompt}
                  className="mt-2 block w-full select-text rounded border bg-background p-2" />
              )}
              {notice.warning && notice.path && (
                <button type="button" onClick={() => configure(null)} className="mt-2 text-primary underline">
                  打开交付设置
                </button>
              )}
            </div>
          )}
        </>, document.body
      )}
    </>
  );
}

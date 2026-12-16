import { ArrowUp, Quote, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SelectedPdfContext } from "@/types/workbench";
import { cn } from "@/lib/utils";

interface ChatComposerProps {
  selectedModel: string;
  availableModels: Array<{ id: string; label: string }>;
  selectedContext: SelectedPdfContext | null;
  focusSeq?: number;
  isGenerating: boolean;
  onSelectModel: (modelId: string) => void;
  onClearSelectedContext: () => void;
  onSend: (content: string) => void;
  onStop: () => void;
}

export function ChatComposer({
  selectedModel,
  availableModels,
  selectedContext,
  focusSeq,
  isGenerating,
  onSelectModel,
  onClearSelectedContext,
  onSend,
  onStop,
}: ChatComposerProps) {
  const [input, setInput] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (focusSeq && focusSeq > 0) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [focusSeq]);

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed || isGenerating) return;
    onSend(trimmed);
    setInput("");
  };

  return (
    <div className="shrink-0 border-t border-border bg-panel-agent p-3">
      <div className="rounded-md border border-input bg-surface focus-within:ring-1 focus-within:ring-ring transition-shadow">
        {/* Selected PDF / Chat Quote Context Chip */}
        {selectedContext && (
          <div className="flex items-start justify-between gap-2 border-b border-softblue-border/70 bg-chat-user/70 px-2.5 py-1.5 text-[11px]">
            <div className="flex items-start gap-1.5 min-w-0 text-muted-foreground">
              <Quote className="h-3 w-3 mt-0.5 shrink-0 text-primary" />
              <div className="min-w-0 space-y-0.5">
                <span className="font-medium text-foreground block truncate">
                  {selectedContext.source === "chat" || selectedContext.page <= 0
                    ? "引用对话内容"
                    : `${selectedContext.paperTitle ? `${selectedContext.paperTitle} · ` : ""}第 ${selectedContext.page} 页原文引用`}
                </span>
                <p className="line-clamp-2 whitespace-pre-wrap break-words leading-snug text-foreground/85">
                  {selectedContext.text}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClearSelectedContext}
              className="text-muted-foreground hover:text-foreground shrink-0 mt-0.5"
              title="移除引用内容（Esc）"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            } else if (e.key === "Escape" && selectedContext) {
              e.preventDefault();
              onClearSelectedContext();
            }
          }}
          placeholder={
            selectedContext
              ? "针对上述引用内容输入追问...（Enter 发送，Esc 取消引用）"
              : "继续讨论研究方案...（Enter 发送，Shift+Enter 换行）"
          }
          className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
        />

        {/* Bottom Control Row inside Composer */}
        <div className="flex items-center justify-between px-2.5 pb-2 pt-1">
          <select
            value={selectedModel}
            onChange={(e) => onSelectModel(e.target.value)}
            aria-label="选择对话模型"
            className="h-6 rounded border border-transparent bg-transparent px-1.5 text-[11.5px] text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground focus:outline-none cursor-pointer"
          >
            {availableModels.map((m) => (
              <option key={m.id} value={m.id} className="bg-surface text-foreground">
                {m.label}
              </option>
            ))}
          </select>

          {isGenerating ? (
            <button
              type="button"
              onClick={onStop}
              title="停止生成"
              className="h-6 w-6 rounded-full bg-foreground text-background flex items-center justify-center hover:opacity-85 transition-opacity"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!input.trim()}
              title="发送提问"
              className={cn(
                "h-6 w-6 rounded-full flex items-center justify-center transition-colors",
                input.trim()
                  ? "bg-softblue-bg text-softblue-fg border border-softblue-border hover:bg-softblue-hover"
                  : "bg-muted text-muted-foreground cursor-not-allowed"
              )}
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

import { Check, Pencil, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { AnnotationItem } from "@/types/workbench";

interface StickyNoteEditorProps {
  page: number;
  existing?: AnnotationItem;
  onSave: (title: string, note: string) => void;
  onCancel: () => void;
  onDelete: (id: string) => void;
}

export function StickyNoteEditor({
  page, existing, onSave, onCancel, onDelete,
}: StickyNoteEditorProps) {
  const [title, setTitle] = useState(existing?.title ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    bodyRef.current?.focus({ preventScroll: true });
  }, []);
  const empty = !note.trim() && !title.trim();
  const save = () => {
    if (!empty) onSave(title.trim(), note.trim());
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={(e) => {
        if (!e.nativeEvent.isComposing && e.key === "Escape") onCancel();
      }}
    >
      <div className="flex items-center gap-1.5 text-[11px]">
        <label className="flex min-w-0 flex-1 items-center gap-1 cursor-text">
          <Pencil className="h-3 w-3 shrink-0 opacity-65" />
          <input
            aria-label="便签标题"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={existing ? "页内便签" : "新建页内便签"}
            className="min-w-0 w-full bg-transparent font-semibold placeholder:text-foreground/80 border-b border-transparent hover:border-current/30 focus:border-current focus:outline-none"
          />
        </label>
        <span className="shrink-0 opacity-75">P{page}</span>
        {existing && (
          <>
            <button type="button" onClick={() => onDelete(existing.id)} title="删除便签" className="hover:text-red-600">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={onCancel} title="关闭便签">
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
      <textarea
        aria-label="便签正文"
        rows={existing ? 3 : 2}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.key !== "Enter") return;
          if (e.ctrlKey || e.metaKey || (!existing && !e.shiftKey)) {
            e.preventDefault();
            save();
          }
        }}
        placeholder="输入论文批注或公式推导备注..."
        ref={bodyRef}
      />
      <div className="flex justify-end gap-1">
        <button type="button" onClick={onCancel} className="rounded px-2 py-0.5 text-[11px] hover:bg-foreground/10">
          取消
        </button>
        <button type="submit" disabled={empty} className="pdf-sticky-submit inline-flex items-center gap-1 disabled:opacity-60">
          {existing && <Check className="h-3 w-3" />}
          {existing ? "保存" : "贴上便签"}
        </button>
      </div>
    </form>
  );
}

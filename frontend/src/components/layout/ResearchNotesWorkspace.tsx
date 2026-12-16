import { NotebookPen, Plus, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import { Button } from "@/components/ui/button";
import {
  createResearchNote,
  deleteResearchNote,
  fetchResearchNotes,
  organizeResearchNotes,
  updateResearchNote,
  type NoteCommand,
  type NoteText,
  type ResearchNote,
} from "@/services/api";
import { cn } from "@/lib/utils";

const COMMANDS: NoteCommand[] = ["整理笔记", "实验报告", "汇报方案", "研究综述", "总结报告"];
const SOURCE_LABELS = { manual: "个人笔记", conversation: "模型对话", generated: "整理生成" };
const FIELD = "w-full rounded-md border border-input bg-surface px-2.5 py-1.5 text-sm text-foreground";
type Editor = NoteText & { id?: string };

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请重试。";
}

export function ResearchNotesWorkspace({ active, refreshVersion, model, onBack }: {
  active: boolean;
  refreshVersion: number;
  model: string;
  onBack: () => void;
}) {
  const [notes, setNotes] = useState<ResearchNote[]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [preview, setPreview] = useState(false);
  const [command, setCommand] = useState("");
  const [generated, setGenerated] = useState<NoteText | null>(null);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const requestRef = useRef(0);

  useEffect(() => {
    if (!active) return;
    const request = ++requestRef.current;
    setLoading(true);
    void fetchResearchNotes().then(
      (items) => { if (request === requestRef.current) setNotes(items); },
      (err: unknown) => { if (request === requestRef.current) setError(errorText(err)); },
    ).finally(() => { if (request === requestRef.current) setLoading(false); });
    return () => { requestRef.current += 1; };
  }, [active, refreshVersion, reload]);

  const selected = checked.filter((id) => notes.some((note) => note.id === id));
  const savedEditor = notes.find((note) => note.id === editor?.id);
  const sourceIds = selected.length ? selected : savedEditor ? [savedEditor.id] : [];
  const dirty = !!editor && (editor.title !== (savedEditor?.title ?? "") || editor.body !== (savedEditor?.body ?? ""));

  function openEditor(note?: ResearchNote) {
    if (saving || (dirty && editor?.id !== note?.id && !window.confirm("放弃当前笔记未保存的修改？"))) return;
    if (note && editor?.id === note.id) return;
    if (!note && editor && !editor.id) return;
    setEditor(note ? { id: note.id, title: note.title, body: note.body } : { title: "", body: "" });
    setPreview(false);
    setError("");
  }

  function publish(note: ResearchNote) {
    requestRef.current += 1;
    setLoading(false);
    setNotes((previous) => [note, ...previous.filter((item) => item.id !== note.id)]);
  }

  async function saveEditor() {
    if (!editor || saving) return;
    setSaving(true);
    setError("");
    try {
      const data = { title: editor.title, body: editor.body };
      const note = editor.id ? await updateResearchNote(editor.id, data) : await createResearchNote(data);
      publish(note);
      setEditor({ id: note.id, title: note.title, body: note.body });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function removeEditor() {
    if (!savedEditor || saving || !window.confirm(`删除「${savedEditor.title}」？`)) return;
    setSaving(true);
    setError("");
    try {
      await deleteResearchNote(savedEditor.id);
      requestRef.current += 1;
      setLoading(false);
      setNotes((previous) => previous.filter((note) => note.id !== savedEditor.id));
      setChecked((previous) => previous.filter((id) => id !== savedEditor.id));
      setEditor(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const match = command.trim().match(/^[/／]?(\S+)(?:\s+([\s\S]*))?$/);
  const action = COMMANDS.find((item) => item === match?.[1]);
  const submitLabel = action === "整理笔记" ? action : `生成${action ?? "草稿"}`;

  async function generateDraft() {
    if (!action) {
      setError("请输入支持的命令，例如「实验报告 面向组会」。");
      return;
    }
    if (!sourceIds.length || generating) return;
    setGenerating(true);
    setError("");
    try {
      setGenerated(await organizeResearchNotes({
        noteIds: sourceIds, command: action, instructions: match?.[2] ?? "", model,
      }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setGenerating(false);
    }
  }

  return (
    <section aria-labelledby="notes-title" className="flex h-full min-h-0 flex-col bg-panel-inspector">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-panel-toolbar px-4 py-3">
        <h1 id="notes-title" className="text-base font-semibold">研究笔记</h1>
        <div className="flex gap-1">
          <Button variant="ghost" size="xs" type="button" onClick={onBack}>返回阅读</Button>
          <Button size="xs" type="button" disabled={saving} onClick={() => openEditor()}>
            <Plus className="h-3.5 w-3.5" />新建笔记
          </Button>
        </div>
      </header>
      <form className="space-y-2 border-b border-border px-4 py-3" onSubmit={(event) => {
        event.preventDefault();
        void generateDraft();
      }}>
        <div className="flex flex-wrap items-center gap-1.5">
          {COMMANDS.map((item) => (
            <Button key={item} type="button" size="xs" variant="outline" disabled={generating}
              onClick={() => setCommand(`${item} `)}>{item}</Button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <input aria-label="整理笔记命令" className={cn(FIELD, "min-w-0 flex-1 text-xs")}
            placeholder="实验报告 面向组会，重点总结对比结果" value={command}
            disabled={generating} maxLength={2020} onChange={(event) => setCommand(event.target.value)} />
          <Button size="xs" type="submit" disabled={generating || saving || dirty || !sourceIds.length || !command.trim()}>
            <Sparkles className="h-3.5 w-3.5" />{generating ? "生成中…" : submitLabel}
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          {dirty ? "请先保存正在编辑的笔记。" : sourceIds.length ? `使用 ${sourceIds.length} 篇已保存笔记，可以勾选多篇。` : "打开或勾选笔记后，输入命令生成草稿。"}
        </p>
      </form>
      {error && (
        <div role="alert" className="flex items-center gap-2 border-b border-border px-4 py-2 text-xs text-red-600">
          <span className="min-w-0 break-words">{error}</span>
          <Button size="xs" variant="ghost" type="button" onClick={() => {
            setError("");
            setReload((value) => value + 1);
          }}>刷新</Button>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(7rem,1fr)_minmax(0,2fr)] overflow-hidden">
        <aside aria-label="笔记列表" className="overflow-y-auto border-r border-border p-2">
          {notes.length === 0 ? (
            <p className="p-2 text-xs text-muted-foreground">
              {loading ? "正在加载…" : "暂无研究笔记。你可以新建，也可以在模型回复下点击「存为笔记」。"}
            </p>
          ) : (
            <ul className="space-y-1">
              {notes.map((note) => (
                <li key={note.id} className={cn("flex items-center gap-1 rounded-md px-1.5 hover:bg-muted",
                  editor?.id === note.id && "glass-selected")}>
                  <input type="checkbox" aria-label={`选中 ${note.title}`} checked={checked.includes(note.id)}
                    onChange={(event) => {
                      const isChecked = event.currentTarget.checked;
                      setChecked((previous) => isChecked ? [...previous, note.id] : previous.filter((id) => id !== note.id));
                    }} />
                  <button type="button" className="min-w-0 flex-1 py-1.5 text-left"
                    aria-current={editor?.id === note.id ? "true" : undefined} onClick={() => openEditor(note)}>
                    <span className="block truncate text-xs font-medium" title={note.title}>{note.title}</span>
                    <span className="block text-[10px] text-muted-foreground">{SOURCE_LABELS[note.sourceKind]}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
        {editor ? (
          <form className="flex min-h-0 flex-col gap-2 p-3" onSubmit={(event) => {
            event.preventDefault();
            void saveEditor();
          }}>
            <input aria-label="笔记标题" placeholder="笔记标题" className={FIELD} value={editor.title}
              disabled={saving} maxLength={160} onChange={(event) => setEditor({ ...editor, title: event.target.value })} />
            <div className="flex flex-wrap gap-1">
              <Button type="button" variant="ghost" size="xs" onClick={() => setPreview(!preview)}>
                {preview ? "编辑 Markdown" : "预览"}
              </Button>
              <Button size="xs" type="submit" disabled={saving || !dirty || !editor.title.trim() || !editor.body.trim()}>保存笔记</Button>
              {savedEditor && <Button size="xs" variant="ghost" type="button" disabled={saving}
                onClick={() => void removeEditor()}>删除笔记</Button>}
            </div>
            {preview ? (
              <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-surface p-2">
                <MarkdownMessage content={editor.body} />
              </div>
            ) : (
              <textarea aria-label="笔记正文" placeholder="用 Markdown 记录研究内容"
                className={cn(FIELD, "min-h-0 flex-1 resize-none font-mono text-xs leading-relaxed")}
                disabled={saving} value={editor.body} maxLength={200000}
                onChange={(event) => setEditor({ ...editor, body: event.target.value })} />
            )}
          </form>
        ) : (
          <div className="grid place-content-center p-3 text-center text-xs text-muted-foreground">
            <NotebookPen className="mx-auto mb-2 h-5 w-5" />
            选择一篇研究笔记，或新建笔记。
          </div>
        )}
      </div>
      {active && generated && (
        <DraftDialog draft={generated} onChange={setGenerated} onClose={() => setGenerated(null)}
          onSaved={(note) => {
            publish(note);
            if (!dirty) {
              setEditor({ id: note.id, title: note.title, body: note.body });
              setPreview(true);
            }
            setGenerated(null);
          }} />
      )}
    </section>
  );
}

function DraftDialog({ draft, onChange, onClose, onSaved }: {
  draft: NoteText;
  onChange: (draft: NoteText) => void;
  onClose: () => void;
  onSaved: (note: ResearchNote) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  return (
    <dialog ref={dialogRef} aria-label="整理草稿"
      className="m-auto w-[40rem] max-w-[92vw] rounded-xl border bg-surface p-4 text-foreground shadow-xl backdrop:bg-black/30"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}>
      <form className="space-y-3" onSubmit={async (event) => {
        event.preventDefault();
        if (saving) return;
        setSaving(true);
        setError("");
        try {
          onSaved(await createResearchNote({ ...draft, sourceKind: "generated" }));
        } catch (err) {
          setError(errorText(err));
        } finally {
          setSaving(false);
        }
      }}>
        <h2 className="font-semibold">整理草稿</h2>
        <input aria-label="草稿标题" className={FIELD} value={draft.title} disabled={saving}
          maxLength={160} onChange={(event) => onChange({ ...draft, title: event.target.value })} />
        <textarea aria-label="草稿正文" className={cn(FIELD, "h-[45vh] font-mono text-xs leading-relaxed")} value={draft.body}
          disabled={saving} onChange={(event) => onChange({ ...draft, body: event.target.value })} />
        {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="ghost" type="button" disabled={saving} onClick={onClose}>关闭草稿</Button>
          <Button size="sm" type="submit" disabled={saving || !draft.title.trim() || !draft.body.trim()}>保存为新笔记</Button>
        </div>
      </form>
    </dialog>
  );
}

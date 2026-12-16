import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  createPaperFolder,
  deletePaperFolder,
  movePaperToFolder,
  renamePaperFolder,
  type PaperFolder,
} from "@/services/api";
import type { PaperItem } from "@/types/workbench";

export type FolderAction =
  | { kind: "create" }
  | { kind: "rename" | "delete"; folder: PaperFolder }
  | { kind: "move"; paper: PaperItem; folderId: string | null };

const titles = {
  create: "新建文献文件夹",
  rename: "重命名文件夹",
  delete: "删除文件夹",
  move: "移动论文",
};
const fieldClass = "w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm";

export function PaperFolderDialog({ action, folders, onClose, onSaved }: {
  action: FolderAction;
  folders: PaperFolder[];
  onClose: () => void;
  onSaved: (folders: PaperFolder[], revealId?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [name, setName] = useState(action.kind === "rename" ? action.folder.name : "");
  const [destination, setDestination] = useState(action.kind === "move" ? action.folderId ?? "" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action.kind === "create") {
        const created = await createPaperFolder(name.trim());
        onSaved(created, created.find((folder) => folder.name === name.trim())?.id);
      } else if (action.kind === "rename") {
        onSaved(await renamePaperFolder(action.folder.id, name.trim()));
      } else if (action.kind === "delete") {
        onSaved(await deletePaperFolder(action.folder.id));
      } else if (action.kind === "move") {
        onSaved(await movePaperToFolder(action.paper.id, destination || null), destination || undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId}
      className="m-auto w-[24rem] max-w-[92vw] rounded-xl border bg-surface p-5 text-foreground shadow-xl backdrop:bg-black/30"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}>
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}>
        <h2 id={titleId} className="text-sm font-semibold">{titles[action.kind]}</h2>
        {action.kind === "create" || action.kind === "rename" ? (
          <label className="block space-y-1 text-xs">
            <span>文件夹名称</span>
            <input className={fieldClass} value={name} maxLength={80} required autoFocus
              disabled={busy} onChange={(event) => setName(event.target.value)} />
          </label>
        ) : action.kind === "move" ? (
          <label className="block space-y-1 text-xs">
            <span className="block truncate" title={action.paper.fileName}>{action.paper.fileName}</span>
            <select aria-label="目标文件夹" className={fieldClass} value={destination} autoFocus
              disabled={busy} onChange={(event) => setDestination(event.target.value)}>
              <option value="">未归类</option>
              {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
          </label>
        ) : (
          <p className="break-words text-xs">删除「{action.folder.name}」后，文件夹中的论文将回到「未归类」，PDF 会保留。</p>
        )}
        {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={onClose}>取消</Button>
          <Button size="sm" type="submit" className={action.kind === "delete" ? "text-red-600" : undefined}
            disabled={busy || ((action.kind === "create" || action.kind === "rename") && !name.trim())}>
            {busy ? "保存中…" : action.kind === "delete" ? "删除文件夹" : "保存"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

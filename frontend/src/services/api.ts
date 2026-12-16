import type {
  AnnotationItem,
  AnnotationPatch,
  AnnotationKind,
  ChatFolderItem,
  ChatSessionDetail,
  ChatSessionSummary,
  CitationItem,
  ModelStatusInfo,
  NormalizedRect,
  PaperIndexStatusInfo,
  PaperItem,
  PaperOutlineItem,
  PaperSkillId,
  RetrievalScope,
  SelectedPdfContext,
  StrokePayload,
  WorkspaceStatePayload,
} from "@/types/workbench";

async function fetchWithRetry(
  input: RequestInfo | URL,
  init?: RequestInit,
  retries = 1
): Promise<Response> {
  try {
    const res = await fetch(input, init);
    if ((res.status === 502 || res.status === 503 || res.status === 504) && retries > 0) {
      await new Promise((r) => window.setTimeout(r, 550));
      return fetchWithRetry(input, init, retries - 1);
    }
    return res;
  } catch (err) {
    if (retries > 0 && !(err instanceof DOMException && err.name === "AbortError")) {
      await new Promise((r) => window.setTimeout(r, 550));
      return fetchWithRetry(input, init, retries - 1);
    }
    throw err;
  }
}

async function parseJsonOrError<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    try {
      const body = await res.json();
      if (body?.detail) {
        detail =
          typeof body.detail === "string"
            ? body.detail
            : JSON.stringify(body.detail);
      }
    } catch {
      // ignore json parse error
    }
    throw Object.assign(new Error(detail), { status: res.status });
  }
  return res.json() as Promise<T>;
}

export interface NoteText {
  title: string;
  body: string;
}

export interface ResearchNote extends NoteText {
  id: string;
  sourceKind: "manual" | "conversation" | "generated";
  createdAt: string;
  updatedAt: string;
}

export type NoteCommand = "实验报告" | "汇报方案" | "整理笔记" | "研究综述" | "总结报告";

function noteRequest(path: string, method = "GET", body?: object) {
  return fetch(`/api/research-notes${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

export async function fetchResearchNotes() {
  return parseJsonOrError<ResearchNote[]>(await noteRequest(""));
}

export async function createResearchNote(note: NoteText & { sourceKind?: ResearchNote["sourceKind"] }) {
  return parseJsonOrError<ResearchNote>(await noteRequest("", "POST", note));
}

export async function updateResearchNote(id: string, note: NoteText) {
  return parseJsonOrError<ResearchNote>(await noteRequest(`/${encodeURIComponent(id)}`, "PUT", note));
}

export async function deleteResearchNote(id: string) {
  const res = await noteRequest(`/${encodeURIComponent(id)}`, "DELETE");
  if (!res.ok) await parseJsonOrError(res);
}

export async function organizeResearchNotes(payload: {
  noteIds: string[];
  command: NoteCommand;
  instructions: string;
  model: string;
}) {
  return parseJsonOrError<NoteText>(await noteRequest("/organize", "POST", payload));
}

export type HandoffTarget = "codex" | "antigravity";

export interface HandoffResult {
  agentPrompt?: string;
  taskPath: string;
  workspaceDir: string;
  launched: boolean;
  status: string;
}

export async function handoffPaper(paperId: string, sessionId: string | null,
  target: HandoffTarget, outputRoot: string, agentPath = "", assistantMessageId?: string) {
  // Dispatch is not idempotent. Never automatically retry a launch.
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}/handoff`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, target, outputRoot, agentPath, assistantMessageId }),
  });
  return parseJsonOrError<HandoffResult>(res);
}

export interface PaperBlock {
  id: string;
  paper_id: string;
  page_num: number;
  block_index: number;
  block_type: "heading" | "paragraph" | "caption" | "formula_or_noise" | "table";
  cells?: string[][];
  translated_cells?: string[][];
  text: string;
  norm_bbox: [number, number, number, number];
  translated_text: string | null;
}

export async function fetchPaperBlocks(id: string, signal: AbortSignal, completeOnly = false) {
  const suffix = completeOnly ? "?complete_only=true" : "";
  const res = await fetch(`/api/papers/${encodeURIComponent(id)}/blocks${suffix}`, { signal });
  return parseJsonOrError<PaperBlock[]>(res);
}

export async function translatePaperPage(id: string, page: number, signal: AbortSignal, model?: string) {
  const res = await fetch(`/api/papers/${encodeURIComponent(id)}/translate_page`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page_num: page, model }),
    signal,
  });
  return parseJsonOrError<PaperBlock[]>(res);
}

export async function fetchPapers(
  query = "",
  libraryName = "medlib"
): Promise<PaperItem[]> {
  const params = new URLSearchParams({ library_name: libraryName });
  if (query.trim()) {
    params.set("query", query.trim());
  }
  const res = await fetchWithRetry(`/api/papers?${params.toString()}`);
  return parseJsonOrError<PaperItem[]>(res);
}

export interface PaperFolder {
  id: string;
  name: string;
  paperIds: string[];
}

async function paperFolderRequest(path: string, method = "GET", body?: object) {
  const res = await fetch(`/api/papers/${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return parseJsonOrError<PaperFolder[]>(res);
}

export const fetchPaperFolders = () => paperFolderRequest("folders");
export const createPaperFolder = (name: string) => paperFolderRequest("folders", "POST", { name });
export const renamePaperFolder = (id: string, name: string) =>
  paperFolderRequest(`folders/${encodeURIComponent(id)}`, "PATCH", { name });
export const deletePaperFolder = (id: string) =>
  paperFolderRequest(`folders/${encodeURIComponent(id)}`, "DELETE");
export const movePaperToFolder = (paperId: string, folderId: string | null) =>
  paperFolderRequest(`${encodeURIComponent(paperId)}/folder`, "PUT", { folderId });

export async function uploadPaper(
  file: File,
  libraryName = "medlib",
  folderName?: string,
): Promise<PaperItem> {
  const form = new FormData();
  form.append("file", file);
  form.append("library_name", libraryName);
  if (folderName) form.append("folder_name", folderName);

  const res = await fetch("/api/papers/upload", {
    method: "POST",
    body: form,
  });
  return parseJsonOrError<PaperItem>(res);
}

export function getPaperPdfUrl(paperId: string, libraryName = "medlib"): string {
  const params = new URLSearchParams({ library_name: libraryName });
  return `/api/papers/${encodeURIComponent(paperId)}/file?${params.toString()}`;
}

export async function updatePaperMetadata(
  paperId: string,
  payload: {
    libraryName?: string;
    title?: string;
    authors?: string;
    year?: string;
    tags?: string[] | string;
    notes?: string;
    lastOpenedPage?: number;
  }
): Promise<PaperItem> {
  const res = await fetch(`/api/papers/${encodeURIComponent(paperId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ libraryName: "medlib", ...payload }),
  });
  return parseJsonOrError<PaperItem>(res);
}

export async function deletePaperRecord(
  paperId: string,
  deleteFile = false,
  libraryName = "medlib"
): Promise<void> {
  const params = new URLSearchParams({
    library_name: libraryName,
    delete_file: String(deleteFile),
  });
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}?${params.toString()}`,
    { method: "DELETE" }
  );
  await parseJsonOrError<{ status: string }>(res);
}

export async function triggerPaperIndex(
  paperId: string,
  libraryName = "medlib"
): Promise<PaperIndexStatusInfo> {
  const params = new URLSearchParams({ library_name: libraryName });
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/index?${params.toString()}`,
    { method: "POST" }
  );
  return parseJsonOrError<PaperIndexStatusInfo>(res);
}

export async function fetchPaperIndexStatus(
  paperId: string,
  libraryName = "medlib"
): Promise<PaperIndexStatusInfo> {
  const params = new URLSearchParams({ library_name: libraryName });
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/index-status?${params.toString()}`
  );
  return parseJsonOrError<PaperIndexStatusInfo>(res);
}

export async function fetchPaperOutline(
  paperId: string,
  libraryName = "medlib"
): Promise<PaperOutlineItem[]> {
  const params = new URLSearchParams({ library_name: libraryName });
  const res = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/outline?${params.toString()}`
  );
  return parseJsonOrError<PaperOutlineItem[]>(res);
}

export async function searchPapersSemantic(payload: {
  query: string;
  paperId?: string | null;
  libraryName?: string;
  topK?: number;
}): Promise<{
  query: string;
  indexStatus: string;
  results: CitationItem[];
}> {
  const res = await fetch("/api/papers/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: payload.query,
      paperId: payload.paperId ?? null,
      libraryName: payload.libraryName ?? "medlib",
      topK: payload.topK ?? 5,
    }),
  });
  return parseJsonOrError(res);
}

export async function fetchModelStatus(): Promise<ModelStatusInfo> {
  const res = await fetch("/api/models/status");
  return parseJsonOrError<ModelStatusInfo>(res);
}

export async function fetchSessions(
  paperId?: string | null
): Promise<ChatSessionSummary[]> {
  const params = new URLSearchParams();
  if (paperId) {
    params.set("paper_id", paperId);
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  const res = await fetch(`/api/sessions${suffix}`);
  return parseJsonOrError<ChatSessionSummary[]>(res);
}

export async function createSession(payload: {
  title?: string;
  paperId?: string | null;
  folderId?: string | null;
  model?: string;
  libraryName?: string;
}): Promise<ChatSessionDetail> {
  const res = await fetchWithRetry("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: payload.title ?? "新研究对话",
      paperId: payload.paperId ?? null,
      folderId: payload.folderId ?? null,
      model: payload.model ?? null,
      libraryName: payload.libraryName ?? "medlib",
    }),
  });
  return parseJsonOrError<ChatSessionDetail>(res);
}

export async function updateSession(
  sessionId: string,
  payload: {
    title?: string;
    folderId?: string | null;
  }
): Promise<ChatSessionSummary> {
  const res = await fetchWithRetry(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return parseJsonOrError<ChatSessionSummary>(res);
}

export async function fetchChatFolders(): Promise<ChatFolderItem[]> {
  const res = await fetchWithRetry("/api/chat-folders");
  return parseJsonOrError<ChatFolderItem[]>(res);
}

export async function createChatFolder(name: string): Promise<ChatFolderItem> {
  const res = await fetchWithRetry("/api/chat-folders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return parseJsonOrError<ChatFolderItem>(res);
}

export async function deleteChatFolder(folderId: string): Promise<void> {
  const res = await fetchWithRetry(
    `/api/chat-folders/${encodeURIComponent(folderId)}`,
    { method: "DELETE" }
  );
  if (res.status === 404) return;
  await parseJsonOrError<{ status: string }>(res);
}

export async function fetchSessionDetail(
  sessionId: string
): Promise<ChatSessionDetail> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`);
  return parseJsonOrError<ChatSessionDetail>(res);
}

export async function clearSessionMessages(
  sessionId: string
): Promise<ChatSessionDetail> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/clear`,
    { method: "POST" }
  );
  return parseJsonOrError<ChatSessionDetail>(res);
}

export async function deleteSession(sessionId: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
  await parseJsonOrError<{ status: string }>(res);
}

export interface StreamChatCallbacks {
  onMeta?: (meta: {
    sessionId: string;
    userMessageId: string;
    assistantMessageId: string;
    model: string;
    skillId?: PaperSkillId | null;
    indexStatus: string;
    citations: CitationItem[];
  }) => void;
  onToken?: (delta: string) => void;
  onStatus?: (message: string) => void;
  onDone?: (done: {
    sessionId: string;
    assistantMessageId: string;
    promptTokens: number;
    completionTokens: number;
    timings?: { retrieval: number; firstToken: number; generation: number };
  }) => void;
  onError?: (message: string) => void;
}

export async function streamChatConversation(
  payload: {
    sessionId?: string | null;
    paperId?: string | null;
    libraryName?: string;
    scope: RetrievalScope;
    folderId?: string | null;
    message: string;
    model: string;
    skillId?: PaperSkillId | null;
    fusionPaperIds?: string[];
    proposalModel?: string;
    selectedContext?: SelectedPdfContext | null;
    topK?: number;
  },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch("/api/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: payload.sessionId ?? null,
      paperId: payload.paperId ?? null,
      libraryName: payload.libraryName ?? "medlib",
      scope: payload.scope,
      folderId: payload.folderId ?? null,
      message: payload.message,
      model: payload.model,
      skill_id: payload.skillId ?? null,
      fusionPaperIds: payload.fusionPaperIds,
      proposalModel: payload.proposalModel,
      selectedContext: payload.selectedContext ?? null,
      topK: payload.topK ?? 5,
    }),
    signal,
  });

  if (!res.ok) {
    await parseJsonOrError(res);
    return;
  }
  if (!res.body) {
    throw new Error("响应流不可用");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedText = false;
  let timedOut = false;
  try {
    while (true) {
      const timer = window.setTimeout(() => {
        timedOut = true;
        void reader.cancel().catch(() => undefined);
      }, 210000);
      const { value, done } = await reader.read().finally(() => window.clearTimeout(timer));
      if (timedOut) throw new Error("等待后端响应超时，请重试。");
      buffer += decoder.decode(value, { stream: !done });
      // Process complete SSE lines, including CRLF and an unterminated final frame.
      const lines = buffer.split(/\r?\n/);
      buffer = done ? "" : lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5).trim());
        if (event.type === "meta") callbacks.onMeta?.(event);
        else if (event.type === "token") {
          const delta = String(event.delta ?? "");
          if (delta.trim()) receivedText = true;
          callbacks.onToken?.(delta);
        } else if (event.type === "status") callbacks.onStatus?.(String(event.message ?? ""));
        else if (event.type === "done") {
          if (!receivedText) throw new Error("模型未返回正文，请重试或切换模型。");
          callbacks.onDone?.(event);
          return;
        } else if (event.type === "error") {
          callbacks.onError?.(String(event.message ?? "生成过程中发生错误"));
          return;
        }
      }
      if (done) throw new Error("回答连接已中断，请重试。");
    }
  } finally {
    reader.releaseLock();
  }
}

export async function fetchWorkspaceState(): Promise<WorkspaceStatePayload> {
  const res = await fetch("/api/workspace/state");
  return parseJsonOrError<WorkspaceStatePayload>(res);
}

export async function saveWorkspaceState(
  payload: WorkspaceStatePayload
): Promise<WorkspaceStatePayload> {
  const res = await fetch("/api/workspace/state", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJsonOrError<WorkspaceStatePayload>(res);
}

export async function fetchAnnotations(
  paperId?: string | null,
  libraryName = "medlib"
): Promise<AnnotationItem[]> {
  const params = new URLSearchParams({ library_name: libraryName });
  if (paperId) {
    params.set("paper_id", paperId);
  }
  const res = await fetch(`/api/annotations?${params.toString()}`);
  return parseJsonOrError<AnnotationItem[]>(res);
}

export async function createAnnotation(payload: {
  id?: string;
  paperId: string;
  page: number;
  kind?: AnnotationKind;
  color?: string;
  selectedText?: string;
  title?: string;
  note?: string;
  rects?: NormalizedRect[];
  strokes?: StrokePayload | null;
  libraryName?: string;
}): Promise<AnnotationItem> {
  const res = await fetchWithRetry("/api/annotations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: payload.id ?? null,
      paperId: payload.paperId,
      libraryName: payload.libraryName ?? "medlib",
      page: payload.page,
      kind: payload.kind ?? "highlight",
      color: payload.color ?? "#FACC15",
      selectedText: payload.selectedText ?? "",
      title: payload.title ?? "",
      note: payload.note ?? "",
      rects: payload.rects ?? [],
      strokes: payload.strokes ?? null,
    }),
  });
  return parseJsonOrError<AnnotationItem>(res);
}

export async function updateAnnotationFields(
  annotationId: string,
  payload: AnnotationPatch
): Promise<AnnotationItem> {
  const res = await fetch(
    `/api/annotations/${encodeURIComponent(annotationId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return parseJsonOrError<AnnotationItem>(res);
}

export async function updateAnnotationNote(
  annotationId: string,
  note: string
): Promise<AnnotationItem> {
  return updateAnnotationFields(annotationId, { note });
}

export async function deleteAnnotationRecord(
  annotationId: string
): Promise<void> {
  const res = await fetchWithRetry(
    `/api/annotations/${encodeURIComponent(annotationId)}`,
    { method: "DELETE" }
  );
  // Treat 404 as idempotent success so rapid Undo never desyncs UI vs database
  if (res.status === 404) return;
  await parseJsonOrError<{ status: string }>(res);
}

export async function streamTranslateSelection(
  payload: {
    text: string;
    paperTitle?: string;
    page?: number;
    model?: string;
  },
  callbacks: {
    onToken?: (delta: string) => void;
    onDone?: () => void;
    onError?: (message: string) => void;
  },
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch("/api/translate/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: payload.text,
      paperTitle: payload.paperTitle ?? "",
      page: payload.page ?? 1,
      model: payload.model ?? null,
    }),
    signal,
  });

  if (!res.ok) {
    await parseJsonOrError(res);
    return;
  }
  if (!res.body) {
    throw new Error("翻译响应流不可用");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      for (const line of frame.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (!jsonStr) continue;
        try {
          const event = JSON.parse(jsonStr);
          if (event.type === "token") {
            callbacks.onToken?.(String(event.delta ?? ""));
          } else if (event.type === "done") {
            callbacks.onDone?.();
          } else if (event.type === "error") {
            callbacks.onError?.(String(event.message ?? "翻译失败"));
          }
        } catch {
          // ignore malformed partial frame
        }
      }
    }
  }
}

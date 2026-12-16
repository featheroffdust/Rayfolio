export type WorkspaceNavSection =
  | "my-research"
  | "library"
  | "notes"
  | "method-fusion"
  | "experiments";

export type PaperIndexStatus = "unindexed" | "indexing" | "ready" | "failed";

export interface PaperItem {
  id: string;
  title: string;
  fileName: string;
  authors?: string;
  year?: string;
  tags: string[];
  notes?: string;
  pageCount: number;
  sizeBytes?: number;
  indexStatus: PaperIndexStatus;
  chunkCount?: number;
  indexError?: string;
  lastOpenedPage?: number;
  addedAt?: string;
  updatedAt?: string;
}

export interface PaperOutlineItem {
  level: number;
  title: string;
  page: number;
  rect?: NormalizedRect | null;
}

export interface PaperIndexStatusInfo {
  paperId: string;
  indexStatus: PaperIndexStatus;
  chunkCount: number;
  indexError: string;
  embedModel: string;
}

export interface WorkspaceStatePayload {
  openPaperIds: string[];
  activePaperId: string | null;
  paperPages: Record<string, number>;
  activeSessionId: string | null;
}

export interface CitationItem {
  paperId: string;
  paperTitle: string;
  page: number;
  chunkId?: number;
  score?: number;
  snippet: string;
}

export interface SelectedPdfContext {
  paperId: string;
  paperTitle: string;
  page: number;
  text: string;
  source?: "pdf" | "chat";
  sourceMessageId?: string;
}

export type PaperSkillId =
  | "method_fusion"
  | "tech_roadmap"
  | "method_critique"
  | "repro_experiment_design";

export interface ChatMessageItem {
  paperId?: string | null;
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  skillId?: PaperSkillId | null;
  selectedContext?: SelectedPdfContext | null;
  citations?: CitationItem[];
  isStreaming?: boolean;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  paperId: string | null;
  folderId?: string | null;
  libraryName: string;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatFolderItem {
  id: string;
  name: string;
  sessionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSessionDetail extends ChatSessionSummary {
  messages: ChatMessageItem[];
}

export interface ModelOption {
  id: string;
  label: string;
}

export interface ModelStatusInfo {
  configured: boolean;
  provider: string;
  baseUrl: string;
  defaultModel: string;
  availableModels: ModelOption[];
  embedModel: string;
  embedCached: boolean;
  embedLoaded: boolean;
}

export type RetrievalScope = "paper" | "folder" | "library";

export type AnnotationKind =
  | "highlight"
  | "underline"
  | "strikethrough"
  | "sticky"
  | "ink"
  | "free_highlight";

export type PdfMarkupTool =
  | "hand"
  | "select"
  | "highlight"
  | "underline"
  | "strikethrough"
  | "free_highlight"
  | "pen"
  | "sticky"
  | "eraser";

export type PaperToneMode = "white" | "sepia" | "night";

export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StrokePayload {
  points: Array<[number, number]>;
  widthRatio: number;
}

export interface AnnotationItem {
  id: string;
  paperId: string;
  paperTitle?: string;
  page: number;
  kind: AnnotationKind;
  color: string;
  selectedText: string;
  title: string;
  note: string;
  rects: NormalizedRect[];
  strokes?: StrokePayload | null;
  createdAt: string;
}

export interface MarkupCreateInput {
  id?: string;
  paperId: string;
  page: number;
  kind: AnnotationKind;
  color: string;
  selectedText?: string;
  title?: string;
  note?: string;
  rects?: NormalizedRect[];
  strokes?: StrokePayload | null;
}

export type AnnotationPatch = Partial<
  Pick<AnnotationItem, "title" | "note" | "color" | "kind">
>;

export const NOTABILITY_COLORS: Array<{
  hex: string;
  label: string;
  penOnly?: boolean;
}> = [
  { hex: "#FACC15", label: "琥珀黄（重点/背景）" },
  { hex: "#34D399", label: "薄荷绿（核心方法）" },
  { hex: "#60A5FA", label: "天空蓝（定义/公式）" },
  { hex: "#F472B6", label: "珊瑚粉（疑问/局限）" },
  { hex: "#A78BFA", label: "薰衣草紫（实验结论）" },
  { hex: "#1E293B", label: "深墨黑（钢笔手写）", penOnly: true },
];

export type AgentTabKey = "chat" | "proposal" | "annotations";
export type ConsoleTabKey = "logs" | "charts";
export type ThemeMode = "light" | "dark";

export interface PanelLayoutState {
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  bottomCollapsed: boolean;
}

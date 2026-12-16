import {
  Check,
  ChevronDown,
  ChevronRight,
  Eraser,
  FileCode2,
  FlaskConical,
  Folder,
  FolderCheck,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitCompare,
  Layers,
  MessageSquare,
  MessageSquarePlus,
  PanelRightClose,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import { HandoffButton } from "./HandoffButton";
import { ChatStream, SaveConversationNote } from "@/components/chat/ChatStream";
import { ChatComposer } from "@/components/chat/ChatComposer";
import { AnnotationsTab } from "@/components/annotations/AnnotationsTab";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type {
  AgentTabKey,
  AnnotationItem,
  AnnotationPatch,
  ChatFolderItem,
  ChatMessageItem,
  ChatSessionSummary,
  CitationItem,
  ModelOption,
  PaperItem,
  PaperSkillId,
  RetrievalScope,
  SelectedPdfContext,
} from "@/types/workbench";
import type { PaperFolder } from "@/services/api";

interface ResearchAgentPanelProps {
  activeTab: AgentTabKey;
  onTabChange: (tab: AgentTabKey) => void;
  activePaper: PaperItem | null;
  sessions: ChatSessionSummary[];
  folders: ChatFolderItem[];
  activeSessionId: string | null;
  messages: ChatMessageItem[];
  annotations: AnnotationItem[];
  selectedModel: string;
  availableModels: ModelOption[];
  retrievalScope: RetrievalScope;
  paperFolders: PaperFolder[];
  retrievalFolderId: string;
  folderIndexLabel: string;
  selectedContext: SelectedPdfContext | null;
  composerFocusSeq?: number;
  isGenerating: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onArchiveCurrentToFolder: (
    folderId: string | null,
    newFolderName?: string
  ) => Promise<void> | void;
  onCreateFolder: (name: string) => Promise<void> | void;
  onDeleteFolder: (folderId: string) => Promise<void> | void;
  onSelectModel: (modelId: string) => void;
  onChangeScope: (scope: RetrievalScope) => void;
  onPickFolder: (folderId: string) => void;
  onTriggerIndex: (paperId: string) => void;
  onClearSelectedContext: () => void;
  onSendMessage: (content: string, skillId?: PaperSkillId | null, proposalModel?: string) => void;
  onStopGeneration: () => void;
  onNewConversation: () => void;
  onClearConversation: () => void;
  onRetryChat?: () => void;
  onNoteSaved: () => void;
  onDismissError: () => void;
  onJumpToCitation?: (citation: CitationItem) => void;
  onQuoteSelection?: (ctx: SelectedPdfContext) => void;
  onExplainQuote?: (ctx: SelectedPdfContext) => void;
  onJumpToAnnotation?: (annotation: AnnotationItem) => void;
  onQuoteAnnotation?: (annotation: AnnotationItem) => void;
  onExplainAnnotation?: (annotation: AnnotationItem) => void;
  onUpdateAnnotation?: (
    id: string,
    payload: AnnotationPatch
  ) => Promise<void> | void;
  onDeleteAnnotation?: (id: string) => void;
  onCollapse: () => void;
}

const DEFAULT_MODELS: ModelOption[] = [
  { id: "deepseek-flash", label: "DeepSeek Flash" },
  { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
];

const TABS: Array<{ key: AgentTabKey; label: string }> = [
  { key: "chat", label: "对话" },
  { key: "proposal", label: "技术方案" },
  { key: "annotations", label: "批注" },
];

const PROPOSAL_ACTIONS: Array<{
  skillId: PaperSkillId;
  title: string;
  instruction?: string;
  icon: typeof Layers;
}> = [
  {
    skillId: "tech_roadmap",
    title: "生成核心技术路线与模块拆解",
    icon: Layers,
  },
  {
    skillId: "method_critique",
    title: "分析模型假设与方法局限性",
    icon: GitCompare,
  },
  {
    skillId: "repro_experiment_design",
    title: "提炼核心算法并设计替代仿真与 Baseline",
    instruction: "请从论文中提炼核心算法流程与模块机制；由于我本地没有该论文的数据集，请基于论文任务设定，为我设计一套可落地的合成仿真数据方案和 Baseline 对比实验。",
    icon: FlaskConical,
  },
];

export function ResearchAgentPanel({
  activeTab,
  onTabChange,
  activePaper,
  sessions,
  folders,
  activeSessionId,
  messages,
  annotations,
  selectedModel,
  availableModels,
  retrievalScope,
  paperFolders,
  retrievalFolderId,
  folderIndexLabel,
  selectedContext,
  composerFocusSeq,
  isGenerating,
  statusMessage,
  errorMessage,
  onSelectSession,
  onDeleteSession,
  onArchiveCurrentToFolder,
  onCreateFolder,
  onDeleteFolder,
  onSelectModel,
  onChangeScope,
  onPickFolder,
  onTriggerIndex,
  onClearSelectedContext,
  onSendMessage,
  onStopGeneration,
  onNewConversation,
  onClearConversation,
  onRetryChat,
  onNoteSaved,
  onDismissError,
  onJumpToCitation,
  onQuoteSelection,
  onExplainQuote,
  onJumpToAnnotation,
  onQuoteAnnotation,
  onExplainAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onCollapse,
}: ResearchAgentPanelProps) {
  const models = availableModels.length > 0 ? availableModels : DEFAULT_MODELS;

  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false);
  const [newFolderDraft, setNewFolderDraft] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerFolderDraft, setDrawerFolderDraft] = useState("");
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const activeFolder = activeSession?.folderId
    ? folders.find((f) => f.id === activeSession.folderId) ?? null
    : null;

  const [proposalModel, setProposalModel] = useState(() =>
    localStorage.getItem("rayfolio.proposalModel") === "deepseek-v4-pro" ? "deepseek-v4-pro" : "deepseek-flash"
  );

  const handleProposalAction = (action: (typeof PROPOSAL_ACTIONS)[number]) => {
    onTabChange("chat");
    onSendMessage(action.instruction ?? action.title, action.skillId, proposalModel);
  };

  const skillTitleSet = new Set(PROPOSAL_ACTIONS.map((a) => a.instruction ?? a.title));
  let latestProposalMessage: ChatMessageItem | null = null;
  let conversationProposal: { message: ChatMessageItem; paperId: string; title?: string } | undefined;
  let paperProposal: typeof conversationProposal;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role !== "assistant" || (!m.content && !m.isStreaming)) continue;
    const prevUser = i > 0 ? messages[i - 1] : null;
    const references = new Set(m.citations?.map(c => c.paperId));
    const owner = m.paperId ?? prevUser?.paperId ??
      (references.size === 1 ? m.citations?.[0]?.paperId : references.size === 0 ? activeSession?.paperId : undefined);
    if (
      m.skillId ||
      (prevUser?.role === "user" && (skillTitleSet.has(prevUser.content.trim()) ||
        /技术方案|实验方案|实验设计|仿真方案|方法融合/.test(prevUser.content)))
    ) {
      if (!latestProposalMessage && owner === activePaper?.id) latestProposalMessage = m;
      if (owner && !m.isStreaming && m.content.trim() && !m.content.trimEnd().endsWith("*(已停止生成)*")) {
        const title = m.citations?.find(c => c.paperId === owner)?.paperTitle ??
          (owner === activePaper?.id ? activePaper.title : undefined);
        const proposal = { message: m, paperId: owner, title };
        conversationProposal ??= proposal;
        if (owner === activePaper?.id) paperProposal ??= proposal;
      }
    }
  }
  const handoffProposal = activeTab === "chat" ? conversationProposal : paperProposal;

  const handleCreateAndArchive = async () => {
    const trimmed = newFolderDraft.trim();
    if (!trimmed) return;
    await onArchiveCurrentToFolder(null, trimmed);
    setNewFolderDraft("");
    setArchiveMenuOpen(false);
  };

  const handleDrawerCreateFolder = async () => {
    const trimmed = drawerFolderDraft.trim();
    if (!trimmed) return;
    await onCreateFolder(trimmed);
    setDrawerFolderDraft("");
  };

  const unfiledSessions = sessions.filter((s) => !s.folderId);

  return (
    <aside className="agent-panel h-full w-full flex flex-col bg-panel-agent overflow-hidden">
      {/* Panel Header */}
      <div className="h-9 shrink-0 border-b border-border bg-panel-toolbar px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="text-[13px] font-semibold text-selected-foreground shrink-0">
            Research Agent
          </span>

          <button
            type="button"
            onClick={() => setDrawerOpen((prev) => !prev)}
            title="打开对话文件夹与历史会话列表"
            className={cn(
              "ml-1 inline-flex items-center gap-1 rounded border px-1.5 h-6 text-[11px] transition-colors",
              drawerOpen
                ? "border-softblue-border bg-softblue-bg text-softblue-fg font-medium"
                : "border-border bg-surface inactive-label text-muted-foreground hover:text-foreground"
            )}
          >
            <FolderOpen className="h-3 w-3 shrink-0" />
            <span>对话夹</span>
            {(folders.length > 0 || sessions.length > 0) && (
              <span className="font-mono text-[10px] opacity-80">
                ({sessions.length})
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <Button
            variant="ghost"
            size="icon"
            disabled={isGenerating}
            onClick={() => {
              onTabChange("chat");
              onNewConversation();
            }}
            title="新建空白对话"
            className="h-6 w-6"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onCollapse}
            title="折叠右侧面板"
            className="h-6 w-6"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Collapsible Conversation Folders & History Drawer */}
      {drawerOpen && (
        <div className="shrink-0 max-h-60 overflow-y-auto border-b border-border bg-surface-muted/60 px-3 py-2.5 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-foreground">
              对话文件夹与历史记录
            </span>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="text-muted-foreground hover:text-foreground"
              title="收起对话夹"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Quick Create Folder Input */}
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={drawerFolderDraft}
              onChange={(e) => setDrawerFolderDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleDrawerCreateFolder();
                }
              }}
              placeholder="新建对话文件夹（如：实验方案、公式推导）..."
              className="min-w-0 flex-1 h-6 rounded border border-input bg-surface px-2 text-[11px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <Button
              variant="outline"
              size="xs"
              disabled={!drawerFolderDraft.trim()}
              onClick={() => void handleDrawerCreateFolder()}
            >
              <FolderPlus className="h-3 w-3" />
              新建
            </Button>
          </div>

          {/* Folders Tree */}
          {folders.length > 0 && (
            <div className="space-y-1">
              {folders.map((folder) => {
                const folderSessions = sessions.filter(
                  (s) => s.folderId === folder.id
                );
                const isExpanded = expandedFolders[folder.id] ?? true;
                return (
                  <div
                    key={folder.id}
                    className="rounded border border-border bg-surface overflow-hidden"
                  >
                    <div className="flex items-center justify-between px-2 py-1 bg-surface-muted/40">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedFolders((prev) => ({
                            ...prev,
                            [folder.id]: !isExpanded,
                          }))
                        }
                        className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground min-w-0 flex-1 text-left"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3 w-3 text-muted-foreground shrink-0" />
                        ) : (
                          <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />
                        )}
                        <Folder className="h-3 w-3 text-primary shrink-0" />
                        <span className="truncate">{folder.name}</span>
                        <span className="font-mono text-[10px] text-muted-foreground shrink-0">
                          ({folderSessions.length})
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void onDeleteFolder(folder.id)}
                        className="p-0.5 text-muted-foreground hover:text-red-600 transition-colors"
                        title="删除文件夹（内部对话保留为未归档）"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="px-1.5 py-1 space-y-0.5">
                        {folderSessions.length === 0 ? (
                          <div className="px-2 py-1 text-[10.5px] text-muted-foreground">
                            暂无归档对话，点击下方「收入文件夹」可归入此处
                          </div>
                        ) : (
                          folderSessions.map((sess) => (
                            <div
                              key={sess.id}
                              className={cn(
                                "group flex items-center justify-between gap-1 rounded px-2 py-1 text-[11px]",
                                sess.id === activeSessionId
                                  ? "bg-accent text-accent-foreground font-medium"
                                  : "text-muted-foreground dark:text-foreground/85 hover:bg-muted"
                              )}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectSession(sess.id);
                                  onTabChange("chat");
                                }}
                                className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                              >
                                <MessageSquare className="h-3 w-3 shrink-0 opacity-70" />
                                <span className="truncate">{sess.title}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteSession(sess.id)}
                                className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-red-600 shrink-0"
                                title="删除该会话"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Unfiled Sessions */}
          <div className="space-y-0.5">
            <div className="text-[10.5px] font-medium text-muted-foreground px-1">
              未归档对话 ({unfiledSessions.length})
            </div>
            {unfiledSessions.length === 0 ? (
              <div className="px-1 text-[10.5px] text-muted-foreground">
                暂无未归档历史会话
              </div>
            ) : (
              unfiledSessions.map((sess) => (
                <div
                  key={sess.id}
                  className={cn(
                    "group flex items-center justify-between gap-1 rounded px-2 py-1 text-[11px]",
                    sess.id === activeSessionId
                      ? "bg-accent text-accent-foreground font-medium"
                      : "text-muted-foreground dark:text-foreground/85 hover:bg-muted"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSession(sess.id);
                      onTabChange("chat");
                    }}
                    className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                  >
                    <MessageSquare className="h-3 w-3 shrink-0 opacity-70" />
                    <span className="truncate">{sess.title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteSession(sess.id)}
                    className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-red-600 shrink-0"
                    title="删除该会话"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Sub-tabs: 对话 / 技术方案 / 批注 */}
      <div className="h-8 shrink-0 border-b border-border px-2.5 flex items-center justify-between gap-1.5 bg-panel-inspector">
        <div className="h-full flex items-center gap-2.5 shrink-0">
          {TABS.map((tab) => {
            const isActive = activeTab === tab.key;
            const visibleAnnotationCount = annotations.filter(
              (a) => a.kind !== "ink" && a.kind !== "free_highlight"
            ).length;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onTabChange(tab.key)}
                className={cn(
                  "relative h-full inline-flex items-center gap-1 text-xs whitespace-nowrap shrink-0 transition-colors",
                  isActive
                    ? "font-medium text-selected-foreground"
                    : "inactive-label text-muted-foreground hover:text-selected-foreground"
                )}
              >
                <span>{tab.label}</span>
                {tab.key === "annotations" && visibleAnnotationCount > 0 && (
                  <span className="rounded-full bg-softblue-bg border border-softblue-border/70 px-1.5 text-[10px] text-softblue-fg">
                    {visibleAnnotationCount}
                  </span>
                )}
                {isActive && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-full" />
                )}
              </button>
            );
          })}
        </div>

      </div>

      <div className={cn(
        "relative flex shrink-0 flex-wrap items-center justify-end gap-1 bg-panel-inspector px-2",
        activeTab === "proposal" ? "order-last border-t py-2" : activeTab === "chat" && "border-b py-1"
      )}>
        {activeTab === "chat" && (
          <div className="flex items-center gap-0.5 min-w-0">
            <button
              type="button"
              disabled={messages.length === 0 && !isGenerating}
              onClick={onClearConversation}
              title="清除当前对话的所有消息"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] whitespace-nowrap shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 transition-colors"
            >
              <Eraser className="h-3 w-3 shrink-0" />
              <span>清除</span>
            </button>

            <button
              type="button"
              onClick={() => setArchiveMenuOpen((prev) => !prev)}
              title="将当前对话收入文件夹归档管理"
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] whitespace-nowrap transition-colors max-w-[104px] border",
                activeFolder
                  ? "bg-softblue-bg text-softblue-fg border-softblue-border font-medium"
                  : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {activeFolder ? (
                <>
                  <FolderCheck className="h-3 w-3 shrink-0" />
                  <span className="truncate">{activeFolder.name}</span>
                </>
              ) : (
                <>
                  <FolderInput className="h-3 w-3 shrink-0" />
                  <span>收入文件夹</span>
                </>
              )}
            </button>

            {/* Archive-to-Folder Popover Menu */}
            {archiveMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setArchiveMenuOpen(false)}
                />
                <div className="absolute right-2 top-full mt-1 z-50 w-64 max-w-[calc(100%-1rem)] max-h-[min(55vh,22rem)] overflow-y-auto rounded-md border border-border bg-surface p-2 shadow-md space-y-2 text-xs">
                  <div className="text-[11px] font-semibold text-foreground px-1">
                    将当前对话收入文件夹
                  </div>

                  {folders.length > 0 ? (
                    <div className="max-h-36 overflow-y-auto space-y-0.5">
                      {folders.map((folder) => {
                        const isCurrent = activeFolder?.id === folder.id;
                        return (
                          <button
                            key={folder.id}
                            type="button"
                            onClick={() => {
                              void onArchiveCurrentToFolder(folder.id);
                              setArchiveMenuOpen(false);
                            }}
                            className={cn(
                              "w-full flex items-center justify-between rounded px-2 py-1.5 text-[11.5px] transition-colors",
                              isCurrent
                                ? "bg-accent text-accent-foreground font-medium"
                                : "text-foreground hover:bg-muted"
                            )}
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <Folder className="h-3.5 w-3.5 text-primary shrink-0" />
                              <span className="truncate">{folder.name}</span>
                            </span>
                            {isCurrent && (
                              <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-1 text-[11px] text-muted-foreground">
                      暂无文件夹，在下方输入名称即可一键创建并归入：
                    </div>
                  )}

                  {activeFolder && (
                    <button
                      type="button"
                      onClick={() => {
                        void onArchiveCurrentToFolder(null);
                        setArchiveMenuOpen(false);
                      }}
                      className="w-full text-left rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground border-t border-border pt-1.5"
                    >
                      移出「{activeFolder.name}」（恢复为未归档）
                    </button>
                  )}

                  <div className="pt-1.5 border-t border-border flex items-center gap-1">
                    <input
                      type="text"
                      value={newFolderDraft}
                      onChange={(e) => setNewFolderDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCreateAndArchive();
                        } else if (e.key === "Escape") {
                          setArchiveMenuOpen(false);
                        }
                      }}
                      placeholder="新建文件夹并收入..."
                      autoFocus
                      className="min-w-0 flex-1 h-6 rounded border border-input bg-surface px-2 text-[11px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                    <Button
                      size="xs"
                      disabled={!newFolderDraft.trim()}
                      onClick={() => void handleCreateAndArchive()}
                    >
                      收入
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
        <HandoffButton paperId={handoffProposal?.paperId ?? activePaper?.id} sessionId={activeSessionId}
          assistantMessageId={handoffProposal?.message.id}
          paperTitle={handoffProposal ? handoffProposal.title : activePaper?.title}
          generating={isGenerating} placement={activeTab === "annotations" ? "hidden" : activeTab} />
      </div>

      {/* Tab Body */}
      {activeTab === "chat" && (
        <div className="flex-1 min-h-0 flex flex-col">
          <ChatStream
            messages={messages}
            activePaper={activePaper}
            scope={retrievalScope}
            paperFolders={paperFolders}
            retrievalFolderId={retrievalFolderId}
            folderIndexLabel={folderIndexLabel}
            isGenerating={isGenerating}
            statusMessage={statusMessage}
            errorMessage={errorMessage}
            onChangeScope={onChangeScope}
            onPickFolder={onPickFolder}
            onTriggerIndex={onTriggerIndex}
            onQuickPrompt={onSendMessage}
            onRetryChat={onRetryChat}
            onNoteSaved={onNoteSaved}
            onDismissError={onDismissError}
            onJumpToCitation={onJumpToCitation}
            onQuoteSelection={onQuoteSelection}
            onExplainQuote={onExplainQuote}
          />
          <ChatComposer
            selectedModel={selectedModel}
            availableModels={models}
            selectedContext={selectedContext}
            focusSeq={composerFocusSeq}
            isGenerating={isGenerating}
            onSelectModel={onSelectModel}
            onClearSelectedContext={onClearSelectedContext}
            onSend={onSendMessage}
            onStop={onStopGeneration}
          />
        </div>
      )}

      {activeTab === "proposal" && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
          <div className="rounded-md border border-border bg-surface-muted/50 p-3 space-y-2">
            <div className="flex items-center justify-between gap-1 whitespace-nowrap [container-type:inline-size]">
              <span className="flex items-center gap-1 text-[clamp(10px,4.3cqi,12px)] font-medium text-foreground">
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span>单篇论文技术方案提炼</span>
              </span>
              <Badge variant="accent" className="shrink-0 px-1 text-[clamp(9px,3.75cqi,10.5px)]">
                BGE-M3 + DeepSeek
              </Badge>
            </div>
            <p className="text-[11.5px] text-muted-foreground leading-relaxed">
              {activePaper
                ? `当前针对《${activePaper.title}》检索关键章节并在对话流中生成结构化技术分析：`
                : "请先在左侧选择一篇 PDF 论文，即可一键生成结构化技术方案："}
            </p>
            <div className="space-y-1.5 pt-1">
              <div className="flex gap-1 rounded-md bg-muted p-1" role="group" aria-label="方案生成模式">
                {[
                  ["deepseek-flash", "快速 · Flash"],
                  ["deepseek-v4-pro", "深度 · V4 Pro"],
                ].map(([model, label]) => (
                  <button type="button" key={model} aria-pressed={model === proposalModel}
                    className={cn("flex-1 rounded py-1 text-[11px]", model === proposalModel
                      ? "bg-surface font-medium text-primary shadow-sm" : "inactive-label text-muted-foreground")}
                    onClick={() => {
                      setProposalModel(model);
                      localStorage.setItem("rayfolio.proposalModel", model);
                    }}>{label}</button>
                ))}
              </div>
              {PROPOSAL_ACTIONS.map((action) => {
                const Icon = action.icon;
                return (
                  <button
                    key={action.skillId}
                    type="button"
                    data-skill-id={action.skillId}
                    disabled={!activePaper || isGenerating}
                    onClick={() => handleProposalAction(action)}
                    className="w-full flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-left text-xs text-foreground hover:bg-muted transition-colors disabled:opacity-45"
                  >
                    <Icon className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span>{action.title}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {latestProposalMessage && (
            <div className="rounded-md border border-border bg-chat-ai p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-border/70">
                <span className="text-xs font-semibold text-selected-foreground">
                  最近生成的技术方案报告
                </span>
                <button
                  type="button"
                  onClick={() => onTabChange("chat")}
                  className="text-[11px] font-medium text-primary hover:underline"
                >
                  在对话流中查看
                </button>
              </div>
              <SaveConversationNote key={latestProposalMessage.id} messages={messages} answer={latestProposalMessage} onSaved={onNoteSaved} />
              {latestProposalMessage.content ? (
                <MarkdownMessage
                  content={latestProposalMessage.content}
                  onInlinePageClick={(page) => {
                    const matchedCit = latestProposalMessage?.citations?.find(
                      (c) => c.page === page
                    );
                    const fallbackPaperId =
                      matchedCit?.paperId ||
                      latestProposalMessage?.citations?.[0]?.paperId ||
                      activePaper?.id;
                    if (fallbackPaperId) {
                      onJumpToCitation?.({
                        paperId: fallbackPaperId,
                        paperTitle:
                          matchedCit?.paperTitle ||
                          latestProposalMessage?.citations?.[0]?.paperTitle ||
                          activePaper?.title ||
                          "",
                        page,
                        snippet: matchedCit?.snippet || "",
                      });
                    }
                  }}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  正在生成结构化方案报告...
                </p>
              )}
            </div>
          )}

        </div>
      )}

      {activeTab === "annotations" && (
        <AnnotationsTab
          annotations={annotations}
          activePaperId={activePaper?.id ?? null}
          onJumpToAnnotation={onJumpToAnnotation}
          onQuoteAnnotation={onQuoteAnnotation}
          onExplainAnnotation={onExplainAnnotation}
          onUpdateAnnotation={onUpdateAnnotation}
          onDeleteAnnotation={onDeleteAnnotation}
        />
      )}
    </aside>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TopTitleBar } from "@/components/layout/TopTitleBar";
import { LeftSidebar } from "@/components/layout/LeftSidebar";
import { LibraryWorkspace } from "@/components/layout/LibraryWorkspace";
import { WorkspaceLayout } from "@/components/layout/WorkspaceLayout";
import { ResearchNotesWorkspace } from "@/components/layout/ResearchNotesWorkspace";

import { useWorkspaceBackground } from "@/components/layout/useWorkspaceBackground";
import { PdfWorkspace } from "@/components/pdf/PdfWorkspace";
import { ResearchAgentPanel } from "@/components/chat/ResearchAgentPanel";
import { ExperimentConsole } from "@/components/experiments/ExperimentConsole";
import {
  clearSessionMessages,
  createAnnotation,
  createChatFolder,
  createSession,
  deleteAnnotationRecord,
  deleteChatFolder,
  deletePaperRecord,
  deleteSession,
  fetchAnnotations,
  fetchChatFolders,
  fetchModelStatus,
  fetchPaperFolders,
  fetchPaperIndexStatus,
  fetchPapers,
  fetchSessionDetail,
  fetchSessions,
  fetchWorkspaceState,
  saveWorkspaceState,
  streamChatConversation,
  triggerPaperIndex,
  updateAnnotationFields,
  updatePaperMetadata,
  updateSession,
  uploadPaper,
  type PaperFolder,
} from "@/services/api";
import type {
  AgentTabKey,
  AnnotationItem,
  AnnotationPatch,
  MarkupCreateInput,
  ChatFolderItem,
  ChatMessageItem,
  ChatSessionSummary,
  CitationItem,
  ModelStatusInfo,
  PanelLayoutState,
  PaperItem,
  PaperSkillId,
  RetrievalScope,
  SelectedPdfContext,
  ThemeMode,
  WorkspaceNavSection,
} from "@/types/workbench";

const LAYOUT_STORAGE_KEY = "rayfolio.layout.v1";
const THEME_STORAGE_KEY = "rayfolio.theme.v1";

const DEFAULT_LAYOUT: PanelLayoutState = {
  leftWidth: 240,
  rightWidth: 400,
  bottomHeight: 130,
  leftCollapsed: false,
  rightCollapsed: false,
  bottomCollapsed: true,
};

function loadInitialLayout(): PanelLayoutState {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY) ?? localStorage.getItem("researchmind.layout.v1");
    if (!raw) return DEFAULT_LAYOUT;
    const parsed = { ...DEFAULT_LAYOUT, ...JSON.parse(raw) };
    parsed.bottomHeight = Math.min(
      Math.max(Number(parsed.bottomHeight) || 130, 64),
      260
    );
    return parsed;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

function loadInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY) ?? localStorage.getItem("researchmind.theme.v1");
    return saved === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(loadInitialTheme);
  const background = useWorkspaceBackground();
  const [layout, setLayout] = useState<PanelLayoutState>(loadInitialLayout);

  const [activeSection, setActiveSection] =
    useState<WorkspaceNavSection>("my-research");
  const [notesVersion, setNotesVersion] = useState(0);
  const [sidebarNotice, setSidebarNotice] = useState<string | null>(null);

  // Literature & PDF tabs state
  const [papers, setPapers] = useState<PaperItem[]>([]);
  const [paperFolders, setPaperFolders] = useState<PaperFolder[]>();
  const [paperFoldersError, setPaperFoldersError] = useState(false);
  const paperFolderRequestRef = useRef(0);
  const loadPaperFolders = useCallback(async () => {
    const request = ++paperFolderRequestRef.current;
    setPaperFoldersError(false);
    try {
      const items = await fetchPaperFolders();
      if (request === paperFolderRequestRef.current) setPaperFolders(items);
    } catch {
      if (request === paperFolderRequestRef.current) setPaperFoldersError(true);
    }
  }, []);
  useEffect(() => { void loadPaperFolders(); }, [loadPaperFolders]);
  const [isLoadingPapers, setIsLoadingPapers] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [papersError, setPapersError] = useState<string | null>(null);

  const [openPaperIds, setOpenPaperIds] = useState<string[]>([]);
  const [activePaperId, setActivePaperId] = useState<string | null>(null);
  const [paperPages, setPaperPages] = useState<Record<string, number>>({});
  const [paperSearch, setPaperSearch] = useState("");
  const [externalJump, setExternalJump] = useState<{
    paperId: string;
    page: number;
    seq: number;
    original?: boolean;
  } | null>(null);

  const workspaceLoadedRef = useRef(false);
  const jumpSeqRef = useRef(1);
  const pagePersistTimerRef = useRef<number | null>(null);

  // Model, RAG, Annotations & Streaming Chat state
  const [agentTab, setAgentTab] = useState<AgentTabKey>("chat");
  const [modelStatus, setModelStatus] = useState<ModelStatusInfo | null>(null);
  const [selectedModel, setSelectedModel] = useState("deepseek-flash");
  const [retrievalScope, setRetrievalScope] = useState<RetrievalScope>("paper");
  const [retrievalFolderId, setRetrievalFolderId] = useState("");
  const retrievalFolder = paperFolders?.find((folder) => folder.id === retrievalFolderId);
  const folderIndexLabel = useMemo(() => {
    if (!retrievalFolder) return "";
    const members = new Set(retrievalFolder.paperIds);
    const folderPapers = papers.filter((paper) => members.has(paper.id));
    const indexed = folderPapers.filter((paper) => paper.indexStatus === "ready").length;
    return `${indexed}/${folderPapers.length} 篇已索引`;
  }, [papers, retrievalFolder]);
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [folders, setFolders] = useState<ChatFolderItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const deletedAnnotationIdsRef = useRef<Set<string>>(new Set());
  const annotationOpChainRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const [selectedContext, setSelectedContext] =
    useState<SelectedPdfContext | null>(null);
  const [composerFocusSeq, setComposerFocusSeq] = useState(0);

  const [isGenerating, setIsGenerating] = useState(false);
  const [chatStatus, setChatStatus] = useState<string | null>(null);
  const [retryChat, setRetryChat] = useState<{
    content: string;
    context: SelectedPdfContext | null;
    skillId?: PaperSkillId | null;
    paperId?: string;
    sessionId: string | null;
    fusionPaperIds?: string[];
    proposalModel?: string;
    userMessageIds: string[];
    error: string;
  } | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // ignore storage errors
    }
  }, [layout]);

  const loadInitialWorkspace = useCallback(async () => {
    setIsLoadingPapers(true);
    setPapersError(null);
    try {
      const [
        loadedPapers,
        savedState,
        statusInfo,
        loadedSessions,
        loadedFolders,
        loadedAnnotations,
      ] = await Promise.all([
        fetchPapers(),
        fetchWorkspaceState().catch(() => ({
          openPaperIds: [] as string[],
          activePaperId: null,
          paperPages: {} as Record<string, number>,
          activeSessionId: null,
        })),
        fetchModelStatus().catch(() => null),
        fetchSessions().catch(() => [] as ChatSessionSummary[]),
        fetchChatFolders().catch(() => [] as ChatFolderItem[]),
        fetchAnnotations().catch(() => [] as AnnotationItem[]),
      ]);

      setPapers(loadedPapers);
      setSessions(loadedSessions);
      setFolders(loadedFolders);
      setAnnotations(loadedAnnotations);

      if (statusInfo) {
        setModelStatus(statusInfo);
        setSelectedModel(statusInfo.defaultModel || "deepseek-flash");
      }

      const existingIds = new Set(loadedPapers.map((p) => p.id));
      const restoredTabs = savedState.openPaperIds.filter((id) =>
        existingIds.has(id)
      );

      if (restoredTabs.length > 0) {
        setOpenPaperIds(restoredTabs);
        const restoredActive =
          savedState.activePaperId && existingIds.has(savedState.activePaperId)
            ? savedState.activePaperId
            : restoredTabs[0];
        setActivePaperId(restoredActive);
      } else if (loadedPapers.length > 0) {
        setOpenPaperIds([loadedPapers[0].id]);
        setActivePaperId(loadedPapers[0].id);
      } else {
        setOpenPaperIds([]);
        setActivePaperId(null);
      }

      const mergedPages: Record<string, number> = {};
      for (const p of loadedPapers) {
        mergedPages[p.id] =
          savedState.paperPages[p.id] ?? p.lastOpenedPage ?? 1;
      }
      setPaperPages(mergedPages);

      const targetSessionId =
        savedState.activeSessionId &&
        loadedSessions.some((s) => s.id === savedState.activeSessionId)
          ? savedState.activeSessionId
          : loadedSessions[0]?.id ?? null;

      if (targetSessionId) {
        try {
          const detail = await fetchSessionDetail(targetSessionId);
          setActiveSessionId(detail.id);
          setMessages(detail.messages);
          if (detail.model) {
            setSelectedModel(detail.model);
          }
        } catch {
          setActiveSessionId(null);
        }
      }

      workspaceLoadedRef.current = true;
    } catch (err) {
      setPapersError(
        err instanceof Error
          ? err.message
          : "无法连接本地 FastAPI 后端（127.0.0.1:8008）"
      );
    } finally {
      setIsLoadingPapers(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialWorkspace();
  }, [loadInitialWorkspace]);

  // Persist open tabs, active paper, current reading pages, and active chat session
  useEffect(() => {
    if (!workspaceLoadedRef.current) return;
    const timer = window.setTimeout(() => {
      void saveWorkspaceState({
        openPaperIds,
        activePaperId,
        paperPages,
        activeSessionId,
      }).catch(() => undefined);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [openPaperIds, activePaperId, paperPages, activeSessionId]);

  // Poll BGE-M3 index status while any paper is currently indexing
  const indexingIdsKey = papers
    .filter((p) => p.indexStatus === "indexing")
    .map((p) => p.id)
    .join(",");

  useEffect(() => {
    if (!indexingIdsKey) return;
    const ids = indexingIdsKey.split(",").filter(Boolean);

    const timer = window.setInterval(async () => {
      for (const id of ids) {
        try {
          const info = await fetchPaperIndexStatus(id);
          setPapers((prev) =>
            prev.map((p) =>
              p.id === id
                ? {
                    ...p,
                    indexStatus: info.indexStatus,
                    chunkCount: info.chunkCount,
                    indexError: info.indexError,
                  }
                : p
            )
          );
          if (info.indexStatus === "ready") {
            setChatStatus(
              `BGE-M3 向量索引构建完成（共 ${info.chunkCount} 个语义片段）。`
            );
          }
        } catch {
          // ignore transient poll error
        }
      }
    }, 2200);

    return () => window.clearInterval(timer);
  }, [indexingIdsKey]);

  const handleTriggerIndex = useCallback(async (paperId: string) => {
    setChatError(null);
    try {
      const info = await triggerPaperIndex(paperId);
      setPapers((prev) =>
        prev.map((p) =>
          p.id === paperId
            ? {
                ...p,
                indexStatus: info.indexStatus,
                chunkCount: info.chunkCount,
                indexError: info.indexError,
              }
            : p
        )
      );
      setChatStatus("已在后台启动本地 BGE-M3 向量索引构建...");
    } catch (err) {
      setChatError(
        `索引启动失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  }, []);

  const fusionDialog = useRef<HTMLDialogElement>(null);
  const [fusionIds, setFusionIds] = useState<string[]>([]);
  const [fusionGoal, setFusionGoal] = useState("");

  const handleSelectSection = (section: WorkspaceNavSection) => {
    setActiveSection(section);
    if (section === "method-fusion") {
      if (!activePaper || papers.length < 2) {
        setSidebarNotice("请先导入至少两篇论文，并打开主论文。");
        return;
      }
      setSidebarNotice(null);
      setFusionIds([]);
      fusionDialog.current?.showModal();
    } else if (section === "experiments") {
      setSidebarNotice(activePaper ? null : "请先打开论文查看实验记录。");
      setLayout((prev) => ({ ...prev, bottomCollapsed: false }));
    } else {
      setSidebarNotice(null);
    }
  };

  const handleImportRequest = async (files: FileList, folderName?: string) => {
    if (isUploading) return;
    if (folderName === "") {
      setSidebarNotice("无法读取所选目录，请重新选择文件夹。");
      return;
    }
    const pdfFiles = Array.from(files).filter((file) => /\.pdf$/i.test(file.name));
    if (pdfFiles.length === 0) {
      setSidebarNotice("所选内容中没有 PDF 文件。");
      return;
    }

    setIsUploading(true);
    setSidebarNotice(null);
    try {
      const imported: PaperItem[] = [];
      const failed: string[] = [];
      for (const file of pdfFiles) {
        try {
          imported.push(await uploadPaper(file, "medlib", folderName));
        } catch (err) {
          failed.push(`${file.name}（${err instanceof Error ? err.message : "上传异常"}）`);
        }
      }

      if (folderName && imported.length) await loadPaperFolders();
      const lastImported = imported[imported.length - 1];
      if (lastImported) {
        const byId = new Map(imported.map((paper) => [paper.id, paper]));
        setPapers((previous) => [
          ...[...byId.values()].reverse(), ...previous.filter((paper) => !byId.has(paper.id)),
        ]);
        if (!folderName) {
          setOpenPaperIds((previous) => [...new Set([...previous, ...byId.keys()])]);
          setActivePaperId(lastImported.id);
        }
      }
      const location = folderName ? `，归入「${folderName}」` : "";
      const errors = failed.length ? `，${failed.length} 个文件失败：${failed[0]}` : "";
      setSidebarNotice(`已导入 ${imported.length} 个 PDF${location}${errors}。`);
    } finally {
      setIsUploading(false);
    }
  };

  const handleSelectPaper = (paperId: string) => {
    setActiveSection("my-research");
    setActivePaperId(paperId);
    setOpenPaperIds((prev) =>
      prev.includes(paperId) ? prev : [...prev, paperId]
    );
  };

  const handleCloseTab = (paperId: string) => {
    setOpenPaperIds((prev) => {
      const next = prev.filter((id) => id !== paperId);
      if (activePaperId === paperId) {
        setActivePaperId(next[next.length - 1] ?? null);
      }
      return next;
    });
  };

  const handleRemovePaper = async (paperId: string) => {
    try {
      await deletePaperRecord(paperId, false);
      setPapers((prev) => prev.filter((p) => p.id !== paperId));
      setPaperFolders((previous) => previous?.map((folder) => ({
        ...folder, paperIds: folder.paperIds.filter((id) => id !== paperId),
      })));
      handleCloseTab(paperId);
    } catch (err) {
      setSidebarNotice(
        `移除失败：${err instanceof Error ? err.message : "请求失败"}`
      );
    }
  };

  const handlePageChange = useCallback((paperId: string, page: number) => {
    setPaperPages((prev) => {
      if (prev[paperId] === page) return prev;
      return { ...prev, [paperId]: page };
    });
    if (pagePersistTimerRef.current !== null) {
      window.clearTimeout(pagePersistTimerRef.current);
    }
    pagePersistTimerRef.current = window.setTimeout(() => {
      pagePersistTimerRef.current = null;
      void updatePaperMetadata(paperId, { lastOpenedPage: page }).catch(
        () => undefined
      );
    }, 750);
  }, []);

  const handleJumpToCitation = useCallback(
    (citation: CitationItem, original = false) => {
      const exists = papers.some((p) => p.id === citation.paperId);
      if (!exists) return;
      setActiveSection("my-research");
      setOpenPaperIds((prev) =>
        prev.includes(citation.paperId) ? prev : [...prev, citation.paperId]
      );
      setActivePaperId(citation.paperId);
      setPaperPages((prev) => ({
        ...prev,
        [citation.paperId]: citation.page,
      }));
      jumpSeqRef.current += 1;
      setExternalJump({
        paperId: citation.paperId,
        page: citation.page,
        seq: jumpSeqRef.current,
        original,
      });
    },
    [papers]
  );

  const handleSelectSession = async (sessionId: string) => {
    if (isGenerating) return;
    setChatError(null);
    setChatStatus(null);
    try {
      const detail = await fetchSessionDetail(sessionId);
      setActiveSessionId(detail.id);
      setMessages(detail.messages);
      if (detail.model) {
        setSelectedModel(detail.model);
      }
    } catch (err) {
      setChatError(
        `加载会话失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleNewConversation = () => {
    if (isGenerating) return;
    setActiveSessionId(null);
    setMessages([]);
    setSelectedContext(null);
    setChatError(null);
    setChatStatus(null);
  };

  const handleClearConversation = async () => {
    if (isGenerating) {
      handleStopGeneration();
    }
    setChatError(null);
    setSelectedContext(null);
    if (!activeSessionId) {
      setMessages([]);
      setChatStatus("已清除当前对话。");
      return;
    }
    try {
      await clearSessionMessages(activeSessionId);
      setMessages([]);
      const refreshed = await fetchSessions().catch(() => null);
      if (refreshed) setSessions(refreshed);
      setChatStatus("已清除当前对话消息。");
    } catch (err) {
      setChatError(
        `清除失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (isGenerating && sessionId === activeSessionId) {
      handleStopGeneration();
    }
    setChatError(null);
    try {
      await deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setMessages([]);
        setSelectedContext(null);
      }
      const refreshedFolders = await fetchChatFolders().catch(() => null);
      if (refreshedFolders) setFolders(refreshedFolders);
    } catch (err) {
      setChatError(
        `删除会话失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleCreateFolder = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setChatError(null);
    try {
      const created = await createChatFolder(trimmed);
      setFolders((prev) => [
        created,
        ...prev.filter((f) => f.id !== created.id),
      ]);
      setChatStatus(`已新建对话文件夹「${created.name}」。`);
    } catch (err) {
      setChatError(
        `新建文件夹失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleDeleteFolder = async (folderId: string) => {
    setChatError(null);
    try {
      await deleteChatFolder(folderId);
      setFolders((prev) => prev.filter((f) => f.id !== folderId));
      setSessions((prev) =>
        prev.map((s) => (s.folderId === folderId ? { ...s, folderId: null } : s))
      );
      setChatStatus("已删除文件夹（其中的历史对话已保留在未归档列表）。");
    } catch (err) {
      setChatError(
        `删除文件夹失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleArchiveCurrentToFolder = async (
    folderId: string | null,
    newFolderName?: string
  ) => {
    setChatError(null);
    try {
      let targetFolderId = folderId;
      let targetFolderLabel =
        folders.find((f) => f.id === folderId)?.name ?? "";

      if (newFolderName && newFolderName.trim()) {
        const createdFolder = await createChatFolder(newFolderName.trim());
        targetFolderId = createdFolder.id;
        targetFolderLabel = createdFolder.name;
        setFolders((prev) => [
          createdFolder,
          ...prev.filter((f) => f.id !== createdFolder.id),
        ]);
      }

      if (!activeSessionId) {
        const firstUserMsg = messages.find((m) => m.role === "user");
        const autoTitle =
          firstUserMsg?.content.slice(0, 28) ||
          (activePaper ? `${activePaper.title.slice(0, 22)} 对话` : "新研究对话");
        const createdSession = await createSession({
          title: autoTitle,
          paperId: activePaper?.id ?? null,
          folderId: targetFolderId,
          model: selectedModel,
        });
        setActiveSessionId(createdSession.id);
      } else {
        await updateSession(activeSessionId, { folderId: targetFolderId });
      }

      const [refreshedSessions, refreshedFolders] = await Promise.all([
        fetchSessions().catch(() => null),
        fetchChatFolders().catch(() => null),
      ]);
      if (refreshedSessions) setSessions(refreshedSessions);
      if (refreshedFolders) setFolders(refreshedFolders);

      setChatStatus(
        targetFolderId
          ? `已将当前对话收入文件夹${targetFolderLabel ? `「${targetFolderLabel}」` : ""}。`
          : "已将当前对话移出文件夹。"
      );
    } catch (err) {
      setChatError(
        `归档对话失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleStopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsGenerating(false);
    setMessages((prev) =>
      prev.map((m) =>
        m.isStreaming
          ? {
              ...m,
              isStreaming: false,
              content: m.content
                ? `${m.content}\n\n*(已停止生成)*`
                : "*(已停止生成)*",
            }
          : m
      )
    );
  };

  const openTabs = openPaperIds
    .map((id) => papers.find((p) => p.id === id))
    .filter((p): p is PaperItem => Boolean(p));

  const activePaper =
    papers.find((p) => p.id === activePaperId) ?? openTabs[0] ?? null;

  const handleSendMessage = async (
    content: string,
    overrideContext?: SelectedPdfContext | null,
    skillId?: PaperSkillId | null,
    replaceUserMsgIds?: string[],
    proposalModel?: string,
    fusionPaperIds?: string[]
  ) => {
    if (isGenerating || abortControllerRef.current) return;
    if (!fusionPaperIds && retrievalScope === "folder" && !retrievalFolder) {
      setChatError("请先选择要检索的文献文件夹。");
      return;
    }
    setRetryChat(null);
    setChatError(null);
    setChatStatus(null);

    const contextToAttach =
      overrideContext !== undefined ? overrideContext : selectedContext;
    setSelectedContext(null);

    const tempUserId = `local_u_${Date.now()}`;
    const tempAssistantId = `local_a_${Date.now()}`;
    const nowIso = new Date().toISOString();
    const removeIdSet = new Set(replaceUserMsgIds ?? []);

    setMessages((prev) => [
      ...prev.filter((m) => !removeIdSet.has(m.id)),
      {
        id: tempUserId,
        paperId: contextToAttach?.paperId ?? activePaper?.id ?? null,
        role: "user",
        content,
        createdAt: nowIso,
        skillId: skillId ?? null,
        selectedContext: contextToAttach,
      },
      {
        id: tempAssistantId,
        paperId: contextToAttach?.paperId ?? activePaper?.id ?? null,
        role: "assistant",
        content: "",
        createdAt: nowIso,
        skillId: skillId ?? null,
        citations: [],
        isStreaming: true,
      },
    ]);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsGenerating(true);

    let activeUserId = tempUserId;
    let activeAssistantId = tempAssistantId;
    let sentSessionId = activeSessionId;
    let bufferedDelta = "";
    let tokenRafId: number | null = null;

    const flushBufferedTokens = () => {
      if (tokenRafId !== null) {
        window.cancelAnimationFrame(tokenRafId);
        tokenRafId = null;
      }
      if (!bufferedDelta) return;
      const chunk = bufferedDelta;
      bufferedDelta = "";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === activeAssistantId || m.id === tempAssistantId
            ? { ...m, content: m.content + chunk }
            : m
        )
      );
    };

    const fail = (message: string) => {
      if (controller.signal.aborted) return;
      flushBufferedTokens();
      setChatError(message);
      setChatStatus(null);
      setMessages(prev => prev.filter(m =>
        (m.id !== activeAssistantId && m.id !== tempAssistantId) || !!m.content.trim()
      ));
      setRetryChat({
        content,
        context: contextToAttach,
        skillId,
        paperId: activePaper?.id,
        sessionId: sentSessionId,
        proposalModel, fusionPaperIds,
        userMessageIds: [tempUserId, activeUserId],
        error: message,
      });
    };

    try {
      await streamChatConversation(
        {
          sessionId: activeSessionId,
          paperId: contextToAttach?.paperId ?? activePaper?.id ?? null,
          fusionPaperIds,
          scope: fusionPaperIds ? "paper" : retrievalScope,
          folderId: retrievalScope === "folder" ? retrievalFolder?.id : undefined,
          message: content,
          model: selectedModel,
          proposalModel,
          skillId: skillId ?? null,
          selectedContext: contextToAttach,
          topK: 5,
        },
        {
          onMeta: (meta) => {
            sentSessionId = meta.sessionId;
            setActiveSessionId(meta.sessionId);
            activeUserId = meta.userMessageId;
            activeAssistantId = meta.assistantMessageId;

            if (meta.indexStatus === "indexing" && activePaper) {
              setPapers((prev) =>
                prev.map((p) =>
                  p.id === activePaper.id
                    ? { ...p, indexStatus: "indexing" }
                    : p
                )
              );
              setChatStatus(
                "当前论文正在后台构建 BGE-M3 向量索引，本次先基于快速全文片段回答。"
              );
            }

            setMessages((prev) =>
              prev.map((m) => {
                if (m.id === tempUserId) {
                  return { ...m, id: meta.userMessageId };
                }
                if (m.id === tempAssistantId) {
                  return {
                    ...m,
                    id: meta.assistantMessageId,
                    skillId: meta.skillId ?? m.skillId ?? null,
                    citations: meta.citations,
                  };
                }
                return m;
              })
            );
          },
          onToken: (delta) => {
            setChatStatus(prev => prev?.startsWith("正在等待模型回复") ? null : prev);
            bufferedDelta += delta;
            if (tokenRafId === null) {
              tokenRafId = window.requestAnimationFrame(flushBufferedTokens);
            }
          },
          onStatus: (msg) => {
            setChatStatus(msg);
          },
          onDone: ({ timings }) => {
            setChatStatus(timings && skillId
              ? `检索 ${timings.retrieval}s · 等待首字 ${timings.firstToken}s · 正文生成 ${timings.generation}s`
              : null);
            flushBufferedTokens();
            setMessages((prev) =>
              prev.map((m) =>
                m.id === activeAssistantId || m.id === tempAssistantId
                  ? { ...m, isStreaming: false }
                  : m
              )
            );
            void fetchSessions()
              .then(setSessions)
              .catch(() => undefined);
          },
          onError: fail,
        },
        controller.signal
      );
    } catch (err) {
      if (controller.signal.aborted) {
        void fetchSessions()
          .then(setSessions)
          .catch(() => undefined);
        return;
      }
      fail(err instanceof Error ? err.message : "对话请求失败，请检查后端服务状态");
    } finally {
      flushBufferedTokens();
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsGenerating(false);
        setMessages(prev => prev.map(m =>
          m.id === activeAssistantId || m.id === tempAssistantId ? { ...m, isStreaming: false } : m
        ));
      }
    }
  };

  const handleExplainPdfSelection = (ctx: SelectedPdfContext) => {
    setLayout((prev) => ({ ...prev, rightCollapsed: false }));
    setAgentTab("chat");
    void handleSendMessage(
      "请结合全文检索证据，深入拆解这段原文涉及的核心专有概念、公式/算法机制及其在全文方法体系中的作用（无需重复逐句直译）。",
      ctx
    );
  };

  const handleExplainChatQuote = (ctx: SelectedPdfContext) => {
    setLayout((prev) => ({ ...prev, rightCollapsed: false }));
    setAgentTab("chat");
    void handleSendMessage(
      "请结合论文原文证据，进一步深入解释并展开说明这一处引用内容的核心概念、具体机制与判定方式。",
      ctx
    );
  };

  const handleQuotePdfSelection = (ctx: SelectedPdfContext) => {
    setLayout((prev) => ({ ...prev, rightCollapsed: false }));
    setAgentTab("chat");
    setSelectedContext(ctx);
    setComposerFocusSeq((n) => n + 1);
  };

  const enqueueAnnotationOp = <T,>(
    id: string,
    op: () => Promise<T>
  ): Promise<T> => {
    const prev = annotationOpChainRef.current.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(op);
    const tracked = next.finally(() => {
      if (annotationOpChainRef.current.get(id) === tracked) {
        annotationOpChainRef.current.delete(id);
      }
    });
    annotationOpChainRef.current.set(id, tracked);
    return next;
  };

  const handleCreatePdfMarkup = async (payload: MarkupCreateInput): Promise<AnnotationItem | null> => {
    const fallbackHex = Array.from({ length: 12 }, () =>
      Math.floor(Math.random() * 16).toString(16)
    ).join("");
    const annId = payload.id || `ann_${fallbackHex}`;
    deletedAnnotationIdsRef.current.delete(annId);

    const optimistic: AnnotationItem = {
      id: annId,
      paperId: payload.paperId,
      paperTitle: activePaper?.title ?? "",
      page: payload.page,
      kind: payload.kind,
      color: payload.color,
      selectedText: payload.selectedText ?? "",
      title: payload.title ?? "",
      note: payload.note ?? "",
      rects: payload.rects ?? [],
      strokes: payload.strokes ?? null,
      createdAt: new Date().toISOString(),
    };

    // Instant 0ms visual rendering on PDF canvas + right-hand 批注 list with unified deterministic ID
    setAnnotations((prev) => [
      ...prev.filter((a) => a.id !== annId),
      optimistic,
    ]);
    if (payload.note?.trim() || payload.title?.trim()) {
      setLayout((prev) => ({ ...prev, rightCollapsed: false }));
      setAgentTab("annotations");
    }

    try {
      const created = await enqueueAnnotationOp(annId, () =>
        createAnnotation({ ...payload, id: annId })
      );
      // If user already triggered Undo / Delete while POST was in flight, never resurrect the record
      if (deletedAnnotationIdsRef.current.has(annId)) {
        return null;
      }
      const merged: AnnotationItem = {
        ...created,
        id: annId,
        rects:
          created.rects && created.rects.length > 0
            ? created.rects
            : optimistic.rects,
        strokes: created.strokes ?? optimistic.strokes,
      };
      setAnnotations((prev) =>
        prev.map((a) => (a.id === annId ? merged : a))
      );
      return merged;
    } catch (err) {
      if (deletedAnnotationIdsRef.current.has(annId)) {
        return null;
      }
      setAnnotations((prev) => prev.filter((a) => a.id !== annId));
      const errMsg = `保存标注失败：${err instanceof Error ? err.message : "请确认后端服务已启动"}`;
      setChatError(errMsg);
      setSidebarNotice(errMsg);
      return null;
    }
  };

  const handleUpdateAnnotation = async (
    id: string,
    payload: AnnotationPatch
  ) => {
    setAnnotations((prev) =>
      prev.map((a) => (a.id === id ? { ...a, ...payload } : a))
    );
    try {
      const updated = await enqueueAnnotationOp(id, () =>
        updateAnnotationFields(id, payload)
      );
      if (deletedAnnotationIdsRef.current.has(id)) return;
      setAnnotations((prev) => prev.map((a) => (a.id === id ? updated : a)));
    } catch (err) {
      if (deletedAnnotationIdsRef.current.has(id)) return;
      setChatError(
        `更新批注失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleDeleteAnnotation = async (id: string) => {
    // Immediately synchronize UI (both PDF highlight overlay and right-hand 批注 list) at 0ms
    deletedAnnotationIdsRef.current.add(id);
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
    try {
      await enqueueAnnotationOp(id, () => deleteAnnotationRecord(id));
    } catch (err) {
      setChatError(
        `同步删除批注记录失败：${err instanceof Error ? err.message : "请求异常"}`
      );
    }
  };

  const handleJumpToAnnotation = (ann: AnnotationItem) => {
    if (!papers.some((paper) => paper.id === ann.paperId)) {
      setSidebarNotice("这条笔记的原论文已不在文献库中。");
      return;
    }
    handleJumpToCitation({
      paperId: ann.paperId,
      paperTitle: ann.paperTitle ?? "",
      page: ann.page,
      snippet: ann.selectedText,
    }, true);
  };

  const readerVisible = activeSection !== "library" && activeSection !== "notes";

  return (
    <>
    <dialog ref={fusionDialog} className="m-auto w-[450px] max-w-[95vw] rounded-xl border bg-surface p-5 text-foreground shadow-xl backdrop:bg-black/30">
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        const references = papers.filter(p => fusionIds.includes(p.id) && p.id !== activePaper?.id);
        if (!activePaper || !references.length || isGenerating) return;
        fusionDialog.current?.close();
        setLayout(prev => ({ ...prev, rightCollapsed: false }));
        setAgentTab("chat");
        void handleSendMessage(`以《${activePaper.title}》为主，融合${references.map(p => `《${p.title}》`).join("、")}的方法。
${fusionGoal.trim()}`,
          null, "method_fusion", undefined, undefined, references.map(p => p.id));
      }}>
        <h2 className="text-base font-semibold">方法融合</h2>
        <p className="break-words text-xs">主论文 · {activePaper?.title}</p>
        <fieldset className="min-w-0">
          <legend>参考论文（已选 {fusionIds.length} 篇）</legend>
          <div className="mt-1 max-h-[35vh] overflow-y-auto rounded border border-border bg-background p-1">
            {papers.filter(p => p.id !== activePaper?.id).map(p => (
              <label key={p.id} className="flex cursor-pointer items-start gap-2 rounded p-2 text-xs hover:bg-muted">
                <input type="checkbox" checked={fusionIds.includes(p.id)} onChange={event => {
                  const checked = event.currentTarget.checked;
                  setFusionIds(previous => checked ? [...previous, p.id] : previous.filter(id => id !== p.id));
                }} />
                <span className="min-w-0 break-words">{p.title}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <textarea aria-label="融合目标" className="w-full rounded border bg-background p-2" value={fusionGoal}
          onChange={e => setFusionGoal(e.target.value)} placeholder="可选，例如保留主论文的规划器，引入参考论文的反馈机制" />
        <div className="flex justify-end gap-3">
          <button type="button" onClick={() => fusionDialog.current?.close()}>取消</button>
          <button disabled={!fusionIds.length || isGenerating} className="rounded bg-softblue-bg px-3 py-2 text-softblue-fg disabled:opacity-50">
            {isGenerating ? "等待当前回答完成" : "生成融合方案"}
          </button>
        </div>
      </form>
    </dialog>
    <WorkspaceLayout
      layout={layout}
      background={background}
      onLayoutChange={setLayout}
      topBar={
        <TopTitleBar
          workspaceName="Research Workspace"
          libraryName="medlib"
          theme={theme}
          background={background}
          layout={layout}
          modelStatus={modelStatus}
          onToggleTheme={() =>
            setTheme((prev) => (prev === "light" ? "dark" : "light"))
          }
          onToggleLeft={() =>
            setLayout((prev) => ({
              ...prev,
              leftCollapsed: !prev.leftCollapsed,
            }))
          }
          onToggleRight={() =>
            setLayout((prev) => ({
              ...prev,
              rightCollapsed: !prev.rightCollapsed,
            }))
          }
          onToggleBottom={() =>
            setLayout((prev) => ({
              ...prev,
              bottomCollapsed: !prev.bottomCollapsed,
            }))
          }
          onResetLayout={() => setLayout(DEFAULT_LAYOUT)}
        />
      }
      leftSidebar={
        <LeftSidebar
          activeSection={activeSection}
          onSelectSection={handleSelectSection}
          papers={papers}
          activePaperId={activePaperId}
          isLoadingPapers={isLoadingPapers}
          isUploading={isUploading}
          apiError={papersError}
          onRetryLoad={() => void loadInitialWorkspace()}
          onSelectPaper={handleSelectPaper}
          onRemovePaper={(id) => void handleRemovePaper(id)}
          searchQuery={paperSearch}
          onSearchChange={setPaperSearch}
          onImportFiles={(files, folderName) => void handleImportRequest(files, folderName)}
          folders={paperFolders}
          folderError={paperFoldersError}
          onReloadFolders={() => void loadPaperFolders()}
          onFoldersChange={(items) => {
            paperFolderRequestRef.current += 1;
            setPaperFoldersError(false);
            setPaperFolders(items);
          }}
          onCollapse={() =>
            setLayout((prev) => ({ ...prev, leftCollapsed: true }))
          }
          statusNotice={sidebarNotice}
          onDismissNotice={() => setSidebarNotice(null)}
        />
      }
      centerWorkspace={
        <div className="relative h-full min-h-0">
          <div
            className={readerVisible ? "h-full" : "invisible h-full"}
            aria-hidden={!readerVisible}
            {...(!readerVisible ? { inert: "" } : {})}
          >
            <PdfWorkspace
              openTabs={openTabs}
              activePaperId={activePaperId}
              selectedModel={selectedModel}
              paperPages={paperPages}
              annotations={annotations}
              leftCollapsed={layout.leftCollapsed}
              rightCollapsed={layout.rightCollapsed}
              isUploading={isUploading}
              externalJump={externalJump}
              visible={readerVisible}
              onSelectTab={setActivePaperId}
              onCloseTab={handleCloseTab}
              onPageChange={handlePageChange}
              onExpandLeft={() =>
                setLayout((prev) => ({ ...prev, leftCollapsed: false }))
              }
              onExpandRight={() =>
                setLayout((prev) => ({ ...prev, rightCollapsed: false }))
              }
              onRequestImport={(files) => void handleImportRequest(files)}
              onExplainSelection={handleExplainPdfSelection}
              onQuoteSelection={handleQuotePdfSelection}
              onCreateAnnotation={handleCreatePdfMarkup}
              onUpdateAnnotation={handleUpdateAnnotation}
              onDeleteAnnotation={handleDeleteAnnotation}
            />
          </div>
          {activeSection === "library" && (
            <div className="absolute inset-0">
              <LibraryWorkspace papers={papers} folders={paperFolders ?? []}
                loading={isLoadingPapers} error={papersError}
                onRetry={() => void loadInitialWorkspace()} onOpenPaper={handleSelectPaper}
              />
            </div>
          )}
          <div className={activeSection === "notes" ? "absolute inset-0" : "hidden"}>
            <ResearchNotesWorkspace active={activeSection === "notes"} refreshVersion={notesVersion}
              model={selectedModel} onBack={() => setActiveSection("my-research")} />
          </div>
        </div>
      }
      rightPanel={
        <ResearchAgentPanel
          activeTab={agentTab}
          onTabChange={setAgentTab}
          activePaper={activePaper}
          sessions={sessions}
          folders={folders}
          activeSessionId={activeSessionId}
          messages={messages}
          annotations={annotations}
          selectedModel={selectedModel}
          availableModels={modelStatus?.availableModels ?? []}
          retrievalScope={retrievalScope}
          paperFolders={paperFolders ?? []}
          retrievalFolderId={retrievalFolder?.id ?? ""}
          folderIndexLabel={folderIndexLabel}
          selectedContext={selectedContext}
          composerFocusSeq={composerFocusSeq}
          isGenerating={isGenerating}
          statusMessage={chatStatus}
          errorMessage={chatError}
          onSelectSession={(id) => void handleSelectSession(id)}
          onDeleteSession={(id) => void handleDeleteSession(id)}
          onArchiveCurrentToFolder={handleArchiveCurrentToFolder}
          onCreateFolder={handleCreateFolder}
          onDeleteFolder={handleDeleteFolder}
          onSelectModel={setSelectedModel}
          onChangeScope={(scope) => {
            if (scope === "folder" && !retrievalFolder) {
              const currentFolder = paperFolders?.find((folder) =>
                activePaper && folder.paperIds.includes(activePaper.id));
              setRetrievalFolderId(currentFolder?.id ?? (paperFolders?.length === 1 ? paperFolders[0].id : ""));
            }
            setRetrievalScope(scope);
          }}
          onPickFolder={setRetrievalFolderId}
          onTriggerIndex={(id) => void handleTriggerIndex(id)}
          onClearSelectedContext={() => setSelectedContext(null)}
          onSendMessage={(msg, skillId, proposalModel) =>
            void handleSendMessage(msg, undefined, skillId ?? null, undefined, proposalModel)
          }
          onStopGeneration={handleStopGeneration}
          onNewConversation={handleNewConversation}
          onClearConversation={() => void handleClearConversation()}
          onNoteSaved={() => setNotesVersion((version) => version + 1)}
          onDismissError={() => { setChatError(null); setRetryChat(null); }}
          onRetryChat={retryChat && retryChat.error === chatError && retryChat.sessionId === activeSessionId
            && retryChat.paperId === activePaper?.id && !isGenerating
            ? () => void handleSendMessage(retryChat.content, retryChat.context, retryChat.skillId, retryChat.userMessageIds, retryChat.proposalModel, retryChat.fusionPaperIds)
            : undefined}
          onJumpToCitation={handleJumpToCitation}
          onQuoteSelection={handleQuotePdfSelection}
          onExplainQuote={handleExplainChatQuote}
          onJumpToAnnotation={handleJumpToAnnotation}
          onQuoteAnnotation={(ann) =>
            handleQuotePdfSelection({
              paperId: ann.paperId,
              paperTitle: ann.paperTitle ?? activePaper?.title ?? "",
              page: ann.page,
              source: "pdf",
              text: ann.selectedText || ann.note,
            })
          }
          onExplainAnnotation={(ann) =>
            handleExplainPdfSelection({
              paperId: ann.paperId,
              paperTitle: ann.paperTitle ?? activePaper?.title ?? "",
              page: ann.page,
              text: ann.selectedText,
            })
          }
          onUpdateAnnotation={handleUpdateAnnotation}
          onDeleteAnnotation={(id) => void handleDeleteAnnotation(id)}
          onCollapse={() =>
            setLayout((prev) => ({ ...prev, rightCollapsed: true }))
          }
        />
      }
      bottomConsole={(height) => (
        <ExperimentConsole key={activePaper?.id} paperId={activePaper?.id}
          collapsed={layout.bottomCollapsed}
          height={height}
          onToggleCollapse={() =>
            setLayout((prev) => ({
              ...prev,
              bottomCollapsed: !prev.bottomCollapsed,
            }))
          }
        />
      )}
    />
    </>
  );
}

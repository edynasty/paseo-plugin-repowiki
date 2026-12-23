import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginWorkspacePanelProps,
  useRpc,
  useSettings,
  useWorkspace,
} from "@getpaseo/plugin/client";
import {
  ExternalLink,
  Icon,
  Loading,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, Text, View } from "react-native";
import {
  type CompositeSpace,
  getDefaultGenerationPrompt,
  type ProjectSpaceFolder,
  type ProjectSpacesConfig,
  type WikiAction,
  type WikiCatalogEntry,
  type WikiProgressSnapshot,
  type WikiProgressTask,
  wikiCancelJobRpc,
  wikiExportConfigGetRpc,
  wikiGithubPagesAutoPublishRpc,
  wikiGithubPagesInstallWorkflowRpc,
  wikiGithubPagesPublishRpc,
  wikiGithubPagesStatusRpc,
  wikiGithubSyncAutoPushRpc,
  wikiGithubSyncInstallRpc,
  wikiGithubSyncPushRpc,
  wikiGithubSyncStatusRpc,
  wikiGitSyncPreviewRpc,
  wikiGitSyncPullRpc,
  wikiGitSyncPushRpc,
  wikiGitSyncRunRpc,
  wikiGitSyncStatusRpc,
  wikiHooksToggleRpc,
  wikiIgnoredWorkspacesSetRpc,
  wikiInstallRwikiRpc,
  wikiJobStatusRpc,
  wikiOverviewRpc,
  wikiProjectSpacesRemoveFolderRpc,
  wikiProjectSpacesSetActiveRpc,
  wikiReadRpc,
  wikiRegistryGetRpc,
  wikiRunActionRpc,
  wikiSearchRpc,
  wikiVerifyRpc,
} from "../shared/rpc";
import { type WikiLanguage, repowikiSettings } from "../shared/settings";
import { CompositeSpaceModal } from "./CompositeSpaceModal";
import { DirectoryScannerModal } from "./DirectoryScannerModal";
import { ExportConfigModal } from "./ExportConfigModal";
import { formatDateTime } from "./format";
import { GitSyncModal } from "./GitSyncModal";
import { useUiLocale } from "./i18n";
import { InstallRwikiConfirmModal } from "./InstallRwikiConfirmModal";
import { TriggerHistoryPanel } from "./TriggerHistoryPanel";
import { WikiChatDrawer } from "./WikiChatDrawer";
import { WikiConflictModal } from "./WikiConflictModal";
import { WikiLobby } from "./WikiLobby";
import { WikiReader, WikiTabBar, type WikiTab } from "./WikiReader";
import { WikiStatsPanel } from "./WikiStatsPanel";
import { WikiSyncHistoryModal } from "./WikiSyncHistoryModal";
import { flattenWikiTreeEntries, WikiTree } from "./WikiTree";

export interface WikiViewProps {
  theme: PluginTheme;
  compact: boolean;
  hostId: string;
  initialRootPath?: string;
  initialProjectName?: string;
  initialEntryId?: string;
  worktreePath?: string;
  worktreeLabel?: string;
  lockedProject?: boolean;
  onOpenSettings(): void;
}

function normalizePath(p: string): string {
  const trimmed = p.trim();
  return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/, "") : trimmed;
}

function lookupProjectSpaces(
  map: Record<string, ProjectSpacesConfig> | undefined,
  projectRootPath: string,
): ProjectSpacesConfig | undefined {
  if (!map || !projectRootPath) return undefined;
  if (map[projectRootPath]) return map[projectRootPath];
  const norm = normalizePath(projectRootPath);
  for (const [k, v] of Object.entries(map)) {
    if (normalizePath(k) === norm) return v;
  }
  return undefined;
}

function PillToggle({
  value,
  disabled,
  theme,
  accessibilityLabel,
  onPress,
}: {
  value: boolean;
  disabled?: boolean;
  theme: PluginTheme;
  accessibilityLabel: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        width: 36,
        height: 20,
        borderRadius: 10,
        padding: 2,
        justifyContent: "center",
        alignItems: value ? "flex-end" : "flex-start",
        backgroundColor: value
          ? theme.colors.statusSuccess
          : theme.colors.surface0,
        borderWidth: 1,
        borderColor: value
          ? theme.colors.statusSuccess
          : theme.colors.foregroundMuted,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          width: 14,
          height: 14,
          borderRadius: 7,
          backgroundColor: theme.colors.accentForeground,
        }}
      />
    </Pressable>
  );
}

export function WikiView({
  theme,
  compact,
  hostId,
  initialRootPath,
  initialProjectName,
  initialEntryId,
  worktreePath,
  worktreeLabel,
  lockedProject,
  onOpenSettings,
}: WikiViewProps) {
  const { locale, tr } = useUiLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const settingsState = useSettings(repowikiSettings);

  // Parent top-level project root (Lobby level) vs currently active Wiki Space root
  const [projectRoot, setProjectRoot] = useState(initialRootPath ?? "");
  const [selectedRoot, setSelectedRoot] = useState(
    worktreePath || initialRootPath || "",
  );
  const [selectedProjectName, setSelectedProjectName] = useState(
    initialProjectName ?? "",
  );
  // Empty string => Qoder "Repo Wiki 概览" screen; non-empty => Markdown document reader.
  const [selectedEntryId, setSelectedEntryId] = useState(initialEntryId ?? "");
  const [openTabs, setOpenTabs] = useState<WikiTab[]>(() =>
    initialEntryId ? [{ id: initialEntryId, title: initialEntryId }] : [],
  );
  const [searchInput, setSearchInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const [utilityView, setUtilityView] = useState<
    "none" | "triggers" | "logs" | "stats"
  >("none");
  const [ackAutoFailureByRoot, setAckAutoFailureByRoot] = useState<
    Record<string, string>
  >(() => {
    try {
      const raw = globalThis.localStorage?.getItem("repowiki:ackAutoFail");
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  });
  const logsOpen = utilityView === "logs";
  const triggersOpen = utilityView === "triggers";
  const statsOpen = utilityView === "stats";
  const openLogsView = useCallback(() => {
    setUtilityView("logs");
    setMoreActionsOpen(false);
    setMobileShowDetail(true);
  }, []);
  const openTriggersView = useCallback(() => {
    setUtilityView("triggers");
    setMoreActionsOpen(false);
    setMobileShowDetail(true);
  }, []);
  const openStatsView = useCallback(() => {
    setUtilityView("stats");
    setMoreActionsOpen(false);
    setMobileShowDetail(true);
  }, []);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [scannerModalOpen, setScannerModalOpen] = useState(false);
  const [compositeModalOpen, setCompositeModalOpen] = useState(false);
  const [editingComposite, setEditingComposite] =
    useState<CompositeSpace | null>(null);
  const [compositeDraftMembers, setCompositeDraftMembers] = useState<
    Array<{ moduleName: string; sourcePath: string; isGitRepo: boolean }>
  >([]);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [gitSyncModalOpen, setGitSyncModalOpen] = useState(false);
  const [syncHistoryModalOpen, setSyncHistoryModalOpen] = useState(false);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const [impactExpanded, setImpactExpanded] = useState(false);
  const [installConfirmOpen, setInstallConfirmOpen] = useState(false);
  const restoredProjectRef = useRef<string>("");
  const [mobileShowDetail, setMobileShowDetail] = useState(
    Boolean(initialEntryId),
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [allTreeCollapsed, setAllTreeCollapsed] = useState(false);
  const [treeCollapseCmd, setTreeCollapseCmd] = useState<{
    mode: "expand" | "collapse";
    seq: number;
  } | null>(null);
  // Empty string => use project's primary language; explicit "en" / "zh-CN" switches to that language's wiki.
  const [selectedLanguage, setSelectedLanguage] = useState<WikiLanguage | "">(
    "",
  );
  const [sidebarWidth, setSidebarWidth] = useState(296);
  const [isResizing, setIsResizing] = useState(false);
  const [chatWidth, setChatWidth] = useState(380);
  const [chatHeight, setChatHeight] = useState(400);
  const [isResizingChat, setIsResizingChat] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const sidebarWidthRef = useRef(296);
  const sidebarCollapsedRef = useRef(false);
  const dragStartWidthRef = useRef(296);
  const chatWidthRef = useRef(380);
  const chatHeightRef = useRef(400);
  const dragStartChatWidthRef = useRef(380);
  const dragStartChatHeightRef = useRef(400);
  const workspaceLayoutRef = useRef({ width: 1200, height: 800 });
  const pendingGenerateAfterInit = useRef(false);

  sidebarWidthRef.current = sidebarWidth;
  sidebarCollapsedRef.current = sidebarCollapsed;
  chatWidthRef.current = chatWidth;
  chatHeightRef.current = chatHeight;

  const getMaxChatWidth = () => {
    const reservedLeft = sidebarCollapsedRef.current
      ? 260
      : sidebarWidthRef.current + 260;
    return Math.max(
      360,
      Math.min(820, Math.round(workspaceLayoutRef.current.width - reservedLeft)),
    );
  };

  const getMaxChatHeight = () =>
    Math.max(
      280,
      Math.min(720, Math.round(workspaceLayoutRef.current.height - 160)),
    );

  const splitterPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragStartWidthRef.current = sidebarWidthRef.current;
        setIsResizing(true);
      },
      onPanResponderMove: (_evt, gestureState) => {
        const next = Math.max(
          200,
          Math.min(560, Math.round(dragStartWidthRef.current + gestureState.dx)),
        );
        setSidebarWidth(next);
      },
      onPanResponderRelease: () => setIsResizing(false),
      onPanResponderTerminate: () => setIsResizing(false),
    }),
  ).current;

  const chatWidthSplitterPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragStartChatWidthRef.current = chatWidthRef.current;
        setIsResizingChat(true);
      },
      onPanResponderMove: (_evt, gestureState) => {
        const reservedLeft = sidebarCollapsedRef.current
          ? 260
          : sidebarWidthRef.current + 260;
        const maxWidth = Math.max(
          360,
          Math.min(
            820,
            Math.round(workspaceLayoutRef.current.width - reservedLeft),
          ),
        );
        const next = Math.max(
          280,
          Math.min(
            maxWidth,
            Math.round(dragStartChatWidthRef.current - gestureState.dx),
          ),
        );
        setChatWidth(next);
      },
      onPanResponderRelease: () => setIsResizingChat(false),
      onPanResponderTerminate: () => setIsResizingChat(false),
    }),
  ).current;

  const chatHeightSplitterPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragStartChatHeightRef.current = chatHeightRef.current;
        setIsResizingChat(true);
      },
      onPanResponderMove: (_evt, gestureState) => {
        const maxHeight = Math.max(
          280,
          Math.min(720, Math.round(workspaceLayoutRef.current.height - 160)),
        );
        const next = Math.max(
          200,
          Math.min(
            maxHeight,
            Math.round(dragStartChatHeightRef.current - gestureState.dy),
          ),
        );
        setChatHeight(next);
      },
      onPanResponderRelease: () => setIsResizingChat(false),
      onPanResponderTerminate: () => setIsResizingChat(false),
    }),
  ).current;

  const isChatExpanded = compact ? chatHeight >= 520 : chatWidth >= 560;
  const handleToggleChatExpand = () => {
    if (compact) {
      setChatHeight((prev) =>
        prev >= 520 ? 360 : Math.min(580, getMaxChatHeight()),
      );
      return;
    }
    setChatWidth((prev) =>
      prev >= 560 ? 380 : Math.min(640, getMaxChatWidth()),
    );
  };

  // Sync external deep-link params (project row Wiki icon => Layer 2; footer "Repo Wiki" => Layer 1 Lobby)
  useEffect(() => {
    if (lockedProject) {
      if (initialRootPath) {
        setProjectRoot(initialRootPath);
        setSelectedRoot(worktreePath || initialRootPath);
        restoredProjectRef.current = worktreePath ? initialRootPath : "";
      }
      if (initialProjectName) setSelectedProjectName(initialProjectName);
      return;
    }
    setProjectRoot(initialRootPath ?? "");
    setSelectedRoot(worktreePath || initialRootPath || "");
    restoredProjectRef.current = worktreePath ? initialRootPath ?? "" : "";
    setSelectedProjectName(initialProjectName ?? "");
    setSelectedLanguage("");
    setSelectedEntryId(initialEntryId ?? "");
    setOpenTabs(
      initialEntryId ? [{ id: initialEntryId, title: initialEntryId }] : [],
    );
    setSubmittedQuery("");
    setSearchInput("");
    setMoreActionsOpen(false);
    setMobileShowDetail(Boolean(initialEntryId));
  }, [
    lockedProject,
    initialRootPath,
    initialProjectName,
    initialEntryId,
    worktreePath,
  ]);

  const defaultSettingLanguage: WikiLanguage =
    settingsState.status === "ready"
      ? settingsState.values.defaultLanguage
      : "zh-CN";

  const fetchOverview = useRpc(wikiOverviewRpc);
  const fetchGithubSyncStatus = useRpc(wikiGithubSyncStatusRpc);
  const installGithubSync = useRpc(wikiGithubSyncInstallRpc);
  const pushGithubSync = useRpc(wikiGithubSyncPushRpc);
  const setGithubAutoPush = useRpc(wikiGithubSyncAutoPushRpc);
  const fetchGithubPagesStatus = useRpc(wikiGithubPagesStatusRpc);
  const publishGithubPages = useRpc(wikiGithubPagesPublishRpc);
  const setGithubPagesAutoPublish = useRpc(wikiGithubPagesAutoPublishRpc);
  const installGithubPagesWorkflow = useRpc(wikiGithubPagesInstallWorkflowRpc);
  const fetchRead = useRpc(wikiReadRpc);
  const fetchSearch = useRpc(wikiSearchRpc);
  const runVerify = useRpc(wikiVerifyRpc);
  const runAction = useRpc(wikiRunActionRpc);
  const fetchJobStatus = useRpc(wikiJobStatusRpc);
  const cancelJob = useRpc(wikiCancelJobRpc);
  const toggleHooks = useRpc(wikiHooksToggleRpc);
  const installRwiki = useRpc(wikiInstallRwikiRpc);
  const fetchRegistry = useRpc(wikiRegistryGetRpc);
  const setActiveSpaceRpc = useRpc(wikiProjectSpacesSetActiveRpc);
  const removeFolderRpc = useRpc(wikiProjectSpacesRemoveFolderRpc);
  const setWorkspaceIgnored = useRpc(wikiIgnoredWorkspacesSetRpc);
  const fetchExportConfig = useRpc(wikiExportConfigGetRpc);
  const fetchGitSyncStatus = useRpc(wikiGitSyncStatusRpc);
  const runGitSyncPullRpc = useRpc(wikiGitSyncPullRpc);
  const runGitSyncPushRpc = useRpc(wikiGitSyncPushRpc);
  const runGitSyncNowRpc = useRpc(wikiGitSyncRunRpc);
  const runGitSyncPreviewRpc = useRpc(wikiGitSyncPreviewRpc);

  const registryQuery = useQuery({
    queryKey: ["repowiki", "registry"],
    queryFn: () => fetchRegistry({}),
    enabled: Boolean(projectRoot),
    staleTime: 5_000,
  });

  const spacesConfig = useMemo(
    () => lookupProjectSpaces(registryQuery.data?.projectSpaces, projectRoot),
    [registryQuery.data?.projectSpaces, projectRoot],
  );

  const projectFolders = spacesConfig?.folders ?? [];
  const projectComposites = spacesConfig?.composites ?? [];

  // Restore last active Wiki space for this project once per project entry (unless inside a worktree or deep link)
  useEffect(() => {
    if (
      !projectRoot ||
      worktreePath ||
      initialEntryId ||
      restoredProjectRef.current === projectRoot ||
      !registryQuery.data
    ) {
      return;
    }
    restoredProjectRef.current = projectRoot;
    const savedActive = spacesConfig?.lastActiveRootPath;
    if (!savedActive) return;
    const normSaved = normalizePath(savedActive);
    const validRoots = new Set<string>([normalizePath(projectRoot)]);
    for (const f of projectFolders) validRoots.add(normalizePath(f.path));
    for (const c of projectComposites) {
      validRoots.add(normalizePath(c.rootPath));
    }
    if (validRoots.has(normSaved) && normalizePath(selectedRoot) !== normSaved) {
      setSelectedRoot(savedActive);
    }
  }, [
    projectRoot,
    worktreePath,
    initialEntryId,
    registryQuery.data,
    spacesConfig?.lastActiveRootPath,
    projectFolders,
    projectComposites,
    selectedRoot,
  ]);

  const exportConfigQuery = useQuery({
    queryKey: ["repowiki", "export-config", selectedRoot],
    queryFn: () => fetchExportConfig({ rootPath: selectedRoot }),
    enabled: Boolean(selectedRoot),
    staleTime: 10_000,
  });

  const handleSwitchSpace = useCallback(
    (nextRoot: string) => {
      if (!nextRoot || normalizePath(nextRoot) === normalizePath(selectedRoot)) {
        return;
      }
      setSelectedRoot(nextRoot);
      setSelectedLanguage("");
      setSelectedEntryId("");
      setOpenTabs([]);
      setSubmittedQuery("");
      setSearchInput("");
      setMoreActionsOpen(false);
      setUtilityView("none");
      setMobileShowDetail(false);
      pendingGenerateAfterInit.current = false;
      if (projectRoot) {
        void setActiveSpaceRpc({
          projectRootPath: projectRoot,
          activeRootPath: nextRoot,
        }).catch(() => {});
      }
    },
    [projectRoot, selectedRoot, setActiveSpaceRpc],
  );

  const removeFolderMutation = useMutation({
    mutationFn: (folder: ProjectSpaceFolder) =>
      removeFolderRpc({
        projectRootPath: projectRoot,
        folderId: folder.id,
      }),
    onSuccess: async (res, folder) => {
      if (res.ok) {
        toast.show(
          tr(
            `已移除子空间「${folder.name}」（本地文件不受影响）`,
            `Removed sub-space "${folder.name}" (local files untouched)`,
          ),
          {
            variant: "success",
          },
        );
        if (normalizePath(selectedRoot) === normalizePath(folder.path)) {
          handleSwitchSpace(projectRoot);
        }
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "registry"],
        });
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "lobby-summaries"],
        });
      } else {
        toast.error(tr("移除子空间失败", "Failed to remove sub-space"));
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const activeCompositeSpace = useMemo(() => {
    const norm = normalizePath(selectedRoot);
    return (
      projectComposites.find((c) => normalizePath(c.rootPath) === norm) ?? null
    );
  }, [projectComposites, selectedRoot]);

  const activeFolderSpace = useMemo(() => {
    const norm = normalizePath(selectedRoot);
    return projectFolders.find((f) => normalizePath(f.path) === norm) ?? null;
  }, [projectFolders, selectedRoot]);

  const rootClaimedByComposite = useMemo(() => {
    const normProj = normalizePath(projectRoot);
    return projectComposites.some(
      (c) =>
        c.mode === "shared-parent" && normalizePath(c.rootPath) === normProj,
    );
  }, [projectComposites, projectRoot]);

  const overviewQuery = useQuery({
    queryKey: ["repowiki", "overview", selectedRoot, selectedLanguage],
    queryFn: () =>
      fetchOverview({
        rootPath: selectedRoot,
        language: selectedLanguage || undefined,
      }),
    enabled: Boolean(selectedRoot),
    staleTime: 10_000,
  });

  const overview = overviewQuery.data;

  const autoFailureSig =
    overview?.lastAutoOk === false ? overview.lastAutoAt || "failed" : null;
  const showAutoFailureAlert = Boolean(
    autoFailureSig &&
      selectedRoot &&
      ackAutoFailureByRoot[selectedRoot] !== autoFailureSig,
  );

  // Opening the Trigger History panel acknowledges the currently displayed
  // auto-update failure so the red toolbar badge clears once the user checks it.
  // Any subsequent newer failure (different lastAutoAt) will re-trigger the badge.
  useEffect(() => {
    if (!triggersOpen || !selectedRoot || !autoFailureSig) return;
    setAckAutoFailureByRoot((prev) => {
      if (prev[selectedRoot] === autoFailureSig) return prev;
      const next = { ...prev, [selectedRoot]: autoFailureSig };
      try {
        globalThis.localStorage?.setItem(
          "repowiki:ackAutoFail",
          JSON.stringify(next),
        );
      } catch {
        // Ignore storage errors in restricted environments
      }
      return next;
    });
  }, [triggersOpen, selectedRoot, autoFailureSig]);

  const githubSyncQuery = useQuery({
    queryKey: ["repowiki", "github-sync-status", selectedRoot],
    queryFn: () => fetchGithubSyncStatus({ rootPath: selectedRoot }),
    enabled: Boolean(selectedRoot) && moreActionsOpen,
    staleTime: 15_000,
  });

  const githubSyncInstallMutation = useMutation({
    mutationFn: () => installGithubSync({ rootPath: selectedRoot }),
    onSuccess: (res) => {
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "github-sync-status", selectedRoot],
      });
      toast.show(
        tr(
          `${res.message}。提交推送后，GitHub Wiki 将自动同步（请先在仓库 Settings 开启 Wiki 并创建至少 1 页）`,
          `${res.message}. Commit & push to enable automatic GitHub Wiki sync (make sure Wiki is enabled with at least 1 page).`,
        ),
        { variant: "success" },
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const githubSyncPushMutation = useMutation({
    mutationFn: () => pushGithubSync({ rootPath: selectedRoot }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "github-sync-status", selectedRoot],
      });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const githubSyncAutoPushMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      setGithubAutoPush({ rootPath: selectedRoot, enabled }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "github-sync-status", selectedRoot],
      });
      toast.show(
        res.enabled
          ? tr(
              "已开启：Wiki 生成或更新完成后将自动推送到 GitHub Wiki",
              "Enabled: Wiki will auto-push to GitHub Wiki after generate/update",
            )
          : tr(
              "已关闭自动推送到 GitHub Wiki",
              "Disabled auto-push to GitHub Wiki",
            ),
        { variant: "info" },
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const githubPagesQuery = useQuery({
    queryKey: ["repowiki", "github-pages-status", selectedRoot],
    queryFn: () => fetchGithubPagesStatus({ rootPath: selectedRoot }),
    enabled: Boolean(selectedRoot),
    staleTime: 30_000,
  });

  const gitSyncStatusQuery = useQuery({
    queryKey: ["repowiki", "git-sync-status", selectedRoot],
    queryFn: () => fetchGitSyncStatus({ rootPath: selectedRoot }),
    enabled: Boolean(selectedRoot),
    staleTime: 15_000,
  });

  const refreshGitSyncViews = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: ["repowiki", "git-sync-status", selectedRoot],
    });
    void queryClient.invalidateQueries({
      queryKey: ["repowiki", "overview", selectedRoot],
    });
    void queryClient.invalidateQueries({
      queryKey: ["repowiki", "read", selectedRoot],
    });
  }, [queryClient, selectedRoot]);

  const gitSyncPullMutation = useMutation({
    mutationFn: () => runGitSyncPullRpc({ rootPath: selectedRoot }),
    onSuccess: (res) => {
      refreshGitSyncViews();
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const gitSyncPushMutation = useMutation({
    mutationFn: () => runGitSyncPushRpc({ rootPath: selectedRoot }),
    onSuccess: (res) => {
      refreshGitSyncViews();
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const gitSyncRunMutation = useMutation({
    mutationFn: () => runGitSyncNowRpc({ rootPath: selectedRoot }),
    onSuccess: (res) => {
      refreshGitSyncViews();
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const gitSyncPreviewMutation = useMutation({
    mutationFn: (action: "generate" | "clean") =>
      runGitSyncPreviewRpc({ rootPath: selectedRoot, action }),
    onSuccess: (res) => {
      refreshGitSyncViews();
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const gitSyncReport = gitSyncStatusQuery.data?.report ?? null;
  const gitSyncBusy =
    gitSyncPullMutation.isPending ||
    gitSyncPushMutation.isPending ||
    gitSyncRunMutation.isPending;

  const githubPagesPublishMutation = useMutation({
    mutationFn: () => publishGithubPages({ rootPath: selectedRoot }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "github-pages-status", selectedRoot],
      });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const githubPagesAutoPublishMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      setGithubPagesAutoPublish({ rootPath: selectedRoot, enabled }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "github-pages-status", selectedRoot],
      });
      toast.show(
        res.enabled
          ? tr(
              "已开启：Wiki 生成或更新完成后将自动发布到 GitHub Pages",
              "Enabled: Wiki will auto-publish to GitHub Pages after generate/update",
            )
          : tr(
              "已关闭自动发布到 GitHub Pages",
              "Disabled auto-publish to GitHub Pages",
            ),
        { variant: "info" },
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const githubPagesWorkflowMutation = useMutation({
    mutationFn: () => installGithubPagesWorkflow({ rootPath: selectedRoot }),
    onSuccess: (res) => {
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "github-pages-status", selectedRoot],
      });
      toast.show(
        tr(
          `${res.message}。提交推送后，GitHub Actions 将自动部署 Pages 静态站`,
          `${res.message}. Commit & push to auto-deploy GitHub Pages via Actions.`,
        ),
        { variant: "success" },
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const toggleIgnoredWorkspaceMutation = useMutation({
    mutationFn: (vars: { rootPath: string; ignored: boolean }) =>
      setWorkspaceIgnored({ rootPath: vars.rootPath, ignored: vars.ignored }),
    onSuccess: async (res, vars) => {
      if (!res.ok) {
        toast.error(tr("更新 Workspace 忽略状态失败", "Failed to update workspace ignore state"));
        return;
      }
      toast.show(
        vars.ignored
          ? tr(
              "已忽略此 Workspace（已从默认列表隐藏，可在大厅「已忽略」中随时恢复）",
              "Workspace ignored (hidden from default list; restore anytime from Lobby → Ignored)",
            )
          : tr("已恢复此 Workspace", "Workspace restored"),
        { variant: "success" },
      );
      await queryClient.invalidateQueries({
        queryKey: ["repowiki", "registry"],
      });
      await queryClient.invalidateQueries({
        queryKey: ["repowiki", "lobby-summaries"],
      });
      await queryClient.invalidateQueries({
        queryKey: ["repowiki", "summaries"],
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const activeLanguage: WikiLanguage =
    selectedLanguage ||
    (overview?.language === "en" || overview?.language === "zh-CN"
      ? overview.language
      : defaultSettingLanguage);

  const handleSelectLanguage = (lang: WikiLanguage) => {
    if (lang === activeLanguage && selectedLanguage === lang) return;
    setSelectedLanguage(lang);
    setSelectedEntryId("");
    setOpenTabs([]);
    setSubmittedQuery("");
    setSearchInput("");
    setUtilityView("none");
    pendingGenerateAfterInit.current = false;
  };

  const jobQuery = useQuery({
    queryKey: ["repowiki", "job", selectedRoot, activeLanguage, logsOpen],
    queryFn: () =>
      fetchJobStatus({
        rootPath: selectedRoot,
        language: activeLanguage,
        includeRunLogs: logsOpen,
      }),
    enabled: Boolean(selectedRoot),
    refetchInterval: (query) => {
      const status = query.state.data?.job?.status;
      const progress = query.state.data?.progress;
      const hasQueue = (query.state.data?.queuedEntries?.length ?? 0) > 0;
      if (progress?.active && progress.stage === "catalog_planning") {
        return 1_000;
      }
      return status === "running" || progress?.active || hasQueue ? 1_500 : false;
    },
  });

  const activeJob = jobQuery.data?.job ?? null;
  const progress: WikiProgressSnapshot | null =
    jobQuery.data?.progress ?? null;
  const queuedEntries = jobQuery.data?.queuedEntries ?? [];
  const lastCompletedAt = jobQuery.data?.lastCompletedAt ?? null;
  const isJobRunning = activeJob?.status === "running";
  const activeOnlyEntryId = isJobRunning ? (activeJob?.only ?? null) : null;
  const isGenerating =
    isJobRunning || Boolean(progress?.active) || queuedEntries.length > 0;
  const isPaused =
    !isGenerating &&
    progress?.stage === "paused" &&
    progress.total > 0 &&
    progress.completed < progress.total;

  // Refresh overview & active reader immediately whenever any queued item completes
  // even if the next queued item has already transitioned activeJob back to "running".
  const lastSeenCompletedAtRef = useRef<string | null>(null);
  useEffect(() => {
    lastSeenCompletedAtRef.current = null;
  }, [selectedRoot, activeLanguage]);
  useEffect(() => {
    if (!lastCompletedAt) return;
    if (
      lastSeenCompletedAtRef.current !== null &&
      lastSeenCompletedAtRef.current !== lastCompletedAt
    ) {
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "overview", selectedRoot],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "read", selectedRoot],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "lobby-summaries"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "summaries"],
      });
    }
    lastSeenCompletedAtRef.current = lastCompletedAt;
  }, [lastCompletedAt, queryClient, selectedRoot]);

  // Stream newly completed entries into the tree & reader immediately while generating
  const lastCompletedCountRef = useRef(0);
  useEffect(() => {
    lastCompletedCountRef.current = 0;
  }, [selectedRoot, activeLanguage]);

  useEffect(() => {
    if (!progress) return;
    if (progress.completed > lastCompletedCountRef.current) {
      lastCompletedCountRef.current = progress.completed;
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "overview", selectedRoot],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "read", selectedRoot],
      });
    } else if (progress.completed < lastCompletedCountRef.current) {
      lastCompletedCountRef.current = progress.completed;
    }
  }, [progress, queryClient, selectedRoot]);

  const [lastSeenFinished, setLastSeenFinished] = useState<string | null>(null);

  const actionMutation = useMutation({
    mutationFn: (payload: {
      action: WikiAction;
      language?: string;
      createMissing?: boolean;
      only?: string;
      replanCatalog?: boolean;
      evolveCatalog?: boolean;
      autoGenerate?: boolean;
      customPrompt?: string;
    }) =>
      runAction({
        rootPath: selectedRoot,
        action: payload.action,
        language: payload.language ?? activeLanguage,
        createMissing: payload.createMissing,
        only: payload.only,
        replanCatalog: payload.replanCatalog,
        evolveCatalog: payload.evolveCatalog,
        autoGenerate: payload.autoGenerate,
        customPrompt: payload.customPrompt,
      }),
    onSuccess: (snapshot, vars) => {
      const targetLang = vars.language ?? activeLanguage;
      lastCompletedCountRef.current = 0;
      if (vars.replanCatalog && !vars.only) {
        setSelectedEntryId("");
        setOpenTabs([]);
        setSubmittedQuery("");
        void queryClient.invalidateQueries({
          queryKey: ["repowiki", "overview", selectedRoot],
        });
        void queryClient.invalidateQueries({
          queryKey: ["repowiki", "read", selectedRoot],
        });
      }
      if (vars.autoGenerate) {
        void queryClient.invalidateQueries({
          queryKey: ["repowiki", "overview", selectedRoot],
        });
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "job", selectedRoot, targetLang],
      });
      if (snapshot.alreadyRunning && vars.only) {
        toast.show(
          tr(
            `「${vars.only}」正在生成中`,
            `"${vars.only}" is currently generating`,
          ),
          { variant: "info" },
        );
        return;
      }
      if (snapshot.queued && vars.only) {
        const pos = snapshot.queuePosition ?? 1;
        toast.show(
          snapshot.alreadyQueued
            ? tr(
                `「${vars.only}」已在生成队列中（第 ${pos} 位）`,
                `"${vars.only}" is already queued (#${pos})`,
              )
            : tr(
                `已将「${vars.only}」加入生成队列（排第 ${pos} 位）`,
                `Queued "${vars.only}" (#${pos})`,
              ),
          { variant: "info" },
        );
        return;
      }
      if (snapshot.status === "failed") {
        pendingGenerateAfterInit.current = false;
        if (snapshot.finishedAt) {
          setLastSeenFinished(snapshot.finishedAt);
        }
        toast.error(snapshot.summary);
        return;
      }
      if (snapshot.status === "succeeded") {
        if (snapshot.finishedAt) {
          setLastSeenFinished(snapshot.finishedAt);
        }
        void queryClient.invalidateQueries({
          queryKey: ["repowiki", "overview", selectedRoot],
        });
        void queryClient.invalidateQueries({
          queryKey: ["repowiki", "read", selectedRoot],
        });
        toast.show(snapshot.summary, { variant: "success" });
        return;
      }
      toast.show(
        vars.only
          ? tr(
              `已启动生成条目「${vars.only}」`,
              `Started generating entry "${vars.only}"`,
            )
          : vars.evolveCatalog
            ? tr(
                `已启动增量目录演进与更新（保留未变动页面，${targetLang}）`,
                `Started incremental catalog evolution & update (keeping untouched pages, ${targetLang})`,
              )
            : vars.replanCatalog
              ? tr(
                  `已清空旧文档并重新生成 (${targetLang})`,
                  `Cleared previous docs and regenerating (${targetLang})`,
                )
              : tr(
                  `已启动 rwiki ${snapshot.action} (${targetLang})`,
                  `Started rwiki ${snapshot.action} (${targetLang})`,
                ),
        {
          variant: "info",
        },
      );
    },
    onError: (err) => {
      pendingGenerateAfterInit.current = false;
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  // Refresh overview, active reader doc (and chain generate after init if requested) when a job finishes.
  useEffect(() => {
    if (
      activeJob &&
      activeJob.status !== "running" &&
      activeJob.finishedAt &&
      activeJob.finishedAt !== lastSeenFinished
    ) {
      setLastSeenFinished(activeJob.finishedAt);
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "overview", selectedRoot],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "read", selectedRoot],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "lobby-summaries"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "summaries"],
      });

      if (activeJob.status === "succeeded") {
        if (
          activeJob.action === "init" &&
          pendingGenerateAfterInit.current
        ) {
          pendingGenerateAfterInit.current = false;
          toast.show(
            tr(
              `初始化完成，正在自动生成 ${activeLanguage === "zh-CN" ? "简体中文" : "English"} Repo Wiki...`,
              `Initialized. Automatically generating ${activeLanguage === "zh-CN" ? "Simplified Chinese" : "English"} Repo Wiki...`,
            ),
            {
              variant: "info",
            },
          );
          actionMutation.mutate({ action: "generate", language: activeLanguage });
        } else {
          toast.show(activeJob.summary, { variant: "success" });
        }
      } else if (activeJob.status === "failed") {
        pendingGenerateAfterInit.current = false;
        toast.error(activeJob.summary);
      }
    }
  }, [
    activeJob,
    lastSeenFinished,
    queryClient,
    selectedRoot,
    activeLanguage,
    toast,
    actionMutation,
  ]);

  const allEntries = useMemo<WikiCatalogEntry[]>(() => {
    if (!overview) return [];
    const seen = new Set<string>();
    const out: WikiCatalogEntry[] = [];
    for (const item of overview.intro) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        out.push(item);
      }
    }
    for (const group of overview.catalog) {
      for (const item of group.entries) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          out.push(item);
        }
      }
    }
    return out;
  }, [overview]);

  const existingEntryIds = useMemo(() => {
    const set = new Set<string>();
    for (const entry of allEntries) {
      set.add(entry.id);
    }
    return set;
  }, [allEntries]);

  const showLiveTasks = Boolean(
    progress &&
      progress.tasks.length > 0 &&
      (isGenerating || isPaused || progress.failed > 0),
  );

  const taskStatusMap = useMemo(() => {
    const map = new Map<string, WikiProgressTask>();
    if (!showLiveTasks || !progress) return map;
    for (const task of progress.tasks) {
      map.set(task.id, task);
    }
    return map;
  }, [showLiveTasks, progress]);

  // Merge published entries with planned/in-progress tasks so Qoder Stage 2 renders the full tree immediately
  const displayEntries = useMemo<WikiCatalogEntry[]>(() => {
    if (!showLiveTasks || !progress) return allEntries;
    const seen = new Set<string>();
    const out: WikiCatalogEntry[] = [];
    for (const entry of allEntries) {
      seen.add(entry.id);
      out.push(entry);
    }
    for (const task of progress.tasks) {
      if (!seen.has(task.id)) {
        seen.add(task.id);
        out.push({
          id: task.id,
          title: task.title || task.id,
          kind: task.kind || "module",
          summary: "",
          freshness: "unknown",
        });
      }
    }
    return out;
  }, [allEntries, showLiveTasks, progress]);

  const catalogOrder = jobQuery.data?.catalogOrder;
  const orderMap = useMemo(() => {
    const map = new Map<string, number>();
    if (catalogOrder) {
      for (const [id, ord] of Object.entries(catalogOrder)) {
        if (ord > 0) {
          map.set(id, ord);
        }
      }
    }
    if (progress) {
      // Only fill from progress.tasks when we already have the full catalog order
      // or when progress covers the whole catalog (avoid partial --only retry runs
      // scrambling the full tree order).
      const hasFullCatalog = map.size > 0;
      const coversTree =
        progress.tasks.length >= allEntries.length && progress.tasks.length > 1;
      if (hasFullCatalog || coversTree || progress.stage === "catalog_planning") {
        for (const task of progress.tasks) {
          if (task.order > 0 && !map.has(task.id)) {
            map.set(task.id, task.order);
          }
        }
      }
    }
    return map;
  }, [catalogOrder, progress, allEntries.length]);

  const orderedEntries = useMemo(
    () => flattenWikiTreeEntries(allEntries, orderMap, activeLanguage),
    [allEntries, orderMap, activeLanguage],
  );

  const entryTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of displayEntries) {
      map.set(entry.id, entry.title || entry.id);
    }
    return map;
  }, [displayEntries]);

  const handleGenerateSingleEntry = useCallback(
    (entryId: string) => {
      actionMutation.mutate({
        action: "generate",
        language: activeLanguage,
        only: entryId,
      });
    },
    [actionMutation, activeLanguage],
  );

  const handleOpenEntry = useCallback(
    (entryId: string, fallbackTitle?: string) => {
      const title =
        entryTitleMap.get(entryId) || fallbackTitle || entryId;
      const task = taskStatusMap.get(entryId);
      const isReady =
        existingEntryIds.has(entryId) ||
        task?.status === "published" ||
        task?.status === "unchanged";

      if (!isReady) {
        if (task?.status === "running") {
          toast.show(
            tr(
              `「${title}」正在生成中，完成后即可直接阅读`,
              `"${title}" is generating and will be ready to read shortly`,
            ),
            {
              variant: "info",
            },
          );
          return;
        }
        if (task?.status === "failed" || task?.status === "rejected") {
          if (isGenerating) {
            toast.error(
              tr(
                `「${title}」生成失败：${task.error || "请查看日志"}`,
                `"${title}" failed: ${task.error || "Check run logs"}`,
              ),
            );
          } else {
            handleGenerateSingleEntry(entryId);
          }
          return;
        }
        if (isGenerating) {
          toast.show(
            tr(
              `「${title}」正在排队等待生成`,
              `"${title}" is queued for generation`,
            ),
            { variant: "info" },
          );
          return;
        }
        handleGenerateSingleEntry(entryId);
        return;
      }

      setOpenTabs((prev) => {
        const existing = prev.find((t) => t.id === entryId);
        if (existing) {
          if (existing.title === title) return prev;
          return prev.map((t) => (t.id === entryId ? { ...t, title } : t));
        }
        return [...prev, { id: entryId, title }];
      });
      setUtilityView("none");
      setSelectedEntryId(entryId);
      setMobileShowDetail(true);
    },
    [
      entryTitleMap,
      taskStatusMap,
      existingEntryIds,
      isGenerating,
      handleGenerateSingleEntry,
      toast,
    ],
  );

  const handleCloseTab = useCallback(
    (entryId: string) => {
      setOpenTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === entryId);
        if (idx < 0) return prev;
        const next = prev.filter((t) => t.id !== entryId);
        if (selectedEntryId === entryId) {
          const fallback = next[idx] ?? next[idx - 1] ?? null;
          setSelectedEntryId(fallback ? fallback.id : "");
        }
        return next;
      });
    },
    [selectedEntryId],
  );

  const handleCloseAllTabs = useCallback(() => {
    setOpenTabs([]);
    setSelectedEntryId("");
  }, []);

  const readQuery = useQuery({
    queryKey: [
      "repowiki",
      "read",
      selectedRoot,
      activeLanguage,
      selectedEntryId,
    ],
    queryFn: () =>
      fetchRead({
        rootPath: selectedRoot,
        entryId: selectedEntryId,
        language: activeLanguage,
      }),
    enabled: Boolean(selectedRoot && selectedEntryId && overview?.initialized),
    staleTime: 30_000,
  });

  // Sync tab titles once catalog or full document metadata loads
  useEffect(() => {
    setOpenTabs((prev) => {
      let changed = false;
      const next = prev.map((tab) => {
        const resolved =
          (readQuery.data?.id === tab.id ? readQuery.data.title : undefined) ||
          entryTitleMap.get(tab.id);
        if (resolved && resolved !== tab.title) {
          changed = true;
          return { ...tab, title: resolved };
        }
        return tab;
      });
      return changed ? next : prev;
    });
  }, [entryTitleMap, readQuery.data?.id, readQuery.data?.title]);

  const searchQuery = useQuery({
    queryKey: [
      "repowiki",
      "search",
      selectedRoot,
      activeLanguage,
      submittedQuery,
    ],
    queryFn: () =>
      fetchSearch({
        rootPath: selectedRoot,
        query: submittedQuery,
        language: activeLanguage,
      }),
    enabled: Boolean(
      selectedRoot && submittedQuery.trim() && overview?.initialized,
    ),
  });

  const verifyMutation = useMutation({
    mutationFn: () =>
      runVerify({
        rootPath: selectedRoot,
        strict: false,
        language: activeLanguage,
      }),
    onSuccess: (res) => {
      void overviewQuery.refetch();
      if (res.ok) {
        toast.show(
          tr(
            `校验通过：${res.counts.fresh}/${res.counts.total} fresh，0 errors`,
            `Verified: ${res.counts.fresh}/${res.counts.total} fresh, 0 errors`,
          ),
          { variant: "success" },
        );
      } else {
        toast.error(
          tr(
            `校验发现 ${res.errors} 错误 / ${res.warnings} 警告（${res.counts.stale} stale）`,
            `Verification found ${res.errors} errors / ${res.warnings} warnings (${res.counts.stale} stale)`,
          ),
        );
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (_reason?: "pause" | "cancel") =>
      cancelJob({ rootPath: selectedRoot, language: activeLanguage }),
    onSuccess: (_res, reason) => {
      pendingGenerateAfterInit.current = false;
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "job", selectedRoot, activeLanguage],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "overview", selectedRoot],
      });
      toast.show(
        reason === "pause"
          ? tr(
              "已暂停生成，可随时点击「继续生成」从断点续跑",
              'Generation paused. Click "Resume" anytime to continue.',
            )
          : tr("已停止当前生成任务", "Stopped current generation job"),
        { variant: "warning" },
      );
    },
  });

  const catalogPrefixes = useMemo(() => {
    const set = new Set<string>();
    for (const entry of allEntries) {
      const seg = entry.id.split("/")[0]?.trim();
      if (seg) set.add(seg);
    }
    return [...set].sort();
  }, [allEntries]);

  const hooksMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      toggleHooks({
        rootPath: selectedRoot,
        enabled,
        mode: "auto",
        language: activeLanguage,
      }),
    onSuccess: (res) => {
      if (res.ok) {
        // Optimistically update cached overview so the switch flips immediately
        queryClient.setQueryData(
          ["repowiki", "overview", selectedRoot, selectedLanguage],
          (prev: typeof overview) =>
            prev
              ? {
                  ...prev,
                  hooksMode: res.mode,
                  initialized:
                    res.mode !== "none" ? true : prev.initialized,
                }
              : prev,
        );
        toast.show(res.message, { variant: "success" });
      } else {
        toast.error(
          res.message || tr("切换自动更新失败", "Failed to toggle auto-update"),
        );
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "overview", selectedRoot],
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const installMutation = useMutation({
    mutationFn: () => installRwiki({ method: "release" }),
    onSuccess: async (res) => {
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        await queryClient.invalidateQueries({ queryKey: ["repowiki"] });
        await overviewQuery.refetch();
      } else {
        toast.error(
          res.message || tr("安装 rwiki 失败", "Failed to install rwiki"),
        );
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const handleRefresh = async () => {
    if (isRefreshing || !selectedRoot) return;
    setIsRefreshing(true);
    try {
      await queryClient.invalidateQueries({
        queryKey: ["repowiki", "lobby-summaries"],
      });
      await queryClient.invalidateQueries({
        queryKey: ["repowiki", "summaries"],
      });
      const tasks: Promise<unknown>[] = [
        overviewQuery.refetch(),
        jobQuery.refetch(),
      ];
      if (selectedEntryId) {
        tasks.push(readQuery.refetch());
      }
      await Promise.all(tasks);
      toast.show(tr("已刷新 Repo Wiki", "Refreshed Repo Wiki"), {
        variant: "success",
      });
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : tr("刷新失败", "Refresh failed"),
      );
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleToggleAgentCitation = async () => {
    if (settingsState.status !== "ready") return;
    const nextValue = !settingsState.values.agentCitationEnabled;
    const ok = await settingsState.save(
      { ...settingsState.values, agentCitationEnabled: nextValue },
      settingsState.revision,
    );
    if (ok) {
      toast.show(
        nextValue
          ? tr("已开启智能体引用", "Enabled agent citation")
          : tr("已关闭智能体引用", "Disabled agent citation"),
        { variant: "success" },
      );
    } else {
      toast.error(
        settingsState.saveError || tr("保存设置失败", "Failed to save settings"),
      );
    }
  };

  const defaultInitPrompt = useMemo(
    () => getDefaultGenerationPrompt(activeLanguage),
    [activeLanguage],
  );
  const [promptDraft, setPromptDraft] = useState<string>(() =>
    getDefaultGenerationPrompt(activeLanguage),
  );
  const [promptDirty, setPromptDirty] = useState(false);
  const [promptEditorOpen, setPromptEditorOpen] = useState<boolean | null>(
    null,
  );
  const promptContextKeyRef = useRef<string>("");

  // Sync default/saved prompt when switching repo space, language, or receiving overview
  useEffect(() => {
    const contextKey = `${selectedRoot}::${activeLanguage}`;
    const saved = overview?.customPrompt?.trim() || "";
    const targetValue = saved || defaultInitPrompt;
    if (promptContextKeyRef.current !== contextKey) {
      promptContextKeyRef.current = contextKey;
      setPromptDraft(targetValue);
      setPromptDirty(false);
      setPromptEditorOpen(null);
      return;
    }
    if (!promptDirty) {
      setPromptDraft(targetValue);
    }
  }, [
    selectedRoot,
    activeLanguage,
    overview?.customPrompt,
    defaultInitPrompt,
    promptDirty,
  ]);

  // Layer 1: Repo Wiki Lobby (when no project is selected)
  if (!projectRoot && !lockedProject) {
    return (
      <WikiLobby
        theme={theme}
        compact={compact}
        hostId={hostId}
        onSelectProject={(rootPath, projectName) => {
          setProjectRoot(rootPath);
          setSelectedRoot(rootPath);
          restoredProjectRef.current = "";
          setSelectedProjectName(projectName);
          setSelectedLanguage("");
          setSelectedEntryId("");
          setOpenTabs([]);
          setSubmittedQuery("");
          setSearchInput("");
          setMoreActionsOpen(false);
          setMobileShowDetail(false);
        }}
        onOpenSettings={onOpenSettings}
      />
    );
  }

  const displayProjectName =
    selectedProjectName || overview?.projectName || tr("项目", "Project");
  const isWorktreeActive = Boolean(
    worktreePath &&
      normalizePath(selectedRoot) === normalizePath(worktreePath) &&
      normalizePath(worktreePath) !== normalizePath(projectRoot),
  );
  const activeSpaceName = activeCompositeSpace
    ? activeCompositeSpace.name
    : activeFolderSpace
      ? activeFolderSpace.name
      : isWorktreeActive
        ? worktreeLabel || tr("当前 Worktree", "Current Worktree")
        : normalizePath(selectedRoot) === normalizePath(projectRoot)
          ? displayProjectName
          : selectedRoot.split(/[\\/]/).filter(Boolean).pop() ||
            displayProjectName;
  const isViewingSubSpace =
    Boolean(activeCompositeSpace) ||
    Boolean(activeFolderSpace) ||
    isWorktreeActive ||
    normalizePath(selectedRoot) !== normalizePath(projectRoot);
  const savedExportConfig = exportConfigQuery.data?.config;
  const savedExportDefaultDir = savedExportConfig?.defaultDir || "docs/wiki";
  const savedModuleRuleCount = (savedExportConfig?.moduleExports ?? []).filter(
    (r) => r.enabled,
  ).length;
  const initialized = Boolean(overview?.initialized);
  const counts = overview?.counts ?? {
    total: 0,
    fresh: 0,
    stale: 0,
    unknown: 0,
    invalid: 0,
  };
  const hasEntries = initialized && counts.total > 0;
  const needsUpdate = hasEntries && (counts.stale > 0 || counts.invalid > 0);
  const hooksEnabled = Boolean(
    overview?.hooksMode &&
      overview.hooksMode !== "none" &&
      overview.hooksMode !== "off" &&
      overview.hooksMode !== "disabled",
  );
  const agentCitationEnabled =
    settingsState.status === "ready"
      ? settingsState.values.agentCitationEnabled
      : true;
  const ignoredNormSet = new Set(
    (registryQuery.data?.ignoredWorkspaces ?? []).map(normalizePath),
  );
  const isSelectedRootIgnored = Boolean(
    selectedRoot && ignoredNormSet.has(normalizePath(selectedRoot)),
  );
  const isProjectRootIgnored = Boolean(
    projectRoot && ignoredNormSet.has(normalizePath(projectRoot)),
  );
  const isCurrentWorkspaceIgnored =
    isSelectedRootIgnored || isProjectRootIgnored;
  const handleToggleIgnoreCurrentWorkspace = () => {
    const targetRoot = isCurrentWorkspaceIgnored
      ? isSelectedRootIgnored
        ? selectedRoot
        : projectRoot
      : selectedRoot || projectRoot;
    if (!targetRoot) return;
    toggleIgnoredWorkspaceMutation.mutate({
      rootPath: targetRoot,
      ignored: !isCurrentWorkspaceIgnored,
    });
  };

  // Ignore stale finished progress.json snapshots from earlier runs while a new
  // job is still booting so we never display e.g. "初始化中 知识库已是最新".
  const liveProgress =
    isJobRunning && progress && !progress.active ? null : progress;

  const stageTitle = (() => {
    if (isPaused) return tr("已暂停", "Paused");
    if (!isGenerating) return "";
    if (activeJob?.action === "init") return tr("初始化中", "Initializing");
    switch (liveProgress?.stage) {
      case "initializing":
        return tr("初始化中", "Initializing");
      case "catalog_planning":
        return liveProgress.catalogDepth > 0
          ? tr(
              `生成目录中（第 ${liveProgress.catalogDepth} 级）`,
              `Planning catalog (level ${liveProgress.catalogDepth})`,
            )
          : tr("生成目录中", "Planning catalog");
      case "generating":
        return tr("生成文档中", "Generating docs");
      default:
        return tr("初始化中", "Initializing");
    }
  })();

  const cacheHitText =
    liveProgress &&
    liveProgress.cacheHitRate !== null &&
    liveProgress.inputTokens > 0
      ? `${(liveProgress.cacheHitRate <= 1 ? liveProgress.cacheHitRate * 100 : liveProgress.cacheHitRate).toFixed(1)}%`
      : null;

  const visualPercent = (() => {
    if (liveProgress?.stage === "catalog_planning") {
      const depth = Math.max(1, liveProgress.catalogDepth || 1);
      const maxD = Math.max(depth, liveProgress.catalogMaxDepth || 4);
      return Math.min(32, Math.round(8 + (depth / maxD) * 22));
    }
    if (liveProgress && liveProgress.total > 0) {
      return Math.max(8, Math.min(100, liveProgress.percent));
    }
    if (isGenerating) return 10;
    return 0;
  })();

  const stageSubtitle = (() => {
    if (liveProgress?.stage === "catalog_planning") {
      if (liveProgress.message) return liveProgress.message;
      if (liveProgress.catalogPlanned > 0) {
        return tr(
          `已规划 ${liveProgress.catalogPlanned} 个目录节点，正在逐级展开子目录...`,
          `Planned ${liveProgress.catalogPlanned} catalog nodes, expanding sections...`,
        );
      }
      return tr(
        "正在生成第 1 级文档目录结构...",
        "Planning top-level documentation catalog...",
      );
    }
    if (liveProgress && liveProgress.total > 0) {
      const pct = liveProgress.percent.toFixed(1);
      if (isPaused) {
        return tr(
          `已暂停，已完成 ${liveProgress.completed}/${liveProgress.total} (${pct}%)，可随时从断点继续`,
          `Paused at ${liveProgress.completed}/${liveProgress.total} (${pct}%). Resume anytime.`,
        );
      }
      return tr(
        `正在生成，已完成 ${liveProgress.completed}/${liveProgress.total} (${pct}%)，处理中 ${liveProgress.running}，失败 ${liveProgress.failed}`,
        `Generating ${liveProgress.completed}/${liveProgress.total} (${pct}%), running ${liveProgress.running}, failed ${liveProgress.failed}`,
      );
    }
    if (liveProgress?.message) return liveProgress.message;
    if (activeJob?.action === "init") {
      return tr(
        "正在初始化 .rwiki 工作区配置...",
        "Initializing .rwiki workspace config...",
      );
    }
    return tr(
      "正在初始化分析代码仓库结构...",
      "Analyzing repository structure...",
    );
  })();

  const statusPillText = isGenerating
    ? liveProgress && liveProgress.total > 0
      ? tr(
          `正在生成 ${liveProgress.completed}/${liveProgress.total}`,
          `Generating ${liveProgress.completed}/${liveProgress.total}`,
        )
      : tr("正在生成...", "Generating...")
    : isPaused
      ? tr(
          `已暂停 ${progress?.completed ?? 0}/${progress?.total ?? 0}`,
          `Paused ${progress?.completed ?? 0}/${progress?.total ?? 0}`,
        )
      : !hasEntries
        ? tr("未生成", "Not generated")
        : needsUpdate
          ? tr("待更新", "Needs update")
          : tr("已生成", "Ready");
  const statusPillColor = isGenerating
    ? theme.colors.accent
    : isPaused
      ? theme.colors.statusWarning
      : !hasEntries
        ? theme.colors.foregroundMuted
        : counts.invalid > 0
          ? theme.colors.statusDanger
          : counts.stale > 0
            ? theme.colors.statusWarning
            : theme.colors.statusSuccess;

  const rwikiMissing = Boolean(overview && !overview.rwikiAvailable);
  const activeLanguageLabel =
    activeLanguage === "zh-CN" ? tr("简体中文", "Chinese (zh-CN)") : "English";
  const availableLanguages = overview?.availableLanguages ?? [];
  const isSecondaryLanguage = Boolean(overview?.isSecondaryLanguage);

  const isPromptCustomized =
    promptDraft.trim().length > 0 &&
    promptDraft.trim() !== defaultInitPrompt.trim();
  const effectiveCustomPrompt = isPromptCustomized ? promptDraft.trim() : "";
  const showPromptEditor = promptEditorOpen ?? (!initialized || !hasEntries);

  const handlePrimaryGenerateOrUpdate = () => {
    if (rwikiMissing) {
      setInstallConfirmOpen(true);
      return;
    }
    if (isGenerating) return;
    if (!initialized) {
      actionMutation.mutate({
        action: "init",
        language: activeLanguage,
        autoGenerate: true,
        customPrompt: effectiveCustomPrompt,
      });
    } else if (isPaused || counts.total === 0) {
      actionMutation.mutate({
        action: "generate",
        language: activeLanguage,
        customPrompt: effectiveCustomPrompt,
      });
    } else {
      actionMutation.mutate({
        action: "update",
        language: activeLanguage,
        createMissing: true,
        customPrompt: effectiveCustomPrompt,
      });
    }
  };

  const primaryButtonLabel = rwikiMissing
    ? installMutation.isPending
      ? tr("正在安装 rwiki...", "Installing rwiki...")
      : tr("一键安装 rwiki", "Install rwiki")
    : isGenerating
      ? tr(
          `正在执行 ${activeJob?.action ?? "generate"} (${activeLanguageLabel})...`,
          `Running ${activeJob?.action ?? "generate"} (${activeLanguageLabel})...`,
        )
      : isPaused
        ? tr(
            `继续生成 ${activeLanguageLabel} Repo Wiki`,
            `Resume ${activeLanguageLabel} Repo Wiki`,
          )
        : !initialized
          ? tr(
              `初始化并生成 ${activeLanguageLabel} Repo Wiki`,
              `Initialize & Generate ${activeLanguageLabel} Repo Wiki`,
            )
          : counts.total === 0
            ? tr(
                `生成 ${activeLanguageLabel} Repo Wiki`,
                `Generate ${activeLanguageLabel} Repo Wiki`,
              )
            : tr(
                `更新 ${activeLanguageLabel} Repo Wiki`,
                `Update ${activeLanguageLabel} Repo Wiki`,
              );

  const showSidebarColumn = compact ? !mobileShowDetail : !sidebarCollapsed;
  const showDetailColumn = !compact || mobileShowDetail;

  const progressFailedCount =
    !isGenerating && progress && progress.failed > 0 ? progress.failed : 0;
  const effectiveTotalFiles =
    progress && progress.total > counts.total ? progress.total : counts.total;
  const effectiveFailedFiles = counts.invalid + progressFailedCount;

  const bannerError =
    activeJob?.status === "failed"
      ? activeJob.summary
      : overview?.error ||
        (overview && !overview.rwikiAvailable
          ? tr(
              "未检测到本机 rwiki CLI，请在 Provider 设置中配置可执行路径。",
              "Local rwiki CLI not found. Install it or configure its path in Provider Settings.",
            )
          : null);

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {/* Layer 2 Breadcrumb Top Bar: Repo Wiki / <项目名> */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          gap: 8,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            flex: 1,
          }}
        >
          {!lockedProject && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(
                "返回 Repo Wiki 项目大厅",
                "Back to Repo Wiki Lobby",
              )}
              onPress={() => {
                setProjectRoot("");
                setSelectedRoot("");
                restoredProjectRef.current = "";
                setSelectedProjectName("");
                setSelectedLanguage("");
                setSelectedEntryId("");
                setOpenTabs([]);
                setSubmittedQuery("");
                setSearchInput("");
                setMoreActionsOpen(false);
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingVertical: 2,
                paddingHorizontal: 4,
                borderRadius: 6,
              }}
            >
              <Icon
                name="ChevronLeft"
                size={15}
                color={theme.colors.foregroundMuted}
              />
              <Text
                style={{
                  fontSize: 13,
                  color: theme.colors.foregroundMuted,
                }}
              >
                Repo Wiki
              </Text>
            </Pressable>
          )}
          {lockedProject && (
            <Text
              style={{
                fontSize: 13,
                color: theme.colors.foregroundMuted,
              }}
            >
              Repo Wiki
            </Text>
          )}
          <Text style={{ fontSize: 13, color: theme.colors.foregroundMuted }}>
            /
          </Text>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 13.5,
              fontWeight: "600",
              color: theme.colors.foreground,
              flexShrink: 1,
            }}
          >
            {displayProjectName}
          </Text>
          {isViewingSubSpace && activeSpaceName !== displayProjectName && (
            <>
              <Text
                style={{ fontSize: 13, color: theme.colors.foregroundMuted }}
              >
                /
              </Text>
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 12.5,
                  fontWeight: "500",
                  color: theme.colors.accent,
                  flexShrink: 1,
                }}
              >
                {activeSpaceName}
              </Text>
            </>
          )}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {/* Compact Top-Bar Language Switcher (switches between independent per-language wikis) */}
          <View
            style={{
              flexDirection: "row",
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              padding: 2,
              gap: 2,
            }}
          >
            {(
              [
                { value: "en", label: "EN" },
                { value: "zh-CN", label: tr("中文", "ZH") },
              ] as const
            ).map((opt) => {
              const active = activeLanguage === opt.value;
              const generated = availableLanguages.includes(opt.value);
              return (
                <Pressable
                  key={`top-lang-${opt.value}`}
                  accessibilityRole="button"
                  accessibilityLabel={tr(
                    `切换为 ${opt.label} Wiki`,
                    `Switch to ${opt.label} Wiki`,
                  )}
                  onPress={() => handleSelectLanguage(opt.value)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: 5,
                    backgroundColor: active
                      ? theme.colors.surface2
                      : "transparent",
                  }}
                >
                  {generated && (
                    <View
                      style={{
                        width: 5,
                        height: 5,
                        borderRadius: 2.5,
                        backgroundColor: theme.colors.statusSuccess,
                      }}
                    />
                  )}
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: active ? "600" : "400",
                      color: active
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                    }}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {initialized && hasEntries && !rwikiMissing && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(
                `增量调整 ${activeLanguageLabel} Wiki 目录并更新`,
                `Incrementally evolve ${activeLanguageLabel} Wiki catalog & update`,
              )}
              disabled={isGenerating || actionMutation.isPending}
              onPress={() =>
                actionMutation.mutate({
                  action: "update",
                  language: activeLanguage,
                  createMissing: true,
                  evolveCatalog: true,
                  customPrompt: effectiveCustomPrompt,
                })
              }
              style={{
                height: 30,
                paddingHorizontal: compact ? 8 : 9,
                borderRadius: 7,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor:
                  (overview?.catalogDrift?.uncoveredModules.length ?? 0) > 0 ||
                  (overview?.catalogDrift?.obsoleteNodes.length ?? 0) > 0
                    ? theme.colors.statusWarning
                    : theme.colors.border,
                opacity: isGenerating || actionMutation.isPending ? 0.45 : 1,
              }}
            >
              <Icon
                name="GitBranch"
                size={12}
                color={
                  (overview?.catalogDrift?.uncoveredModules.length ?? 0) > 0 ||
                  (overview?.catalogDrift?.obsoleteNodes.length ?? 0) > 0
                    ? theme.colors.statusWarning
                    : theme.colors.foregroundMuted
                }
              />
              {!compact && (
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("演进目录", "Evolve Catalog")}
                </Text>
              )}
            </Pressable>
          )}

          {initialized && !rwikiMissing && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(
                `重新生成全部 ${activeLanguageLabel} Repo Wiki`,
                `Regenerate all ${activeLanguageLabel} Repo Wiki`,
              )}
              disabled={isGenerating || actionMutation.isPending}
              onPress={() =>
                actionMutation.mutate({
                  action: "generate",
                  language: activeLanguage,
                  replanCatalog: true,
                })
              }
              style={{
                height: 30,
                paddingHorizontal: compact ? 8 : 9,
                borderRadius: 7,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
                opacity: isGenerating || actionMutation.isPending ? 0.45 : 1,
              }}
            >
              <Icon
                name="RotateCcw"
                size={12}
                color={theme.colors.foregroundMuted}
              />
              {!compact && (
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("重新生成", "Regenerate")}
                </Text>
              )}
            </Pressable>
          )}

          {hasEntries && !rwikiMissing && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(
                "手动推送 Wiki 到 GitHub Pages",
                "Push Wiki to GitHub Pages",
              )}
              disabled={githubPagesPublishMutation.isPending}
              onPress={() => githubPagesPublishMutation.mutate()}
              style={{
                height: 30,
                paddingHorizontal: compact ? 8 : 9,
                borderRadius: 7,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                backgroundColor: `${theme.colors.accent}1a`,
                borderWidth: 1,
                borderColor: theme.colors.accent,
                opacity: githubPagesPublishMutation.isPending ? 0.55 : 1,
              }}
            >
              <Icon
                name={
                  githubPagesPublishMutation.isPending
                    ? "Loader"
                    : "UploadCloud"
                }
                size={12}
                color={theme.colors.accent}
              />
              {!compact && (
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.accent,
                  }}
                >
                  {githubPagesPublishMutation.isPending
                    ? tr("推送中", "Pushing")
                    : tr("手动推送", "Push")}
                </Text>
              )}
            </Pressable>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("刷新 Wiki", "Refresh Wiki")}
            disabled={isRefreshing || overviewQuery.isFetching}
            onPress={() => void handleRefresh()}
            style={{
              height: 30,
              minWidth: 30,
              paddingHorizontal: isRefreshing ? 8 : 0,
              borderRadius: 7,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
              opacity: isRefreshing || overviewQuery.isFetching ? 0.6 : 1,
            }}
          >
            <Icon
              name={
                isRefreshing || overviewQuery.isFetching
                  ? "Loader"
                  : "RefreshCw"
              }
              size={13}
              color={theme.colors.foregroundMuted}
            />
            {isRefreshing && (
              <Text
                style={{ fontSize: 11, color: theme.colors.foregroundMuted }}
              >
                {tr("刷新中", "Refreshing")}
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("自动更新触发历史", "Auto-Update Trigger History")}
            onPress={() =>
              setUtilityView((v) => {
                const next = v === "triggers" ? "none" : "triggers";
                if (next !== "none") setMobileShowDetail(true);
                return next;
              })
            }
            style={{
              height: 30,
              paddingHorizontal: 8,
              borderRadius: 7,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              backgroundColor: triggersOpen
                ? `${theme.colors.accent}1a`
                : theme.colors.surface1,
              borderWidth: 1,
              borderColor: triggersOpen
                ? theme.colors.accent
                : showAutoFailureAlert
                  ? theme.colors.statusDanger
                  : theme.colors.border,
            }}
          >
            <Icon
              name="History"
              size={13}
              color={
                triggersOpen
                  ? theme.colors.accent
                  : showAutoFailureAlert
                    ? theme.colors.statusDanger
                    : overview?.hooksAutoRunning
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted
              }
            />
            {!compact && (
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: triggersOpen ? "600" : "500",
                  color: triggersOpen
                    ? theme.colors.accent
                    : showAutoFailureAlert
                      ? theme.colors.statusDanger
                      : theme.colors.foregroundMuted,
                }}
              >
                {overview?.hooksAutoRunning
                  ? tr("自动更新中", "Auto Running")
                  : showAutoFailureAlert
                    ? tr("触发失败", "Auto Failed")
                    : tr("触发历史", "Triggers")}
              </Text>
            )}
            {(overview?.hooksAutoRunning ||
              showAutoFailureAlert ||
              (overview?.hooksPendingEvents ?? 0) > 0) && (
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: overview?.hooksAutoRunning
                    ? theme.colors.accent
                    : showAutoFailureAlert
                      ? theme.colors.statusDanger
                      : theme.colors.statusWarning,
                }}
              />
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              chatDrawerOpen
                ? tr("收起 Wiki 编辑助手", "Close Wiki Assistant")
                : tr("打开 Wiki 编辑助手", "Open Wiki Assistant")
            }
            onPress={() => setChatDrawerOpen((v) => !v)}
            style={{
              height: 30,
              paddingHorizontal: 9,
              borderRadius: 7,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              backgroundColor: chatDrawerOpen
                ? `${theme.colors.accent}1a`
                : theme.colors.surface1,
              borderWidth: 1,
              borderColor: chatDrawerOpen
                ? theme.colors.accent
                : theme.colors.border,
            }}
          >
            <Icon
              name="Sparkles"
              size={13}
              color={
                chatDrawerOpen
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted
              }
            />
            {!compact && (
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: chatDrawerOpen ? "600" : "500",
                  color: chatDrawerOpen
                    ? theme.colors.accent
                    : theme.colors.foreground,
                }}
              >
                {tr("Wiki 助手", "Wiki Chat")}
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              statsOpen
                ? tr("关闭统计看板", "Close Analytics")
                : tr("打开统计看板", "Open Analytics")
            }
            onPress={() =>
              setUtilityView((v) => {
                const next = v === "stats" ? "none" : "stats";
                if (next !== "none") setMobileShowDetail(true);
                return next;
              })
            }
            style={{
              height: 30,
              paddingHorizontal: compact ? 8 : 9,
              borderRadius: 7,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              backgroundColor: statsOpen
                ? `${theme.colors.accent}1a`
                : theme.colors.surface1,
              borderWidth: 1,
              borderColor: statsOpen
                ? theme.colors.accent
                : theme.colors.border,
            }}
          >
            <Icon
              name="BarChart3"
              size={13}
              color={
                statsOpen ? theme.colors.accent : theme.colors.foregroundMuted
              }
            />
            {!compact && (
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: statsOpen ? "600" : "500",
                  color: statsOpen
                    ? theme.colors.accent
                    : theme.colors.foreground,
                }}
              >
                {tr("统计", "Stats")}
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("查看运行日志", "View Run Logs")}
            onPress={() =>
              setUtilityView((v) => {
                const next = v === "logs" ? "none" : "logs";
                if (next !== "none") setMobileShowDetail(true);
                return next;
              })
            }
            style={{
              width: 30,
              height: 30,
              borderRadius: 7,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: logsOpen
                ? `${theme.colors.accent}1a`
                : theme.colors.surface1,
              borderWidth: 1,
              borderColor: logsOpen ? theme.colors.accent : theme.colors.border,
            }}
          >
            <Icon
              name="Terminal"
              size={13}
              color={
                logsOpen ? theme.colors.accent : theme.colors.foregroundMuted
              }
            />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("Provider 设置", "Provider Settings")}
            onPress={onOpenSettings}
            style={{
              width: 30,
              height: 30,
              borderRadius: 7,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Icon
              name="Settings"
              size={13}
              color={theme.colors.foregroundMuted}
            />
          </Pressable>

          {!compact && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                sidebarCollapsed
                  ? tr("展开左侧目录栏", "Expand sidebar")
                  : tr("收起左侧目录栏", "Collapse sidebar")
              }
              onPress={() => setSidebarCollapsed((v) => !v)}
              style={{
                width: 30,
                height: 30,
                borderRadius: 7,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: sidebarCollapsed
                  ? theme.colors.surface2
                  : theme.colors.surface1,
                borderWidth: 1,
                borderColor: sidebarCollapsed
                  ? theme.colors.accent
                  : theme.colors.border,
              }}
            >
              <Icon
                name={sidebarCollapsed ? "PanelLeftOpen" : "PanelLeftClose"}
                size={13}
                color={
                  sidebarCollapsed
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted
                }
              />
            </Pressable>
          )}
        </View>
      </View>

      {/* Project-Level Wiki Spaces Switcher Bar (Root / Worktree / Composites / Sub-Repos) */}
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          paddingHorizontal: 12,
          paddingVertical: 6,
          gap: 6,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          }}
        >
          {/* Active Paseo Git Worktree Space (auto-detected when workspace directory != project root) */}
          {worktreePath &&
            normalizePath(worktreePath) !== normalizePath(projectRoot) && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr(
                  `切换到当前 Worktree Wiki：${worktreeLabel || "Worktree"}`,
                  `Switch to Worktree Wiki: ${worktreeLabel || "Worktree"}`,
                )}
                onPress={() => handleSwitchSpace(worktreePath)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: isWorktreeActive
                    ? theme.colors.accent
                    : theme.colors.border,
                  backgroundColor: isWorktreeActive
                    ? theme.colors.surface2
                    : theme.colors.surface0,
                }}
              >
                <Icon
                  name="GitBranch"
                  size={12}
                  color={
                    isWorktreeActive
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted
                  }
                />
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 11.5,
                    fontWeight: isWorktreeActive ? "600" : "400",
                    color: isWorktreeActive
                      ? theme.colors.foreground
                      : theme.colors.foregroundMuted,
                    maxWidth: 160,
                  }}
                >
                  Worktree · {worktreeLabel || tr("分支", "Branch")}
                </Text>
              </Pressable>
            )}

          {/* Project Root Space (hidden if claimed by a shared-parent composite using the exact same root) */}
          {!rootClaimedByComposite && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(
                `切换到项目根目录 Wiki：${displayProjectName}`,
                `Switch to Project Root Wiki: ${displayProjectName}`,
              )}
              onPress={() => handleSwitchSpace(projectRoot)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 5,
                borderRadius: 7,
                borderWidth: 1,
                borderColor:
                  normalizePath(selectedRoot) === normalizePath(projectRoot) &&
                  !activeCompositeSpace
                    ? theme.colors.accent
                    : theme.colors.border,
                backgroundColor:
                  normalizePath(selectedRoot) === normalizePath(projectRoot) &&
                  !activeCompositeSpace
                    ? theme.colors.surface2
                    : theme.colors.surface0,
              }}
            >
              <Icon
                name="BookOpen"
                size={12}
                color={
                  normalizePath(selectedRoot) === normalizePath(projectRoot) &&
                  !activeCompositeSpace
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted
                }
              />
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight:
                    normalizePath(selectedRoot) ===
                      normalizePath(projectRoot) && !activeCompositeSpace
                      ? "600"
                      : "400",
                  color:
                    normalizePath(selectedRoot) ===
                      normalizePath(projectRoot) && !activeCompositeSpace
                      ? theme.colors.foreground
                      : theme.colors.foregroundMuted,
                }}
              >
                {tr("项目根目录", "Project Root")}
              </Text>
            </Pressable>
          )}

          {/* Composite Multi-Repo Wikis */}
          {projectComposites.map((comp) => {
            const active =
              normalizePath(selectedRoot) === normalizePath(comp.rootPath);
            const enabledCount = comp.members.filter((m) => m.enabled).length;
            return (
              <View
                key={comp.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: active
                    ? theme.colors.accent
                    : theme.colors.border,
                  backgroundColor: active
                    ? theme.colors.surface2
                    : theme.colors.surface0,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr(
                    `切换到组合 Wiki：${comp.name}`,
                    `Switch to Composite Wiki: ${comp.name}`,
                  )}
                  onPress={() => handleSwitchSpace(comp.rootPath)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingLeft: 9,
                    paddingRight: 6,
                    paddingVertical: 5,
                  }}
                >
                  <Icon
                    name="Layers"
                    size={12}
                    color={
                      active
                        ? theme.colors.accent
                        : theme.colors.foregroundMuted
                    }
                  />
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: 11.5,
                      fontWeight: active ? "600" : "400",
                      color: active
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                      maxWidth: 150,
                    }}
                  >
                    {comp.name}
                  </Text>
                  <Text
                    style={{
                      fontSize: 10.5,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {enabledCount}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr(
                    `编辑组合 Wiki：${comp.name}`,
                    `Edit Composite Wiki: ${comp.name}`,
                  )}
                  onPress={() => {
                    setEditingComposite(comp);
                    setCompositeDraftMembers([]);
                    setCompositeModalOpen(true);
                  }}
                  style={{
                    paddingHorizontal: 5,
                    paddingVertical: 5,
                    borderLeftWidth: 1,
                    borderLeftColor: theme.colors.border,
                  }}
                >
                  <Icon
                    name="SlidersHorizontal"
                    size={11}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              </View>
            );
          })}

          {/* Individual Sub-Repo / Sub-Folder Wiki Spaces */}
          {projectFolders
            .filter(
              (f) => normalizePath(f.path) !== normalizePath(projectRoot),
            )
            .map((folder) => {
              const active =
                normalizePath(selectedRoot) === normalizePath(folder.path);
              return (
                <View
                  key={folder.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    borderRadius: 7,
                    borderWidth: 1,
                    borderColor: active
                      ? theme.colors.accent
                      : theme.colors.border,
                    backgroundColor: active
                      ? theme.colors.surface2
                      : theme.colors.surface0,
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={tr(
                      `切换到子空间 Wiki：${folder.name}`,
                      `Switch to Sub-Space Wiki: ${folder.name}`,
                    )}
                    onPress={() => handleSwitchSpace(folder.path)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingLeft: 9,
                      paddingRight: active ? 5 : 9,
                      paddingVertical: 5,
                    }}
                  >
                    <Icon
                      name={folder.isGitRepo ? "GitBranch" : "Folder"}
                      size={12}
                      color={
                        active
                          ? theme.colors.accent
                          : folder.isGitRepo
                            ? theme.colors.statusSuccess
                            : theme.colors.foregroundMuted
                      }
                    />
                    <Text
                      numberOfLines={1}
                      style={{
                        fontSize: 11.5,
                        fontWeight: active ? "600" : "400",
                        color: active
                          ? theme.colors.foreground
                          : theme.colors.foregroundMuted,
                        maxWidth: 150,
                      }}
                    >
                      {folder.name}
                    </Text>
                  </Pressable>
                  {active && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={tr(
                        `移除子空间 ${folder.name}`,
                        `Remove sub-space ${folder.name}`,
                      )}
                      disabled={removeFolderMutation.isPending}
                      onPress={() => removeFolderMutation.mutate(folder)}
                      style={{
                        paddingHorizontal: 5,
                        paddingVertical: 5,
                        borderLeftWidth: 1,
                        borderLeftColor: theme.colors.border,
                      }}
                    >
                      <Icon
                        name="X"
                        size={11}
                        color={theme.colors.foregroundMuted}
                      />
                    </Pressable>
                  )}
                </View>
              );
            })}

          {/* Action: Scan Git / Add Sub-Directories */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr(
              "扫描 Git 仓库或添加子目录",
              "Scan Git repos or add folders",
            )}
            onPress={() => setScannerModalOpen(true)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <Icon name="FolderSearch" size={12} color={theme.colors.accent} />
            <Text
              style={{
                fontSize: 11.5,
                fontWeight: "500",
                color: theme.colors.foreground,
              }}
            >
              {tr("+ 扫描 Git / 目录", "+ Scan Git / Folders")}
            </Text>
          </Pressable>

          {/* Action: Create Composite Wiki */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr(
              "组合多个目录生成大 Wiki",
              "Combine folders into a Composite Wiki",
            )}
            onPress={() => {
              setEditingComposite(null);
              setCompositeDraftMembers([]);
              setCompositeModalOpen(true);
            }}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <Icon name="Layers" size={12} color={theme.colors.accent} />
            <Text
              style={{
                fontSize: 11.5,
                fontWeight: "500",
                color: theme.colors.foreground,
              }}
            >
              {tr("+ 组合大 Wiki", "+ Composite Wiki")}
            </Text>
          </Pressable>
        </ScrollView>

        {/* Active Composite Member Modules Strip */}
        {activeCompositeSpace && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2.5,
                borderRadius: 5,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Icon name="Layers" size={11} color={theme.colors.accent} />
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {activeCompositeSpace.mode === "shared-parent"
                  ? tr("共享父目录", "Shared Parent")
                  : tr("镜像组合", "Mirror Composite")}
                {tr(
                  " · 成员模块（点击切独立 Wiki）：",
                  " · Modules (click for standalone Wiki):",
                )}
              </Text>
            </View>
            {activeCompositeSpace.members
              .filter((m) => m.enabled)
              .map((member) => (
                <Pressable
                  key={member.id}
                  accessibilityRole="button"
                  accessibilityLabel={tr(
                    `打开成员独立 Wiki：${member.moduleName}`,
                    `Open standalone Wiki: ${member.moduleName}`,
                  )}
                  onPress={() => handleSwitchSpace(member.sourcePath)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 2.5,
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface0,
                  }}
                >
                  <Icon
                    name={member.isGitRepo ? "GitBranch" : "Folder"}
                    size={10.5}
                    color={
                      member.isGitRepo
                        ? theme.colors.statusSuccess
                        : theme.colors.foregroundMuted
                    }
                  />
                  <Text
                    style={{
                      fontSize: 11,
                      color: theme.colors.foreground,
                    }}
                  >
                    {member.moduleName}
                  </Text>
                </Pressable>
              ))}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(
                "编辑组合 Wiki 成员",
                "Edit Composite Wiki Members",
              )}
              onPress={() => {
                setEditingComposite(activeCompositeSpace);
                setCompositeDraftMembers([]);
                setCompositeModalOpen(true);
              }}
              style={{
                paddingHorizontal: 7,
                paddingVertical: 2.5,
                borderRadius: 5,
                borderWidth: 1,
                borderColor: theme.colors.accent,
              }}
            >
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: "600",
                  color: theme.colors.accent,
                }}
              >
                {tr("编辑成员", "Edit Members")}
              </Text>
            </Pressable>
          </ScrollView>
        )}
      </View>

      {/* Top Compact Streaming Progress Bar (shown when reading a doc while generation runs — Qoder Screenshot 7) */}
      {isGenerating && selectedEntryId !== "" && (
        <View
          style={{
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <View
            style={{
              paddingHorizontal: 14,
              paddingVertical: 8,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <View
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <Icon name="Loader" size={13} color={theme.colors.accent} />
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {stageTitle}
              </Text>
              <Text
                numberOfLines={1}
                style={{ fontSize: 12, color: theme.colors.foregroundMuted }}
              >
                {liveProgress && liveProgress.total > 0
                  ? tr(
                      `${liveProgress.completed}/${liveProgress.total} (${liveProgress.percent.toFixed(1)}%) · 处理中 ${liveProgress.running}${liveProgress.failed > 0 ? ` · 失败 ${liveProgress.failed}` : ""}`,
                      `${liveProgress.completed}/${liveProgress.total} (${liveProgress.percent.toFixed(1)}%) · running ${liveProgress.running}${liveProgress.failed > 0 ? ` · failed ${liveProgress.failed}` : ""}`,
                    )
                  : stageSubtitle}
              </Text>
              {queuedEntries.length > 0 && (
                <View
                  style={{
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                    borderRadius: 5,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: 11,
                      fontWeight: "600",
                      color: theme.colors.accent,
                    }}
                  >
                    {tr(
                      `队列待生成 ${queuedEntries.length} 项：${queuedEntries.slice(0, 3).join("、")}${queuedEntries.length > 3 ? " 等" : ""}`,
                      `Queued ${queuedEntries.length}: ${queuedEntries.slice(0, 3).join(", ")}${queuedEntries.length > 3 ? "…" : ""}`,
                    )}
                  </Text>
                </View>
              )}
              {cacheHitText && (
                <View
                  style={{
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                    borderRadius: 5,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: "600",
                      color: theme.colors.statusSuccess,
                    }}
                  >
                    {tr(`缓存命中 ${cacheHitText}`, `Cache hit ${cacheHitText}`)}
                  </Text>
                </View>
              )}
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("查看实时日志", "View live logs")}
                onPress={openLogsView}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                  {tr("日志", "Logs")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("暂停生成", "Pause generation")}
                disabled={cancelMutation.isPending}
                onPress={() => cancelMutation.mutate("pause")}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: theme.colors.statusSuccess,
                  opacity: cancelMutation.isPending ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {tr("暂停", "Pause")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("取消任务", "Cancel job")}
                disabled={cancelMutation.isPending}
                onPress={() => cancelMutation.mutate("cancel")}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                  opacity: cancelMutation.isPending ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr("取消", "Cancel")}
                </Text>
              </Pressable>
            </View>
          </View>
          <View
            style={{
              height: 2,
              width: "100%",
              backgroundColor: theme.colors.surface2,
            }}
          >
            <View
              style={{
                height: 2,
                width: `${visualPercent}%`,
                backgroundColor: theme.colors.statusSuccess,
              }}
            />
          </View>
        </View>
      )}

      {!isGenerating &&
        !bannerError &&
        hasEntries &&
        overview?.catalogDrift &&
        (overview.catalogDrift.uncoveredModules.length > 0 ||
          overview.catalogDrift.obsoleteNodes.length > 0) && (() => {
          const drift = overview.catalogDrift;
          const uncoveredCount = drift.uncoveredModules.length;
          const obsoleteCount = drift.obsoleteNodes.length;
          const previewDirs = drift.uncoveredModules
            .slice(0, 3)
            .map((m) => m.dir || m.id)
            .join("、");
          const summaryParts: string[] = [];
          if (uncoveredCount > 0) {
            summaryParts.push(
              tr(
                `${uncoveredCount} 个新增/未覆盖模块（${previewDirs}${uncoveredCount > 3 ? " 等" : ""}）`,
                `${uncoveredCount} uncovered module(s) (${previewDirs}${uncoveredCount > 3 ? ", ..." : ""})`,
              ),
            );
          }
          if (obsoleteCount > 0) {
            summaryParts.push(
              tr(
                `${obsoleteCount} 个失效章节`,
                `${obsoleteCount} obsolete chapter(s)`,
              ),
            );
          }
          return (
            <View
              style={{
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flex: 1,
                  minWidth: 200,
                }}
              >
                <Icon
                  name="GitBranch"
                  size={13}
                  color={theme.colors.statusWarning}
                />
                <Text
                  numberOfLines={2}
                  style={{
                    fontSize: 12,
                    color: theme.colors.foreground,
                    flex: 1,
                  }}
                >
                  {tr(
                    `目录结构有变化：检测到 ${summaryParts.join("、")}。增量演进会自动挂载新章节并保留未改动文档。`,
                    `Structure changed: ${summaryParts.join(", ")}. Incremental evolution mounts new chapters while preserving untouched docs.`,
                  )}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr(
                  "增量调整目录并更新",
                  "Evolve catalog & update",
                )}
                disabled={actionMutation.isPending}
                onPress={() =>
                  actionMutation.mutate({
                    action: "update",
                    language: activeLanguage,
                    createMissing: true,
                    evolveCatalog: true,
                    customPrompt: effectiveCustomPrompt,
                  })
                }
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  backgroundColor: theme.colors.accent,
                  opacity: actionMutation.isPending ? 0.6 : 1,
                }}
              >
                <Icon
                  name="Sparkles"
                  size={12}
                  color={theme.colors.accentForeground}
                />
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {tr("增量调整目录并更新", "Evolve Catalog & Update")}
                </Text>
              </Pressable>
            </View>
          );
        })()}

      {!isGenerating && bannerError && (
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.statusDanger,
            backgroundColor: theme.colors.surface1,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
            >
              <Icon
                name="AlertCircle"
                size={14}
                color={theme.colors.statusDanger}
              />
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: "600",
                  color: theme.colors.statusDanger,
                }}
              >
                {tr("知识生成或读取存在异常", "Wiki generation or read error")}
              </Text>
            </View>
            <Text
              numberOfLines={2}
              style={{ fontSize: 11.5, color: theme.colors.foregroundMuted }}
            >
              {bannerError}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {rwikiMissing && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("一键安装 rwiki", "Install rwiki")}
                disabled={installMutation.isPending}
                onPress={() => setInstallConfirmOpen(true)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  backgroundColor: theme.colors.accent,
                  opacity: installMutation.isPending ? 0.6 : 1,
                }}
              >
                <Icon
                  name={installMutation.isPending ? "Loader" : "Download"}
                  size={12}
                  color={theme.colors.accentForeground}
                />
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {installMutation.isPending
                    ? tr("安装中...", "Installing...")
                    : tr("一键安装 rwiki", "Install rwiki")}
                </Text>
              </Pressable>
            )}
            {!rwikiMissing && progressFailedCount > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("续跑失败词条", "Retry failed entries")}
                disabled={actionMutation.isPending}
                onPress={() =>
                  actionMutation.mutate({
                    action: "generate",
                    language: activeLanguage,
                  })
                }
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  backgroundColor: theme.colors.accent,
                  opacity: actionMutation.isPending ? 0.6 : 1,
                }}
              >
                <Icon
                  name="RefreshCw"
                  size={12}
                  color={theme.colors.accentForeground}
                />
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {tr(
                    `续跑失败词条 (${progressFailedCount})`,
                    `Retry failed (${progressFailedCount})`,
                  )}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("查看错误日志", "View error logs")}
              onPress={openLogsView}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 5,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                {tr("查看日志", "View Logs")}
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Generic Git Wiki Sync Status Strip + Feature Branch Preview Banner */}
      {gitSyncReport && (initialized || gitSyncReport.wikiStorage !== "local") && (
        <View
          style={{
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              paddingHorizontal: 14,
              paddingVertical: 7,
            }}
          >
            {/* Left: Source branch/commit + sync status + pages */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                flexShrink: 1,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {gitSyncReport.sourceBranch || overview?.branch || "main"}
                {gitSyncReport.sourceCommit
                  ? ` · ${gitSyncReport.sourceCommit}`
                  : ""}
              </Text>
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 99,
                  backgroundColor:
                    gitSyncReport.status === "conflict"
                      ? theme.colors.statusDanger
                      : gitSyncReport.status === "outdated" ||
                          gitSyncReport.status === "local_modified" ||
                          gitSyncReport.status === "remote_ahead"
                        ? theme.colors.statusWarning
                        : theme.colors.surface2,
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: "600",
                    color:
                      gitSyncReport.status === "conflict" ||
                      gitSyncReport.status === "outdated" ||
                      gitSyncReport.status === "local_modified" ||
                      gitSyncReport.status === "remote_ahead"
                        ? theme.colors.accentForeground
                        : theme.colors.statusSuccess,
                  }}
                >
                  {gitSyncReport.status === "conflict"
                    ? tr("存在冲突", "Conflicts")
                    : gitSyncReport.status === "updating"
                      ? tr("正在更新", "Updating")
                      : gitSyncReport.status === "outdated"
                        ? gitSyncReport.behindCommits > 0
                          ? tr(
                              `落后 ${gitSyncReport.behindCommits} 个提交`,
                              `Behind ${gitSyncReport.behindCommits} commits`,
                            )
                          : tr("有待更新章节", "Outdated")
                        : gitSyncReport.status === "branch_diff"
                          ? tr("存在分支差异", "Branch diff")
                          : gitSyncReport.status === "local_modified"
                            ? tr("本地有修改", "Local changes")
                            : gitSyncReport.status === "remote_ahead"
                              ? tr("远端有更新", "Remote updated")
                              : tr("已同步", "Synced")}
                </Text>
              </View>
              <Text
                style={{
                  fontSize: 11.5,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr(
                  `${gitSyncReport.pages} 个章节`,
                  `${gitSyncReport.pages} chapters`,
                )}
                {gitSyncReport.wikiStorage === "git-branch"
                  ? ` · ${gitSyncReport.wikiBranch || "rwiki-docs"}`
                  : gitSyncReport.wikiStorage === "in-repo"
                    ? tr(" · 随代码库", " · In-repo")
                    : tr(" · 仅本地", " · Local")}
              </Text>
            </View>

            {/* Right: Update / Sync menu / Storage settings */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              {gitSyncReport.status === "conflict" && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setConflictModalOpen(true)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 9,
                    paddingVertical: 4.5,
                    borderRadius: 6,
                    backgroundColor: theme.colors.statusDanger,
                  }}
                >
                  <Icon
                    name="GitMerge"
                    size={11}
                    color={theme.colors.accentForeground}
                  />
                  <Text
                    style={{
                      fontSize: 11.5,
                      fontWeight: "600",
                      color: theme.colors.accentForeground,
                    }}
                  >
                    {tr("处理冲突", "Resolve Conflicts")}
                  </Text>
                </Pressable>
              )}

              <Pressable
                accessibilityRole="button"
                disabled={isJobRunning || !initialized}
                onPress={() =>
                  actionMutation.mutate({
                    action: "update",
                    language: activeLanguage,
                    createMissing: true,
                    evolveCatalog: true,
                  })
                }
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 9,
                  paddingVertical: 4.5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  opacity: isJobRunning || !initialized ? 0.5 : 1,
                }}
              >
                <Icon
                  name="RefreshCw"
                  size={11}
                  color={theme.colors.foreground}
                />
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("更新 Wiki", "Update Wiki")}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={gitSyncBusy}
                onPress={() => setSyncMenuOpen((v) => !v)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 9,
                  paddingVertical: 4.5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: syncMenuOpen
                    ? theme.colors.accent
                    : theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  opacity: gitSyncBusy ? 0.6 : 1,
                }}
              >
                <Icon
                  name="GitBranch"
                  size={11}
                  color={theme.colors.foreground}
                />
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {gitSyncBusy ? tr("同步中...", "Syncing...") : tr("同步", "Sync")}
                </Text>
                <Icon
                  name={syncMenuOpen ? "ChevronUp" : "ChevronDown"}
                  size={11}
                  color={theme.colors.foregroundMuted}
                />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("Wiki 存储与同步设置", "Wiki Sync Settings")}
                onPress={() => setGitSyncModalOpen(true)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 9,
                  paddingVertical: 4.5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Icon
                  name="Settings"
                  size={11}
                  color={theme.colors.foregroundMuted}
                />
                <Text
                  style={{
                    fontSize: 11.5,
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("存储与同步", "Storage & Sync")}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* Collapsible Sync Action Strip */}
          {syncMenuOpen && (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Pressable
                disabled={gitSyncBusy}
                onPress={() => {
                  setSyncMenuOpen(false);
                  gitSyncRunMutation.mutate();
                }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  backgroundColor: theme.colors.accent,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {tr("一键同步", "Sync Now")}
                </Text>
              </Pressable>
              <Pressable
                disabled={gitSyncBusy || gitSyncReport.wikiStorage === "local"}
                onPress={() => {
                  setSyncMenuOpen(false);
                  gitSyncPullMutation.mutate();
                }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  opacity: gitSyncReport.wikiStorage === "local" ? 0.45 : 1,
                }}
              >
                <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                  {tr("拉取远端 Wiki", "Pull Wiki")}
                </Text>
              </Pressable>
              <Pressable
                disabled={gitSyncBusy || gitSyncReport.wikiStorage === "local"}
                onPress={() => {
                  setSyncMenuOpen(false);
                  gitSyncPushMutation.mutate();
                }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  opacity: gitSyncReport.wikiStorage === "local" ? 0.45 : 1,
                }}
              >
                <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                  {tr("推送 Wiki 到远端", "Push Wiki")}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setSyncMenuOpen(false);
                  setSyncHistoryModalOpen(true);
                }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                  {tr("历史版本", "History")}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setSyncMenuOpen(false);
                  setConflictModalOpen(true);
                }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                  {tr("冲突检查与解决", "Conflicts")}
                </Text>
              </Pressable>
            </View>
          )}

          {/* Feature Branch Divergence & Local Incremental Preview Banner */}
          {!gitSyncReport.onSourceBranch &&
            (gitSyncReport.divergedCommits > 0 ||
              gitSyncReport.affectedPages > 0 ||
              gitSyncReport.previewEntries.length > 0) && (
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 6,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      color: theme.colors.foreground,
                      flexShrink: 1,
                    }}
                  >
                    {tr(
                      `当前代码：${gitSyncReport.currentBranch || "当前分支"} · 正在阅读：${gitSyncReport.sourceBranch || "main"} 分支的 Wiki`,
                      `Branch: ${gitSyncReport.currentBranch || "current"} · Reading Wiki from: ${gitSyncReport.sourceBranch || "main"}`,
                    )}
                    {gitSyncReport.divergedCommits > 0 ||
                    gitSyncReport.affectedPages > 0
                      ? tr(
                          `（相对主干 ${gitSyncReport.divergedCommits} 个提交，预计影响 ${gitSyncReport.affectedPages} 个章节）`,
                          ` (+${gitSyncReport.divergedCommits} commits, ~${gitSyncReport.affectedPages} chapters affected)`,
                        )
                      : ""}
                    {gitSyncReport.previewEntries.length > 0
                      ? tr(
                          ` · 已叠加 ${gitSyncReport.previewEntries.length} 篇本地预览`,
                          ` · ${gitSyncReport.previewEntries.length} local preview entries active`,
                        )
                      : ""}
                  </Text>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    {gitSyncReport.affectedEntries.length > 0 && (
                      <Pressable
                        onPress={() => setImpactExpanded((v) => !v)}
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface0,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foreground,
                          }}
                        >
                          {impactExpanded
                            ? tr("收起影响范围", "Hide Impact")
                            : tr("查看影响范围", "View Impact")}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      disabled={gitSyncPreviewMutation.isPending}
                      onPress={() => gitSyncPreviewMutation.mutate("generate")}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: theme.colors.accent,
                        opacity: gitSyncPreviewMutation.isPending ? 0.6 : 1,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11.5,
                          fontWeight: "600",
                          color: theme.colors.accentForeground,
                        }}
                      >
                        {gitSyncPreviewMutation.isPending
                          ? tr("生成预览中...", "Generating...")
                          : tr("生成本地预览", "Generate Local Preview")}
                      </Text>
                    </Pressable>
                    {gitSyncReport.previewEntries.length > 0 && (
                      <Pressable
                        disabled={gitSyncPreviewMutation.isPending}
                        onPress={() => gitSyncPreviewMutation.mutate("clean")}
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("清理预览", "Clean Preview")}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>

                {impactExpanded && gitSyncReport.affectedEntries.length > 0 && (
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 6,
                      paddingTop: 2,
                    }}
                  >
                    {gitSyncReport.affectedEntries.map((id) => (
                      <Pressable
                        key={id}
                        onPress={() => handleOpenEntry(id)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 5,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface0,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.accent,
                          }}
                        >
                          {id}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            )}
        </View>
      )}

      {/* Main Split Workspace */}
      {overviewQuery.isLoading ? (
        <Loading />
      ) : (
        <View
          onLayout={(evt) => {
            const { width, height } = evt.nativeEvent.layout;
            if (width > 0 && height > 0) {
              workspaceLayoutRef.current = { width, height };
            }
          }}
          style={{
            flex: 1,
            flexDirection: compact ? "column" : "row",
          }}
        >
          {/* Left Column: Search + Repo Wiki 概览 Row + Collapsible Tree */}
          {showSidebarColumn && (
            <View
              style={{
                width: compact ? "100%" : sidebarWidth,
                flex: compact ? 1 : undefined,
                backgroundColor: theme.colors.surface0,
              }}
            >
              {/* Search Wiki Pages + Quick Action Icons */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  padding: 10,
                }}
              >
                <View
                  style={{
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    height: 32,
                    paddingHorizontal: 9,
                    borderRadius: 7,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                  }}
                >
                  <Icon
                    name="Search"
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <TextInput
                    value={searchInput}
                    onChangeText={(text) => {
                      setSearchInput(text);
                      if (!text.trim()) setSubmittedQuery("");
                    }}
                    onSubmitEditing={() =>
                      setSubmittedQuery(searchInput.trim())
                    }
                    placeholder={tr("搜索 Wiki 页面", "Search Wiki pages")}
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={{
                      flex: 1,
                      fontSize: 12,
                      color: theme.colors.foreground,
                      paddingVertical: 0,
                    }}
                  />
                  {searchInput.length > 0 && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={tr("清空搜索", "Clear search")}
                      onPress={() => {
                        setSearchInput("");
                        setSubmittedQuery("");
                      }}
                    >
                      <Icon
                        name="X"
                        size={12}
                        color={theme.colors.foregroundMuted}
                      />
                    </Pressable>
                  )}
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={primaryButtonLabel}
                  disabled={isGenerating || installMutation.isPending}
                  onPress={handlePrimaryGenerateOrUpdate}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 7,
                    alignItems: "center",
                    justifyContent: "center",
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    opacity: isGenerating || installMutation.isPending ? 0.5 : 1,
                  }}
                >
                  <Icon
                    name={rwikiMissing ? "Download" : "Sparkles"}
                    size={13}
                    color={theme.colors.foreground}
                  />
                </Pressable>

                {displayEntries.length > 0 && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      allTreeCollapsed
                        ? tr("展开全部目录", "Expand all sections")
                        : tr("折叠全部目录", "Collapse all sections")
                    }
                    onPress={() =>
                      setTreeCollapseCmd((prev) => ({
                        mode: allTreeCollapsed ? "expand" : "collapse",
                        seq: (prev?.seq ?? 0) + 1,
                      }))
                    }
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 7,
                      alignItems: "center",
                      justifyContent: "center",
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface1,
                    }}
                  >
                    <Icon
                      name={
                        allTreeCollapsed ? "ChevronsUpDown" : "ChevronsDownUp"
                      }
                      size={13}
                      color={theme.colors.foregroundMuted}
                    />
                  </Pressable>
                )}
              </View>

              {/* Highlighted "Repo Wiki 概览" Navigation Row */}
              <View style={{ paddingHorizontal: 10, paddingBottom: 6 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr("Repo Wiki 概览", "Repo Wiki Overview")}
                  onPress={() => {
                    setUtilityView("none");
                    setSelectedEntryId("");
                    setMobileShowDetail(true);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 8,
                    backgroundColor:
                      selectedEntryId === "" && utilityView === "none"
                        ? theme.colors.surface2
                        : "transparent",
                    gap: 8,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      flex: 1,
                    }}
                  >
                    <Icon
                      name="BookOpen"
                      size={14}
                      color={theme.colors.foreground}
                    />
                    <Text
                      numberOfLines={1}
                      style={{
                        fontSize: 13,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                      }}
                    >
                      {tr("Repo Wiki 概览", "Repo Wiki Overview")}
                    </Text>
                  </View>

                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: "600",
                      color: statusPillColor,
                    }}
                  >
                    {statusPillText}
                  </Text>
                </Pressable>
              </View>

              {/* Tree Directory OR Search Hits */}
              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={{
                  paddingHorizontal: 8,
                  paddingBottom: 20,
                  gap: 4,
                }}
              >
                {submittedQuery ? (
                  <View style={{ gap: 6, paddingHorizontal: 4 }}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "600",
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr(
                          `搜索结果（${searchQuery.data?.hits.length ?? 0}）`,
                          `Search Results (${searchQuery.data?.hits.length ?? 0})`,
                        )}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={tr("返回目录树", "Back to catalog tree")}
                        onPress={() => {
                          setSearchInput("");
                          setSubmittedQuery("");
                        }}
                      >
                        <Text
                          style={{ fontSize: 11, color: theme.colors.accent }}
                        >
                          {tr("清除", "Clear")}
                        </Text>
                      </Pressable>
                    </View>

                    {searchQuery.isLoading ? (
                      <Loading />
                    ) : (searchQuery.data?.hits.length ?? 0) === 0 ? (
                      <Text
                        style={{
                          fontSize: 12,
                          color: theme.colors.foregroundMuted,
                          paddingVertical: 10,
                        }}
                      >
                        {tr(
                          `未找到与「${submittedQuery}」匹配的条目`,
                          `No entries matching "${submittedQuery}"`,
                        )}
                      </Text>
                    ) : (
                      searchQuery.data!.hits.map((hit) => {
                        const active = hit.id === selectedEntryId;
                        return (
                          <Pressable
                            key={hit.id}
                            accessibilityRole="button"
                            accessibilityLabel={hit.title}
                            onPress={() => handleOpenEntry(hit.id, hit.title)}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 7,
                              borderRadius: 6,
                              backgroundColor: active
                                ? theme.colors.surface2
                                : "transparent",
                              gap: 3,
                            }}
                          >
                            <Text
                              numberOfLines={1}
                              style={{
                                fontSize: 12.5,
                                fontWeight: active ? "600" : "500",
                                color: theme.colors.foreground,
                              }}
                            >
                              {hit.title}
                            </Text>
                            {hit.snippets[0]?.snippet ? (
                              <Text
                                numberOfLines={2}
                                style={{
                                  fontSize: 11,
                                  color: theme.colors.foregroundMuted,
                                }}
                              >
                                {hit.snippets[0].snippet}
                              </Text>
                            ) : null}
                          </Pressable>
                        );
                      })
                    )}
                  </View>
                ) : displayEntries.length > 0 ? (
                  <WikiTree
                    entries={displayEntries}
                    selectedEntryId={selectedEntryId}
                    language={activeLanguage}
                    filterText={searchInput}
                    collapseCommand={treeCollapseCmd}
                    taskStatusMap={showLiveTasks ? taskStatusMap : undefined}
                    existingEntryIds={showLiveTasks ? existingEntryIds : undefined}
                    orderMap={orderMap.size > 0 ? orderMap : undefined}
                    theme={theme}
                    onSelectEntry={(id) => handleOpenEntry(id)}
                    onRetryEntry={handleGenerateSingleEntry}
                    onAllCollapsedChange={setAllTreeCollapsed}
                  />
                ) : (
                  <View
                    style={{
                      paddingVertical: 48,
                      paddingHorizontal: 14,
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        color: theme.colors.foregroundMuted,
                        textAlign: "center",
                      }}
                    >
                      {isGenerating
                        ? tr(
                            "还没有可读取的 Wiki 页面",
                            "No readable Wiki pages yet",
                          )
                        : initialized
                          ? tr(
                              `当前 ${activeLanguageLabel} 知识库暂无条目，点击右侧生成。`,
                              `No ${activeLanguageLabel} entries yet. Generate from the right panel.`,
                            )
                          : tr(
                              `尚未生成 ${activeLanguageLabel} Wiki，点击右侧一键生成。`,
                              `${activeLanguageLabel} Wiki has not been generated yet. Click Generate on the right.`,
                            )}
                    </Text>
                    {isGenerating && (
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                          opacity: 0.75,
                          textAlign: "center",
                        }}
                      >
                        {progress?.stage === "catalog_planning"
                          ? tr(
                              "正在规划目录结构...",
                              "Planning documentation catalog...",
                            )
                          : tr(
                              "正在初始化分析代码仓库...",
                              "Analyzing repository structure...",
                            )}
                      </Text>
                    )}
                  </View>
                )}
              </ScrollView>
            </View>
          )}

          {/* Draggable Vertical Splitter Handle (wide desktop/tablet layout) */}
          {!compact && !sidebarCollapsed && (
            <View
              {...splitterPanResponder.panHandlers}
              accessibilityLabel={tr(
                "拖动调整 Wiki 目录栏宽度",
                "Drag to resize Wiki sidebar width",
              )}
              style={{
                width: 10,
                marginHorizontal: -5,
                zIndex: 10,
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <View
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  width: isResizing ? 2 : 1,
                  backgroundColor: isResizing
                    ? theme.colors.accent
                    : theme.colors.border,
                }}
              />
              <View
                style={{
                  width: 3,
                  height: 28,
                  borderRadius: 2,
                  backgroundColor: isResizing
                    ? theme.colors.accent
                    : theme.colors.surface2,
                }}
              />
            </View>
          )}

          {/* Right Column: Qoder Centered "Repo Wiki 概览" Card OR Document Reader */}
          {showDetailColumn && (
            <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
              {compact && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr("返回 Wiki 目录", "Back to Wiki catalog")}
                  onPress={() => setMobileShowDetail(false)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.border,
                  }}
                >
                  <Icon
                    name="ChevronLeft"
                    size={15}
                    color={theme.colors.accent}
                  />
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: "600",
                      color: theme.colors.accent,
                    }}
                  >
                    {tr("返回目录", "Back to Catalog")}
                  </Text>
                </Pressable>
              )}

              {/* Multi-Tab Document Bar (Qoder style) */}
              {openTabs.length > 0 && (
                <WikiTabBar
                  tabs={openTabs}
                  activeEntryId={utilityView === "none" ? selectedEntryId : ""}
                  theme={theme}
                  onSelectTab={(id) => handleOpenEntry(id)}
                  onCloseTab={handleCloseTab}
                  onCloseAllTabs={handleCloseAllTabs}
                />
              )}

              {utilityView === "stats" ? (
                <WikiStatsPanel
                  theme={theme}
                  rootPath={selectedRoot}
                  language={activeLanguage}
                  projectName={activeSpaceName}
                  onBack={() => setUtilityView("none")}
                  onOpenEntry={(entryId) => {
                    setUtilityView("none");
                    handleOpenEntry(entryId);
                  }}
                />
              ) : utilityView === "triggers" ? (
                <TriggerHistoryPanel
                  theme={theme}
                  rootPath={selectedRoot}
                  projectName={activeSpaceName}
                  onBack={() => setUtilityView("none")}
                />
              ) : utilityView === "logs" ? (
                <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 18,
                      paddingVertical: 11,
                      borderBottomWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface1,
                      gap: 10,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={tr("返回 Wiki", "Back to Wiki")}
                        onPress={() => setUtilityView("none")}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 5,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface0,
                        }}
                      >
                        <Icon
                          name="ArrowLeft"
                          size={13}
                          color={theme.colors.foreground}
                        />
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: "500",
                            color: theme.colors.foreground,
                          }}
                        >
                          {tr("返回", "Back")}
                        </Text>
                      </Pressable>
                      <Icon
                        name="Terminal"
                        size={15}
                        color={theme.colors.accent}
                      />
                      <Text
                        numberOfLines={1}
                        style={{
                          fontSize: 14,
                          fontWeight: "600",
                          color: theme.colors.foreground,
                        }}
                      >
                        {tr("Repo Wiki 运行日志", "Repo Wiki Run Logs")}
                      </Text>
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={tr("刷新运行日志", "Refresh Run Logs")}
                      onPress={() => {
                        void jobQuery.refetch();
                        void overviewQuery.refetch();
                      }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 9,
                        paddingVertical: 5,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                      }}
                    >
                      <Icon
                        name="RefreshCw"
                        size={12}
                        color={theme.colors.foregroundMuted}
                      />
                      <Text
                        style={{
                          fontSize: 12,
                          color: theme.colors.foreground,
                        }}
                      >
                        {tr("刷新", "Refresh")}
                      </Text>
                    </Pressable>
                  </View>

                  <ScrollView
                    style={{ flex: 1 }}
                    contentContainerStyle={{
                      padding: 18,
                      gap: 14,
                      maxWidth: 960,
                    }}
                  >
                    {activeJob && (
                      <View
                        style={{
                          padding: 12,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface1,
                          gap: 6,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 13,
                            fontWeight: "600",
                            color: theme.colors.foreground,
                          }}
                        >
                          {tr(
                            `最近任务：rwiki ${activeJob.action}（${activeJob.status}）`,
                            `Latest Job: rwiki ${activeJob.action} (${activeJob.status})`,
                          )}
                        </Text>
                        <Text
                          style={{
                            fontSize: 12,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {activeJob.summary}
                        </Text>
                        {activeJob.outputTail ? (
                          <Text
                            selectable
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foreground,
                              fontFamily: "monospace",
                            }}
                          >
                            {activeJob.outputTail}
                          </Text>
                        ) : null}
                      </View>
                    )}

                    <View style={{ gap: 6 }}>
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: "600",
                          color: theme.colors.foreground,
                        }}
                      >
                        {tr(
                          "历史运行记录（.rwiki/runs）",
                          "Run History (.rwiki/runs)",
                        )}
                      </Text>
                      {(overview?.runs.length ?? 0) === 0 ? (
                        <Text
                          style={{
                            fontSize: 12,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("暂无历史运行记录", "No historical runs yet")}
                        </Text>
                      ) : (
                        overview!.runs.map((run) => (
                          <View
                            key={run.id}
                            style={{
                              padding: 10,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              backgroundColor: theme.colors.surface1,
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: "600",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {run.command || "run"} · {run.id}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 11,
                                  color: theme.colors.foregroundMuted,
                                }}
                              >
                                {run.executor || "-"}
                                {run.model ? ` / ${run.model}` : ""} ·{" "}
                                {formatDateTime(run.startedAt, locale) ||
                                  run.startedAt ||
                                  ""}
                              </Text>
                            </View>
                            <Text
                              style={{
                                fontSize: 11.5,
                                fontWeight: "600",
                                color:
                                  run.status === "succeeded" ||
                                  run.status === "ok"
                                    ? theme.colors.statusSuccess
                                    : run.status === "failed"
                                      ? theme.colors.statusDanger
                                      : theme.colors.foregroundMuted,
                              }}
                            >
                              {run.status || "unknown"}
                            </Text>
                          </View>
                        ))
                      )}
                    </View>

                    {(jobQuery.data?.latestRunLogs.length ?? 0) > 0 && (
                      <View style={{ gap: 6 }}>
                        <Text
                          style={{
                            fontSize: 13,
                            fontWeight: "600",
                            color: theme.colors.foreground,
                          }}
                        >
                          {tr("最新运行事件日志", "Latest Run Event Logs")}
                        </Text>
                        <View
                          style={{
                            padding: 10,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface1,
                            gap: 4,
                          }}
                        >
                          {jobQuery.data!.latestRunLogs.map((line, i) => (
                            <Text
                              key={i}
                              selectable
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                                fontFamily: "monospace",
                              }}
                            >
                              {line}
                            </Text>
                          ))}
                        </View>
                      </View>
                    )}
                  </ScrollView>
                </View>
              ) : selectedEntryId === "" ? (
                /* Qoder Screen 2, 3, 4, 5: Centered Repo Wiki 概览 (Live Progressive Generation Card OR Ready Overview) */
                <View style={{ flex: 1 }}>
                  {(isGenerating || isPaused || !hasEntries) && (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        paddingHorizontal: 16,
                        paddingVertical: 9,
                        borderBottomWidth: 1,
                        borderBottomColor: theme.colors.border,
                        backgroundColor: theme.colors.surface1,
                      }}
                    >
                      <Icon
                        name="Sparkles"
                        size={13}
                        color={theme.colors.accent}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12,
                          color: theme.colors.accent,
                        }}
                      >
                        {tr(
                          "Repo Wiki（供你阅读）和知识卡片（供智能体使用）会基于当前代码库一同生成并持续更新。",
                          "Repo Wiki (for human reading) and knowledge cards (for agents) are generated and updated together from this repository.",
                        )}
                      </Text>
                    </View>
                  )}

                  <ScrollView
                    style={{ flex: 1 }}
                    contentContainerStyle={{
                      flexGrow: 1,
                      justifyContent: "center",
                      alignItems: "center",
                      paddingHorizontal: compact ? 16 : 32,
                      paddingVertical: 36,
                    }}
                  >
                    <View
                      style={{
                        width: "100%",
                        maxWidth: 560,
                        alignItems: "center",
                        gap: 16,
                      }}
                    >
                      {/* Centered Icon + Heading */}
                      <View style={{ alignItems: "center", gap: 12 }}>
                        <View
                          style={{
                            width: 48,
                            height: 48,
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface1,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Icon
                            name="BookOpen"
                            size={22}
                            color={theme.colors.foreground}
                          />
                        </View>
                        <Text
                          style={{
                            fontSize: 18,
                            fontWeight: "700",
                            color: theme.colors.foreground,
                          }}
                        >
                          {isViewingSubSpace
                            ? tr(
                                `${activeSpaceName} · Wiki 概览`,
                                `${activeSpaceName} · Wiki Overview`,
                              )
                            : tr("Repo Wiki 概览", "Repo Wiki Overview")}
                        </Text>
                        {isViewingSubSpace && (
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 11,
                              color: theme.colors.foregroundMuted,
                              fontFamily: "monospace",
                            }}
                          >
                            {selectedRoot}
                          </Text>
                        )}
                      </View>

                      {isGenerating || isPaused ? (
                        /* Qoder Progressive Staged Progress Card (Initializing -> Catalog Planning -> Generating / Paused) */
                        <>
                          <View
                            style={{
                              width: "100%",
                              borderRadius: 12,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              backgroundColor: theme.colors.surface1,
                              paddingHorizontal: 16,
                              paddingVertical: 15,
                              gap: 12,
                            }}
                          >
                            {/* Stage Header + Live Cache Hit Badge */}
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                              }}
                            >
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 7,
                                }}
                              >
                                <Icon
                                  name={isPaused ? "AlertTriangle" : "Loader"}
                                  size={14}
                                  color={
                                    isPaused
                                      ? theme.colors.statusWarning
                                      : theme.colors.foreground
                                  }
                                />
                                <Text
                                  style={{
                                    fontSize: 14,
                                    fontWeight: "600",
                                    color: theme.colors.foreground,
                                  }}
                                >
                                  {stageTitle}
                                </Text>
                              </View>

                              {cacheHitText && (
                                <View
                                  style={{
                                    paddingHorizontal: 7,
                                    paddingVertical: 2,
                                    borderRadius: 6,
                                    backgroundColor: theme.colors.surface2,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 11,
                                      fontWeight: "600",
                                      color: theme.colors.statusSuccess,
                                    }}
                                  >
                                    {tr(
                                      `缓存命中 ${cacheHitText}`,
                                      `Cache hit ${cacheHitText}`,
                                    )}
                                  </Text>
                                </View>
                              )}
                            </View>

                            {/* Subtitle Counter */}
                            <Text
                              style={{
                                fontSize: 12,
                                color: theme.colors.foregroundMuted,
                                lineHeight: 18,
                              }}
                            >
                              {stageSubtitle}
                            </Text>

                            {/* Green Progress Bar */}
                            <View
                              style={{
                                width: "100%",
                                height: 4,
                                borderRadius: 2,
                                backgroundColor: theme.colors.surface2,
                                overflow: "hidden",
                              }}
                            >
                              <View
                                style={{
                                  height: 4,
                                  borderRadius: 2,
                                  width: `${visualPercent}%`,
                                  backgroundColor: isPaused
                                    ? theme.colors.statusWarning
                                    : theme.colors.statusSuccess,
                                }}
                              />
                            </View>

                            <View
                              style={{
                                height: 1,
                                backgroundColor: theme.colors.border,
                                marginTop: 2,
                              }}
                            />

                            {/* Row: 语言 */}
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  color: theme.colors.foregroundMuted,
                                }}
                              >
                                {tr("语言", "Language")}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 13,
                                  color: theme.colors.foreground,
                                }}
                              >
                                {activeLanguageLabel}
                              </Text>
                            </View>

                            {/* Row: 任务目标 (commit / branch) */}
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  color: theme.colors.foregroundMuted,
                                }}
                              >
                                {tr("任务目标", "Target")}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 13,
                                  fontFamily: "monospace",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {progress?.commit ||
                                  progress?.branch ||
                                  displayProjectName}
                              </Text>
                            </View>

                            {/* Row: 执行模型 (when known) */}
                            {progress?.model ? (
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 10,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 13,
                                    color: theme.colors.foregroundMuted,
                                  }}
                                >
                                  {tr("执行模型", "Model")}
                                </Text>
                                <Text
                                  numberOfLines={1}
                                  style={{
                                    fontSize: 12.5,
                                    color: theme.colors.foregroundMuted,
                                    maxWidth: 260,
                                  }}
                                >
                                  {progress.executor
                                    ? `${progress.executor} / `
                                    : ""}
                                  {progress.model}
                                </Text>
                              </View>
                            ) : null}
                          </View>

                          {/* Qoder Action Row: [暂停] [取消] OR [继续生成] [查看日志] */}
                          <View
                            style={{
                              width: "100%",
                              flexDirection: "row",
                              gap: 10,
                            }}
                          >
                            {isGenerating ? (
                              <>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={tr("暂停生成", "Pause generation")}
                                  disabled={cancelMutation.isPending}
                                  onPress={() => cancelMutation.mutate("pause")}
                                  style={{
                                    flex: 1,
                                    paddingVertical: 10,
                                    borderRadius: 9,
                                    backgroundColor: theme.colors.statusSuccess,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    opacity: cancelMutation.isPending ? 0.6 : 1,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 13,
                                      fontWeight: "600",
                                      color: theme.colors.accentForeground,
                                    }}
                                  >
                                    {tr("暂停", "Pause")}
                                  </Text>
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={tr("取消生成", "Cancel generation")}
                                  disabled={cancelMutation.isPending}
                                  onPress={() => cancelMutation.mutate("cancel")}
                                  style={{
                                    flex: 1,
                                    paddingVertical: 10,
                                    borderRadius: 9,
                                    borderWidth: 1,
                                    borderColor: theme.colors.border,
                                    backgroundColor: theme.colors.surface1,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    opacity: cancelMutation.isPending ? 0.6 : 1,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 13,
                                      fontWeight: "500",
                                      color: theme.colors.foreground,
                                    }}
                                  >
                                    {tr("取消", "Cancel")}
                                  </Text>
                                </Pressable>
                              </>
                            ) : (
                              <>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={tr("继续生成", "Resume generation")}
                                  disabled={actionMutation.isPending}
                                  onPress={() =>
                                    actionMutation.mutate({
                                      action: "generate",
                                      language: activeLanguage,
                                      customPrompt: effectiveCustomPrompt,
                                    })
                                  }
                                  style={{
                                    flex: 1,
                                    paddingVertical: 10,
                                    borderRadius: 9,
                                    backgroundColor: theme.colors.statusSuccess,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    opacity: actionMutation.isPending ? 0.6 : 1,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 13,
                                      fontWeight: "600",
                                      color: theme.colors.accentForeground,
                                    }}
                                  >
                                    {tr("继续生成", "Resume")}
                                  </Text>
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={tr(
                                    "重新生成全部 Repo Wiki",
                                    "Regenerate all Repo Wiki",
                                  )}
                                  disabled={actionMutation.isPending}
                                  onPress={() =>
                                    actionMutation.mutate({
                                      action: "generate",
                                      language: activeLanguage,
                                      replanCatalog: true,
                                      customPrompt: effectiveCustomPrompt,
                                    })
                                  }
                                  style={{
                                    paddingVertical: 10,
                                    paddingHorizontal: 14,
                                    borderRadius: 9,
                                    borderWidth: 1,
                                    borderColor: theme.colors.border,
                                    backgroundColor: theme.colors.surface2,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    gap: 5,
                                    opacity: actionMutation.isPending ? 0.6 : 1,
                                  }}
                                >
                                  <Icon
                                    name="RotateCcw"
                                    size={12}
                                    color={theme.colors.foreground}
                                  />
                                  <Text
                                    style={{
                                      fontSize: 13,
                                      fontWeight: "500",
                                      color: theme.colors.foreground,
                                    }}
                                  >
                                    {tr("重新生成", "Regenerate")}
                                  </Text>
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={tr("查看运行日志", "View Run Logs")}
                                  onPress={openLogsView}
                                  style={{
                                    flex: 1,
                                    paddingVertical: 10,
                                    borderRadius: 9,
                                    borderWidth: 1,
                                    borderColor: theme.colors.border,
                                    backgroundColor: theme.colors.surface1,
                                    alignItems: "center",
                                    justifyContent: "center",
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 13,
                                      fontWeight: "500",
                                      color: theme.colors.foreground,
                                    }}
                                  >
                                    {tr("查看日志", "View Logs")}
                                  </Text>
                                </Pressable>
                              </>
                            )}
                          </View>

                          {isGenerating && (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={tr("查看实时运行日志", "View live run logs")}
                              onPress={openLogsView}
                              style={{ paddingVertical: 4 }}
                            >
                              <Text
                                style={{
                                  fontSize: 12,
                                  color: theme.colors.foregroundMuted,
                                }}
                              >
                                {tr("查看实时运行日志 →", "View live run logs →")}
                              </Text>
                            </Pressable>
                          )}
                        </>
                      ) : (
                        <>
                          {/* Info Card */}
                          <View
                            style={{
                              width: "100%",
                              borderRadius: 12,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              backgroundColor: theme.colors.surface1,
                              paddingHorizontal: 16,
                              paddingVertical: 14,
                              gap: 14,
                            }}
                          >
                      {/* Row 1: 语言 */}
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 13,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("语言", "Language")}
                        </Text>

                        <View
                          style={{
                            flexDirection: "row",
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface0,
                            padding: 2,
                            gap: 2,
                          }}
                        >
                          {(
                            [
                              { value: "en", label: "English" },
                              { value: "zh-CN", label: tr("简体中文", "Chinese (zh-CN)") },
                            ] as const
                          ).map((opt) => {
                            const active = activeLanguage === opt.value;
                            const generated = availableLanguages.includes(
                              opt.value,
                            );
                            return (
                              <Pressable
                                key={opt.value}
                                accessibilityRole="button"
                                accessibilityLabel={tr(
                                  `切换至 ${opt.label} Wiki`,
                                  `Switch to ${opt.label} Wiki`,
                                )}
                                onPress={() => handleSelectLanguage(opt.value)}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                  paddingHorizontal: 10,
                                  paddingVertical: 4,
                                  borderRadius: 5,
                                  backgroundColor: active
                                    ? theme.colors.surface2
                                    : "transparent",
                                }}
                              >
                                {generated && (
                                  <View
                                    style={{
                                      width: 6,
                                      height: 6,
                                      borderRadius: 3,
                                      backgroundColor:
                                        theme.colors.statusSuccess,
                                    }}
                                  />
                                )}
                                <Text
                                  style={{
                                    fontSize: 12,
                                    fontWeight: active ? "600" : "400",
                                    color: active
                                      ? theme.colors.foreground
                                      : theme.colors.foregroundMuted,
                                  }}
                                >
                                  {opt.label}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>

                      <View
                        style={{
                          height: 1,
                          backgroundColor: theme.colors.border,
                        }}
                      />

                      {/* Row 2: 生成状态 */}
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 13,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("生成状态", "Status")}
                        </Text>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                          }}
                        >
                          <Icon
                            name={
                              isJobRunning
                                ? "Loader"
                                : hasEntries && !needsUpdate
                                  ? "Check"
                                  : hasEntries
                                    ? "AlertTriangle"
                                    : "Circle"
                            }
                            size={13}
                            color={statusPillColor}
                          />
                          <Text
                            style={{
                              fontSize: 13,
                              fontWeight: "600",
                              color: statusPillColor,
                            }}
                          >
                            {statusPillText}
                          </Text>
                        </View>
                      </View>

                      {/* Row 3: Wiki 文件 */}
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 13,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("Wiki 文件", "Wiki Pages")}
                        </Text>
                        <Text
                          style={{
                            fontSize: 13,
                            color: theme.colors.foreground,
                          }}
                        >
                          {tr(
                            `${counts.fresh}/${effectiveTotalFiles} 已完成，${effectiveFailedFiles} 失败${counts.stale > 0 ? `，${counts.stale} 待更新` : ""}`,
                            `${counts.fresh}/${effectiveTotalFiles} ready, ${effectiveFailedFiles} failed${counts.stale > 0 ? `, ${counts.stale} stale` : ""}`,
                          )}
                        </Text>
                      </View>

                      {/* Row 4: 更新时间 */}
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 13,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("更新时间", "Updated")}
                        </Text>
                        <Text
                          style={{
                            fontSize: 13,
                            color: theme.colors.foreground,
                          }}
                        >
                          {hasEntries
                            ? formatDateTime(overview?.updatedAt, locale) ||
                              tr("已就绪", "Ready")
                            : tr("尚未生成", "Not generated")}
                        </Text>
                      </View>
                    </View>

                    {/* Editable Initialization / Generation Prompt Box */}
                    {!rwikiMissing && (
                      <View
                        style={{
                          width: "100%",
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: isPromptCustomized
                            ? theme.colors.accent
                            : theme.colors.border,
                          backgroundColor: theme.colors.surface1,
                          overflow: "hidden",
                        }}
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: 14,
                            paddingVertical: 10,
                            gap: 8,
                          }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={tr(
                              "展开或收起初始化生成提示词",
                              "Toggle initialization prompt editor",
                            )}
                            onPress={() =>
                              setPromptEditorOpen(!showPromptEditor)
                            }
                            style={{
                              flex: 1,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 7,
                            }}
                          >
                            <Icon
                              name="FileText"
                              size={13}
                              color={
                                isPromptCustomized
                                  ? theme.colors.accent
                                  : theme.colors.foregroundMuted
                              }
                            />
                            <Text
                              style={{
                                fontSize: 12.5,
                                fontWeight: "600",
                                color: theme.colors.foreground,
                              }}
                            >
                              {tr("初始化生成提示词", "Generation Prompt")}
                            </Text>
                            <View
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 1.5,
                                borderRadius: 4,
                                backgroundColor: isPromptCustomized
                                  ? `${theme.colors.accent}1f`
                                  : theme.colors.surface2,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: "500",
                                  color: isPromptCustomized
                                    ? theme.colors.accent
                                    : theme.colors.foregroundMuted,
                                }}
                              >
                                {isPromptCustomized
                                  ? tr("已自定义", "Customized")
                                  : tr("默认提示词", "Default")}
                              </Text>
                            </View>
                          </Pressable>

                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 6,
                            }}
                          >
                            {isPromptCustomized && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={tr(
                                  "恢复默认提示词",
                                  "Reset to default prompt",
                                )}
                                onPress={() => {
                                  setPromptDraft(defaultInitPrompt);
                                  setPromptDirty(true);
                                }}
                                style={{
                                  paddingHorizontal: 7,
                                  paddingVertical: 3,
                                  borderRadius: 5,
                                  borderWidth: 1,
                                  borderColor: theme.colors.border,
                                  backgroundColor: theme.colors.surface0,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    color: theme.colors.foregroundMuted,
                                  }}
                                >
                                  {tr("恢复默认", "Reset")}
                                </Text>
                              </Pressable>
                            )}
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={
                                showPromptEditor
                                  ? tr("收起提示词", "Collapse prompt")
                                  : tr("展开提示词", "Expand prompt")
                              }
                              onPress={() =>
                                setPromptEditorOpen(!showPromptEditor)
                              }
                              style={{
                                width: 22,
                                height: 22,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <Icon
                                name={
                                  showPromptEditor
                                    ? "ChevronUp"
                                    : "ChevronDown"
                                }
                                size={13}
                                color={theme.colors.foregroundMuted}
                              />
                            </Pressable>
                          </View>
                        </View>

                        {showPromptEditor && (
                          <View
                            style={{
                              paddingHorizontal: 14,
                              paddingBottom: 12,
                              gap: 8,
                              borderTopWidth: 1,
                              borderTopColor: theme.colors.border,
                              paddingTop: 10,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 11.5,
                                color: theme.colors.foregroundMuted,
                                lineHeight: 16,
                              }}
                            >
                              {tr(
                                "以下提示词会用于目录规划与文档生成，你可以直接修改（如指定关注的业务模块、写作风格或架构重点）。",
                                "Applied to catalog planning and entry writing. Edit directly to guide focus areas, chapter structure, or writing style.",
                              )}
                            </Text>
                            <TextInput
                              multiline
                              numberOfLines={6}
                              value={promptDraft}
                              onChangeText={(val: string) => {
                                setPromptDraft(val);
                                setPromptDirty(true);
                              }}
                              placeholder={defaultInitPrompt}
                              placeholderTextColor={theme.colors.foregroundMuted}
                              style={{
                                minHeight: 120,
                                maxHeight: 240,
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: theme.colors.border,
                                backgroundColor: theme.colors.surface0,
                                color: theme.colors.foreground,
                                fontSize: 12,
                                lineHeight: 18,
                                textAlignVertical: "top",
                              }}
                            />
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  color: theme.colors.foregroundMuted,
                                }}
                              >
                                {isPromptCustomized
                                  ? tr(
                                      "将在点击生成/重新生成时生效并自动记住",
                                      "Applied and saved for this space when generating",
                                    )
                                  : tr(
                                      "当前使用 RepoWiki 内置默认生成提示词",
                                      "Using RepoWiki built-in default prompt",
                                    )}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  color: theme.colors.foregroundMuted,
                                  fontFamily: "monospace",
                                }}
                              >
                                {promptDraft.trim().length} / 16384
                              </Text>
                            </View>
                          </View>
                        )}
                      </View>
                    )}

                    {/* Primary Generate / Update / Install CTA + Quick Regenerate */}
                    <View
                      style={{
                        width: "100%",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={primaryButtonLabel}
                        disabled={
                          isJobRunning ||
                          actionMutation.isPending ||
                          installMutation.isPending
                        }
                        onPress={handlePrimaryGenerateOrUpdate}
                        style={{
                          flex: 1,
                          paddingVertical: 10,
                          paddingHorizontal: 14,
                          borderRadius: 9,
                          backgroundColor: theme.colors.accent,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 8,
                          opacity:
                            isJobRunning ||
                            actionMutation.isPending ||
                            installMutation.isPending
                              ? 0.55
                              : 1,
                        }}
                      >
                        <Icon
                          name={
                            rwikiMissing
                              ? installMutation.isPending
                                ? "Loader"
                                : "Download"
                              : initialized
                                ? "RefreshCw"
                                : "Sparkles"
                          }
                          size={14}
                          color={theme.colors.accentForeground}
                        />
                        <Text
                          style={{
                            fontSize: 13,
                            fontWeight: "600",
                            color: theme.colors.accentForeground,
                          }}
                        >
                          {primaryButtonLabel}
                        </Text>
                      </Pressable>

                      {initialized && !rwikiMissing && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr(
                            "重新生成全部 Repo Wiki",
                            "Regenerate all Repo Wiki",
                          )}
                          disabled={
                            isJobRunning ||
                            actionMutation.isPending ||
                            installMutation.isPending
                          }
                          onPress={() =>
                            actionMutation.mutate({
                              action: "generate",
                              language: activeLanguage,
                              replanCatalog: true,
                              customPrompt: effectiveCustomPrompt,
                            })
                          }
                          style={{
                            paddingVertical: 10,
                            paddingHorizontal: 14,
                            borderRadius: 9,
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface2,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 6,
                            opacity:
                              isJobRunning ||
                              actionMutation.isPending ||
                              installMutation.isPending
                                ? 0.5
                                : 1,
                          }}
                        >
                          <Icon
                            name="RotateCcw"
                            size={13}
                            color={theme.colors.foreground}
                          />
                          <Text
                            style={{
                              fontSize: 13,
                              fontWeight: "500",
                              color: theme.colors.foreground,
                            }}
                          >
                            {tr("重新生成", "Regenerate")}
                          </Text>
                        </Pressable>
                      )}
                    </View>

                    {/* Ignored workspace notice banner */}
                    {isCurrentWorkspaceIgnored && (
                      <View
                        style={{
                          width: "100%",
                          paddingHorizontal: 12,
                          paddingVertical: 10,
                          borderRadius: 9,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface2,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <View
                          style={{
                            flex: 1,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <Icon
                            name="EyeOff"
                            size={14}
                            color={theme.colors.foregroundMuted}
                          />
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 12,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {tr(
                              "当前 Workspace 已被忽略（不会在大厅默认列表显示，也不注入智能体引用）",
                              "This workspace is ignored (hidden from default list and excluded from agent citations)",
                            )}
                          </Text>
                        </View>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("恢复此 Workspace", "Restore workspace")}
                          disabled={toggleIgnoredWorkspaceMutation.isPending}
                          onPress={handleToggleIgnoreCurrentWorkspace}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: theme.colors.accent,
                            backgroundColor: `${theme.colors.accent}1a`,
                            opacity: toggleIgnoredWorkspaceMutation.isPending
                              ? 0.55
                              : 1,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 11.5,
                              fontWeight: "600",
                              color: theme.colors.accent,
                            }}
                          >
                            {tr("恢复", "Restore")}
                          </Text>
                        </Pressable>
                      </View>
                    )}

                    {/* Direct Manual Push Strip (visible without opening More Actions) */}
                    {hasEntries &&
                      !rwikiMissing &&
                      githubPagesQuery.data?.isGithubRemote && (
                        <View
                          style={{
                            width: "100%",
                            padding: 12,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface1,
                            gap: 8,
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              flexWrap: "wrap",
                              gap: 6,
                            }}
                          >
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 6,
                                flexShrink: 1,
                              }}
                            >
                              <Icon
                                name="UploadCloud"
                                size={13}
                                color={theme.colors.accent}
                              />
                              <Text
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: "600",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {tr("手动推送发布", "Manual Publish")}
                              </Text>
                              {githubPagesQuery.data.pagesEnabled === true && (
                                <View
                                  style={{
                                    paddingHorizontal: 5,
                                    paddingVertical: 1,
                                    borderRadius: 4,
                                    backgroundColor: `${theme.colors.statusSuccess}1c`,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 10,
                                      fontWeight: "600",
                                      color: theme.colors.statusSuccess,
                                    }}
                                  >
                                    {tr("Pages 已上线", "Pages Live")}
                                  </Text>
                                </View>
                              )}
                            </View>
                            {githubPagesQuery.data.pagesUrl ? (
                              <ExternalLink
                                href={githubPagesQuery.data.pagesUrl}
                                accessibilityLabel={tr(
                                  "打开在线 GitHub Pages Wiki",
                                  "Open live GitHub Pages Wiki",
                                )}
                              >
                                <Text
                                  numberOfLines={1}
                                  style={{
                                    fontSize: 11.5,
                                    color: theme.colors.accent,
                                  }}
                                >
                                  {githubPagesQuery.data.pagesUrl}
                                </Text>
                              </ExternalLink>
                            ) : null}
                          </View>

                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 8,
                            }}
                          >
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={tr(
                                "手动推送到 GitHub Pages",
                                "Manual push to GitHub Pages",
                              )}
                              disabled={githubPagesPublishMutation.isPending}
                              onPress={() =>
                                githubPagesPublishMutation.mutate()
                              }
                              style={{
                                flex: 1,
                                minWidth: 140,
                                paddingVertical: 8,
                                paddingHorizontal: 12,
                                borderRadius: 8,
                                backgroundColor: theme.colors.accent,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: 6,
                                opacity: githubPagesPublishMutation.isPending
                                  ? 0.55
                                  : 1,
                              }}
                            >
                              <Icon
                                name={
                                  githubPagesPublishMutation.isPending
                                    ? "Loader"
                                    : "UploadCloud"
                                }
                                size={13}
                                color={theme.colors.accentForeground}
                              />
                              <Text
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: "600",
                                  color: theme.colors.accentForeground,
                                }}
                              >
                                {githubPagesPublishMutation.isPending
                                  ? tr("正在推送 Pages...", "Publishing Pages...")
                                  : tr("手动推送 Pages", "Push to Pages")}
                              </Text>
                            </Pressable>

                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={tr(
                                "手动推送到 GitHub Wiki",
                                "Manual push to GitHub Wiki",
                              )}
                              disabled={githubSyncPushMutation.isPending}
                              onPress={() => githubSyncPushMutation.mutate()}
                              style={{
                                paddingVertical: 8,
                                paddingHorizontal: 12,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: theme.colors.border,
                                backgroundColor: theme.colors.surface2,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: 6,
                                opacity: githubSyncPushMutation.isPending
                                  ? 0.55
                                  : 1,
                              }}
                            >
                              <Icon
                                name={
                                  githubSyncPushMutation.isPending
                                    ? "Loader"
                                    : "GitBranch"
                                }
                                size={13}
                                color={theme.colors.foreground}
                              />
                              <Text
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: "500",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {githubSyncPushMutation.isPending
                                  ? tr("正在推送 Wiki...", "Pushing Wiki...")
                                  : tr("手动推送 Wiki", "Push to Wiki")}
                              </Text>
                            </Pressable>
                          </View>

                          {githubPagesQuery.data.lastPublishAt && (
                            <Text
                              numberOfLines={1}
                              style={{
                                fontSize: 10.5,
                                color: githubPagesQuery.data.lastPublishOk
                                  ? theme.colors.statusSuccess
                                  : theme.colors.statusDanger,
                              }}
                            >
                              {tr("上次推送", "Last push")}:{" "}
                              {formatDateTime(
                                githubPagesQuery.data.lastPublishAt,
                              )}
                              {githubPagesQuery.data.lastPublishPages !== null
                                ? tr(
                                    ` · ${githubPagesQuery.data.lastPublishPages} 页`,
                                    ` · ${githubPagesQuery.data.lastPublishPages} pages`,
                                  )
                                : ""}
                            </Text>
                          )}
                        </View>
                      )}

                    {/* "更多操作 ▾" Collapsible Drawer (Qoder Screen 3) */}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={tr("更多操作", "More Actions")}
                      onPress={() => setMoreActionsOpen((v) => !v)}
                      style={{
                        width: "100%",
                        paddingVertical: 9,
                        paddingHorizontal: 14,
                        borderRadius: 9,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface1,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 6,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: "500",
                          color: theme.colors.foreground,
                        }}
                      >
                        {tr("更多操作", "More Actions")}
                      </Text>
                      <Icon
                        name={moreActionsOpen ? "ChevronUp" : "ChevronDown"}
                        size={14}
                        color={theme.colors.foregroundMuted}
                      />
                    </Pressable>

                    {moreActionsOpen && (
                      <View
                        style={{
                          width: "100%",
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          backgroundColor: theme.colors.surface1,
                          paddingVertical: 6,
                          paddingHorizontal: 14,
                        }}
                      >
                        {/* Wiki 存储与同步（Codeup / GitLab / Gitee / GitHub / 独立分支） */}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("Wiki 存储与同步", "Wiki Storage & Sync")}
                          onPress={() => setGitSyncModalOpen(true)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                            gap: 8,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              color: theme.colors.foreground,
                            }}
                          >
                            {tr("Wiki 存储与同步 (Git)", "Wiki Storage & Sync (Git)")}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 12,
                              color: theme.colors.accent,
                              flexShrink: 1,
                            }}
                          >
                            {gitSyncReport?.wikiStorage === "git-branch"
                              ? tr(
                                  `独立分支 · ${gitSyncReport.wikiBranch || "rwiki-docs"}`,
                                  `Branch · ${gitSyncReport.wikiBranch || "rwiki-docs"}`,
                                )
                              : gitSyncReport?.wikiStorage === "in-repo"
                                ? tr("随代码仓库提交", "In-repo")
                                : tr("仅保存在本地", "Local only")}
                          </Text>
                        </Pressable>

                        {/* 导出配置与执行 (修复旧版 .rwiki/export，支持按模块分发导出) */}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("导出配置与执行", "Export Settings & Run")}
                          onPress={() => setExportModalOpen(true)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                            gap: 8,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              color: theme.colors.foreground,
                            }}
                          >
                            {tr("导出配置与执行", "Export Settings & Run")}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 12,
                              color: theme.colors.accent,
                              flexShrink: 1,
                            }}
                          >
                            {savedModuleRuleCount > 0
                              ? tr(
                                  `${savedExportDefaultDir} · ${savedModuleRuleCount} 个模块规则`,
                                  `${savedExportDefaultDir} · ${savedModuleRuleCount} module rules`,
                                )
                              : savedExportDefaultDir}
                          </Text>
                        </Pressable>

                        {/* 重新全量生成 */}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("重新全量生成", "Full Regeneration")}
                          disabled={!initialized || isJobRunning}
                          onPress={() =>
                            actionMutation.mutate({
                              action: "generate",
                              language: activeLanguage,
                              replanCatalog: true,
                              customPrompt: effectiveCustomPrompt,
                            })
                          }
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                            opacity: !initialized || isJobRunning ? 0.45 : 1,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              color: theme.colors.foreground,
                            }}
                          >
                            {tr("重新全量生成", "Full Regeneration")}
                          </Text>
                          <Text
                            style={{
                              fontSize: 12,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            rwiki generate
                          </Text>
                        </Pressable>

                        {/* 校验知识库 */}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("校验知识库", "Verify Knowledge Base")}
                          disabled={!initialized || verifyMutation.isPending}
                          onPress={() => verifyMutation.mutate()}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                            opacity:
                              !initialized || verifyMutation.isPending
                                ? 0.45
                                : 1,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              color: theme.colors.foreground,
                            }}
                          >
                            {verifyMutation.isPending
                              ? tr("校验中...", "Verifying...")
                              : tr("校验知识库", "Verify Knowledge Base")}
                          </Text>
                          <Text
                            style={{
                              fontSize: 12,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            rwiki verify
                          </Text>
                        </Pressable>

                        <View
                          style={{
                            height: 1,
                            backgroundColor: theme.colors.border,
                            marginVertical: 4,
                          }}
                        />

                        {/* 自动更新 (Git Hooks) */}
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                            gap: 10,
                          }}
                        >
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text
                              style={{
                                fontSize: 13,
                                color: theme.colors.foreground,
                              }}
                            >
                              {tr("自动更新", "Auto-Update")}
                            </Text>
                            <Text
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                              }}
                            >
                              {isSecondaryLanguage
                                ? tr(
                                    "开启后将在主仓库安装 Git Hooks（当前查看的是第二语言）",
                                    "Installs Git hooks in the primary repository (currently viewing secondary language)",
                                  )
                                : initialized
                                  ? tr(
                                      `Git 提交后自动触发 rwiki hooks${hooksEnabled ? `（${overview?.hooksMode}）` : ""}`,
                                      `Trigger rwiki hooks after Git commits${hooksEnabled ? ` (${overview?.hooksMode})` : ""}`,
                                    )
                                  : tr(
                                      "开启时将自动初始化 .rwiki 并安装 Git Hooks",
                                      "Initializes .rwiki and installs Git hooks when enabled",
                                    )}
                            </Text>
                          </View>
                          <PillToggle
                            value={hooksEnabled}
                            disabled={hooksMutation.isPending}
                            theme={theme}
                            accessibilityLabel={tr(
                              "切换自动更新 Git Hooks",
                              "Toggle Auto-Update Git Hooks",
                            )}
                            onPress={() => {
                              if (rwikiMissing) {
                                toast.error(
                                  tr(
                                    "请先点击「一键安装 rwiki」后再开启自动更新",
                                    'Please install "rwiki" before enabling Auto-Update',
                                  ),
                                );
                                return;
                              }
                              hooksMutation.mutate(!hooksEnabled);
                            }}
                          />
                        </View>

                        {/* 触发历史与手动测试 */}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("查看自动更新触发历史", "View Auto-Update Trigger History")}
                          onPress={openTriggersView}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 9,
                            gap: 8,
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Icon
                              name="History"
                              size={13}
                              color={
                                showAutoFailureAlert
                                  ? theme.colors.statusDanger
                                  : theme.colors.foregroundMuted
                              }
                            />
                            <Text
                              style={{
                                fontSize: 12.5,
                                color: theme.colors.foreground,
                              }}
                            >
                              {tr("触发历史与手动测试", "Trigger History & Test")}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontSize: 11.5,
                              color:
                                showAutoFailureAlert
                                  ? theme.colors.statusDanger
                                  : overview?.hooksAutoRunning
                                    ? theme.colors.accent
                                    : theme.colors.foregroundMuted,
                            }}
                          >
                            {overview?.hooksAutoRunning
                              ? tr("后台运行中", "Running")
                              : showAutoFailureAlert
                                ? tr("上次执行失败", "Last run failed")
                                : (overview?.hooksPendingEvents ?? 0) > 0
                                  ? tr(
                                      `待更新 ${overview?.hooksPendingEvents}`,
                                      `${overview?.hooksPendingEvents} pending`,
                                    )
                                  : tr("查看记录", "View history")}
                          </Text>
                        </Pressable>

                        {/* GitHub Pages 全自动发布（0 点击：推送 gh-pages + API 自动开启 Pages） */}
                        <View
                          style={{
                            paddingVertical: 10,
                            gap: 8,
                            borderBottomWidth: 1,
                            borderBottomColor: theme.colors.border,
                          }}
                        >
                          <View style={{ gap: 3 }}>
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                flexWrap: "wrap",
                                gap: 6,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  fontWeight: "600",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {tr(
                                  "GitHub Pages 全自动发布",
                                  "GitHub Pages Auto-Publish",
                                )}
                              </Text>
                              <View
                                style={{
                                  paddingHorizontal: 5,
                                  paddingVertical: 1,
                                  borderRadius: 4,
                                  backgroundColor: `${theme.colors.statusSuccess}1c`,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 10,
                                    fontWeight: "600",
                                    color: theme.colors.statusSuccess,
                                  }}
                                >
                                  {tr("推荐 · 0 点击", "Recommended · 0-Click")}
                                </Text>
                              </View>
                              {githubPagesQuery.data?.pagesEnabled === true && (
                                <View
                                  style={{
                                    paddingHorizontal: 5,
                                    paddingVertical: 1,
                                    borderRadius: 4,
                                    backgroundColor: `${theme.colors.statusSuccess}1c`,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 10,
                                      fontWeight: "600",
                                      color: theme.colors.statusSuccess,
                                    }}
                                  >
                                    {tr("Pages 已开启", "Pages Live")}
                                  </Text>
                                </View>
                              )}
                              {githubPagesQuery.data?.autoPublishEnabled && (
                                <View
                                  style={{
                                    paddingHorizontal: 5,
                                    paddingVertical: 1,
                                    borderRadius: 4,
                                    backgroundColor: `${theme.colors.accent}1c`,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 10,
                                      fontWeight: "600",
                                      color: theme.colors.accent,
                                    }}
                                  >
                                    {tr("生成后自动发", "Auto-Publish ON")}
                                  </Text>
                                </View>
                              )}
                            </View>
                            <Text
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                              }}
                            >
                              {githubPagesQuery.data?.isGithubRemote
                                ? tr(
                                    "无需手动 Create first page：自动构建静态 Wiki（多级目录 / ⌘K 搜索 / 深浅色 / Mermaid），推送 gh-pages 并通过 GitHub API 自动开启 Pages",
                                    "Zero manual setup: renders static Wiki (tree nav / ⌘K search / light-dark / Mermaid), pushes gh-pages & enables Pages via GitHub API",
                                  )
                                : tr(
                                    "当前目录未检测到 GitHub 远端仓库（origin）",
                                    "No GitHub origin remote detected for this repository",
                                  )}
                            </Text>
                            {githubPagesQuery.data?.pagesUrl ? (
                              <ExternalLink
                                href={githubPagesQuery.data.pagesUrl}
                                accessibilityLabel={tr(
                                  "打开在线 GitHub Pages Wiki",
                                  "Open live GitHub Pages Wiki",
                                )}
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    color: theme.colors.accent,
                                  }}
                                >
                                  {tr("访问地址", "Live URL")}:{" "}
                                  {githubPagesQuery.data.pagesUrl}
                                </Text>
                              </ExternalLink>
                            ) : null}
                            {githubPagesQuery.data?.lastPublishAt && (
                              <Text
                                numberOfLines={2}
                                style={{
                                  fontSize: 10.5,
                                  color: githubPagesQuery.data.lastPublishOk
                                    ? theme.colors.statusSuccess
                                    : theme.colors.statusDanger,
                                }}
                              >
                                {tr("上次发布", "Last publish")}:{" "}
                                {formatDateTime(
                                  githubPagesQuery.data.lastPublishAt,
                                )}
                                {githubPagesQuery.data.lastPublishMessage
                                  ? ` · ${githubPagesQuery.data.lastPublishMessage}`
                                  : ""}
                              </Text>
                            )}
                          </View>

                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 6,
                            }}
                          >
                            {githubPagesQuery.data?.isGithubRemote && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={tr(
                                  "一键发布到 GitHub Pages",
                                  "Publish to GitHub Pages now",
                                )}
                                disabled={
                                  githubPagesPublishMutation.isPending ||
                                  !githubPagesQuery.data?.hasKnowledge
                                }
                                onPress={() => githubPagesPublishMutation.mutate()}
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  backgroundColor: theme.colors.accent,
                                  opacity:
                                    githubPagesPublishMutation.isPending ||
                                    !githubPagesQuery.data?.hasKnowledge
                                      ? 0.5
                                      : 1,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: "600",
                                    color: theme.colors.accentForeground,
                                  }}
                                >
                                  {githubPagesPublishMutation.isPending
                                    ? tr("发布中...", "Publishing...")
                                    : tr("一键发布 Pages", "Publish Pages")}
                                </Text>
                              </Pressable>
                            )}

                            {githubPagesQuery.data?.isGithubRemote && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={tr(
                                  "切换生成后自动发布到 GitHub Pages",
                                  "Toggle auto-publish to GitHub Pages",
                                )}
                                disabled={
                                  githubPagesAutoPublishMutation.isPending
                                }
                                onPress={() =>
                                  githubPagesAutoPublishMutation.mutate(
                                    !githubPagesQuery.data?.autoPublishEnabled,
                                  )
                                }
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  borderWidth: 1,
                                  borderColor: githubPagesQuery.data
                                    ?.autoPublishEnabled
                                    ? theme.colors.accent
                                    : theme.colors.border,
                                  backgroundColor: githubPagesQuery.data
                                    ?.autoPublishEnabled
                                    ? `${theme.colors.accent}1a`
                                    : theme.colors.surface2,
                                  opacity: githubPagesAutoPublishMutation.isPending
                                    ? 0.55
                                    : 1,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: "600",
                                    color: githubPagesQuery.data
                                      ?.autoPublishEnabled
                                      ? theme.colors.accent
                                      : theme.colors.foreground,
                                  }}
                                >
                                  {githubPagesQuery.data?.autoPublishEnabled
                                    ? tr("自动发布：已开启", "Auto-Publish: ON")
                                    : tr("自动发布：已关闭", "Auto-Publish: OFF")}
                                </Text>
                              </Pressable>
                            )}

                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={tr(
                                "生成或更新 GitHub Pages 自动部署工作流",
                                "Generate or update GitHub Pages Actions workflow",
                              )}
                              disabled={githubPagesWorkflowMutation.isPending}
                              onPress={() => githubPagesWorkflowMutation.mutate()}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: theme.colors.border,
                                backgroundColor: theme.colors.surface2,
                                opacity: githubPagesWorkflowMutation.isPending
                                  ? 0.55
                                  : 1,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: "600",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {githubPagesWorkflowMutation.isPending
                                  ? tr("写入中...", "Writing...")
                                  : githubPagesQuery.data?.workflowExists
                                    ? tr("更新 Pages 工作流", "Update Pages CI")
                                    : tr("生成 Pages 工作流", "Setup Pages CI")}
                              </Text>
                            </Pressable>
                          </View>
                        </View>

                        {/* GitHub Wiki 同步（直连推送 + GitHub Actions） */}
                        <View
                          style={{
                            paddingVertical: 10,
                            gap: 8,
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <View style={{ flex: 1, gap: 3 }}>
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  flexWrap: "wrap",
                                  gap: 6,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 13,
                                    color: theme.colors.foreground,
                                  }}
                                >
                                  {tr(
                                    "GitHub Wiki 同步",
                                    "GitHub Wiki Sync",
                                  )}
                                </Text>
                                {githubSyncQuery.data?.wikiRepoInitialized ===
                                  false && (
                                  <View
                                    style={{
                                      paddingHorizontal: 5,
                                      paddingVertical: 1,
                                      borderRadius: 4,
                                      backgroundColor: `${theme.colors.statusWarning}22`,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 10,
                                        fontWeight: "600",
                                        color: theme.colors.statusWarning,
                                      }}
                                    >
                                      {tr("Wiki 首页未初始化", "Wiki Not Init")}
                                    </Text>
                                  </View>
                                )}
                                {githubSyncQuery.data?.workflowExists && (
                                  <View
                                    style={{
                                      paddingHorizontal: 5,
                                      paddingVertical: 1,
                                      borderRadius: 4,
                                      backgroundColor:
                                        githubSyncQuery.data.workflowTracked &&
                                        !githubSyncQuery.data.workflowDirty
                                          ? `${theme.colors.statusSuccess}1c`
                                          : `${theme.colors.statusWarning}20`,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 10,
                                        fontWeight: "600",
                                        color:
                                          githubSyncQuery.data.workflowTracked &&
                                          !githubSyncQuery.data.workflowDirty
                                            ? theme.colors.statusSuccess
                                            : theme.colors.statusWarning,
                                      }}
                                    >
                                      {githubSyncQuery.data.workflowTracked &&
                                      !githubSyncQuery.data.workflowDirty
                                        ? tr("Actions 已提交", "Actions Active")
                                        : tr("Actions 未提交推送", "Actions Uncommitted")}
                                    </Text>
                                  </View>
                                )}
                                {githubSyncQuery.data?.autoPushEnabled && (
                                  <View
                                    style={{
                                      paddingHorizontal: 5,
                                      paddingVertical: 1,
                                      borderRadius: 4,
                                      backgroundColor: `${theme.colors.accent}1c`,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 10,
                                        fontWeight: "600",
                                        color: theme.colors.accent,
                                      }}
                                    >
                                      {tr("生成后自动推", "Auto-Push ON")}
                                    </Text>
                                  </View>
                                )}
                              </View>
                              <Text
                                style={{
                                  fontSize: 11,
                                  color: theme.colors.foregroundMuted,
                                }}
                              >
                                {githubSyncQuery.data?.wikiRepoInitialized ===
                                false
                                  ? tr(
                                      `GitHub Wiki 仓库尚未创建：请先打开 ${githubSyncQuery.data.wikiUrl} 点一次「Create the first page」初始化首页，之后即可一键或自动推送`,
                                      `GitHub Wiki repo not initialized yet: open ${githubSyncQuery.data.wikiUrl} and click "Create the first page" once to enable pushing`,
                                    )
                                  : githubSyncQuery.data?.workflowExists &&
                                      (!githubSyncQuery.data.workflowTracked ||
                                        githubSyncQuery.data.workflowDirty ||
                                        githubSyncQuery.data
                                          .uncommittedKnowledgeCount > 0)
                                    ? tr(
                                        `检测到 ${!githubSyncQuery.data.workflowTracked || githubSyncQuery.data.workflowDirty ? "sync-wiki.yml" : ""}${(!githubSyncQuery.data.workflowTracked || githubSyncQuery.data.workflowDirty) && githubSyncQuery.data.uncommittedKnowledgeCount > 0 ? " 和 " : ""}${githubSyncQuery.data.uncommittedKnowledgeCount > 0 ? `${githubSyncQuery.data.uncommittedKnowledgeCount} 个 Wiki 文件` : ""}尚未 git commit/push（Actions 需提交推送后触发）；也可直接点「立即推送」直推到 GitHub Wiki`,
                                        `Uncommitted ${!githubSyncQuery.data.workflowTracked || githubSyncQuery.data.workflowDirty ? "sync-wiki.yml / " : ""}${githubSyncQuery.data.uncommittedKnowledgeCount} wiki file(s) — Actions triggers after git push, or use "Push Now" directly`,
                                      )
                                    : githubSyncQuery.data?.isGithubRemote
                                      ? tr(
                                          `支持本地直推到 ${githubSyncQuery.data.ownerRepo}/wiki 或通过 GitHub Actions 自动同步`,
                                          `Push directly to ${githubSyncQuery.data.ownerRepo}/wiki or sync via GitHub Actions`,
                                        )
                                      : tr(
                                          "当前目录未检测到 GitHub 远端仓库（origin）",
                                          "No GitHub origin remote detected for this repository",
                                        )}
                              </Text>
                              {githubSyncQuery.data?.lastPushAt && (
                                <Text
                                  numberOfLines={2}
                                  style={{
                                    fontSize: 10.5,
                                    color: githubSyncQuery.data.lastPushOk
                                      ? theme.colors.statusSuccess
                                      : theme.colors.statusDanger,
                                  }}
                                >
                                  {tr("上次推送", "Last push")}:{" "}
                                  {formatDateTime(
                                    githubSyncQuery.data.lastPushAt,
                                  )}
                                  {githubSyncQuery.data.lastPushMessage
                                    ? ` · ${githubSyncQuery.data.lastPushMessage}`
                                    : ""}
                                </Text>
                              )}
                            </View>
                          </View>

                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 6,
                            }}
                          >
                            {githubSyncQuery.data?.isGithubRemote && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={tr(
                                  "立即推送到 GitHub Wiki",
                                  "Push to GitHub Wiki now",
                                )}
                                disabled={
                                  githubSyncPushMutation.isPending ||
                                  !githubSyncQuery.data?.hasKnowledge
                                }
                                onPress={() => githubSyncPushMutation.mutate()}
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  backgroundColor: theme.colors.accent,
                                  opacity:
                                    githubSyncPushMutation.isPending ||
                                    !githubSyncQuery.data?.hasKnowledge
                                      ? 0.5
                                      : 1,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: "600",
                                    color: theme.colors.accentForeground,
                                  }}
                                >
                                  {githubSyncPushMutation.isPending
                                    ? tr("推送中...", "Pushing...")
                                    : tr("立即推送 Wiki", "Push Now")}
                                </Text>
                              </Pressable>
                            )}

                            {githubSyncQuery.data?.isGithubRemote && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={tr(
                                  "切换生成后自动推送到 GitHub Wiki",
                                  "Toggle auto-push to GitHub Wiki",
                                )}
                                disabled={githubSyncAutoPushMutation.isPending}
                                onPress={() =>
                                  githubSyncAutoPushMutation.mutate(
                                    !githubSyncQuery.data?.autoPushEnabled,
                                  )
                                }
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  borderWidth: 1,
                                  borderColor: githubSyncQuery.data
                                    ?.autoPushEnabled
                                    ? theme.colors.accent
                                    : theme.colors.border,
                                  backgroundColor: githubSyncQuery.data
                                    ?.autoPushEnabled
                                    ? `${theme.colors.accent}1a`
                                    : theme.colors.surface2,
                                  opacity: githubSyncAutoPushMutation.isPending
                                    ? 0.55
                                    : 1,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: "600",
                                    color: githubSyncQuery.data?.autoPushEnabled
                                      ? theme.colors.accent
                                      : theme.colors.foreground,
                                  }}
                                >
                                  {githubSyncQuery.data?.autoPushEnabled
                                    ? tr("自动推送：已开启", "Auto-Push: ON")
                                    : tr("自动推送：已关闭", "Auto-Push: OFF")}
                                </Text>
                              </Pressable>
                            )}

                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={tr(
                                "生成或更新 GitHub Actions 自动同步工作流",
                                "Generate or update GitHub Actions Wiki sync workflow",
                              )}
                              disabled={githubSyncInstallMutation.isPending}
                              onPress={() => githubSyncInstallMutation.mutate()}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: theme.colors.border,
                                backgroundColor: theme.colors.surface2,
                                opacity: githubSyncInstallMutation.isPending
                                  ? 0.55
                                  : 1,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: "600",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {githubSyncInstallMutation.isPending
                                  ? tr("写入中...", "Writing...")
                                  : githubSyncQuery.data?.workflowExists
                                    ? tr("更新 Actions 工作流", "Update Actions")
                                    : tr("生成 Actions 工作流", "Setup Actions")}
                              </Text>
                            </Pressable>
                          </View>
                        </View>

                        {/* 智能体引用 */}
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                            gap: 10,
                          }}
                        >
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text
                              style={{
                                fontSize: 13,
                                color: theme.colors.foreground,
                              }}
                            >
                              {tr("智能体引用", "Agent Citation")}
                            </Text>
                            <Text
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                              }}
                            >
                              {tr(
                                "打开会话时自动引导 Agent 优先读取 .rwiki 知识库",
                                "Guide agents to consult .rwiki knowledge base on session start",
                              )}
                            </Text>
                          </View>
                          <PillToggle
                            value={agentCitationEnabled}
                            disabled={settingsState.status !== "ready"}
                            theme={theme}
                            accessibilityLabel={tr(
                              "切换智能体引用",
                              "Toggle Agent Citation",
                            )}
                            onPress={() => void handleToggleAgentCitation()}
                          />
                        </View>

                        {/* 忽略此 Workspace */}
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                            gap: 10,
                          }}
                        >
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text
                              style={{
                                fontSize: 13,
                                color: theme.colors.foreground,
                              }}
                            >
                              {tr("忽略此 Workspace", "Ignore This Workspace")}
                            </Text>
                            <Text
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                              }}
                            >
                              {tr(
                                "从 Repo Wiki 默认列表隐藏，停止后台轮询与智能体引用（可在大厅「已忽略」随时恢复）",
                                "Hide from default Repo Wiki list, stop polling & agent citations (restore anytime from Lobby → Ignored)",
                              )}
                            </Text>
                          </View>
                          <PillToggle
                            value={isCurrentWorkspaceIgnored}
                            disabled={toggleIgnoredWorkspaceMutation.isPending}
                            theme={theme}
                            accessibilityLabel={tr(
                              "切换忽略此 Workspace",
                              "Toggle Ignore This Workspace",
                            )}
                            onPress={handleToggleIgnoreCurrentWorkspace}
                          />
                        </View>

                        <View
                          style={{
                            height: 1,
                            backgroundColor: theme.colors.border,
                            marginVertical: 4,
                          }}
                        />

                        {/* 查看运行日志 & Provider 设置 */}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("查看运行日志", "View Run Logs")}
                          onPress={openLogsView}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              color: theme.colors.foreground,
                            }}
                          >
                            {tr("查看运行日志", "View Run Logs")}
                          </Text>
                          <Icon
                            name="Terminal"
                            size={14}
                            color={theme.colors.foregroundMuted}
                          />
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("Provider 设置", "Provider Settings")}
                          onPress={onOpenSettings}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingVertical: 10,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 13,
                              color: theme.colors.foreground,
                            }}
                          >
                            {tr("Provider 设置", "Provider Settings")}
                          </Text>
                          <Icon
                            name="Settings"
                            size={14}
                            color={theme.colors.foregroundMuted}
                          />
                        </Pressable>
                      </View>
                    )}
                        </>
                      )}
                    </View>
                  </ScrollView>
                </View>
              ) : readQuery.isLoading ? (
                <Loading />
              ) : readQuery.isError ? (
                <View style={{ padding: 24, gap: 8 }}>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: theme.colors.statusDanger,
                    }}
                  >
                    {tr(
                      `无法读取条目：${selectedEntryId}`,
                      `Unable to read entry: ${selectedEntryId}`,
                    )}
                  </Text>
                  <Text
                    style={{
                      fontSize: 12.5,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {readQuery.error instanceof Error
                      ? readQuery.error.message
                      : String(readQuery.error)}
                  </Text>
                </View>
              ) : readQuery.data ? (
                <WikiReader
                  doc={readQuery.data}
                  orderedEntries={orderedEntries}
                  existingEntryIds={existingEntryIds}
                  isJobRunning={isGenerating}
                  activeEntryId={activeOnlyEntryId}
                  queuedEntries={queuedEntries}
                  compact={compact}
                  theme={theme}
                  onSelectEntry={(id) => handleOpenEntry(id)}
                  onGenerateSingleEntry={handleGenerateSingleEntry}
                />
              ) : null}
            </View>
          )}

          {/* Draggable Splitter Handle for Wiki Assistant */}
          {chatDrawerOpen && (
            <View
              {...(compact
                ? chatHeightSplitterPanResponder.panHandlers
                : chatWidthSplitterPanResponder.panHandlers)}
              accessibilityLabel={
                compact
                  ? tr("拖动调整 Wiki 助手高度", "Drag to resize Wiki Assistant height")
                  : tr("拖动调整 Wiki 助手宽度", "Drag to resize Wiki Assistant width")
              }
              style={
                compact
                  ? {
                      height: 10,
                      marginVertical: -5,
                      zIndex: 10,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }
                  : {
                      width: 10,
                      marginHorizontal: -5,
                      zIndex: 10,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }
              }
            >
              <View
                style={
                  compact
                    ? {
                        position: "absolute",
                        left: 0,
                        right: 0,
                        height: isResizingChat ? 2 : 1,
                        backgroundColor: isResizingChat
                          ? theme.colors.accent
                          : theme.colors.border,
                      }
                    : {
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        width: isResizingChat ? 2 : 1,
                        backgroundColor: isResizingChat
                          ? theme.colors.accent
                          : theme.colors.border,
                      }
                }
              />
              <View
                style={
                  compact
                    ? {
                        width: 28,
                        height: 3,
                        borderRadius: 2,
                        backgroundColor: isResizingChat
                          ? theme.colors.accent
                          : theme.colors.surface2,
                      }
                    : {
                        width: 3,
                        height: 28,
                        borderRadius: 2,
                        backgroundColor: isResizingChat
                          ? theme.colors.accent
                          : theme.colors.surface2,
                      }
                }
              />
            </View>
          )}

          {/* Right Column: Lightweight Wiki Assistant Chat & Edit Tools */}
          {chatDrawerOpen && (
            <WikiChatDrawer
              theme={theme}
              rootPath={selectedRoot}
              language={activeLanguage}
              initialized={initialized}
              activeEntryId={selectedEntryId}
              compact={compact}
              width={chatWidth}
              height={chatHeight}
              isExpanded={isChatExpanded}
              onToggleExpand={handleToggleChatExpand}
              onClose={() => setChatDrawerOpen(false)}
              onOpenEntry={(id) => handleOpenEntry(id)}
              onWikiMutated={(mutatedEntryId, refreshTriggered) => {
                void queryClient.invalidateQueries({
                  queryKey: ["repowiki", "overview", selectedRoot],
                });
                void queryClient.invalidateQueries({
                  queryKey: ["repowiki", "read", selectedRoot],
                });
                if (mutatedEntryId) {
                  void queryClient.invalidateQueries({
                    queryKey: [
                      "repowiki",
                      "read",
                      selectedRoot,
                      activeLanguage,
                      mutatedEntryId,
                    ],
                  });
                }
                if (refreshTriggered) {
                  void queryClient.invalidateQueries({
                    queryKey: ["repowiki", "job-status", selectedRoot],
                  });
                }
              }}
            />
          )}
        </View>
      )}

      {/* Directory / Git Scanner Modal */}
      <DirectoryScannerModal
        open={scannerModalOpen}
        onOpenChange={setScannerModalOpen}
        theme={theme}
        projectRootPath={projectRoot}
        projectName={displayProjectName}
        existingFolders={projectFolders}
        onFoldersAdded={(firstAdded) => {
          if (firstAdded) {
            handleSwitchSpace(firstAdded);
          }
        }}
        onCreateCompositeFromItems={(items) => {
          setEditingComposite(null);
          setCompositeDraftMembers(items);
          setCompositeModalOpen(true);
        }}
      />

      {/* Composite Multi-Repo Wiki Modal */}
      <CompositeSpaceModal
        open={compositeModalOpen}
        onOpenChange={(open) => {
          setCompositeModalOpen(open);
          if (!open) {
            setEditingComposite(null);
            setCompositeDraftMembers([]);
          }
        }}
        theme={theme}
        projectRootPath={projectRoot}
        projectName={displayProjectName}
        availableFolders={projectFolders}
        editingComposite={editingComposite}
        initialMembers={compositeDraftMembers}
        onSaved={(comp) => {
          handleSwitchSpace(comp.rootPath);
        }}
        onRemoved={() => {
          handleSwitchSpace(projectRoot);
        }}
      />

      {/* Export Config & Module-Level Export Modal */}
      <ExportConfigModal
        open={exportModalOpen}
        onOpenChange={setExportModalOpen}
        theme={theme}
        rootPath={selectedRoot}
        spaceName={activeSpaceName}
        language={activeLanguage}
        initialized={initialized}
        catalogPrefixes={catalogPrefixes}
        compositeSpace={activeCompositeSpace}
      />

      {/* Generic Git Wiki Storage & Sync Modal */}
      <GitSyncModal
        open={gitSyncModalOpen}
        onOpenChange={setGitSyncModalOpen}
        theme={theme}
        rootPath={selectedRoot}
        spaceName={activeSpaceName}
        onSaved={refreshGitSyncViews}
      />

      {/* Wiki Git Version History Modal */}
      <WikiSyncHistoryModal
        open={syncHistoryModalOpen}
        onOpenChange={setSyncHistoryModalOpen}
        theme={theme}
        rootPath={selectedRoot}
      />

      {/* Wiki Git Merge Conflict Resolution Modal */}
      <WikiConflictModal
        open={conflictModalOpen}
        onOpenChange={setConflictModalOpen}
        theme={theme}
        rootPath={selectedRoot}
        onTriggerUpdate={() =>
          actionMutation.mutate({
            action: "update",
            language: activeLanguage,
            createMissing: true,
            evolveCatalog: true,
          })
        }
        onAskAssistantMerge={() => {
          setChatDrawerOpen(true);
          toast.show(
            tr(
              "已打开右侧 Wiki 助手：可将冲突文档的 Ours/Theirs 内容粘贴或让助手读取后语义合并，再回到冲突面板确认写入",
              "Opened Wiki Assistant: ask it to semantically merge the conflicted doc, then confirm and stage in the conflict panel",
            ),
            { variant: "info" },
          );
        }}
      />

      <InstallRwikiConfirmModal
        open={installConfirmOpen}
        onOpenChange={setInstallConfirmOpen}
        theme={theme}
        pending={installMutation.isPending}
        onConfirm={() => installMutation.mutate()}
      />
    </View>
  );
}

/** Workspace / Explorer Panel wrapper: resolves parent Project and auto-detects Paseo git worktree. */
export function WorkspaceWikiPanel({
  theme,
  layout,
  host,
  workspaceId,
  onOpenSettings,
}: Pick<
  PluginWorkspacePanelProps,
  "theme" | "layout" | "host" | "workspaceId"
> & { onOpenSettings(): void }) {
  const ws = useWorkspace(workspaceId, (item) => ({
    projectRootPath: item.projectRootPath || item.directory,
    directory: item.directory,
    projectName: item.projectDisplayName || item.title || item.name,
    workspaceTitle: item.title || item.name,
  }));

  if (!ws?.projectRootPath) {
    return <Loading />;
  }

  const worktreePath =
    ws.directory &&
    normalizePath(ws.directory) !== normalizePath(ws.projectRootPath)
      ? ws.directory
      : undefined;

  return (
    <WikiView
      theme={theme}
      compact={layout.compact}
      hostId={host.id}
      initialRootPath={ws.projectRootPath}
      initialProjectName={ws.projectName}
      worktreePath={worktreePath}
      worktreeLabel={ws.workspaceTitle}
      lockedProject
      onOpenSettings={onOpenSettings}
    />
  );
}

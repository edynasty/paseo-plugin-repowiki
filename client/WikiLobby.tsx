import type { PluginTheme } from "@getpaseo/plugin";
import {
  type ProjectRef,
  useProject,
  useProjects,
  useRpc,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  Modal,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type ProjectSpacesConfig,
  type ProjectWikiSummary,
  wikiCustomProjectsRemoveRpc,
  wikiCustomProjectsUpsertRpc,
  wikiGithubPagesPublishRpc,
  wikiIgnoredWorkspacesSetRpc,
  wikiInstallRwikiRpc,
  wikiProjectsSummaryRpc,
  wikiRegistryGetRpc,
  wikiRwikiStatusRpc,
} from "../shared/rpc";
import { formatDate } from "./format";
import { InstallRwikiConfirmModal } from "./InstallRwikiConfirmModal";
import { useUiLocale } from "./i18n";

export interface WikiLobbyProps {
  theme: PluginTheme;
  compact: boolean;
  hostId: string;
  onSelectProject(rootPath: string, projectName: string): void;
  onOpenSettings(): void;
}

interface ProjectMeta {
  key: string;
  rootPath: string;
  displayName: string;
  isCustom?: boolean;
  customId?: string;
}

function normalizePathKey(p: string): string {
  const trimmed = p.trim();
  return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/, "") : trimmed;
}

function getSpacesForProject(
  projectSpaces: Record<string, ProjectSpacesConfig> | undefined,
  rootPath: string,
): ProjectSpacesConfig | undefined {
  if (!projectSpaces) return undefined;
  if (projectSpaces[rootPath]) return projectSpaces[rootPath];
  const norm = normalizePathKey(rootPath);
  for (const [k, v] of Object.entries(projectSpaces)) {
    if (normalizePathKey(k) === norm) return v;
  }
  return undefined;
}

function collectProjectSubRoots(
  rootPath: string,
  spaces?: ProjectSpacesConfig,
): string[] {
  if (!spaces) return [];
  const normRoot = normalizePathKey(rootPath);
  const out: string[] = [];
  const seen = new Set<string>([normRoot]);
  for (const c of spaces.composites) {
    const norm = normalizePathKey(c.rootPath);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(c.rootPath);
    }
  }
  for (const f of spaces.folders) {
    const norm = normalizePathKey(f.path);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(f.path);
    }
  }
  return out;
}

function aggregateProjectSummary(
  rootPath: string,
  summaryMap: Record<string, ProjectWikiSummary>,
  spaces?: ProjectSpacesConfig,
): {
  summary: ProjectWikiSummary | undefined;
  subSpaceCount: number;
  compositeCount: number;
} {
  const subRoots = collectProjectSubRoots(rootPath, spaces);
  const compositeCount = spaces?.composites.length ?? 0;
  const subSpaceCount = subRoots.length;
  const base = summaryMap[rootPath];
  if (subRoots.length === 0) {
    return { summary: base, subSpaceCount: 0, compositeCount };
  }

  const allSummaries = [base, ...subRoots.map((r) => summaryMap[r])].filter(
    (s): s is ProjectWikiSummary => Boolean(s),
  );
  if (allSummaries.length === 0) {
    return { summary: undefined, subSpaceCount, compositeCount };
  }

  const generatingItem = allSummaries.find((s) => Boolean(s.generating));
  let total = 0;
  let fresh = 0;
  let stale = 0;
  let unknown = 0;
  let invalid = 0;
  let anyInitialized = false;
  let latestUpdatedAt: string | null = null;
  let planMissing = 0;
  let planStale = 0;
  let planDrifted = 0;
  let hasPlan = false;

  for (const s of allSummaries) {
    if (s.initialized) anyInitialized = true;
    total += s.counts.total;
    fresh += s.counts.fresh;
    stale += s.counts.stale;
    unknown += s.counts.unknown;
    invalid += s.counts.invalid;
    if (s.updatedAt && (!latestUpdatedAt || s.updatedAt > latestUpdatedAt)) {
      latestUpdatedAt = s.updatedAt;
    }
    if (s.plan) {
      hasPlan = true;
      planMissing += s.plan.missing;
      planStale += s.plan.stale;
      planDrifted += s.plan.drifted;
    }
  }

  const aggregated: ProjectWikiSummary = {
    rootPath,
    exists: allSummaries.some((s) => s.exists),
    initialized: anyInitialized,
    counts: { total, fresh, stale, unknown, invalid },
    plan: hasPlan
      ? {
          missing: planMissing,
          stale: planStale,
          drifted: planDrifted,
        }
      : null,
    updatedAt: latestUpdatedAt,
    generating: Boolean(generatingItem),
    generatingLanguage: generatingItem?.generatingLanguage ?? null,
    generatingStage: generatingItem?.generatingStage,
    generatingCompleted: generatingItem?.generatingCompleted ?? 0,
    generatingTotal: generatingItem?.generatingTotal ?? 0,
    error: base?.error ?? null,
  };

  return { summary: aggregated, subSpaceCount, compositeCount };
}

type FilterMode = "all" | "generated" | "ungenerated" | "ignored";
type ViewMode = "grid" | "list";

function ProjectMetaRegistrar({
  projectRef,
  onReport,
}: {
  projectRef: ProjectRef;
  onReport(meta: ProjectMeta): void;
}) {
  const project = useProject(projectRef);
  useEffect(() => {
    if (project?.rootPath) {
      onReport({
        key: projectRef.key,
        rootPath: project.rootPath,
        displayName: project.displayName,
      });
    }
  }, [projectRef.key, project?.rootPath, project?.displayName, onReport]);
  return null;
}

function ProjectCard({
  project,
  summary,
  subSpaceCount,
  compositeCount,
  viewMode,
  compact,
  theme,
  isIgnored,
  isPublishing,
  isIgnorePending,
  onPress,
  onRemoveCustom,
  onToggleIgnore,
  onManualPush,
}: {
  project: ProjectMeta;
  summary: ProjectWikiSummary | undefined;
  subSpaceCount: number;
  compositeCount: number;
  viewMode: ViewMode;
  compact: boolean;
  theme: PluginTheme;
  isIgnored?: boolean;
  isPublishing?: boolean;
  isIgnorePending?: boolean;
  onPress(): void;
  onRemoveCustom?(): void;
  onToggleIgnore?(): void;
  onManualPush?(): void;
}) {
  const { locale, tr } = useUiLocale();
  const total = summary?.counts.total ?? 0;
  const generating = Boolean(summary?.generating);
  const genCompleted = summary?.generatingCompleted ?? 0;
  const genTotal = summary?.generatingTotal ?? 0;
  const genStage = summary?.generatingStage ?? "";
  const genLangLabel =
    summary?.generatingLanguage === "zh-CN"
      ? tr("简体中文", "Chinese (zh-CN)")
      : summary?.generatingLanguage === "en"
        ? "English"
        : summary?.generatingLanguage || "";
  const generated = Boolean(summary?.initialized && total > 0);
  const stale = summary?.counts.stale ?? 0;
  const invalid = summary?.counts.invalid ?? 0;
  const needsUpdate = generated && (stale > 0 || invalid > 0);
  const dateText = formatDate(summary?.updatedAt, locale);

  const badgeLabel = isIgnored
    ? tr("已忽略", "Ignored")
    : generating
      ? genStage === "catalog_planning"
        ? tr("规划目录中", "Planning")
        : genTotal > 0
          ? tr(`生成中 ${genCompleted}/${genTotal}`, `Generating ${genCompleted}/${genTotal}`)
          : tr("生成中", "Generating")
      : !generated
        ? tr("未生成", "Not generated")
        : needsUpdate
          ? tr("待更新", "Needs update")
          : tr("已生成", "Generated");
  const badgeColor = isIgnored
    ? theme.colors.foregroundMuted
    : generating
      ? theme.colors.accent
      : !generated
        ? theme.colors.foregroundMuted
        : invalid > 0
          ? theme.colors.statusDanger
          : stale > 0
            ? theme.colors.statusWarning
            : theme.colors.statusSuccess;

  const initialized = generated;

  const isList = viewMode === "list" || compact;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tr(`打开 ${project.displayName} Repo Wiki`, `Open ${project.displayName} Repo Wiki`)}
      onPress={onPress}
      style={{
        width: isList ? "100%" : "31.5%",
        minWidth: isList ? undefined : 240,
        flexGrow: isList ? 0 : 1,
        maxWidth: isList ? undefined : 360,
        padding: 16,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: generating ? theme.colors.accent : theme.colors.border,
        backgroundColor: theme.colors.surface1,
        opacity: isIgnored ? 0.82 : 1,
        gap: isList ? 10 : 18,
      }}
    >
      {/* Top Row: Icon + Title + Stats */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
        }}
      >
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: 10,
            backgroundColor: theme.colors.surface2,
            borderWidth: 1,
            borderColor: generating ? theme.colors.accent : theme.colors.border,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon
            name={
              isIgnored
                ? "EyeOff"
                : generating
                  ? "Loader"
                  : initialized
                    ? "BookOpen"
                    : "Folder"
            }
            size={18}
            color={
              isIgnored
                ? theme.colors.foregroundMuted
                : generating
                  ? theme.colors.accent
                  : initialized
                    ? theme.colors.statusSuccess
                    : theme.colors.foregroundMuted
            }
          />
        </View>

        <View style={{ flex: 1, gap: 4 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: 15,
                fontWeight: "600",
                color: theme.colors.foreground,
              }}
            >
              {project.displayName}
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              {project.isCustom && (
                <>
                  <View
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 1.5,
                      borderRadius: 5,
                      backgroundColor: theme.colors.surface2,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {tr("自定义", "Custom")}
                    </Text>
                  </View>
                  {onRemoveCustom && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={tr(`从大厅移除 ${project.displayName}`, `Remove ${project.displayName} from lobby`)}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        onRemoveCustom();
                      }}
                      style={{ padding: 3 }}
                    >
                      <Icon
                        name="X"
                        size={12}
                        color={theme.colors.foregroundMuted}
                      />
                    </Pressable>
                  )}
                </>
              )}
              {onToggleIgnore && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    isIgnored
                      ? tr(`恢复 ${project.displayName}`, `Restore ${project.displayName}`)
                      : tr(`忽略 ${project.displayName}`, `Ignore ${project.displayName}`)
                  }
                  disabled={isIgnorePending}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    onToggleIgnore();
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 3,
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: isIgnored
                      ? theme.colors.accent
                      : theme.colors.border,
                    backgroundColor: isIgnored
                      ? `${theme.colors.accent}1a`
                      : theme.colors.surface2,
                    opacity: isIgnorePending ? 0.5 : 1,
                  }}
                >
                  <Icon
                    name={isIgnored ? "Eye" : "EyeOff"}
                    size={11}
                    color={
                      isIgnored
                        ? theme.colors.accent
                        : theme.colors.foregroundMuted
                    }
                  />
                  <Text
                    style={{
                      fontSize: 10.5,
                      fontWeight: isIgnored ? "600" : "500",
                      color: isIgnored
                        ? theme.colors.accent
                        : theme.colors.foregroundMuted,
                    }}
                  >
                    {isIgnored ? tr("恢复", "Restore") : tr("忽略", "Ignore")}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            {isIgnored ? (
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {project.rootPath}
              </Text>
            ) : initialized ? (
              <>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Icon
                    name="FileText"
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text
                    style={{
                      fontSize: 12,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {total}
                  </Text>
                </View>
                {summary?.plan &&
                  (summary.plan.missing > 0 ||
                    summary.plan.stale > 0 ||
                    summary.plan.drifted > 0) && (
                    <View
                      style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                    >
                      <Icon
                        name="RefreshCw"
                        size={11}
                        color={theme.colors.statusWarning}
                      />
                      <Text
                        style={{
                          fontSize: 12,
                          color: theme.colors.statusWarning,
                        }}
                      >
                        {summary.plan.missing +
                          summary.plan.stale +
                          summary.plan.drifted}{" "}
                        {tr("待同步", "to sync")}
                      </Text>
                    </View>
                  )}
              </>
            ) : (
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 12,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr("点击初始化或扫描子目录 Wiki", "Click to initialize or scan sub-repos")}
              </Text>
            )}
            {(subSpaceCount > 0 || compositeCount > 0) && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  paddingHorizontal: 6,
                  paddingVertical: 1.5,
                  borderRadius: 5,
                  backgroundColor: theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Icon
                  name={compositeCount > 0 ? "Layers" : "GitBranch"}
                  size={10}
                  color={theme.colors.accent}
                />
                <Text
                  style={{
                    fontSize: 10.5,
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr(
                    `含 ${Math.max(subSpaceCount, compositeCount)} 个子空间`,
                    `${Math.max(subSpaceCount, compositeCount)} sub-spaces`,
                  )}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>

      {/* Bottom Row: Status Pill + Manual Push + Updated Date */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 9,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor:
                !isIgnored && (generating || initialized)
                  ? badgeColor
                  : theme.colors.border,
              backgroundColor: theme.colors.surface2,
            }}
          >
            {!isIgnored && generating && (
              <Icon name="Loader" size={11} color={badgeColor} />
            )}
            <Text
              style={{
                fontSize: 11.5,
                fontWeight: "600",
                color: badgeColor,
              }}
            >
              {badgeLabel}
            </Text>
          </View>

          {!isIgnored && initialized && onManualPush && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(
                `手动推送 ${project.displayName} 到 GitHub Pages`,
                `Publish ${project.displayName} to GitHub Pages`,
              )}
              disabled={isPublishing}
              onPress={(e) => {
                e.stopPropagation?.();
                onManualPush();
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.accent,
                backgroundColor: `${theme.colors.accent}18`,
                opacity: isPublishing ? 0.6 : 1,
              }}
            >
              <Icon
                name={isPublishing ? "Loader" : "UploadCloud"}
                size={11}
                color={theme.colors.accent}
              />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "600",
                  color: theme.colors.accent,
                }}
              >
                {isPublishing ? tr("推送中", "Pushing") : tr("推送", "Push")}
              </Text>
            </Pressable>
          )}
        </View>

        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            fontSize: 11.5,
            color:
              !isIgnored && generating
                ? theme.colors.accent
                : theme.colors.foregroundMuted,
          }}
        >
          {isIgnored
            ? tr("不参与扫描与智能体引用", "Excluded from Wiki & citations")
            : generating
              ? genLangLabel
                ? tr(`${genLangLabel} · 正在生成`, `${genLangLabel} · Generating`)
                : tr("正在生成中...", "Generating...")
              : dateText
                ? tr(`更新于 ${dateText}`, `Updated ${dateText}`)
                : initialized
                  ? tr("已就绪", "Ready")
                  : tr("未初始化", "Not initialized")}
        </Text>
      </View>
    </Pressable>
  );
}

export function WikiLobby({
  theme,
  compact,
  hostId,
  onSelectProject,
  onOpenSettings,
}: WikiLobbyProps) {
  const { tr } = useUiLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const projectRefs = useProjects({ hosts: [hostId], orderBy: "displayName" });
  const fetchSummaries = useRpc(wikiProjectsSummaryRpc);
  const fetchRegistry = useRpc(wikiRegistryGetRpc);
  const fetchRwikiStatus = useRpc(wikiRwikiStatusRpc);
  const upsertCustomProjects = useRpc(wikiCustomProjectsUpsertRpc);
  const removeCustomProject = useRpc(wikiCustomProjectsRemoveRpc);
  const setWorkspaceIgnored = useRpc(wikiIgnoredWorkspacesSetRpc);
  const publishGithubPages = useRpc(wikiGithubPagesPublishRpc);
  const installRwiki = useRpc(wikiInstallRwikiRpc);

  const [metaMap, setMetaMap] = useState<Record<string, ProjectMeta>>({});
  const [searchText, setSearchText] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [publishingRoot, setPublishingRoot] = useState<string | null>(null);
  const [ignoringRoot, setIgnoringRoot] = useState<string | null>(null);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [installConfirmOpen, setInstallConfirmOpen] = useState(false);
  const [dismissedUpgradeTag, setDismissedUpgradeTag] = useState<string | null>(null);
  const [customPathsInput, setCustomPathsInput] = useState("");
  const [customNameInput, setCustomNameInput] = useState("");

  const rwikiStatusQuery = useQuery({
    queryKey: ["repowiki", "rwiki-status"],
    queryFn: () => fetchRwikiStatus({}),
    staleTime: 60_000,
  });

  const registryQuery = useQuery({
    queryKey: ["repowiki", "registry"],
    queryFn: () => fetchRegistry({}),
    staleTime: 5_000,
  });

  const registry = registryQuery.data;

  const handleReportMeta = useCallback((meta: ProjectMeta) => {
    setMetaMap((prev) => {
      const existing = prev[meta.key];
      if (
        existing &&
        existing.rootPath === meta.rootPath &&
        existing.displayName === meta.displayName
      ) {
        return prev;
      }
      return { ...prev, [meta.key]: meta };
    });
  }, []);

  const ignoredSet = useMemo(() => {
    return new Set(
      (registry?.ignoredWorkspaces ?? []).map(normalizePathKey),
    );
  }, [registry?.ignoredWorkspaces]);

  const allProjects = useMemo(() => {
    const activeKeys = new Set(projectRefs.map((r) => r.key));
    const list: ProjectMeta[] = [];
    const seenRoots = new Set<string>();
    for (const ref of projectRefs) {
      if (!activeKeys.has(ref.key)) continue;
      const meta = metaMap[ref.key];
      if (!meta) continue;
      const norm = normalizePathKey(meta.rootPath);
      if (seenRoots.has(norm)) continue;
      seenRoots.add(norm);
      list.push(meta);
    }
    for (const cp of registry?.customProjects ?? []) {
      const norm = normalizePathKey(cp.rootPath);
      if (seenRoots.has(norm)) continue;
      seenRoots.add(norm);
      list.push({
        key: `custom:${cp.id}`,
        rootPath: cp.rootPath,
        displayName: cp.name,
        isCustom: true,
        customId: cp.id,
      });
    }
    return list;
  }, [projectRefs, metaMap, registry?.customProjects]);

  const projects = useMemo(
    () => allProjects.filter((p) => !ignoredSet.has(normalizePathKey(p.rootPath))),
    [allProjects, ignoredSet],
  );

  const ignoredProjects = useMemo(() => {
    const list: ProjectMeta[] = [];
    const seen = new Set<string>();
    for (const p of allProjects) {
      const norm = normalizePathKey(p.rootPath);
      if (ignoredSet.has(norm)) {
        seen.add(norm);
        list.push(p);
      }
    }
    for (const rawPath of registry?.ignoredWorkspaces ?? []) {
      const norm = normalizePathKey(rawPath);
      if (seen.has(norm)) continue;
      seen.add(norm);
      list.push({
        key: `ignored:${norm}`,
        rootPath: rawPath,
        displayName: rawPath.split(/[\\/]/).filter(Boolean).pop() || rawPath,
      });
    }
    return list.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [allProjects, ignoredSet, registry?.ignoredWorkspaces]);

  const sortedRoots = useMemo(() => {
    const rootSet = new Set<string>();
    for (const p of projects) {
      rootSet.add(p.rootPath);
      const spaces = getSpacesForProject(registry?.projectSpaces, p.rootPath);
      for (const sub of collectProjectSubRoots(p.rootPath, spaces)) {
        if (!ignoredSet.has(normalizePathKey(sub))) {
          rootSet.add(sub);
        }
      }
    }
    return [...rootSet].sort();
  }, [projects, registry?.projectSpaces, ignoredSet]);

  const addCustomProjectsMutation = useMutation({
    mutationFn: () => {
      const lines = customPathsInput
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const trimmedName = customNameInput.trim();
      return upsertCustomProjects({
        projects: lines.map((p) => ({
          rootPath: p,
          name: lines.length === 1 && trimmedName ? trimmedName : undefined,
        })),
      });
    },
    onSuccess: async (res) => {
      if (res.ok && res.added.length > 0) {
        toast.show(
          tr(
            `已添加 ${res.added.length} 个项目到大厅`,
            `Added ${res.added.length} project(s) to lobby`,
          ),
          { variant: "success" },
        );
        setCustomPathsInput("");
        setCustomNameInput("");
        setAddProjectOpen(false);
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "registry"],
        });
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "lobby-summaries"],
        });
      } else {
        toast.error(
          res.errors.length > 0
            ? res.errors.join(tr("；", "; "))
            : tr("添加项目目录失败", "Failed to add project directory"),
        );
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const removeCustomProjectMutation = useMutation({
    mutationFn: (id: string) => removeCustomProject({ id }),
    onSuccess: async (res) => {
      if (res.ok) {
        toast.show(
          tr(
            "已从大厅移除自定义项目（本地文件不受影响）",
            "Removed custom project from lobby (local files untouched)",
          ),
          { variant: "success" },
        );
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "registry"],
        });
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "lobby-summaries"],
        });
      } else {
        toast.error(tr("移除自定义项目失败", "Failed to remove custom project"));
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const toggleIgnoredMutation = useMutation({
    mutationFn: (vars: {
      rootPath: string;
      displayName: string;
      ignored: boolean;
    }) => {
      setIgnoringRoot(vars.rootPath);
      return setWorkspaceIgnored({
        rootPath: vars.rootPath,
        ignored: vars.ignored,
      });
    },
    onSuccess: async (res, vars) => {
      if (res.ok) {
        toast.show(
          vars.ignored
            ? tr(
                `已忽略「${vars.displayName}」（可在「已忽略」标签页随时恢复）`,
                `Ignored "${vars.displayName}" (restore anytime from Ignored tab)`,
              )
            : tr(`已恢复「${vars.displayName}」`, `Restored "${vars.displayName}"`),
          { variant: "success" },
        );
        if (
          !vars.ignored &&
          res.ignoredWorkspaces.length === 0 &&
          filterMode === "ignored"
        ) {
          setFilterMode("all");
        }
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "registry"],
        });
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "lobby-summaries"],
        });
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "summaries"],
        });
      } else {
        toast.error(tr("更新忽略状态失败", "Failed to update ignore state"));
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
    onSettled: () => {
      setIgnoringRoot(null);
    },
  });

  const publishPagesMutation = useMutation({
    mutationFn: (vars: { rootPath: string; displayName: string }) => {
      setPublishingRoot(vars.rootPath);
      return publishGithubPages({ rootPath: vars.rootPath });
    },
    onSuccess: async (res, vars) => {
      if (res.ok) {
        toast.show(
          res.pagesUrl
            ? tr(
                `「${vars.displayName}」已推送至 GitHub Pages (${res.pages} 页)：${res.pagesUrl}`,
                `Published "${vars.displayName}" to GitHub Pages (${res.pages} pages): ${res.pagesUrl}`,
              )
            : `「${vars.displayName}」${res.message}`,
          { variant: "success" },
        );
        await queryClient.invalidateQueries({
          queryKey: ["repowiki", "github-pages-status", vars.rootPath],
        });
      } else {
        toast.error(`「${vars.displayName}」${res.message}`);
      }
    },
    onError: (err, vars) => {
      toast.error(
        `「${vars.displayName}」${err instanceof Error ? err.message : String(err)}`,
      );
    },
    onSettled: (_data, _err, vars) => {
      setPublishingRoot(null);
      if (vars?.rootPath) {
        void queryClient.invalidateQueries({
          queryKey: ["repowiki", "trigger-history", vars.rootPath],
        });
      }
    },
  });

  const summariesQuery = useQuery({
    queryKey: ["repowiki", "lobby-summaries", sortedRoots],
    queryFn: () => fetchSummaries({ roots: sortedRoots }),
    enabled: sortedRoots.length > 0,
    staleTime: 2_000,
    placeholderData: (prev) => prev,
    refetchOnMount: "always",
    refetchInterval: (query) => {
      const map = query.state.data?.summaries;
      const anyGenerating = map
        ? Object.values(map).some((s) => Boolean(s.generating))
        : false;
      return anyGenerating ? 2_500 : 10_000;
    },
  });

  const installMutation = useMutation({
    mutationFn: () => installRwiki({ method: "release" }),
    onSuccess: async (res) => {
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        await queryClient.invalidateQueries({ queryKey: ["repowiki"] });
        await Promise.all([
          rwikiStatusQuery.refetch(),
          sortedRoots.length > 0 ? summariesQuery.refetch() : Promise.resolve(),
        ]);
      } else {
        toast.error(res.message);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await queryClient.invalidateQueries({
        queryKey: ["repowiki", "lobby-summaries"],
      });
      const [statusRes, res] = await Promise.all([
        fetchRwikiStatus({ forceCheck: true })
          .then((data) => {
            queryClient.setQueryData(["repowiki", "rwiki-status"], data);
            return data;
          })
          .catch(() => null),
        sortedRoots.length > 0 ? summariesQuery.refetch() : Promise.resolve(null),
      ]);
      if (res && res.isError) {
        toast.error(tr("刷新失败，请检查 rwiki 环境", "Refresh failed; check rwiki environment"));
      } else if (statusRes?.available && statusRes.updateAvailable) {
        toast.show(
          tr(
            `发现 rwiki 新版本 ${statusRes.latestTag}（当前 ${statusRes.version}）`,
            `New rwiki ${statusRes.latestTag} available (installed ${statusRes.version})`,
          ),
          { variant: "info" },
        );
      } else {
        toast.show(tr("已刷新项目 Wiki 状态", "Project Wiki status refreshed"), {
          variant: "success",
        });
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  const rwikiStatus = rwikiStatusQuery.data;
  const rwikiMissing =
    (rwikiStatus && !rwikiStatus.available) ||
    Boolean(!rwikiStatus && summariesQuery.data && !summariesQuery.data.rwikiAvailable);
  const rwikiUpgradeAvailable = Boolean(
    rwikiStatus?.available &&
      rwikiStatus.updateAvailable &&
      dismissedUpgradeTag !== rwikiStatus.latestTag,
  );

  const summaryMap = summariesQuery.data?.summaries ?? {};

  const projectAggMap = useMemo(() => {
    const map: Record<
      string,
      {
        summary: ProjectWikiSummary | undefined;
        subSpaceCount: number;
        compositeCount: number;
      }
    > = {};
    for (const p of projects) {
      const spaces = getSpacesForProject(registry?.projectSpaces, p.rootPath);
      map[p.rootPath] = aggregateProjectSummary(p.rootPath, summaryMap, spaces);
    }
    return map;
  }, [projects, summaryMap, registry?.projectSpaces]);

  const isGenerated = (rootPath: string) => {
    const s = projectAggMap[rootPath]?.summary;
    return Boolean(s?.initialized && (s.counts?.total ?? 0) > 0);
  };

  const counts = useMemo(() => {
    let generated = 0;
    let ungenerated = 0;
    for (const p of projects) {
      if (isGenerated(p.rootPath)) generated++;
      else ungenerated++;
    }
    return {
      all: projects.length,
      generated,
      ungenerated,
      ignored: ignoredProjects.length,
    };
  }, [projects, ignoredProjects, projectAggMap]);

  const filteredProjects = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (filterMode === "ignored") {
      return ignoredProjects.filter((p) => {
        if (
          q &&
          !p.displayName.toLowerCase().includes(q) &&
          !p.rootPath.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
    }
    return projects
      .filter((p) => {
        const gen = isGenerated(p.rootPath);
        if (filterMode === "generated" && !gen) return false;
        if (filterMode === "ungenerated" && gen) return false;
        if (
          q &&
          !p.displayName.toLowerCase().includes(q) &&
          !p.rootPath.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aAgg = projectAggMap[a.rootPath]?.summary;
        const bAgg = projectAggMap[b.rootPath]?.summary;
        const aHasWiki =
          isGenerated(a.rootPath) ||
          Boolean(aAgg?.initialized) ||
          Boolean(aAgg?.generating)
            ? 0
            : 1;
        const bHasWiki =
          isGenerated(b.rootPath) ||
          Boolean(bAgg?.initialized) ||
          Boolean(bAgg?.generating)
            ? 0
            : 1;
        if (aHasWiki !== bHasWiki) return aHasWiki - bHasWiki;
        return a.displayName.localeCompare(b.displayName);
      });
  }, [projects, ignoredProjects, projectAggMap, filterMode, searchText]);

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {/* Invisible registrars to read ProjectMeta for each ProjectRef */}
      {projectRefs.map((ref) => (
        <ProjectMetaRegistrar
          key={`lobby-reg-${ref.key}`}
          projectRef={ref}
          onReport={handleReportMeta}
        />
      ))}

      {/* Top Search & Action Bar (Qoder Lobby style) */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          flexWrap: "wrap",
          gap: 8,
          paddingHorizontal: compact ? 14 : 24,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("刷新项目列表", "Refresh project list")}
          disabled={isRefreshing || summariesQuery.isFetching}
          onPress={() => void handleRefresh()}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
            height: 32,
            paddingHorizontal: isRefreshing ? 10 : 8,
            minWidth: 32,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor: theme.colors.border,
            opacity: isRefreshing || summariesQuery.isFetching ? 0.6 : 1,
          }}
        >
          <Icon
            name={isRefreshing || summariesQuery.isFetching ? "Loader" : "RefreshCw"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
          {isRefreshing && (
            <Text style={{ fontSize: 11.5, color: theme.colors.foregroundMuted }}>
              {tr("刷新中...", "Refreshing...")}
            </Text>
          )}
        </Pressable>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            height: 32,
            width: compact ? 190 : 250,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Icon name="Search" size={13} color={theme.colors.foregroundMuted} />
          <TextInput
            value={searchText}
            onChangeText={setSearchText}
            placeholder={tr("搜索 Repo Wiki 项目", "Search Repo Wiki projects")}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              flex: 1,
              fontSize: 12.5,
              color: theme.colors.foreground,
              paddingVertical: 0,
            }}
          />
          {searchText.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("清空搜索", "Clear search")}
              onPress={() => setSearchText("")}
            >
              <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
            </Pressable>
          )}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("添加项目目录", "Add Project Folder")}
          onPress={() => setAddProjectOpen(true)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            height: 32,
            paddingHorizontal: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.accent,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Icon name="FolderPlus" size={14} color={theme.colors.accent} />
          {!compact && (
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: theme.colors.accent,
              }}
            >
              {tr("添加项目目录", "Add Folder")}
            </Text>
          )}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("Provider 设置", "Provider Settings")}
          onPress={onOpenSettings}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            height: 32,
            paddingHorizontal: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
          {!compact && (
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
              {tr("Provider 设置", "Provider Settings")}
            </Text>
          )}
        </Pressable>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: compact ? 16 : 44,
          paddingTop: compact ? 24 : 44,
          paddingBottom: 48,
          maxWidth: 1120,
          width: "100%",
          alignSelf: "center",
          gap: 28,
        }}
      >
        {/* Hero Header */}
        <View style={{ gap: 6 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <Text
              style={{
                fontSize: compact ? 22 : 26,
                fontWeight: "700",
                color: theme.colors.foreground,
              }}
            >
              {tr("将代码转化为", "Turn your codebase into")}
            </Text>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Icon name="BookOpen" size={18} color={theme.colors.statusSuccess} />
              <Text
                style={{
                  fontSize: compact ? 20 : 24,
                  fontWeight: "700",
                  color: theme.colors.statusSuccess,
                }}
              >
                Repo Wiki
              </Text>
            </View>
          </View>
          <Text
            style={{
              fontSize: compact ? 20 : 24,
              fontWeight: "700",
              color: theme.colors.foreground,
            }}
          >
            {tr("涵盖技术栈与架构", "Covering architecture & modules")}
          </Text>
          {rwikiMissing && (
            <View
              style={{
                marginTop: 10,
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.statusWarning,
                backgroundColor: theme.colors.surface1,
                gap: 10,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon
                  name="AlertTriangle"
                  size={15}
                  color={theme.colors.statusWarning}
                />
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                    flex: 1,
                  }}
                >
                  {rwikiStatus?.latestTag
                    ? tr(
                        `当前机器尚未安装 rwiki CLI（最新 ${rwikiStatus.latestTag}）`,
                        `rwiki CLI is not installed (latest ${rwikiStatus.latestTag})`,
                      )
                    : tr(
                        "当前机器尚未安装 rwiki CLI",
                        "rwiki CLI is not installed on this host",
                      )}
                </Text>
              </View>
              <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                {tr(
                  "点击下方按钮将从 GitHub Releases 下载对应平台预编译包，并严格校验 checksums.txt 的 SHA-256（缺失或不匹配时自动中止；如需从 Go 源码安装，请前往「Provider 设置」单独确认）。",
                  "Click below to download the matching release archive from GitHub Releases with strict SHA-256 verification against checksums.txt (aborts if missing or invalid; for Go source install, open Provider Settings).",
                )}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr("一键安装 rwiki", "Install rwiki")}
                  disabled={installMutation.isPending}
                  onPress={() => setInstallConfirmOpen(true)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 8,
                    backgroundColor: theme.colors.accent,
                    opacity: installMutation.isPending ? 0.6 : 1,
                  }}
                >
                  <Icon
                    name={installMutation.isPending ? "Loader" : "Download"}
                    size={14}
                    color={theme.colors.accentForeground}
                  />
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: "600",
                      color: theme.colors.accentForeground,
                    }}
                  >
                    {installMutation.isPending
                      ? tr("正在安装 rwiki...", "Installing rwiki...")
                      : rwikiStatus?.latestTag
                        ? tr(`一键安装 ${rwikiStatus.latestTag}`, `Install ${rwikiStatus.latestTag}`)
                        : tr("一键安装 rwiki", "Install rwiki")}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr("手动配置 rwiki 路径", "Configure rwiki path")}
                  onPress={onOpenSettings}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Icon
                    name="Settings"
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={{ fontSize: 12.5, color: theme.colors.foreground }}>
                    {tr("手动指定路径", "Configure Path")}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
          {!rwikiMissing && rwikiUpgradeAvailable && rwikiStatus && (
            <View
              style={{
                marginTop: 10,
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.statusSuccess,
                backgroundColor: theme.colors.surface1,
                gap: 10,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon
                  name="ArrowUpCircle"
                  size={15}
                  color={theme.colors.statusSuccess}
                />
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                    flex: 1,
                  }}
                >
                  {tr(
                    `检测到 rwiki CLI 新版本：${rwikiStatus.version} → ${rwikiStatus.latestTag}`,
                    `New rwiki CLI available: ${rwikiStatus.version} → ${rwikiStatus.latestTag}`,
                  )}
                </Text>
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr("一键升级 rwiki", "Upgrade rwiki")}
                  disabled={installMutation.isPending}
                  onPress={() => setInstallConfirmOpen(true)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 8,
                    backgroundColor: theme.colors.accent,
                    opacity: installMutation.isPending ? 0.6 : 1,
                  }}
                >
                  <Icon
                    name={installMutation.isPending ? "Loader" : "Download"}
                    size={14}
                    color={theme.colors.accentForeground}
                  />
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: "600",
                      color: theme.colors.accentForeground,
                    }}
                  >
                    {installMutation.isPending
                      ? tr("正在升级 rwiki...", "Upgrading rwiki...")
                      : tr(`一键升级至 ${rwikiStatus.latestTag}`, `Upgrade to ${rwikiStatus.latestTag}`)}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr("暂不提醒", "Dismiss")}
                  onPress={() => setDismissedUpgradeTag(rwikiStatus.latestTag)}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Text style={{ fontSize: 12.5, color: theme.colors.foregroundMuted }}>
                    {tr("稍后", "Later")}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>

        {/* Filter Tabs + View Switcher */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 10,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            {(
              [
                { key: "all" as const, label: tr(`全部 (${counts.all})`, `All (${counts.all})`) },
                { key: "generated" as const, label: tr(`已生成 (${counts.generated})`, `Generated (${counts.generated})`) },
                { key: "ungenerated" as const, label: tr(`未生成 (${counts.ungenerated})`, `Not generated (${counts.ungenerated})`) },
                ...(counts.ignored > 0 || filterMode === "ignored"
                  ? [
                      {
                        key: "ignored" as const,
                        label: tr(`已忽略 (${counts.ignored})`, `Ignored (${counts.ignored})`),
                      },
                    ]
                  : []),
              ]
            ).map((tab) => {
              const active = filterMode === tab.key;
              return (
                <Pressable
                  key={tab.key}
                  accessibilityRole="button"
                  accessibilityLabel={tab.label}
                  onPress={() => setFilterMode(tab.key)}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: active
                      ? theme.colors.surface2
                      : "transparent",
                  }}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: active ? "600" : "400",
                      color: active
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                    }}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {!compact && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                padding: 2,
                gap: 2,
              }}
            >
              {(
                [
                  { mode: "grid", icon: "LayoutGrid", label: tr("网格视图", "Grid view") },
                  { mode: "list", icon: "List", label: tr("列表视图", "List view") },
                ] as const
              ).map((item) => {
                const active = viewMode === item.mode;
                return (
                  <Pressable
                    key={item.mode}
                    accessibilityRole="button"
                    accessibilityLabel={item.label}
                    onPress={() => setViewMode(item.mode)}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      borderRadius: 6,
                      backgroundColor: active
                        ? theme.colors.surface2
                        : "transparent",
                    }}
                  >
                    <Icon
                      name={item.icon}
                      size={14}
                      color={
                        active
                          ? theme.colors.foreground
                          : theme.colors.foregroundMuted
                      }
                    />
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {/* Project Cards */}
        {filterMode !== "ignored" && summariesQuery.isLoading && projects.length > 0 ? (
          <View style={{ paddingVertical: 32 }}>
            <Loading />
          </View>
        ) : filteredProjects.length === 0 ? (
          <View
            style={{
              padding: 36,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              alignItems: "center",
              gap: 8,
            }}
          >
            <Icon
              name={filterMode === "ignored" ? "EyeOff" : "BookOpen"}
              size={26}
              color={theme.colors.foregroundMuted}
            />
            <Text
              style={{
                fontSize: 14,
                fontWeight: "600",
                color: theme.colors.foreground,
              }}
            >
              {filterMode === "ignored"
                ? tr("当前没有已忽略的 Workspace", "No ignored workspaces")
                : allProjects.length === 0
                  ? tr("当前 Paseo 还没有打开任何项目", "No projects open in Paseo yet")
                  : projects.length === 0 && ignoredProjects.length > 0
                    ? tr("所有项目都已被忽略", "All projects are currently ignored")
                    : tr("没有匹配的 Repo Wiki 项目", "No matching Repo Wiki projects")}
            </Text>
            <Text style={{ fontSize: 12.5, color: theme.colors.foregroundMuted }}>
              {filterMode === "ignored"
                ? tr(
                    "在项目卡片右上角点「忽略」可隐藏不需要 Wiki 的 Workspace。",
                    "Click Ignore on any project card to hide workspaces you do not want in Repo Wiki.",
                  )
                : allProjects.length === 0
                  ? tr(
                      "在 Paseo 中打开项目后，这里会自动展示项目级 Repo Wiki 卡片。",
                      "Open a project in Paseo or add a folder above to see its Repo Wiki card here.",
                    )
                  : projects.length === 0 && ignoredProjects.length > 0
                    ? tr(
                        "可切换到上方「已忽略」标签页随时恢复。",
                        "Switch to the Ignored tab above to restore any workspace.",
                      )
                    : tr(
                        "尝试切换上方筛选条件或清空搜索关键词。",
                        "Try changing the filter or clearing the search box.",
                      )}
            </Text>
          </View>
        ) : (
          <View
            style={{
              flexDirection: viewMode === "list" || compact ? "column" : "row",
              flexWrap: viewMode === "list" || compact ? "nowrap" : "wrap",
              gap: 14,
            }}
          >
            {filteredProjects.map((project) => {
              const agg = projectAggMap[project.rootPath];
              const cardIgnored = filterMode === "ignored";
              return (
                <ProjectCard
                  key={project.key}
                  project={project}
                  summary={agg?.summary}
                  subSpaceCount={agg?.subSpaceCount ?? 0}
                  compositeCount={agg?.compositeCount ?? 0}
                  viewMode={viewMode}
                  compact={compact}
                  theme={theme}
                  isIgnored={cardIgnored}
                  isPublishing={
                    publishPagesMutation.isPending &&
                    publishingRoot === project.rootPath
                  }
                  isIgnorePending={
                    toggleIgnoredMutation.isPending &&
                    ignoringRoot === project.rootPath
                  }
                  onPress={() =>
                    onSelectProject(project.rootPath, project.displayName)
                  }
                  onRemoveCustom={
                    project.isCustom && project.customId
                      ? () =>
                          removeCustomProjectMutation.mutate(project.customId!)
                      : undefined
                  }
                  onToggleIgnore={() =>
                    toggleIgnoredMutation.mutate({
                      rootPath: project.rootPath,
                      displayName: project.displayName,
                      ignored: !cardIgnored,
                    })
                  }
                  onManualPush={
                    !cardIgnored
                      ? () =>
                          publishPagesMutation.mutate({
                            rootPath: project.rootPath,
                            displayName: project.displayName,
                          })
                      : undefined
                  }
                />
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Add Custom Top-Level Project Modal */}
      <Modal
        title={tr("添加项目目录", "Add Project Folder")}
        open={addProjectOpen}
        onOpenChange={setAddProjectOpen}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <Text
              style={{
                fontSize: 12.5,
                color: theme.colors.foregroundMuted,
                lineHeight: 18,
              }}
            >
              {tr(
                "可将尚未在 Paseo 中打开的本机项目目录添加到大厅。进入项目后，可进一步扫描内部多个 Git 仓库或组合成大 Wiki。",
                "Add local project folders not yet opened in Paseo. Inside a project, you can scan nested Git repos or build composite Wikis.",
              )}
            </Text>

            <View style={{ gap: 6 }}>
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr("项目目录路径（每行一个绝对路径）", "Project directory paths (one absolute path per line)")}
              </Text>
              <TextInput
                value={customPathsInput}
                onChangeText={setCustomPathsInput}
                multiline
                placeholder={"/Users/you/projects/my-workspace\n/Users/you/projects/another-app"}
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minHeight: 76,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  color: theme.colors.foreground,
                  fontSize: 12.5,
                  fontFamily: "monospace",
                  textAlignVertical: "top",
                }}
              />
            </View>

            <View style={{ gap: 6 }}>
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr("自定义显示名称（可选，仅单路径生效）", "Custom display name (optional, single path only)")}
              </Text>
              <TextInput
                value={customNameInput}
                onChangeText={setCustomNameInput}
                placeholder={tr("留空则默认使用目录名", "Leave empty to use folder name")}
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  height: 36,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  color: theme.colors.foreground,
                  fontSize: 12.5,
                }}
              />
            </View>

            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                gap: 8,
                paddingTop: 4,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("取消", "Cancel")}
                onPress={() => setAddProjectOpen(false)}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Text
                  style={{ fontSize: 12.5, color: theme.colors.foreground }}
                >
                  {tr("取消", "Cancel")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("确认添加项目", "Confirm add project")}
                disabled={
                  addCustomProjectsMutation.isPending ||
                  !customPathsInput.trim()
                }
                onPress={() => addCustomProjectsMutation.mutate()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity:
                    addCustomProjectsMutation.isPending ||
                    !customPathsInput.trim()
                      ? 0.5
                      : 1,
                }}
              >
                <Icon
                  name={
                    addCustomProjectsMutation.isPending ? "Loader" : "Plus"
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
                  {addCustomProjectsMutation.isPending
                    ? tr("添加中...", "Adding...")
                    : tr("确认添加", "Add Project")}
                </Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <InstallRwikiConfirmModal
        open={installConfirmOpen}
        onOpenChange={setInstallConfirmOpen}
        theme={theme}
        pending={installMutation.isPending}
        isUpdate={Boolean(rwikiStatus?.available)}
        currentVersion={rwikiStatus?.version}
        latestVersion={rwikiStatus?.latestTag || rwikiStatus?.latestVersion}
        targetPath={rwikiStatus?.available ? rwikiStatus.path : undefined}
        onConfirm={() => installMutation.mutate()}
      />
    </View>
  );
}

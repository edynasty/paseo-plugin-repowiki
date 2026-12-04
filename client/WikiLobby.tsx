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
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type ProjectWikiSummary,
  wikiInstallRwikiRpc,
  wikiProjectsSummaryRpc,
} from "../shared/rpc";
import { formatZhDate } from "./format";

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
}

type FilterMode = "all" | "generated" | "ungenerated";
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
  viewMode,
  compact,
  theme,
  onPress,
}: {
  project: ProjectMeta;
  summary: ProjectWikiSummary | undefined;
  viewMode: ViewMode;
  compact: boolean;
  theme: PluginTheme;
  onPress(): void;
}) {
  const total = summary?.counts.total ?? 0;
  const generating = Boolean(summary?.generating);
  const genCompleted = summary?.generatingCompleted ?? 0;
  const genTotal = summary?.generatingTotal ?? 0;
  const genStage = summary?.generatingStage ?? "";
  const genLangLabel =
    summary?.generatingLanguage === "zh-CN"
      ? "简体中文"
      : summary?.generatingLanguage === "en"
        ? "English"
        : summary?.generatingLanguage || "";
  const generated = Boolean(summary?.initialized && total > 0);
  const stale = summary?.counts.stale ?? 0;
  const invalid = summary?.counts.invalid ?? 0;
  const needsUpdate = generated && (stale > 0 || invalid > 0);
  const dateText = formatZhDate(summary?.updatedAt);

  const badgeLabel = generating
    ? genStage === "catalog_planning"
      ? "规划目录中"
      : genTotal > 0
        ? `生成中 ${genCompleted}/${genTotal}`
        : "生成中"
    : !generated
      ? "未生成"
      : needsUpdate
        ? "待更新"
        : "已生成";
  const badgeColor = generating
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
      accessibilityLabel={`打开 ${project.displayName} Repo Wiki`}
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
            name={generating ? "Loader" : initialized ? "BookOpen" : "Folder"}
            size={18}
            color={
              generating
                ? theme.colors.accent
                : initialized
                  ? theme.colors.statusSuccess
                  : theme.colors.foregroundMuted
            }
          />
        </View>

        <View style={{ flex: 1, gap: 4 }}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 15,
              fontWeight: "600",
              color: theme.colors.foreground,
            }}
          >
            {project.displayName}
          </Text>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            {initialized ? (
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
                        待同步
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
                点击初始化并生成项目 Wiki
              </Text>
            )}
          </View>
        </View>
      </View>

      {/* Bottom Row: Status Pill + Updated Date */}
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
            gap: 5,
            paddingHorizontal: 9,
            paddingVertical: 3,
            borderRadius: 6,
            borderWidth: 1,
            borderColor:
              generating || initialized ? badgeColor : theme.colors.border,
            backgroundColor: theme.colors.surface2,
          }}
        >
          {generating && (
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

        <Text
          numberOfLines={1}
          style={{
            fontSize: 11.5,
            color: generating
              ? theme.colors.accent
              : theme.colors.foregroundMuted,
          }}
        >
          {generating
            ? genLangLabel
              ? `${genLangLabel} · 正在生成`
              : "正在生成中..."
            : dateText
              ? `更新于 ${dateText}`
              : initialized
                ? "已就绪"
                : "未初始化"}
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
  const toast = useToast();
  const queryClient = useQueryClient();
  const projectRefs = useProjects({ hosts: [hostId], orderBy: "displayName" });
  const fetchSummaries = useRpc(wikiProjectsSummaryRpc);
  const installRwiki = useRpc(wikiInstallRwikiRpc);

  const [metaMap, setMetaMap] = useState<Record<string, ProjectMeta>>({});
  const [searchText, setSearchText] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [isRefreshing, setIsRefreshing] = useState(false);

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

  const projects = useMemo(() => {
    const activeKeys = new Set(projectRefs.map((r) => r.key));
    const list: ProjectMeta[] = [];
    const seenRoots = new Set<string>();
    for (const ref of projectRefs) {
      if (!activeKeys.has(ref.key)) continue;
      const meta = metaMap[ref.key];
      if (!meta || seenRoots.has(meta.rootPath)) continue;
      seenRoots.add(meta.rootPath);
      list.push(meta);
    }
    return list;
  }, [projectRefs, metaMap]);

  const sortedRoots = useMemo(
    () => projects.map((p) => p.rootPath).sort(),
    [projects],
  );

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
    mutationFn: () => installRwiki({ method: "auto" }),
    onSuccess: async (res) => {
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        await queryClient.invalidateQueries({ queryKey: ["repowiki"] });
        await summariesQuery.refetch();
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
      const res = await summariesQuery.refetch();
      if (res.isError) {
        toast.error("刷新失败，请检查 rwiki 环境");
      } else {
        toast.show("已刷新项目 Wiki 状态", { variant: "success" });
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  const summaryMap = summariesQuery.data?.summaries ?? {};

  const isGenerated = (rootPath: string) => {
    const s = summaryMap[rootPath];
    return Boolean(s?.initialized && (s.counts?.total ?? 0) > 0);
  };

  const counts = useMemo(() => {
    let generated = 0;
    let ungenerated = 0;
    for (const p of projects) {
      if (isGenerated(p.rootPath)) generated++;
      else ungenerated++;
    }
    return { all: projects.length, generated, ungenerated };
  }, [projects, summaryMap]);

  const filteredProjects = useMemo(() => {
    const q = searchText.trim().toLowerCase();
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
        const aHasWiki =
          isGenerated(a.rootPath) ||
          Boolean(summaryMap[a.rootPath]?.initialized) ||
          Boolean(summaryMap[a.rootPath]?.generating)
            ? 0
            : 1;
        const bHasWiki =
          isGenerated(b.rootPath) ||
          Boolean(summaryMap[b.rootPath]?.initialized) ||
          Boolean(summaryMap[b.rootPath]?.generating)
            ? 0
            : 1;
        if (aHasWiki !== bHasWiki) return aHasWiki - bHasWiki;
        return a.displayName.localeCompare(b.displayName);
      });
  }, [projects, summaryMap, filterMode, searchText]);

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
          accessibilityLabel="刷新项目列表"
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
              刷新中...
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
            placeholder="搜索 Repo Wiki 项目"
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
              accessibilityLabel="清空搜索"
              onPress={() => setSearchText("")}
            >
              <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
            </Pressable>
          )}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Provider 设置"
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
              Provider 设置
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
              将代码转化为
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
            涵盖技术栈与架构
          </Text>
          {summariesQuery.data && !summariesQuery.data.rwikiAvailable && (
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
                  当前机器尚未安装 rwiki CLI
                </Text>
              </View>
              <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                点击下方按钮将自动下载官方最新 Release 并校验 SHA-256（失败时自动回退 go install）。
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="一键安装 rwiki"
                  disabled={installMutation.isPending}
                  onPress={() => installMutation.mutate()}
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
                    {installMutation.isPending ? "正在安装 rwiki..." : "一键安装 rwiki"}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="手动配置 rwiki 路径"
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
                    手动指定路径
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
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {(
              [
                { key: "all", label: `全部 (${counts.all})` },
                { key: "generated", label: `已生成 (${counts.generated})` },
                { key: "ungenerated", label: `未生成 (${counts.ungenerated})` },
              ] as const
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
                  { mode: "grid", icon: "LayoutGrid", label: "网格视图" },
                  { mode: "list", icon: "List", label: "列表视图" },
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
        {summariesQuery.isLoading && projects.length > 0 ? (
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
            <Icon name="BookOpen" size={26} color={theme.colors.foregroundMuted} />
            <Text
              style={{
                fontSize: 14,
                fontWeight: "600",
                color: theme.colors.foreground,
              }}
            >
              {projects.length === 0
                ? "当前 Paseo 还没有打开任何项目"
                : "没有匹配的 Repo Wiki 项目"}
            </Text>
            <Text style={{ fontSize: 12.5, color: theme.colors.foregroundMuted }}>
              {projects.length === 0
                ? "在 Paseo 中打开项目后，这里会自动展示项目级 Repo Wiki 卡片。"
                : "尝试切换上方筛选条件或清空搜索关键词。"}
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
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.key}
                project={project}
                summary={summaryMap[project.rootPath]}
                viewMode={viewMode}
                compact={compact}
                theme={theme}
                onPress={() =>
                  onSelectProject(project.rootPath, project.displayName)
                }
              />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

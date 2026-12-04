import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginOpenScreenInput,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
  useProject,
  useProjects,
  useRpc,
  useWorkspace,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type ProjectWikiSummary,
  wikiProjectsSummaryRpc,
} from "../shared/rpc";

function indicatorColor(indicator: string, theme: PluginTheme): string {
  switch (indicator) {
    case "running":
      return theme.colors.accent;
    case "needs_input":
    case "attention":
      return theme.colors.statusWarning;
    case "failed":
      return theme.colors.statusDanger;
    default:
      return theme.colors.statusSuccess;
  }
}

function SidebarWorkspaceItem({
  workspaceRef,
  active,
  theme,
  onOpen,
}: {
  workspaceRef: WorkspaceRef;
  active: boolean;
  theme: PluginTheme;
  onOpen(ref: WorkspaceRef): void;
}) {
  const ws = useWorkspace(workspaceRef, (item) => ({
    title: item.title ?? item.name,
    indicator: item.indicator,
    background: item.background,
  }));

  if (!ws || ws.background) return null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={ws.title}
      onPress={() => onOpen(workspaceRef)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 12,
        paddingRight: 10,
        paddingVertical: 6,
        borderRadius: 7,
        backgroundColor: active ? theme.colors.surface2 : "transparent",
      }}
    >
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: indicatorColor(ws.indicator, theme),
        }}
      />
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          fontSize: 13,
          fontWeight: active ? "600" : "400",
          color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
        }}
      >
        {ws.title}
      </Text>
    </Pressable>
  );
}

function SidebarProjectGroup({
  projectRef,
  activeWorkspaceKey,
  theme,
  navigation,
  dismiss,
  summaryMap,
  openScreen,
}: {
  projectRef: ProjectRef;
  activeWorkspaceKey: string | null;
  theme: PluginTheme;
  navigation: PluginSidebarViewProps["navigation"];
  dismiss(): void;
  summaryMap: Record<string, ProjectWikiSummary>;
  openScreen(input: PluginOpenScreenInput): void;
}) {
  const project = useProject(projectRef);
  const workspaces = useWorkspaces({
    where: (ws) => ws.project.key === projectRef.key && !ws.background,
    orderBy: ["lastPromptAt", "desc"],
  });
  const [collapsed, setCollapsed] = useState(false);

  if (!project) return null;

  const summary = summaryMap[project.rootPath];
  const generating = Boolean(summary?.generating);
  const initialized = Boolean(summary?.initialized);
  const wikiIconColor = generating
    ? theme.colors.accent
    : !initialized
      ? theme.colors.foregroundMuted
      : summary!.counts.invalid > 0
        ? theme.colors.statusDanger
        : summary!.counts.stale > 0
          ? theme.colors.statusWarning
          : theme.colors.statusSuccess;

  return (
    <View style={{ marginBottom: 4 }}>
      {/* Project header row with a direct project-level Wiki icon button */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 8,
          paddingVertical: 6,
          borderRadius: 7,
          gap: 4,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Toggle project ${project.displayName}`}
          onPress={() => setCollapsed((v) => !v)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            flex: 1,
          }}
        >
          <Icon
            name={collapsed ? "ChevronRight" : "ChevronDown"}
            size={13}
            color={theme.colors.foregroundMuted}
          />
          <Icon name="Folder" size={14} color={theme.colors.accent} />
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: 13,
              fontWeight: "600",
              color: theme.colors.foreground,
            }}
          >
            {project.displayName}
          </Text>
        </Pressable>

        {/* Project-level Wiki icon button */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`打开 ${project.displayName} 项目 Wiki`}
          onPress={() => {
            openScreen({
              screenId: "wiki",
              params: {
                rootPath: project.rootPath,
                projectName: project.displayName,
              },
            });
            dismiss();
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 3,
            paddingHorizontal: 5,
            paddingVertical: 3,
            borderRadius: 6,
            backgroundColor:
              generating || initialized ? theme.colors.surface2 : "transparent",
          }}
        >
          <Icon
            name={generating ? "Loader" : "BookOpen"}
            size={13}
            color={wikiIconColor}
          />
          {generating ? (
            <Text
              style={{
                fontSize: 10,
                fontWeight: "600",
                color: wikiIconColor,
              }}
            >
              {(summary?.generatingTotal ?? 0) > 0
                ? `${summary?.generatingCompleted ?? 0}/${summary?.generatingTotal}`
                : "生成中"}
            </Text>
          ) : (
            initialized && (
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "600",
                  color: wikiIconColor,
                }}
              >
                {summary!.counts.total}
              </Text>
            )
          )}
        </Pressable>

        {/* New workspace button */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`New workspace in ${project.displayName}`}
          onPress={() => {
            navigation.openProject(projectRef);
            dismiss();
          }}
          style={{ padding: 4 }}
        >
          <Icon name="Plus" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>

      {/* Project sessions tree (clean, zero per-session Wiki badges) */}
      {!collapsed && workspaces.length > 0 && (
        <View
          style={{
            marginLeft: 16,
            borderLeftWidth: 1,
            borderLeftColor: theme.colors.border,
            gap: 2,
          }}
        >
          {workspaces.map((wsRef) => (
            <SidebarWorkspaceItem
              key={wsRef.key}
              workspaceRef={wsRef}
              active={activeWorkspaceKey === wsRef.key}
              theme={theme}
              onOpen={(ref) => {
                navigation.openWorkspace(ref);
                dismiss();
              }}
            />
          ))}
        </View>
      )}
    </View>
  );
}

export function createProjectsWikiSidebarView(
  openScreen: (input: PluginOpenScreenInput) => void,
  openSettings: (id: string) => void,
) {
  return function ProjectsWikiSidebarView({
    active,
    navigation,
    dismiss,
    theme,
  }: PluginSidebarViewProps) {
    const projectRefs = useProjects({ orderBy: "displayName" });
    const [knownRoots, setKnownRoots] = useState<string[]>([]);
    const fetchSummaries = useRpc(wikiProjectsSummaryRpc);

    const sortedRoots = useMemo(
      () => [...new Set(knownRoots)].sort(),
      [knownRoots],
    );

    const summariesQuery = useQuery({
      queryKey: ["repowiki", "summaries", sortedRoots],
      queryFn: () => fetchSummaries({ roots: sortedRoots }),
      enabled: sortedRoots.length > 0,
      staleTime: 3_000,
      refetchInterval: (query) => {
        const map = query.state.data?.summaries;
        const anyGenerating = map
          ? Object.values(map).some((s) => Boolean(s.generating))
          : false;
        return anyGenerating ? 3_000 : 20_000;
      },
    });

    const summaryMap = summariesQuery.data?.summaries ?? {};

    return (
      <View style={{ flex: 1 }}>
        {projectRefs.map((ref) => (
          <ProjectRootRegistrar
            key={`reg-${ref.key}`}
            projectRef={ref}
            onRegister={(root) => {
              setKnownRoots((prev) =>
                prev.includes(root) ? prev : [...prev, root],
              );
            }}
          />
        ))}

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: 6, paddingVertical: 8 }}
        >
          {projectRefs.length === 0 ? (
            <View style={{ padding: 16, gap: 6 }}>
              <Text style={{ fontSize: 13, color: theme.colors.foregroundMuted }}>
                暂无项目
              </Text>
            </View>
          ) : (
            projectRefs.map((projectRef) => (
              <SidebarProjectGroup
                key={projectRef.key}
                projectRef={projectRef}
                activeWorkspaceKey={active.workspace?.key ?? null}
                theme={theme}
                navigation={navigation}
                dismiss={dismiss}
                summaryMap={summaryMap}
                openScreen={openScreen}
              />
            ))
          )}
        </ScrollView>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="RepoWiki Provider Settings"
          onPress={() => {
            openSettings("settings");
            dismiss();
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
          }}
        >
          <Icon name="Settings" size={13} color={theme.colors.foregroundMuted} />
          <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
            Wiki Provider 设置
          </Text>
        </Pressable>
      </View>
    );
  };
}

function ProjectRootRegistrar({
  projectRef,
  onRegister,
}: {
  projectRef: ProjectRef;
  onRegister(rootPath: string): void;
}) {
  const rootPath = useProject(projectRef, (p) => p.rootPath);
  useEffect(() => {
    if (rootPath) {
      onRegister(rootPath);
    }
  }, [rootPath, onRegister]);
  return null;
}

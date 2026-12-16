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
  type ProjectSpacesConfig,
  type ProjectWikiSummary,
  wikiProjectsSummaryRpc,
  wikiRegistryGetRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";

function normalizeRootKey(p: string): string {
  const t = p.trim();
  return t.length > 1 ? t.replace(/[\\/]+$/, "") : t;
}

function getSpacesForRoot(
  projectSpaces: Record<string, ProjectSpacesConfig> | undefined,
  rootPath: string,
): ProjectSpacesConfig | undefined {
  if (!projectSpaces) return undefined;
  if (projectSpaces[rootPath]) return projectSpaces[rootPath];
  const norm = normalizeRootKey(rootPath);
  for (const [k, v] of Object.entries(projectSpaces)) {
    if (normalizeRootKey(k) === norm) return v;
  }
  return undefined;
}

function resolveSidebarSummary(
  rootPath: string,
  summaryMap: Record<string, ProjectWikiSummary>,
  spaces?: ProjectSpacesConfig,
): ProjectWikiSummary | undefined {
  const roots = [rootPath];
  const seen = new Set<string>([normalizeRootKey(rootPath)]);
  if (spaces) {
    for (const c of spaces.composites) {
      const n = normalizeRootKey(c.rootPath);
      if (!seen.has(n)) {
        seen.add(n);
        roots.push(c.rootPath);
      }
    }
    for (const f of spaces.folders) {
      const n = normalizeRootKey(f.path);
      if (!seen.has(n)) {
        seen.add(n);
        roots.push(f.path);
      }
    }
  }
  const items = roots
    .map((r) => summaryMap[r])
    .filter((s): s is ProjectWikiSummary => Boolean(s));
  if (items.length === 0) return undefined;
  if (items.length === 1) return items[0];
  const gen = items.find((s) => Boolean(s.generating));
  let total = 0;
  let fresh = 0;
  let stale = 0;
  let unknown = 0;
  let invalid = 0;
  let initialized = false;
  let exists = false;
  for (const s of items) {
    if (s.exists) exists = true;
    if (s.initialized) initialized = true;
    total += s.counts.total;
    fresh += s.counts.fresh;
    stale += s.counts.stale;
    unknown += s.counts.unknown;
    invalid += s.counts.invalid;
  }
  return {
    rootPath,
    exists,
    initialized,
    counts: { total, fresh, stale, unknown, invalid },
    plan: null,
    updatedAt: null,
    error: items[0].error ?? null,
    generating: Boolean(gen),
    generatingLanguage: gen?.generatingLanguage ?? null,
    generatingStage: gen?.generatingStage,
    generatingCompleted: gen?.generatingCompleted ?? 0,
    generatingTotal: gen?.generatingTotal ?? 0,
  };
}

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
  projectSpaces,
  ignoredSet,
  openScreen,
}: {
  projectRef: ProjectRef;
  activeWorkspaceKey: string | null;
  theme: PluginTheme;
  navigation: PluginSidebarViewProps["navigation"];
  dismiss(): void;
  summaryMap: Record<string, ProjectWikiSummary>;
  projectSpaces: Record<string, ProjectSpacesConfig> | undefined;
  ignoredSet: Set<string>;
  openScreen(input: PluginOpenScreenInput): void;
}) {
  const { tr } = useUiLocale();
  const project = useProject(projectRef);
  const workspaces = useWorkspaces({
    where: (ws) => ws.project.key === projectRef.key && !ws.background,
    orderBy: ["lastPromptAt", "desc"],
  });
  const [collapsed, setCollapsed] = useState(false);

  if (!project) return null;

  const isIgnored = ignoredSet.has(normalizeRootKey(project.rootPath));
  const spaces = getSpacesForRoot(projectSpaces, project.rootPath);
  const summary = isIgnored
    ? undefined
    : resolveSidebarSummary(project.rootPath, summaryMap, spaces);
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

        {/* Project-level Wiki icon button (hidden when workspace is ignored) */}
        {!isIgnored && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr(`打开 ${project.displayName} 项目 Wiki`, `Open ${project.displayName} Wiki`)}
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
                  : tr("生成中", "Generating")}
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
        )}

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
    const { tr } = useUiLocale();
    const projectRefs = useProjects({ orderBy: "displayName" });
    const [knownRoots, setKnownRoots] = useState<string[]>([]);
    const fetchSummaries = useRpc(wikiProjectsSummaryRpc);
    const fetchRegistry = useRpc(wikiRegistryGetRpc);

    const registryQuery = useQuery({
      queryKey: ["repowiki", "registry"],
      queryFn: () => fetchRegistry({}),
      staleTime: 5_000,
    });
    const registry = registryQuery.data;

    const ignoredSet = useMemo(
      () => new Set((registry?.ignoredWorkspaces ?? []).map(normalizeRootKey)),
      [registry?.ignoredWorkspaces],
    );

    const customProjects = useMemo(() => {
      const paseoNorms = new Set(knownRoots.map(normalizeRootKey));
      return (registry?.customProjects ?? []).filter((cp) => {
        const norm = normalizeRootKey(cp.rootPath);
        return !paseoNorms.has(norm) && !ignoredSet.has(norm);
      });
    }, [knownRoots, registry?.customProjects, ignoredSet]);

    const sortedRoots = useMemo(() => {
      const set = new Set<string>();
      for (const root of knownRoots) {
        if (!ignoredSet.has(normalizeRootKey(root))) {
          set.add(root);
        }
      }
      for (const cp of registry?.customProjects ?? []) {
        if (!ignoredSet.has(normalizeRootKey(cp.rootPath))) {
          set.add(cp.rootPath);
        }
      }
      for (const [projRoot, spaces] of Object.entries(
        registry?.projectSpaces ?? {},
      )) {
        if (ignoredSet.has(normalizeRootKey(projRoot))) continue;
        for (const c of spaces.composites) {
          if (!ignoredSet.has(normalizeRootKey(c.rootPath))) {
            set.add(c.rootPath);
          }
        }
        for (const f of spaces.folders) {
          if (!ignoredSet.has(normalizeRootKey(f.path))) {
            set.add(f.path);
          }
        }
      }
      return [...set].sort();
    }, [knownRoots, registry, ignoredSet]);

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
          {projectRefs.length === 0 && customProjects.length === 0 ? (
            <View style={{ padding: 16, gap: 6 }}>
              <Text style={{ fontSize: 13, color: theme.colors.foregroundMuted }}>
                {tr("暂无项目", "No projects yet")}
              </Text>
            </View>
          ) : (
            <>
              {projectRefs.map((projectRef) => (
                <SidebarProjectGroup
                  key={projectRef.key}
                  projectRef={projectRef}
                  activeWorkspaceKey={active.workspace?.key ?? null}
                  theme={theme}
                  navigation={navigation}
                  dismiss={dismiss}
                  summaryMap={summaryMap}
                  projectSpaces={registry?.projectSpaces}
                  ignoredSet={ignoredSet}
                  openScreen={openScreen}
                />
              ))}

              {customProjects.length > 0 && (
                <View style={{ marginTop: 8, gap: 2 }}>
                  <Text
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      fontSize: 11,
                      fontWeight: "600",
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tr("自定义 Wiki 项目", "Custom Wiki Projects")}
                  </Text>
                  {customProjects.map((cp) => {
                    const spaces = getSpacesForRoot(
                      registry?.projectSpaces,
                      cp.rootPath,
                    );
                    const summary = resolveSidebarSummary(
                      cp.rootPath,
                      summaryMap,
                      spaces,
                    );
                    const generating = Boolean(summary?.generating);
                    const initialized = Boolean(summary?.initialized);
                    const iconColor = generating
                      ? theme.colors.accent
                      : !initialized
                        ? theme.colors.foregroundMuted
                        : summary!.counts.invalid > 0
                          ? theme.colors.statusDanger
                          : summary!.counts.stale > 0
                            ? theme.colors.statusWarning
                            : theme.colors.statusSuccess;

                    return (
                      <Pressable
                        key={cp.id}
                        accessibilityRole="button"
                        accessibilityLabel={tr(`打开 ${cp.name} 项目 Wiki`, `Open ${cp.name} Wiki`)}
                        onPress={() => {
                          openScreen({
                            screenId: "wiki",
                            params: {
                              rootPath: cp.rootPath,
                              projectName: cp.name,
                            },
                          });
                          dismiss();
                        }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 7,
                          gap: 6,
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
                          <Icon
                            name="Folder"
                            size={14}
                            color={theme.colors.foregroundMuted}
                          />
                          <Text
                            numberOfLines={1}
                            style={{
                              flex: 1,
                              fontSize: 13,
                              fontWeight: "500",
                              color: theme.colors.foreground,
                            }}
                          >
                            {cp.name}
                          </Text>
                        </View>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 3,
                            paddingHorizontal: 5,
                            paddingVertical: 2,
                            borderRadius: 6,
                            backgroundColor:
                              generating || initialized
                                ? theme.colors.surface2
                                : "transparent",
                          }}
                        >
                          <Icon
                            name={generating ? "Loader" : "BookOpen"}
                            size={12}
                            color={iconColor}
                          />
                          {generating ? (
                            <Text
                              style={{
                                fontSize: 10,
                                fontWeight: "600",
                                color: iconColor,
                              }}
                            >
                              {(summary?.generatingTotal ?? 0) > 0
                                ? `${summary?.generatingCompleted ?? 0}/${summary?.generatingTotal}`
                                : tr("生成中", "Generating")}
                            </Text>
                          ) : (
                            initialized && (
                              <Text
                                style={{
                                  fontSize: 10,
                                  fontWeight: "600",
                                  color: iconColor,
                                }}
                              >
                                {summary!.counts.total}
                              </Text>
                            )
                          )}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </>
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
            {tr("Wiki Provider 设置", "Wiki Provider Settings")}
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

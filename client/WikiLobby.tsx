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
import { type LayoutChangeEvent, Pressable, Text, View } from "react-native";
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
import {
  chunkLobbyRows,
  getLobbyGridColumns,
  LOBBY_CONTENT_MAX_WIDTH,
  LOBBY_GRID_GAP,
} from "./lobbyLayout";
import {
  createModalPalette,
  getModalInputStyle,
  withAlpha,
} from "./modalTheme";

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

function HeaderActionButton({
  theme,
  label,
  accessibilityLabel,
  icon,
  variant = "secondary",
  compact,
  disabled,
  onPress,
}: {
  theme: PluginTheme;
  label?: string;
  accessibilityLabel: string;
  icon: "RefreshCw" | "Loader" | "FolderPlus" | "Settings";
  variant?: "primary" | "secondary";
  compact?: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const [hovered, setHovered] = useState(false);
  const isPrimary = variant === "primary";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        height: 32,
        minWidth: 32,
        paddingHorizontal: label && !compact ? 11 : 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: isPrimary
          ? withAlpha(theme.colors.accent, hovered || pressed ? 0.42 : 0.26)
          : hovered || pressed
            ? withAlpha(theme.colors.foreground, 0.16)
            : theme.colors.border,
        backgroundColor: isPrimary
          ? withAlpha(theme.colors.accent, hovered || pressed ? 0.2 : 0.13)
          : hovered || pressed
            ? theme.colors.surface2
            : theme.colors.surface1,
        opacity: disabled ? 0.55 : 1,
      })}
    >
      <Icon
        name={icon}
        size={14}
        color={
          isPrimary
            ? theme.colors.accent
            : hovered
              ? theme.colors.foreground
              : theme.colors.foregroundMuted
        }
      />
      {label && !compact && (
        <Text
          numberOfLines={1}
          style={{
            fontSize: 12,
            fontWeight: isPrimary ? "600" : "500",
            color: isPrimary ? theme.colors.accent : theme.colors.foreground,
          }}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

function FilterTabButton({
  theme,
  label,
  count,
  accessibilityLabel,
  active,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  count: number;
  accessibilityLabel: string;
  active: boolean;
  onPress(): void;
}) {
  const [hovered, setHovered] = useState(false);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 30,
        paddingHorizontal: 10,
        borderRadius: 7,
        backgroundColor: active
          ? withAlpha(theme.colors.foreground, 0.09)
          : hovered || pressed
            ? withAlpha(theme.colors.foreground, 0.045)
            : "transparent",
      })}
    >
      <Text
        style={{
          fontSize: 12.5,
          fontWeight: active ? "600" : "500",
          color: active
            ? theme.colors.foreground
            : hovered
              ? theme.colors.foreground
              : theme.colors.foregroundMuted,
        }}
      >
        {label}
      </Text>
      <Text
        style={{
          fontSize: 11.5,
          fontWeight: active ? "600" : "400",
          color: active
            ? theme.colors.foreground
            : theme.colors.foregroundMuted,
          opacity: active ? 0.68 : 0.62,
        }}
      >
        {count}
      </Text>
    </Pressable>
  );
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
  showTopDivider,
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
  showTopDivider?: boolean;
  onPress(): void;
  onRemoveCustom?(): void;
  onToggleIgnore?(): void;
  onManualPush?(): void;
}) {
  const { locale, tr } = useUiLocale();
  const [cardHovered, setCardHovered] = useState(false);
  const [ignoreHovered, setIgnoreHovered] = useState(false);
  const [pushHovered, setPushHovered] = useState(false);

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
          ? tr(
              `生成中 ${genCompleted}/${genTotal}`,
              `Generating ${genCompleted}/${genTotal}`,
            )
          : tr("生成中", "Generating")
      : !generated
        ? tr("未生成", "Not generated")
        : needsUpdate
          ? tr("待更新", "Needs update")
          : tr("已生成", "Generated");

  const statusTone = useMemo(() => {
    if (isIgnored) {
      return {
        fg: theme.colors.foregroundMuted,
        bg: withAlpha(theme.colors.foreground, 0.055),
        dot: theme.colors.foregroundMuted,
        hollowDot: true,
        accented: false,
      };
    }
    if (generating) {
      return {
        fg: theme.colors.accent,
        bg: withAlpha(theme.colors.accent, 0.13),
        dot: theme.colors.accent,
        hollowDot: false,
        accented: true,
      };
    }
    if (!generated) {
      return {
        fg: theme.colors.foregroundMuted,
        bg: withAlpha(theme.colors.foreground, 0.055),
        dot: theme.colors.foregroundMuted,
        hollowDot: true,
        accented: false,
      };
    }
    if (invalid > 0) {
      return {
        fg: theme.colors.statusDanger,
        bg: withAlpha(theme.colors.statusDanger, 0.13),
        dot: theme.colors.statusDanger,
        hollowDot: false,
        accented: true,
      };
    }
    if (stale > 0) {
      return {
        fg: theme.colors.statusWarning,
        bg: withAlpha(theme.colors.statusWarning, 0.13),
        dot: theme.colors.statusWarning,
        hollowDot: false,
        accented: true,
      };
    }
    return {
      fg: theme.colors.statusSuccess,
      bg: withAlpha(theme.colors.statusSuccess, 0.13),
      dot: theme.colors.statusSuccess,
      hollowDot: false,
      accented: true,
    };
  }, [isIgnored, generating, generated, invalid, stale, theme]);

  const initialized = generated;
  const isListRow = viewMode === "list" && !compact;
  const pendingSyncCount = summary?.plan
    ? summary.plan.missing + summary.plan.stale + summary.plan.drifted
    : 0;
  const hasSubSpaces = subSpaceCount > 0 || compositeCount > 0;
  const subSpaceBadgeText = tr(
    `含 ${Math.max(subSpaceCount, compositeCount)} 个子空间`,
    `${Math.max(subSpaceCount, compositeCount)} sub-spaces`,
  );

  const showHoverInitCta =
    !isIgnored && !generating && !initialized && !dateText && cardHovered;

  const footerMetaText = isIgnored
    ? tr("不参与扫描与智能体引用", "Excluded from Wiki & citations")
    : generating
      ? genLangLabel
        ? tr(`${genLangLabel} · 正在生成`, `${genLangLabel} · Generating`)
        : tr("正在生成中...", "Generating...")
      : dateText
        ? tr(`更新于 ${dateText}`, `Updated ${dateText}`)
        : initialized
          ? tr("已就绪", "Ready")
          : showHoverInitCta
            ? tr("初始化 →", "Initialize →")
            : tr("未初始化", "Not initialized");

  const cardBorderColor = generating
    ? cardHovered
      ? theme.colors.accent
      : withAlpha(theme.colors.accent, 0.45)
    : cardHovered
      ? statusTone.accented
        ? withAlpha(statusTone.dot, 0.38)
        : withAlpha(theme.colors.foreground, 0.15)
      : theme.colors.border;

  const iconBoxStyle = {
    width: isListRow ? 32 : 36,
    height: isListRow ? 32 : 36,
    borderRadius: isListRow ? 8 : 9,
    backgroundColor: statusTone.accented
      ? statusTone.bg
      : withAlpha(theme.colors.foreground, 0.055),
    alignItems: "center" as const,
    justifyContent: "center" as const,
    flexShrink: 0,
  };

  const iconName = isIgnored
    ? "EyeOff"
    : generating
      ? "Loader"
      : initialized
        ? "BookOpen"
        : "Folder";

  const iconColor = statusTone.accented
    ? statusTone.fg
    : theme.colors.foregroundMuted;

  const customTag = project.isCustom ? (
    <View
      style={{
        paddingHorizontal: 5.5,
        paddingVertical: 1.5,
        borderRadius: 5,
        backgroundColor: withAlpha(theme.colors.foreground, 0.07),
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          fontSize: 10,
          fontWeight: "500",
          color: theme.colors.foregroundMuted,
        }}
      >
        {tr("自定义", "Custom")}
      </Text>
    </View>
  ) : null;

  const subSpaceChip = hasSubSpaces ? (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 3.5,
        paddingHorizontal: 6,
        paddingVertical: 1.5,
        borderRadius: 5,
        backgroundColor: withAlpha(theme.colors.accent, 0.11),
        flexShrink: 0,
      }}
    >
      <Icon
        name={compositeCount > 0 ? "Layers" : "GitBranch"}
        size={10}
        color={theme.colors.accent}
      />
      <Text
        numberOfLines={1}
        style={{
          fontSize: 10.5,
          fontWeight: "500",
          color: theme.colors.foregroundMuted,
        }}
      >
        {subSpaceBadgeText}
      </Text>
    </View>
  ) : null;

  const statusIndicator = statusTone.accented ? (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 7.5,
        paddingVertical: 2.5,
        borderRadius: 6,
        backgroundColor: statusTone.bg,
        flexShrink: 0,
      }}
    >
      {generating ? (
        <Icon name="Loader" size={11} color={statusTone.fg} />
      ) : (
        <View
          style={{
            width: 5.5,
            height: 5.5,
            borderRadius: 3,
            backgroundColor: statusTone.dot,
          }}
        />
      )}
      <Text
        numberOfLines={1}
        style={{
          fontSize: 11.5,
          fontWeight: "600",
          color: statusTone.fg,
        }}
      >
        {badgeLabel}
      </Text>
    </View>
  ) : (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5.5,
        paddingVertical: 2.5,
        flexShrink: 0,
      }}
    >
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          borderWidth: 1.3,
          borderColor: theme.colors.foregroundMuted,
          opacity: 0.55,
        }}
      />
      <Text
        numberOfLines={1}
        style={{
          fontSize: 11.5,
          fontWeight: "500",
          color: theme.colors.foregroundMuted,
          opacity: 0.8,
        }}
      >
        {badgeLabel}
      </Text>
    </View>
  );

  const pushButton =
    !isIgnored && initialized && onManualPush ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tr(
          `手动推送 ${project.displayName} 到 GitHub Pages`,
          `Publish ${project.displayName} to GitHub Pages`,
        )}
        disabled={isPublishing}
        onHoverIn={() => setPushHovered(true)}
        onHoverOut={() => setPushHovered(false)}
        onPress={(e) => {
          e.stopPropagation?.();
          onManualPush();
        }}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 7.5,
          paddingVertical: 2.5,
          borderRadius: 6,
          backgroundColor:
            pushHovered || pressed
              ? withAlpha(theme.colors.accent, 0.16)
              : withAlpha(theme.colors.foreground, 0.06),
          opacity: isPublishing ? 0.6 : 1,
          flexShrink: 0,
        })}
      >
        <Icon
          name={isPublishing ? "Loader" : "UploadCloud"}
          size={11}
          color={
            pushHovered
              ? theme.colors.accent
              : theme.colors.foregroundMuted
          }
        />
        <Text
          numberOfLines={1}
          style={{
            fontSize: 11.5,
            fontWeight: "500",
            color: pushHovered
              ? theme.colors.accent
              : theme.colors.foreground,
          }}
        >
          {isPublishing ? tr("推送中", "Pushing") : tr("推送", "Push")}
        </Text>
      </Pressable>
    ) : null;

  const ignoreAction = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        flexShrink: 0,
      }}
    >
      {project.isCustom && onRemoveCustom && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr(
            `从大厅移除 ${project.displayName}`,
            `Remove ${project.displayName} from lobby`,
          )}
          onPress={(e) => {
            e.stopPropagation?.();
            onRemoveCustom();
          }}
          style={({ pressed }) => ({
            padding: 4,
            borderRadius: 6,
            backgroundColor: pressed
              ? withAlpha(theme.colors.foreground, 0.08)
              : "transparent",
            opacity: cardHovered ? 0.85 : 0.45,
          })}
        >
          <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
        </Pressable>
      )}
      {onToggleIgnore && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            isIgnored
              ? tr(
                  `恢复 ${project.displayName}`,
                  `Restore ${project.displayName}`,
                )
              : tr(
                  `忽略 ${project.displayName}`,
                  `Ignore ${project.displayName}`,
                )
          }
          disabled={isIgnorePending}
          onHoverIn={() => setIgnoreHovered(true)}
          onHoverOut={() => setIgnoreHovered(false)}
          onPress={(e) => {
            e.stopPropagation?.();
            onToggleIgnore();
          }}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 3.5,
            paddingHorizontal: 6,
            paddingVertical: 2.5,
            borderRadius: 6,
            backgroundColor: isIgnored
              ? withAlpha(theme.colors.accent, ignoreHovered || pressed ? 0.22 : 0.14)
              : ignoreHovered || pressed
                ? withAlpha(theme.colors.foreground, 0.09)
                : "transparent",
            opacity: isIgnorePending
              ? 0.45
              : isIgnored || ignoreHovered || pressed
                ? 1
                : cardHovered
                  ? 0.78
                  : 0.36,
          })}
        >
          <Icon
            name={isIgnored ? "Eye" : "EyeOff"}
            size={11}
            color={
              isIgnored
                ? theme.colors.accent
                : ignoreHovered
                  ? theme.colors.foreground
                  : theme.colors.foregroundMuted
            }
          />
          <Text
            numberOfLines={1}
            style={{
              fontSize: 11,
              fontWeight: isIgnored ? "600" : "500",
              color: isIgnored
                ? theme.colors.accent
                : ignoreHovered
                  ? theme.colors.foreground
                  : theme.colors.foregroundMuted,
            }}
          >
            {isIgnored ? tr("恢复", "Restore") : tr("忽略", "Ignore")}
          </Text>
        </Pressable>
      )}
    </View>
  );

  const metadataRow = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        minHeight: 18,
      }}
    >
      {isIgnored ? (
        <Text
          numberOfLines={1}
          ellipsizeMode="middle"
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11.5,
            color: theme.colors.foregroundMuted,
            opacity: 0.8,
            fontFamily: "monospace",
          }}
        >
          {project.rootPath}
        </Text>
      ) : initialized ? (
        <>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              flexShrink: 0,
            }}
          >
            <Icon
              name="FileText"
              size={11.5}
              color={theme.colors.foregroundMuted}
            />
            <Text
              style={{
                fontSize: 12,
                color: theme.colors.foregroundMuted,
              }}
            >
              {tr(`${total} 篇文档`, `${total} docs`)}
            </Text>
          </View>
          {pendingSyncCount > 0 && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3.5,
                flexShrink: 0,
              }}
            >
              <Icon
                name="RefreshCw"
                size={11}
                color={theme.colors.statusWarning}
              />
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11.5,
                  color: theme.colors.statusWarning,
                }}
              >
                {pendingSyncCount} {tr("待同步", "to sync")}
              </Text>
            </View>
          )}
          {subSpaceChip}
        </>
      ) : (
        <>
          {subSpaceChip}
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12,
              color: theme.colors.foregroundMuted,
              opacity: 0.72,
            }}
          >
            {tr(
              "点击初始化或扫描子目录 Wiki",
              "Click to initialize or scan sub-repos",
            )}
          </Text>
        </>
      )}
    </View>
  );

  if (isListRow) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tr(
          `打开 ${project.displayName} Repo Wiki`,
          `Open ${project.displayName} Repo Wiki`,
        )}
        onHoverIn={() => setCardHovered(true)}
        onHoverOut={() => setCardHovered(false)}
        onPress={onPress}
        style={({ pressed }) => ({
          width: "100%",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          paddingHorizontal: 14,
          paddingVertical: 11,
          borderTopWidth: showTopDivider ? 1 : 0,
          borderTopColor: theme.colors.border,
          backgroundColor:
            pressed || cardHovered
              ? theme.colors.surface2
              : theme.colors.surface1,
          opacity: isIgnored ? 0.84 : 1,
        })}
      >
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <View style={iconBoxStyle}>
            <Icon name={iconName} size={15} color={iconColor} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2.5 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
              }}
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{
                  flexShrink: 1,
                  fontSize: 13.5,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {project.displayName}
              </Text>
              {customTag}
            </View>
            {metadataRow}
          </View>
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            flexShrink: 0,
          }}
        >
          {statusIndicator}
          {pushButton}
          <Text
            numberOfLines={1}
            style={{
              minWidth: 122,
              textAlign: "right",
              fontSize: 11.5,
              fontWeight: showHoverInitCta ? "500" : "400",
              color:
                (!isIgnored && generating) || showHoverInitCta
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted,
              opacity:
                (!isIgnored && generating) || showHoverInitCta
                  ? 1
                  : dateText || initialized || isIgnored
                    ? 0.72
                    : 0.48,
            }}
          >
            {footerMetaText}
          </Text>
          {ignoreAction}
        </View>
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tr(
        `打开 ${project.displayName} Repo Wiki`,
        `Open ${project.displayName} Repo Wiki`,
      )}
      onHoverIn={() => setCardHovered(true)}
      onHoverOut={() => setCardHovered(false)}
      onPress={onPress}
      style={({ pressed }) => ({
        flexGrow: 1,
        minHeight: 106,
        justifyContent: "space-between",
        paddingHorizontal: 16,
        paddingVertical: 15,
        borderRadius: 11,
        borderWidth: 1,
        borderColor: cardBorderColor,
        backgroundColor:
          pressed || cardHovered
            ? theme.colors.surface2
            : theme.colors.surface1,
        opacity: isIgnored ? 0.84 : 1,
        gap: 14,
      })}
    >
      {/* Top Section: Top-aligned Icon + Title/Actions + Single-line Metadata */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 12,
        }}
      >
        <View style={iconBoxStyle}>
          <Icon name={iconName} size={16} color={iconColor} />
        </View>

        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              minHeight: 20,
            }}
          >
            <View
              style={{
                flex: 1,
                minWidth: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{
                  flexShrink: 1,
                  fontSize: 14,
                  fontWeight: "600",
                  lineHeight: 20,
                  color: theme.colors.foreground,
                }}
              >
                {project.displayName}
              </Text>
              {customTag}
            </View>
            {ignoreAction}
          </View>

          {metadataRow}
        </View>
      </View>

      {/* Bottom Footer: Clean open baseline, uniform height across rows */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          minHeight: 24,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            flexShrink: 0,
          }}
        >
          {statusIndicator}
          {pushButton}
        </View>

        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            minWidth: 0,
            textAlign: "right",
            fontSize: 11.5,
            fontWeight: showHoverInitCta ? "500" : "400",
            color:
              (!isIgnored && generating) || showHoverInitCta
                ? theme.colors.accent
                : theme.colors.foregroundMuted,
            opacity:
              (!isIgnored && generating) || showHoverInitCta
                ? 1
                : dateText || initialized || isIgnored
                  ? 0.72
                  : 0.48,
          }}
        >
          {footerMetaText}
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
  const [searchFocused, setSearchFocused] = useState(false);
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [gridWidth, setGridWidth] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [publishingRoot, setPublishingRoot] = useState<string | null>(null);
  const [ignoringRoot, setIgnoringRoot] = useState<string | null>(null);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [installConfirmOpen, setInstallConfirmOpen] = useState(false);
  const [dismissedUpgradeTag, setDismissedUpgradeTag] = useState<string | null>(null);
  const [customPathsInput, setCustomPathsInput] = useState("");
  const [customNameInput, setCustomNameInput] = useState("");
  const [pathsFocused, setPathsFocused] = useState(false);
  const [nameFocused, setNameFocused] = useState(false);

  const palette = useMemo(() => createModalPalette(theme), [theme]);
  const horizontalPadding = compact ? 16 : 36;

  const handleGridLayout = useCallback((e: LayoutChangeEvent) => {
    const next = Math.round(e.nativeEvent.layout.width);
    if (next > 0) {
      setGridWidth((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
    }
  }, []);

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

  const isListView = viewMode === "list" && !compact;
  const gridColumns = useMemo(
    () => getLobbyGridColumns(gridWidth, compact),
    [gridWidth, compact],
  );
  const gridRows = useMemo(
    () => chunkLobbyRows(filteredProjects, gridColumns),
    [filteredProjects, gridColumns],
  );

  const filterTabs = useMemo(
    () => [
      {
        key: "all" as const,
        shortLabel: tr("全部", "All"),
        count: counts.all,
        label: tr(`全部 (${counts.all})`, `All (${counts.all})`),
      },
      {
        key: "generated" as const,
        shortLabel: tr("已生成", "Generated"),
        count: counts.generated,
        label: tr(`已生成 (${counts.generated})`, `Generated (${counts.generated})`),
      },
      {
        key: "ungenerated" as const,
        shortLabel: tr("未生成", "Not generated"),
        count: counts.ungenerated,
        label: tr(
          `未生成 (${counts.ungenerated})`,
          `Not generated (${counts.ungenerated})`,
        ),
      },
      ...(counts.ignored > 0 || filterMode === "ignored"
        ? [
            {
              key: "ignored" as const,
              shortLabel: tr("已忽略", "Ignored"),
              count: counts.ignored,
              label: tr(
                `已忽略 (${counts.ignored})`,
                `Ignored (${counts.ignored})`,
              ),
            },
          ]
        : []),
    ],
    [counts, filterMode, tr],
  );

  const renderProjectCard = (project: ProjectMeta, showTopDivider?: boolean) => {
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
        showTopDivider={showTopDivider}
        isPublishing={
          publishPagesMutation.isPending && publishingRoot === project.rootPath
        }
        isIgnorePending={
          toggleIgnoredMutation.isPending && ignoringRoot === project.rootPath
        }
        onPress={() => onSelectProject(project.rootPath, project.displayName)}
        onRemoveCustom={
          project.isCustom && project.customId
            ? () => removeCustomProjectMutation.mutate(project.customId!)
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
  };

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

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: horizontalPadding,
          paddingTop: compact ? 18 : 28,
          paddingBottom: 48,
          maxWidth: LOBBY_CONTENT_MAX_WIDTH,
          width: "100%",
          alignSelf: "center",
          gap: 18,
        }}
      >
        {/* Unified Page Header: Identity on Left, Primary Actions on Right */}
        <View style={{ gap: 12 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: compact ? "flex-start" : "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <View style={{ flex: 1, minWidth: 200, gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 9,
                }}
              >
                <View
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    backgroundColor: withAlpha(theme.colors.statusSuccess, 0.14),
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon
                    name="BookOpen"
                    size={15}
                    color={theme.colors.statusSuccess}
                  />
                </View>
                <Text
                  style={{
                    fontSize: compact ? 19 : 21,
                    fontWeight: "700",
                    letterSpacing: -0.3,
                    color: theme.colors.foreground,
                  }}
                >
                  Repo Wiki
                </Text>
              </View>
              <Text
                style={{
                  fontSize: 13,
                  lineHeight: 18,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr(
                  "将代码转化为涵盖技术栈与架构的知识库",
                  "Turn your codebase into structured architecture & module docs",
                )}
              </Text>
            </View>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                flexShrink: 0,
              }}
            >
              <HeaderActionButton
                theme={theme}
                icon={
                  isRefreshing || summariesQuery.isFetching
                    ? "Loader"
                    : "RefreshCw"
                }
                label={isRefreshing ? tr("刷新中...", "Refreshing...") : undefined}
                accessibilityLabel={tr("刷新项目列表", "Refresh project list")}
                disabled={isRefreshing || summariesQuery.isFetching}
                compact={compact}
                onPress={() => void handleRefresh()}
              />
              <HeaderActionButton
                theme={theme}
                variant="primary"
                icon="FolderPlus"
                label={tr("添加项目目录", "Add Folder")}
                accessibilityLabel={tr("添加项目目录", "Add Project Folder")}
                compact={compact}
                onPress={() => setAddProjectOpen(true)}
              />
              <HeaderActionButton
                theme={theme}
                icon="Settings"
                label={tr("Provider 设置", "Provider Settings")}
                accessibilityLabel={tr("Provider 设置", "Provider Settings")}
                compact={compact}
                onPress={onOpenSettings}
              />
            </View>
          </View>

          {rwikiMissing && (
            <View
              style={{
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: withAlpha(theme.colors.statusWarning, 0.28),
                backgroundColor: palette.warningSoftBg,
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
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 18,
                  color: theme.colors.foregroundMuted,
                }}
              >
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
                        ? tr(
                            `一键安装 ${rwikiStatus.latestTag}`,
                            `Install ${rwikiStatus.latestTag}`,
                          )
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
                    backgroundColor: theme.colors.surface1,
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
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: withAlpha(theme.colors.statusSuccess, 0.28),
                backgroundColor: palette.successSoftBg,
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
                      : tr(
                          `一键升级至 ${rwikiStatus.latestTag}`,
                          `Upgrade to ${rwikiStatus.latestTag}`,
                        )}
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
                    backgroundColor: theme.colors.surface1,
                  }}
                >
                  <Text
                    style={{ fontSize: 12.5, color: theme.colors.foregroundMuted }}
                  >
                    {tr("稍后", "Later")}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>

        {/* Control Bar: Borderless Filter Tabs + Search + View Switcher */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 10,
            paddingBottom: 14,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 4,
            }}
          >
            {filterTabs.map((tab) => (
              <FilterTabButton
                key={tab.key}
                theme={theme}
                label={tab.shortLabel}
                count={tab.count}
                accessibilityLabel={tab.label}
                active={filterMode === tab.key}
                onPress={() => setFilterMode(tab.key)}
              />
            ))}
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              width: compact ? "100%" : undefined,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                paddingHorizontal: 10,
                height: 30,
                flex: compact ? 1 : undefined,
                width: compact ? undefined : 230,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: searchFocused
                  ? withAlpha(theme.colors.accent, 0.5)
                  : theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Icon
                name="Search"
                size={13}
                color={
                  searchFocused
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted
                }
              />
              <TextInput
                value={searchText}
                onChangeText={setSearchText}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                placeholder={tr(
                  "搜索 Repo Wiki 项目",
                  "Search Repo Wiki projects",
                )}
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  flex: 1,
                  minWidth: 0,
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
                  style={{ padding: 2 }}
                >
                  <Icon
                    name="X"
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              )}
            </View>

            {!compact && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  height: 30,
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
                    {
                      mode: "grid",
                      icon: "LayoutGrid",
                      label: tr("网格视图", "Grid view"),
                    },
                    {
                      mode: "list",
                      icon: "List",
                      label: tr("列表视图", "List view"),
                    },
                  ] as const
                ).map((item) => {
                  const active = viewMode === item.mode;
                  return (
                    <Pressable
                      key={item.mode}
                      accessibilityRole="button"
                      accessibilityLabel={item.label}
                      onPress={() => setViewMode(item.mode)}
                      style={({ pressed }) => ({
                        width: 28,
                        height: 24,
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: 6,
                        backgroundColor: active
                          ? theme.colors.surface2
                          : pressed
                            ? withAlpha(theme.colors.foreground, 0.05)
                            : "transparent",
                      })}
                    >
                      <Icon
                        name={item.icon}
                        size={13.5}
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
        </View>

        {/* Project Cards */}
        {filterMode !== "ignored" &&
        summariesQuery.isLoading &&
        projects.length > 0 ? (
          <View style={{ paddingVertical: 32 }}>
            <Loading />
          </View>
        ) : filteredProjects.length === 0 ? (
          <View
            style={{
              padding: 36,
              borderRadius: 11,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              alignItems: "center",
              gap: 8,
            }}
          >
            <Icon
              name={filterMode === "ignored" ? "EyeOff" : "BookOpen"}
              size={24}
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
                  ? tr(
                      "当前 Paseo 还没有打开任何项目",
                      "No projects open in Paseo yet",
                    )
                  : projects.length === 0 && ignoredProjects.length > 0
                    ? tr(
                        "所有项目都已被忽略",
                        "All projects are currently ignored",
                      )
                    : tr(
                        "没有匹配的 Repo Wiki 项目",
                        "No matching Repo Wiki projects",
                      )}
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
        ) : isListView ? (
          <View
            style={{
              borderRadius: 11,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              overflow: "hidden",
            }}
          >
            {filteredProjects.map((project, idx) =>
              renderProjectCard(project, idx > 0),
            )}
          </View>
        ) : (
          <View
            onLayout={handleGridLayout}
            style={{ gap: LOBBY_GRID_GAP }}
          >
            {gridRows.map((row, rowIndex) => (
              <View
                key={`row-${rowIndex}-${row[0]?.key ?? rowIndex}`}
                style={{
                  flexDirection: "row",
                  alignItems: "stretch",
                  gap: LOBBY_GRID_GAP,
                }}
              >
                {/* Zero-padding/zero-border slots keep every column identical in width across full and partial rows */}
                {row.map((project) => (
                  <View
                    key={project.key}
                    style={{
                      flexGrow: 1,
                      flexShrink: 1,
                      flexBasis: 0,
                      minWidth: 0,
                    }}
                  >
                    {renderProjectCard(project)}
                  </View>
                ))}
                {row.length < gridColumns
                  ? Array.from({ length: gridColumns - row.length }).map(
                      (_, spacerIdx) => (
                        <View
                          key={`spacer-${rowIndex}-${spacerIdx}`}
                          style={{
                            flexGrow: 1,
                            flexShrink: 1,
                            flexBasis: 0,
                            minWidth: 0,
                          }}
                        />
                      ),
                    )
                  : null}
              </View>
            ))}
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
          <View style={{ gap: 14 }}>
            <Text
              style={{
                fontSize: 12.5,
                color: theme.colors.foregroundMuted,
                lineHeight: 19,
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
                {tr(
                  "项目目录路径（每行一个绝对路径）",
                  "Project directory paths (one absolute path per line)",
                )}
              </Text>
              <TextInput
                value={customPathsInput}
                onChangeText={setCustomPathsInput}
                onFocus={() => setPathsFocused(true)}
                onBlur={() => setPathsFocused(false)}
                multiline
                placeholder={
                  "/Users/you/projects/my-workspace\n/Users/you/projects/another-app"
                }
                placeholderTextColor={theme.colors.foregroundMuted}
                style={getModalInputStyle(theme, {
                  multiline: true,
                  mono: true,
                  focused: pathsFocused,
                  minHeight: 78,
                })}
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
                {tr(
                  "自定义显示名称（可选，仅单路径生效）",
                  "Custom display name (optional, single path only)",
                )}
              </Text>
              <TextInput
                value={customNameInput}
                onChangeText={setCustomNameInput}
                onFocus={() => setNameFocused(true)}
                onBlur={() => setNameFocused(false)}
                placeholder={tr(
                  "留空则默认使用目录名",
                  "Leave empty to use folder name",
                )}
                placeholderTextColor={theme.colors.foregroundMuted}
                style={getModalInputStyle(theme, {
                  focused: nameFocused,
                })}
              />
            </View>

            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                gap: 8,
                paddingTop: 6,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("取消", "Cancel")}
                onPress={() => setAddProjectOpen(false)}
                style={({ pressed }) => ({
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: pressed
                    ? theme.colors.surface2
                    : theme.colors.surface1,
                })}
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

import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type {
  WikiJobSnapshot,
  WikiProgressSnapshot,
  WikiRunLogEvent,
} from "../shared/rpc";
import {
  formatCompactTokens,
  formatDateTimeWithSeconds,
  formatDurationMs,
  formatTimeWithSeconds,
} from "./format";
import { useUiLocale } from "./i18n";
import {
  buildRunChatTimeline,
  formatRunLogEventRawLine,
  type RunAssistantTurnItem,
  type RunChatItem,
  type RunSystemBannerItem,
  type RunTaskPromptItem,
  type RunTaskResultItem,
} from "./runLogTimeline";

export interface WikiRunSummaryItem {
  id: string;
  command?: string;
  status?: string;
  startedAt?: string;
  finishedAt?: string;
  executor?: string;
  model?: string;
}

export interface WikiRunLogsPanelProps {
  theme: PluginTheme;
  compact: boolean;
  locale: string;
  activeJob: WikiJobSnapshot | null;
  progress: WikiProgressSnapshot | null;
  runs: WikiRunSummaryItem[];
  selectedRunId: string;
  onSelectRunId(runId: string): void;
  latestRunId?: string;
  events: WikiRunLogEvent[];
  totalEvents?: number;
  serverUtcOffsetMinutes?: number;
  rawFallbackLines: string[];
  isRefreshing: boolean;
  onRefresh(): void;
  onBack(): void;
  onOpenEntry(entryId: string): void;
}

function workerTint(workerId: string, theme: PluginTheme): string {
  const num = Number(workerId.replace(/[^0-9]/g, ""));
  if (Number.isFinite(num) && num > 0) {
    const palette = [
      theme.colors.accent,
      theme.colors.statusSuccess,
      theme.colors.statusWarning,
      theme.colors.statusDanger,
    ];
    return palette[(num - 1) % palette.length];
  }
  return theme.colors.accent;
}

function cacheRateColors(
  hitRate: number,
  theme: PluginTheme,
): { bg: string; fg: string; border: string } {
  if (hitRate >= 75) {
    return {
      bg: `${theme.colors.statusSuccess}1c`,
      fg: theme.colors.statusSuccess,
      border: `${theme.colors.statusSuccess}55`,
    };
  }
  if (hitRate >= 40) {
    return {
      bg: `${theme.colors.statusWarning}1c`,
      fg: theme.colors.statusWarning,
      border: `${theme.colors.statusWarning}55`,
    };
  }
  return {
    bg: theme.colors.surface2,
    fg: theme.colors.foregroundMuted,
    border: theme.colors.border,
  };
}

function shortTaskName(taskId: string): string {
  if (!taskId) return "";
  const parts = taskId.split("/");
  return parts[parts.length - 1] || taskId;
}

function runStatusLabel(
  status: string,
  tr: (zh: string, en: string) => string,
): string {
  switch (status) {
    case "running":
      return tr("运行中", "Running");
    case "completed":
    case "succeeded":
    case "ok":
      return tr("已完成", "Completed");
    case "failed":
      return tr("失败", "Failed");
    case "interrupted":
      return tr("已中断", "Interrupted");
    default:
      return status || tr("未知", "Unknown");
  }
}

function runStatusColor(status: string, theme: PluginTheme): string {
  switch (status) {
    case "running":
      return theme.colors.accent;
    case "completed":
    case "succeeded":
    case "ok":
      return theme.colors.statusSuccess;
    case "failed":
      return theme.colors.statusDanger;
    case "interrupted":
      return theme.colors.statusWarning;
    default:
      return theme.colors.foregroundMuted;
  }
}

export function WikiRunLogsPanel({
  theme,
  compact,
  locale,
  activeJob,
  progress,
  runs,
  selectedRunId,
  onSelectRunId,
  latestRunId,
  events,
  totalEvents,
  serverUtcOffsetMinutes,
  rawFallbackLines,
  isRefreshing,
  onRefresh,
  onBack,
  onOpenEntry,
}: WikiRunLogsPanelProps) {
  const { tr } = useUiLocale();
  const toast = useToast();
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  const [viewMode, setViewMode] = useState<"chat" | "raw">("chat");
  const [workerFilter, setWorkerFilter] = useState<string>("");
  const [showSystemDetails, setShowSystemDetails] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const autoScrolledKeyRef = useRef<string>("");

  const timeOffsetMinutes = serverUtcOffsetMinutes ?? 0;

  const timeline = useMemo(
    () =>
      buildRunChatTimeline(events, {
        workerFilter,
        showSystemDetails,
      }),
    [events, workerFilter, showSystemDetails],
  );

  const effectiveRunId =
    selectedRunId !== "latest"
      ? selectedRunId
      : latestRunId || timeline.runSummary.runId || runs[0]?.id || "";

  const activeRunMeta = useMemo(
    () => runs.find((r) => r.id === effectiveRunId) ?? null,
    [runs, effectiveRunId],
  );

  const effectiveStatus =
    timeline.runSummary.status ||
    activeRunMeta?.status ||
    (progress?.active && (!effectiveRunId || effectiveRunId === progress.runId)
      ? "running"
      : "");

  const isSelectedRunActive =
    effectiveStatus === "running" ||
    Boolean(
      progress?.active &&
        (selectedRunId === "latest" || effectiveRunId === progress.runId),
    );

  // Reset worker filter if the selected run no longer contains that worker.
  useEffect(() => {
    if (
      workerFilter &&
      timeline.workers.length > 0 &&
      !timeline.workers.some((w) => w.workerId === workerFilter)
    ) {
      setWorkerFilter("");
    }
  }, [workerFilter, timeline.workers]);

  // Reset expanded tools when switching runs.
  useEffect(() => {
    setExpandedTools({});
    setHistoryExpanded(false);
  }, [selectedRunId]);

  const rawLines = useMemo(() => {
    if (events.length > 0) {
      const filtered = workerFilter
        ? events.filter(
            (ev) => !ev.workerId || ev.workerId.toUpperCase() === workerFilter,
          )
        : events;
      return filtered.map((ev) =>
        formatRunLogEventRawLine(ev, timeOffsetMinutes),
      );
    }
    return rawFallbackLines;
  }, [events, workerFilter, rawFallbackLines, timeOffsetMinutes]);

  const jumpToLatest = () => {
    scrollRef.current?.scrollToEnd({ animated: true });
  };

  // Scroll to the bottom once per run load so users immediately see latest activity.
  useEffect(() => {
    if (events.length === 0 && rawLines.length === 0) return;
    const key = `${effectiveRunId}:${viewMode}`;
    if (autoScrolledKeyRef.current === key) return;
    autoScrolledKeyRef.current = key;
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: false });
    }, 80);
    return () => clearTimeout(timer);
  }, [effectiveRunId, viewMode, events.length, rawLines.length]);

  const handleCopyRaw = async () => {
    try {
      await copyText(rawLines.join("\n"));
      toast.show(tr("已复制运行日志", "Copied run logs"), {
        variant: "success",
      });
    } catch {
      toast.error(tr("复制失败，请手动选中复制", "Copy failed"));
    }
  };

  const toggleTools = (id: string) => {
    setExpandedTools((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const displayCacheHitRate =
    timeline.runSummary.cacheHitRate ??
    (selectedRunId === "latest" || effectiveRunId === progress?.runId
      ? progress?.cacheHitRate ?? null
      : null);

  const displayModel =
    timeline.runSummary.model || activeRunMeta?.model || progress?.model || "";

  const displayReasoning = timeline.runSummary.reasoningEffort || "";
  const displayStartIso =
    timeline.runSummary.startedAt || activeRunMeta?.startedAt || "";
  const displayOperation =
    timeline.runSummary.operation || activeRunMeta?.command || "run";

  const formatBannerChip = (chip: string): string => {
    if (chip.startsWith("planned:")) {
      return tr(`计划 ${chip.slice(8)} 项`, `${chip.slice(8)} planned`);
    }
    if (chip.startsWith("concurrency:")) {
      return tr(`并发 ${chip.slice(12)}`, `x${chip.slice(12)}`);
    }
    if (chip.startsWith("dur:")) {
      const d = formatDurationMs(Number(chip.slice(4)));
      return d || chip;
    }
    return chip;
  };

  const formatBannerTitle = (item: RunSystemBannerItem): string => {
    if (item.eventType === "run.started") {
      const op = item.title.includes(":") ? item.title.split(":")[1] : "";
      return op
        ? tr(`运行开始 · ${op}`, `Run started · ${op}`)
        : tr("运行开始", "Run started");
    }
    switch (item.eventType) {
      case "run.completed":
        return tr("运行完成", "Run completed");
      case "run.failed":
        return tr("运行失败", "Run failed");
      case "run.interrupted":
        return tr("运行已中断", "Run interrupted");
      case "log.gap":
        return tr("日志存在缺口", "Log gap detected");
      case "log.truncated":
        return tr("日志已截断", "Log truncated");
      case "budget.exhausted":
        return tr("预算已耗尽", "Budget exhausted");
      case "context.compacted":
        return tr("上下文已压缩", "Context compacted");
      case "context.epoch_reset":
        return tr("上下文纪元已重置", "Context epoch reset");
      default:
        return item.title;
    }
  };

  const renderWorkerBadge = (workerId: string) => {
    if (!workerId) return null;
    const tint = workerTint(workerId, theme);
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 6,
          paddingVertical: 1.5,
          borderRadius: 999,
          backgroundColor: `${tint}1c`,
          borderWidth: 1,
          borderColor: `${tint}55`,
        }}
      >
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: 3,
            backgroundColor: tint,
          }}
        />
        <Text
          style={{
            fontSize: 10.5,
            fontWeight: "600",
            color: tint,
            fontFamily: "monospace",
          }}
        >
          {workerId}
        </Text>
      </View>
    );
  };

  const renderSystemBanner = (item: RunSystemBannerItem) => {
    const toneColor =
      item.tone === "success"
        ? theme.colors.statusSuccess
        : item.tone === "danger"
          ? theme.colors.statusDanger
          : item.tone === "warning"
            ? theme.colors.statusWarning
            : theme.colors.foregroundMuted;
    const iconName =
      item.tone === "success"
        ? "CheckCircle2"
        : item.tone === "danger"
          ? "AlertCircle"
          : item.tone === "warning"
            ? "AlertTriangle"
            : "PlayCircle";
    const localTime = formatTimeWithSeconds(item.timestamp, timeOffsetMinutes);

    return (
      <View
        key={item.id}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          marginVertical: 6,
        }}
      >
        <View
          style={{
            flex: 1,
            height: 1,
            backgroundColor: theme.colors.border,
          }}
        />
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: 999,
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor:
              item.tone === "info" ? theme.colors.border : `${toneColor}55`,
            maxWidth: "88%",
          }}
        >
          <Icon name={iconName} size={12} color={toneColor} />
          <Text
            style={{
              fontSize: 11.5,
              fontWeight: "600",
              color:
                item.tone === "info" ? theme.colors.foreground : toneColor,
            }}
          >
            {formatBannerTitle(item)}
          </Text>
          {localTime ? (
            <Text
              style={{
                fontSize: 10.5,
                color: theme.colors.foregroundMuted,
                fontFamily: "monospace",
              }}
            >
              {localTime}
            </Text>
          ) : null}
          {item.metaChips.map((chip) => (
            <View
              key={chip}
              style={{
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {formatBannerChip(chip)}
              </Text>
            </View>
          ))}
          {item.detail ? (
            <Text
              style={{
                fontSize: 10.5,
                color: theme.colors.foregroundMuted,
              }}
            >
              {item.detail}
            </Text>
          ) : null}
        </View>
        <View
          style={{
            flex: 1,
            height: 1,
            backgroundColor: theme.colors.border,
          }}
        />
      </View>
    );
  };

  const renderTaskPrompt = (item: RunTaskPromptItem) => {
    const localTime = formatTimeWithSeconds(item.timestamp, timeOffsetMinutes);
    const statusLabel =
      item.status === "published"
        ? tr("已发布", "Published")
        : item.status === "completed"
          ? tr("已完成", "Completed")
          : item.status === "failed"
            ? tr("失败", "Failed")
            : item.status === "skipped"
              ? tr("已跳过", "Skipped")
              : tr("生成中", "Running");
    const statusColor =
      item.status === "published" || item.status === "completed"
        ? theme.colors.statusSuccess
        : item.status === "failed"
          ? theme.colors.statusDanger
          : item.status === "skipped"
            ? theme.colors.foregroundMuted
            : theme.colors.accent;

    return (
      <View
        key={item.id}
        style={{
          alignSelf: "flex-end",
          maxWidth: compact ? "94%" : "82%",
          borderRadius: 12,
          paddingHorizontal: 12,
          paddingVertical: 9,
          backgroundColor: `${theme.colors.accent}16`,
          borderWidth: 1,
          borderColor: `${theme.colors.accent}55`,
          gap: 5,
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
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {renderWorkerBadge(item.workerId)}
            <Text
              style={{
                fontSize: 11,
                fontWeight: "600",
                color: theme.colors.accent,
              }}
            >
              {tr("任务派发", "Task Assigned")}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: `${statusColor}1c`,
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "600",
                  color: statusColor,
                }}
              >
                {statusLabel}
              </Text>
            </View>
            {localTime ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {localTime}
              </Text>
            ) : null}
          </View>
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <Text
            selectable
            style={{
              flex: 1,
              fontSize: 12.5,
              fontWeight: "600",
              color: theme.colors.foreground,
              fontFamily: "monospace",
            }}
          >
            {item.taskId || tr("未命名任务", "Unnamed task")}
          </Text>
          {item.status === "published" && item.taskId ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("打开词条", "Open entry")}
              onPress={() => onOpenEntry(item.taskId)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                paddingHorizontal: 7,
                paddingVertical: 2.5,
                borderRadius: 6,
                backgroundColor: theme.colors.surface0,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Icon name="ArrowUpRight" size={11} color={theme.colors.accent} />
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foreground,
                }}
              >
                {tr("打开", "Open")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  };

  const renderAssistantTurn = (item: RunAssistantTurnItem) => {
    const startTime = formatTimeWithSeconds(item.startedAt, timeOffsetMinutes);
    const endTime = formatTimeWithSeconds(item.endedAt, timeOffsetMinutes);
    const timeRange =
      startTime && endTime && startTime !== endTime
        ? `${startTime} → ${endTime}`
        : startTime || endTime;
    const durText = formatDurationMs(item.durationMs);
    const isExpanded = Boolean(expandedTools[item.id]);
    const isFailed = item.status === "failed";
    const isRunning = item.status === "running";
    const statusColor = isFailed
      ? theme.colors.statusDanger
      : isRunning
        ? theme.colors.accent
        : theme.colors.statusSuccess;
    const statusLabel = isFailed
      ? tr("失败", "Failed")
      : isRunning
        ? tr("执行中", "Thinking")
        : tr("已完成", "Done");
    const toolBreakdown = item.toolSummary
      .map((s) =>
        s.failed > 0
          ? `${s.name} ×${s.count} (${tr(`${s.failed} 失败`, `${s.failed} err`)})`
          : `${s.name} ×${s.count}`,
      )
      .join(" · ");

    const hasUsage =
      item.usage &&
      (item.usage.inputTokens > 0 || item.usage.outputTokens > 0);
    const cachedTokens = item.usage
      ? item.usage.cacheReadTokens > 0
        ? item.usage.cacheReadTokens
        : item.usage.cachedInputTokens
      : 0;
    const hitRate =
      item.cache && typeof item.cache.hitRate === "number"
        ? item.cache.hitRate
        : null;
    const hitColors =
      hitRate !== null ? cacheRateColors(hitRate, theme) : null;

    return (
      <View
        key={item.id}
        style={{
          alignSelf: "flex-start",
          width: compact ? "98%" : "92%",
          borderRadius: 12,
          borderWidth: 1,
          borderColor: isFailed ? theme.colors.statusDanger : theme.colors.border,
          backgroundColor: isFailed
            ? `${theme.colors.statusDanger}10`
            : theme.colors.surface1,
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 8,
        }}
      >
        {/* Turn header */}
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
              flexWrap: "wrap",
              gap: 6,
              flex: 1,
              minWidth: 0,
            }}
          >
            <View
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                backgroundColor: `${workerTint(item.workerId, theme)}22`,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon
                name="Bot"
                size={12}
                color={workerTint(item.workerId, theme)}
              />
            </View>
            {renderWorkerBadge(item.workerId)}
            {item.taskId ? (
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                  maxWidth: compact ? 180 : 320,
                }}
              >
                {item.taskId}
              </Text>
            ) : null}
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr(`第 ${item.turnNumber} 轮`, `Turn ${item.turnNumber}`)}
              </Text>
            </View>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: `${statusColor}1c`,
              }}
            >
              <View
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: statusColor,
                }}
              />
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "600",
                  color: statusColor,
                }}
              >
                {statusLabel}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {durText ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {durText}
              </Text>
            ) : null}
            {timeRange ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {timeRange}
              </Text>
            ) : null}
          </View>
        </View>

        {/* Collapsible Tool Calls Accordion */}
        {item.tools.length > 0 && (
          <View
            style={{
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              overflow: "hidden",
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("展开或收起工具调用", "Toggle tool calls")}
              onPress={() => toggleTools(item.id)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                <Icon
                  name={isExpanded ? "ChevronDown" : "ChevronRight"}
                  size={13}
                  color={theme.colors.foregroundMuted}
                />
                <Icon
                  name="Wrench"
                  size={12}
                  color={theme.colors.foregroundMuted}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr(
                    `调用工具 ×${item.tools.length}`,
                    `${item.tools.length} tool call${item.tools.length > 1 ? "s" : ""}`,
                  )}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    fontSize: 11,
                    color: theme.colors.foregroundMuted,
                    fontFamily: "monospace",
                  }}
                >
                  {toolBreakdown}
                </Text>
              </View>
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.accent,
                }}
              >
                {isExpanded ? tr("收起", "Hide") : tr("详情", "Details")}
              </Text>
            </Pressable>

            {isExpanded && (
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.border,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  gap: 4,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                {item.tools.map((tool) => {
                  const tColor =
                    tool.status === "failed"
                      ? theme.colors.statusDanger
                      : tool.status === "started"
                        ? theme.colors.accent
                        : theme.colors.statusSuccess;
                  return (
                    <View
                      key={tool.sequence}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 6,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 10.5,
                          color: theme.colors.foregroundMuted,
                          fontFamily: "monospace",
                          minWidth: 42,
                        }}
                      >
                        #{tool.sequence}
                      </Text>
                      <Text
                        style={{
                          fontSize: 10.5,
                          color: theme.colors.foregroundMuted,
                          fontFamily: "monospace",
                        }}
                      >
                        {formatTimeWithSeconds(tool.timestamp, timeOffsetMinutes)}
                      </Text>
                      <Text
                        style={{
                          fontSize: 11,
                          color: theme.colors.foreground,
                          fontFamily: "monospace",
                        }}
                      >
                        {tool.toolName}
                      </Text>
                      <Text
                        style={{
                          fontSize: 10.5,
                          color: tColor,
                          fontFamily: "monospace",
                        }}
                      >
                        {tool.status}
                      </Text>
                      {tool.durationMs > 0 ? (
                        <Text
                          style={{
                            fontSize: 10.5,
                            color: theme.colors.foregroundMuted,
                            fontFamily: "monospace",
                          }}
                        >
                          {formatDurationMs(tool.durationMs)}
                        </Text>
                      ) : null}
                      {tool.message ? (
                        <Text
                          selectable
                          style={{
                            fontSize: 10.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tool.message}
                        </Text>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* Message / Error Body */}
        {(item.message || item.errorCode || item.httpStatus > 0) && (
          <Text
            selectable
            style={{
              fontSize: 12,
              lineHeight: 17,
              color: isFailed
                ? theme.colors.statusDanger
                : theme.colors.foreground,
            }}
          >
            {[
              item.errorCode ? `[${item.errorCode}]` : "",
              item.httpStatus > 0 ? `HTTP ${item.httpStatus}` : "",
              item.message,
            ]
              .filter(Boolean)
              .join(" ")}
          </Text>
        )}

        {/* Usage & Cache Telemetry Footer */}
        {(hasUsage || hitRate !== null) && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 6,
              paddingTop: 6,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 5,
              }}
            >
              {hasUsage && item.usage && (
                <>
                  <MetricPill
                    theme={theme}
                    label={tr("累计输入", "In")}
                    value={formatCompactTokens(item.usage.inputTokens)}
                  />
                  <MetricPill
                    theme={theme}
                    label={tr("缓存", "Cached")}
                    value={formatCompactTokens(cachedTokens)}
                  />
                  <MetricPill
                    theme={theme}
                    label={tr("输出", "Out")}
                    value={formatCompactTokens(item.usage.outputTokens)}
                  />
                </>
              )}
              {hitRate !== null && hitColors && (
                <View
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 1.5,
                    borderRadius: 999,
                    backgroundColor: hitColors.bg,
                    borderWidth: 1,
                    borderColor: hitColors.border,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 10.5,
                      fontWeight: "600",
                      color: hitColors.fg,
                      fontFamily: "monospace",
                    }}
                  >
                    {tr(
                      `命中 ${hitRate.toFixed(1)}%`,
                      `Hit ${hitRate.toFixed(1)}%`,
                    )}
                  </Text>
                </View>
              )}
            </View>
            {(item.model || item.reasoningEffort) && (
              <Text
                style={{
                  fontSize: 10,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {[item.model, item.reasoningEffort].filter(Boolean).join(" · ")}
              </Text>
            )}
          </View>
        )}
      </View>
    );
  };

  const renderTaskResult = (item: RunTaskResultItem) => {
    const isFailed = item.status === "failed" || item.status === "rejected";
    const isSkipped = item.status === "skipped";
    const accent = isFailed
      ? theme.colors.statusDanger
      : isSkipped
        ? theme.colors.foregroundMuted
        : theme.colors.statusSuccess;
    const localTime = formatTimeWithSeconds(item.timestamp, timeOffsetMinutes);
    const durText = formatDurationMs(item.durationMs);
    const hitRate =
      item.cache && typeof item.cache.hitRate === "number"
        ? item.cache.hitRate
        : null;
    const hitColors =
      hitRate !== null ? cacheRateColors(hitRate, theme) : null;

    const statusText =
      item.published
        ? tr("已发布", "Published")
        : item.status === "rejected"
          ? tr("已拒绝", "Rejected")
          : item.status === "failed"
            ? tr("任务失败", "Failed")
            : item.status === "skipped"
              ? tr("已跳过", "Skipped")
              : tr("已完成", "Completed");

    return (
      <View
        key={item.id}
        style={{
          alignSelf: "flex-start",
          width: compact ? "98%" : "92%",
          borderRadius: 10,
          borderWidth: 1,
          borderColor: `${accent}55`,
          borderLeftWidth: 3,
          borderLeftColor: accent,
          backgroundColor: `${accent}10`,
          paddingHorizontal: 12,
          paddingVertical: 9,
          gap: 6,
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
              flexWrap: "wrap",
              gap: 6,
              flex: 1,
              minWidth: 0,
            }}
          >
            <Icon
              name={
                isFailed
                  ? "XCircle"
                  : isSkipped
                    ? "MinusCircle"
                    : "CheckCircle2"
              }
              size={14}
              color={accent}
            />
            {renderWorkerBadge(item.workerId)}
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: accent,
              }}
            >
              {statusText}
            </Text>
            <Text
              selectable
              numberOfLines={1}
              style={{
                fontSize: 11.5,
                color: theme.colors.foreground,
                fontFamily: "monospace",
                flexShrink: 1,
              }}
            >
              {item.taskId}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {durText ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {durText}
              </Text>
            ) : null}
            {localTime ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {localTime}
              </Text>
            ) : null}
          </View>
        </View>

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
              flexWrap: "wrap",
              gap: 5,
            }}
          >
            {item.validationStatus === "passed" && (
              <ChipBadge
                theme={theme}
                color={theme.colors.statusSuccess}
                text={tr("校验通过", "Validation passed")}
              />
            )}
            {item.validationStatus === "running" && (
              <ChipBadge
                theme={theme}
                color={theme.colors.accent}
                text={tr("校验中", "Validating")}
              />
            )}
            {item.validationStatus === "failed" && (
              <ChipBadge
                theme={theme}
                color={theme.colors.statusDanger}
                text={tr("校验失败", "Validation failed")}
              />
            )}
            {item.usage && item.usage.inputTokens > 0 && (
              <MetricPill
                theme={theme}
                label={tr("总输入", "Total In")}
                value={formatCompactTokens(item.usage.inputTokens)}
              />
            )}
            {item.usage && item.usage.outputTokens > 0 && (
              <MetricPill
                theme={theme}
                label={tr("总输出", "Total Out")}
                value={formatCompactTokens(item.usage.outputTokens)}
              />
            )}
            {hitRate !== null && hitColors && (
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 1.5,
                  borderRadius: 999,
                  backgroundColor: hitColors.bg,
                  borderWidth: 1,
                  borderColor: hitColors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 10.5,
                    fontWeight: "600",
                    color: hitColors.fg,
                    fontFamily: "monospace",
                  }}
                >
                  {tr(
                    `命中 ${hitRate.toFixed(1)}%`,
                    `Hit ${hitRate.toFixed(1)}%`,
                  )}
                </Text>
              </View>
            )}
          </View>

          {item.published && item.taskId ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("查看词条", "View entry")}
              onPress={() => onOpenEntry(item.taskId)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                backgroundColor: theme.colors.surface0,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Icon name="FileText" size={11} color={theme.colors.accent} />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "500",
                  color: theme.colors.foreground,
                }}
              >
                {tr("查看词条", "View entry")}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {(item.message || item.errorCode) && (
          <Text
            selectable
            style={{
              fontSize: 11.5,
              color: isFailed
                ? theme.colors.statusDanger
                : theme.colors.foregroundMuted,
            }}
          >
            {[item.errorCode ? `[${item.errorCode}]` : "", item.message]
              .filter(Boolean)
              .join(" ")}
          </Text>
        )}
      </View>
    );
  };

  const renderItem = (item: RunChatItem) => {
    switch (item.kind) {
      case "system-banner":
        return renderSystemBanner(item);
      case "task-prompt":
        return renderTaskPrompt(item);
      case "assistant-turn":
        return renderAssistantTurn(item);
      case "task-result":
        return renderTaskResult(item);
      case "system-event":
        return (
          <View
            key={item.id}
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 2,
            }}
          >
            <Text
              style={{
                fontSize: 10.5,
                color: theme.colors.foregroundMuted,
                fontFamily: "monospace",
              }}
            >
              {formatTimeWithSeconds(item.timestamp, timeOffsetMinutes)} #{item.sequence}
            </Text>
            {item.workerId ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: workerTint(item.workerId, theme),
                  fontFamily: "monospace",
                }}
              >
                {item.workerId}
              </Text>
            ) : null}
            <Text
              style={{
                fontSize: 10.5,
                color: theme.colors.foregroundMuted,
                fontFamily: "monospace",
              }}
            >
              {item.eventType}
            </Text>
            {item.taskId ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {item.taskId}
              </Text>
            ) : null}
            {item.status ? (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {item.status}
              </Text>
            ) : null}
          </View>
        );
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {/* Header Bar */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          paddingHorizontal: compact ? 12 : 18,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          gap: 8,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            flex: 1,
            minWidth: 180,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("返回 Wiki", "Back to Wiki")}
            onPress={onBack}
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
            <Icon name="ArrowLeft" size={13} color={theme.colors.foreground} />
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
            name="MessageSquareText"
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
          {effectiveStatus ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                backgroundColor: `${runStatusColor(effectiveStatus, theme)}1c`,
                borderWidth: 1,
                borderColor: `${runStatusColor(effectiveStatus, theme)}55`,
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: runStatusColor(effectiveStatus, theme),
                }}
              />
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: "600",
                  color: runStatusColor(effectiveStatus, theme),
                }}
              >
                {runStatusLabel(effectiveStatus, tr)}
              </Text>
            </View>
          ) : null}
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          {/* Segmented Mode Toggle */}
          <View
            style={{
              flexDirection: "row",
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              padding: 2,
            }}
          >
            {(["chat", "raw"] as const).map((mode) => {
              const active = viewMode === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="button"
                  onPress={() => setViewMode(mode)}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 3.5,
                    borderRadius: 5,
                    backgroundColor: active
                      ? `${theme.colors.accent}22`
                      : "transparent",
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11.5,
                      fontWeight: active ? "600" : "400",
                      color: active
                        ? theme.colors.accent
                        : theme.colors.foregroundMuted,
                    }}
                  >
                    {mode === "chat"
                      ? tr("对话流", "Chat")
                      : tr("原始日志", "Raw")}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {viewMode === "chat" && (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowSystemDetails((v) => !v)}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: showSystemDetails
                  ? theme.colors.accent
                  : theme.colors.border,
                backgroundColor: showSystemDetails
                  ? `${theme.colors.accent}1a`
                  : theme.colors.surface0,
              }}
            >
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: showSystemDetails ? "600" : "400",
                  color: showSystemDetails
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted,
                }}
              >
                {tr("系统细节", "System")}
              </Text>
            </Pressable>
          )}

          {viewMode === "raw" && rawLines.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("复制日志", "Copy logs")}
              onPress={() => void handleCopyRaw()}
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
                name="Copy"
                size={12}
                color={theme.colors.foregroundMuted}
              />
              <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                {tr("复制日志", "Copy")}
              </Text>
            </Pressable>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("刷新运行日志", "Refresh Run Logs")}
            onPress={onRefresh}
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
              color={
                isRefreshing
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted
              }
            />
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
              {tr("刷新", "Refresh")}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Run Context & Worker Filter Strip */}
      <View
        style={{
          paddingHorizontal: compact ? 12 : 18,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          gap: 7,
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
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              flex: 1,
            }}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => setHistoryExpanded((v) => !v)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: historyExpanded
                  ? theme.colors.accent
                  : theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Icon
                name={historyExpanded ? "ChevronDown" : "History"}
                size={12}
                color={
                  historyExpanded
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted
                }
              />
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                  fontFamily: "monospace",
                }}
              >
                {effectiveRunId
                  ? `${displayOperation} · ${effectiveRunId}`
                  : tr("暂无运行记录", "No runs yet")}
              </Text>
              {displayStartIso ? (
                <Text
                  style={{
                    fontSize: 10.5,
                    color: theme.colors.foregroundMuted,
                    fontFamily: "monospace",
                  }}
                >
                  {formatTimeWithSeconds(displayStartIso, timeOffsetMinutes)}
                </Text>
              ) : null}
              {runs.length > 0 && (
                <Text
                  style={{
                    fontSize: 10.5,
                    color: theme.colors.accent,
                  }}
                >
                  {tr(`历史 (${runs.length})`, `History (${runs.length})`)}
                </Text>
              )}
            </Pressable>

            {displayModel ? (
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2.5,
                  borderRadius: 999,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 10.5,
                    color: theme.colors.foregroundMuted,
                    fontFamily: "monospace",
                  }}
                >
                  {[displayModel, displayReasoning].filter(Boolean).join(" · ")}
                </Text>
              </View>
            ) : null}

            {displayCacheHitRate !== null && (
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2.5,
                  borderRadius: 999,
                  backgroundColor: cacheRateColors(displayCacheHitRate, theme)
                    .bg,
                  borderWidth: 1,
                  borderColor: cacheRateColors(displayCacheHitRate, theme)
                    .border,
                }}
              >
                <Text
                  style={{
                    fontSize: 10.5,
                    fontWeight: "600",
                    color: cacheRateColors(displayCacheHitRate, theme).fg,
                    fontFamily: "monospace",
                  }}
                >
                  {tr(
                    `缓存命中 ${displayCacheHitRate.toFixed(1)}%`,
                    `Cache ${displayCacheHitRate.toFixed(1)}%`,
                  )}
                </Text>
              </View>
            )}

            {events.length > 0 && (
              <Text
                style={{
                  fontSize: 10.5,
                  color: theme.colors.foregroundMuted,
                  fontFamily: "monospace",
                }}
              >
                {typeof totalEvents === "number" && totalEvents > events.length
                  ? tr(
                      `显示最近 ${events.length} / ${totalEvents} 条事件`,
                      `Last ${events.length} / ${totalEvents} events`,
                    )
                  : tr(`${events.length} 条事件`, `${events.length} events`)}
              </Text>
            )}
          </View>

          {(events.length > 0 || rawLines.length > 0) && (
            <Pressable
              accessibilityRole="button"
              onPress={jumpToLatest}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 3.5,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Icon
                name="ArrowDown"
                size={11}
                color={theme.colors.foregroundMuted}
              />
              <Text
                style={{
                  fontSize: 11,
                  color: theme.colors.foreground,
                }}
              >
                {tr("跳到最新", "Latest")}
              </Text>
            </Pressable>
          )}
        </View>

        {/* Collapsible History Picker */}
        {historyExpanded && runs.length > 0 && (
          <View
            style={{
              padding: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              gap: 5,
            }}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                onSelectRunId("latest");
                setHistoryExpanded(false);
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 9,
                paddingVertical: 6,
                borderRadius: 6,
                backgroundColor:
                  selectedRunId === "latest"
                    ? `${theme.colors.accent}1a`
                    : theme.colors.surface0,
                borderWidth: 1,
                borderColor:
                  selectedRunId === "latest"
                    ? `${theme.colors.accent}55`
                    : theme.colors.border,
              }}
            >
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  color:
                    selectedRunId === "latest"
                      ? theme.colors.accent
                      : theme.colors.foreground,
                }}
              >
                {tr("最新运行（自动跟随）", "Latest run (auto-follow)")}
              </Text>
              {latestRunId ? (
                <Text
                  style={{
                    fontSize: 10.5,
                    color: theme.colors.foregroundMuted,
                    fontFamily: "monospace",
                  }}
                >
                  {latestRunId}
                </Text>
              ) : null}
            </Pressable>

            {runs.slice(0, 12).map((run) => {
              const active = selectedRunId === run.id;
              const sColor = runStatusColor(run.status || "", theme);
              return (
                <Pressable
                  key={run.id}
                  accessibilityRole="button"
                  onPress={() => {
                    onSelectRunId(run.id);
                    setHistoryExpanded(false);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingHorizontal: 9,
                    paddingVertical: 6,
                    borderRadius: 6,
                    backgroundColor: active
                      ? `${theme.colors.accent}1a`
                      : theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: active
                      ? `${theme.colors.accent}55`
                      : theme.colors.border,
                  }}
                >
                  <View style={{ flex: 1, gap: 1 }}>
                    <Text
                      style={{
                        fontSize: 11.5,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                        fontFamily: "monospace",
                      }}
                    >
                      {run.command || "run"} · {run.id}
                    </Text>
                    <Text
                      style={{
                        fontSize: 10.5,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {[
                        run.model || run.executor || "",
                        formatDateTimeWithSeconds(
                          run.startedAt,
                          locale,
                          timeOffsetMinutes,
                        ) ||
                          run.startedAt ||
                          "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </View>
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: "600",
                      color: sColor,
                    }}
                  >
                    {runStatusLabel(run.status || "", tr)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {/* Worker Filter Chips */}
        {timeline.workers.length > 0 && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => setWorkerFilter("")}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 3.5,
                borderRadius: 999,
                borderWidth: 1,
                borderColor:
                  workerFilter === ""
                    ? theme.colors.accent
                    : theme.colors.border,
                backgroundColor:
                  workerFilter === ""
                    ? `${theme.colors.accent}1c`
                    : theme.colors.surface1,
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: workerFilter === "" ? "600" : "400",
                  color:
                    workerFilter === ""
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted,
                }}
              >
                {tr("全部", "All")}
              </Text>
            </Pressable>
            {timeline.workers.map((w) => {
              const active = workerFilter === w.workerId;
              const tint = workerTint(w.workerId, theme);
              const taskHint = shortTaskName(w.currentTaskId);
              const wStatusColor =
                w.status === "running" && isSelectedRunActive
                  ? theme.colors.statusSuccess
                  : theme.colors.foregroundMuted;
              return (
                <Pressable
                  key={w.workerId}
                  accessibilityRole="button"
                  onPress={() =>
                    setWorkerFilter(active ? "" : w.workerId)
                  }
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 3.5,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: active ? tint : theme.colors.border,
                    backgroundColor: active
                      ? `${tint}1c`
                      : theme.colors.surface1,
                  }}
                >
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: wStatusColor,
                    }}
                  />
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: "600",
                      color: active ? tint : theme.colors.foreground,
                      fontFamily: "monospace",
                    }}
                  >
                    {w.workerId}
                  </Text>
                  {taskHint ? (
                    <Text
                      numberOfLines={1}
                      style={{
                        fontSize: 10.5,
                        color: theme.colors.foregroundMuted,
                        maxWidth: 140,
                      }}
                    >
                      {taskHint}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

      {/* Main Scrollable Feed */}
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: compact ? 12 : 20,
          paddingVertical: 14,
          gap: 10,
          width: "100%",
          maxWidth: viewMode === "raw" ? 1160 : 920,
          alignSelf: "center",
        }}
      >
        {activeJob && events.length === 0 && (activeJob.summary || activeJob.outputTail) && (
          <View
            style={{
              padding: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor:
                activeJob.status === "failed"
                  ? theme.colors.statusDanger
                  : theme.colors.border,
              backgroundColor: theme.colors.surface1,
              gap: 6,
            }}
          >
            <Text
              style={{
                fontSize: 12.5,
                fontWeight: "600",
                color: theme.colors.foreground,
              }}
            >
              {tr(
                `最近任务输出：rwiki ${activeJob.action}（${activeJob.status}）`,
                `Latest Job Output: rwiki ${activeJob.action} (${activeJob.status})`,
              )}
            </Text>
            {activeJob.summary ? (
              <Text
                style={{
                  fontSize: 12,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {activeJob.summary}
              </Text>
            ) : null}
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

        {viewMode === "raw" ? (
          rawLines.length === 0 ? (
            <EmptyLogState
              theme={theme}
              title={tr("暂无原始日志", "No raw logs yet")}
              subtitle={tr(
                "启动一次生成或更新后，这里会显示按本地时间格式化的事件日志。",
                "Start a generate or update run to see local-time event logs here.",
              )}
            />
          ) : (
            <View
              style={{
                padding: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 3,
              }}
            >
              {rawLines.map((line, i) => (
                <Text
                  key={i}
                  selectable
                  style={{
                    fontSize: 11,
                    lineHeight: 16.5,
                    color: theme.colors.foregroundMuted,
                    fontFamily: "monospace",
                  }}
                >
                  {line}
                </Text>
              ))}
            </View>
          )
        ) : events.length === 0 ? (
          rawFallbackLines.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text
                style={{
                  fontSize: 12,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr(
                  "当前 rwiki 版本未返回结构化事件，已回退显示原始日志：",
                  "Structured events unavailable from this rwiki build; showing raw fallback logs:",
                )}
              </Text>
              <View
                style={{
                  padding: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 3,
                }}
              >
                {rawFallbackLines.map((line, i) => (
                  <Text
                    key={i}
                    selectable
                    style={{
                      fontSize: 11,
                      lineHeight: 16.5,
                      color: theme.colors.foregroundMuted,
                      fontFamily: "monospace",
                    }}
                  >
                    {line}
                  </Text>
                ))}
              </View>
            </View>
          ) : (
            <EmptyLogState
              theme={theme}
              title={tr("暂无运行事件", "No run events yet")}
              subtitle={tr(
                "选择一次历史运行，或启动生成/更新任务后即可查看对话式执行过程。",
                "Pick a historical run or start a generate/update job to view the chat-style trace.",
              )}
            />
          )
        ) : timeline.items.length === 0 ? (
          <EmptyLogState
            theme={theme}
            title={tr("当前筛选下没有可显示的事件", "No matching events")}
            subtitle={tr(
              "可以切换 Worker 筛选或打开「系统细节」查看底层生命周期事件。",
              "Change the worker filter or enable System details to inspect lifecycle events.",
            )}
          />
        ) : (
          timeline.items.map(renderItem)
        )}
      </ScrollView>
    </View>
  );
}

function MetricPill({
  theme,
  label,
  value,
}: {
  theme: PluginTheme;
  label: string;
  value: string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 6,
        paddingVertical: 1.5,
        borderRadius: 999,
        backgroundColor: theme.colors.surface0,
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
        {label}
      </Text>
      <Text
        style={{
          fontSize: 10.5,
          fontWeight: "600",
          color: theme.colors.foreground,
          fontFamily: "monospace",
        }}
      >
        {value}
      </Text>
    </View>
  );
}

function ChipBadge({
  theme,
  color,
  text,
}: {
  theme: PluginTheme;
  color: string;
  text: string;
}) {
  return (
    <View
      style={{
        paddingHorizontal: 6.5,
        paddingVertical: 1.5,
        borderRadius: 999,
        backgroundColor: `${color}1c`,
        borderWidth: 1,
        borderColor: `${color}44`,
      }}
    >
      <Text
        style={{
          fontSize: 10.5,
          fontWeight: "600",
          color,
        }}
      >
        {text}
      </Text>
    </View>
  );
}

function EmptyLogState({
  theme,
  title,
  subtitle,
}: {
  theme: PluginTheme;
  title: string;
  subtitle: string;
}) {
  return (
    <View
      style={{
        marginTop: 24,
        padding: 24,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        alignItems: "center",
        gap: 8,
      }}
    >
      <Icon
        name="MessageSquareText"
        size={20}
        color={theme.colors.foregroundMuted}
      />
      <Text
        style={{
          fontSize: 13.5,
          fontWeight: "600",
          color: theme.colors.foreground,
        }}
      >
        {title}
      </Text>
      <Text
        style={{
          fontSize: 12,
          color: theme.colors.foregroundMuted,
          textAlign: "center",
          maxWidth: 420,
        }}
      >
        {subtitle}
      </Text>
    </View>
  );
}

import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import { wikiStatsRpc } from "../shared/rpc";
import { useUiLocale } from "./i18n";

export interface WikiStatsPanelProps {
  theme: PluginTheme;
  rootPath: string;
  language?: string;
  projectName: string;
  onBack(): void;
  onOpenEntry(entryId: string): void;
}

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(Math.round(n));
}

function formatChars(n: number, isZh: boolean): string {
  if (!Number.isFinite(n) || n <= 0) return isZh ? "0 字" : "0 chars";
  if (isZh) {
    if (n >= 10_000) return `${(n / 10_000).toFixed(2)} 万字`;
    return `${n.toLocaleString()} 字`;
  }
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M chars`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k chars`;
  return `${n} chars`;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "—";
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (x: number) => String(x).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function effortTone(
  effort: string,
  theme: PluginTheme,
): { bg: string; fg: string } {
  const e = effort.toLowerCase();
  if (e === "xhigh" || e === "max") {
    return {
      bg: `${theme.colors.statusWarning}20`,
      fg: theme.colors.statusWarning,
    };
  }
  if (e === "high") {
    return { bg: `${theme.colors.accent}20`, fg: theme.colors.accent };
  }
  if (e === "medium") {
    return {
      bg: `${theme.colors.statusSuccess}1c`,
      fg: theme.colors.statusSuccess,
    };
  }
  return { bg: theme.colors.surface2, fg: theme.colors.foregroundMuted };
}

function statusTone(
  status: string,
  theme: PluginTheme,
): { bg: string; fg: string; labelZh: string; labelEn: string } {
  switch (status) {
    case "completed":
      return {
        bg: `${theme.colors.statusSuccess}1c`,
        fg: theme.colors.statusSuccess,
        labelZh: "成功",
        labelEn: "Done",
      };
    case "running":
      return {
        bg: `${theme.colors.accent}1f`,
        fg: theme.colors.accent,
        labelZh: "运行中",
        labelEn: "Running",
      };
    case "interrupted":
      return {
        bg: `${theme.colors.statusWarning}20`,
        fg: theme.colors.statusWarning,
        labelZh: "中断",
        labelEn: "Stopped",
      };
    default:
      return {
        bg: `${theme.colors.statusDanger}1c`,
        fg: theme.colors.statusDanger,
        labelZh: "失败",
        labelEn: "Failed",
      };
  }
}

export function WikiStatsPanel({
  theme,
  rootPath,
  language,
  projectName,
  onBack,
  onOpenEntry,
}: WikiStatsPanelProps) {
  const { tr, locale } = useUiLocale();
  const isZh = locale === "zh";
  const fetchStats = useRpc(wikiStatsRpc);

  const statsQuery = useQuery({
    queryKey: ["repowiki", "stats", rootPath, language ?? ""],
    queryFn: () => fetchStats({ rootPath, language }),
    enabled: Boolean(rootPath),
    staleTime: 10_000,
    refetchInterval: (q) => ((q.state.data?.tokens.activeRuns ?? 0) > 0 ? 5000 : false),
  });

  const data = statsQuery.data;
  const content = data?.content;
  const tokens = data?.tokens;
  const speed = data?.speed;
  const configured = data?.configured;

  const answerOutputTokens = Math.max(
    (tokens?.totalCompletionTokens ?? 0) - (tokens?.totalReasoningTokens ?? 0),
    0,
  );
  const compTotal = Math.max(tokens?.totalTokens ?? 0, 1);
  const cachedPct = ((tokens?.totalCachedTokens ?? 0) / compTotal) * 100;
  const uncachedPct = ((tokens?.totalUncachedInputTokens ?? 0) / compTotal) * 100;
  const reasoningPct = ((tokens?.totalReasoningTokens ?? 0) / compTotal) * 100;
  const answerPct = (answerOutputTokens / compTotal) * 100;

  const cacheRate = tokens?.overallCacheHitRate ?? null;
  const cacheColor =
    cacheRate === null
      ? theme.colors.foregroundMuted
      : cacheRate >= 60
        ? theme.colors.statusSuccess
        : cacheRate >= 30
          ? theme.colors.accent
          : theme.colors.statusWarning;

  const maxCatChars = Math.max(
    ...(content?.categories.map((c) => c.chars) ?? [1]),
    1,
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {/* Header Bar */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            flex: 1,
            minWidth: 0,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("返回文档", "Back")}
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
            <Icon name="ChevronLeft" size={13} color={theme.colors.foreground} />
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
              {tr("返回", "Back")}
            </Text>
          </Pressable>

          <Icon name="BarChart3" size={15} color={theme.colors.accent} />
          <Text
            numberOfLines={1}
            style={{
              fontSize: 14,
              fontWeight: "600",
              color: theme.colors.foreground,
              flexShrink: 1,
            }}
          >
            {tr(`统计看板 · ${projectName}`, `Analytics · ${projectName}`)}
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("刷新统计", "Refresh stats")}
          disabled={statsQuery.isFetching}
          onPress={() => void statsQuery.refetch()}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            opacity: statsQuery.isFetching ? 0.6 : 1,
          }}
        >
          <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
          <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
            {statsQuery.isFetching
              ? tr("刷新中...", "Refreshing...")
              : tr("刷新", "Refresh")}
          </Text>
        </Pressable>
      </View>

      {statsQuery.isLoading && !data ? (
        <View
          style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        >
          <Loading />
        </View>
      ) : !data ? (
        <View style={{ padding: 24 }}>
          <Text style={{ fontSize: 13, color: theme.colors.foregroundMuted }}>
            {tr("无法加载统计数据。", "Unable to load statistics.")}
          </Text>
        </View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: 16,
            gap: 14,
            maxWidth: 1120,
            width: "100%",
            alignSelf: "center",
          }}
        >
          {/* Current Active Profile Strip */}
          {configured && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 9,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr("当前配置", "Active Config")}
              </Text>
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 5,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {configured.executor}
                </Text>
              </View>
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 5,
                  backgroundColor: `${theme.colors.accent}18`,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.accent,
                  }}
                >
                  {tr("模型", "Model")}: {configured.model}
                </Text>
              </View>
              {(() => {
                const tone = effortTone(configured.reasoningEffort, theme);
                return (
                  <View
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: 5,
                      backgroundColor: tone.bg,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 11.5,
                        fontWeight: "600",
                        color: tone.fg,
                      }}
                    >
                      {tr("思考强度", "Effort")}: {configured.reasoningEffort}
                    </Text>
                  </View>
                );
              })()}
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 5,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("并发", "Concurrency")}: {configured.concurrency}
                </Text>
              </View>
              {content?.coverage && (
                <View
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: 5,
                    backgroundColor: `${theme.colors.statusSuccess}18`,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11.5,
                      fontWeight: "600",
                      color: theme.colors.statusSuccess,
                    }}
                  >
                    {tr(
                      `代码覆盖 ${content.coverage.percent}% (${content.coverage.coveredFiles}/${content.coverage.codeFiles})`,
                      `Coverage ${content.coverage.percent}% (${content.coverage.coveredFiles}/${content.coverage.codeFiles})`,
                    )}
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* Row 1: 4 Hero KPI Cards */}
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            {/* Card 1: Knowledge Scale */}
            <View
              style={{
                flex: 1,
                minWidth: 210,
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 6,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr("知识库规模", "Knowledge Scale")}
                </Text>
                <Icon name="BookOpen" size={14} color={theme.colors.accent} />
              </View>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "baseline",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <Text
                  style={{
                    fontSize: 22,
                    fontWeight: "700",
                    color: theme.colors.foreground,
                  }}
                >
                  {content?.totalArticles ?? 0}
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: "500",
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tr(" 篇", " docs")}
                  </Text>
                </Text>
                <Text
                  style={{
                    fontSize: 14,
                    fontWeight: "600",
                    color: theme.colors.accent,
                  }}
                >
                  {formatChars(content?.totalChars ?? 0, isZh)}
                </Text>
              </View>
              <Text
                style={{ fontSize: 11, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `篇均 ${formatChars(content?.avgCharsPerArticle ?? 0, true)} · ${content?.mermaidCount ?? 0} 图表 · ${content?.citationCount ?? 0} 代码引用`,
                  `Avg ${formatChars(content?.avgCharsPerArticle ?? 0, false)} · ${content?.mermaidCount ?? 0} diagrams · ${content?.citationCount ?? 0} cites`,
                )}
              </Text>
              <Text
                style={{ fontSize: 10.5, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `新鲜 ${content?.freshArticles ?? 0} · 过期 ${content?.staleArticles ?? 0} · 总计 ${formatBytes(content?.totalBytes ?? 0)}`,
                  `Fresh ${content?.freshArticles ?? 0} · Stale ${content?.staleArticles ?? 0} · ${formatBytes(content?.totalBytes ?? 0)}`,
                )}
              </Text>
            </View>

            {/* Card 2: Token Usage */}
            <View
              style={{
                flex: 1,
                minWidth: 210,
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 6,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr("累计 Token 消耗", "Total Token Usage")}
                </Text>
                <Icon name="Cpu" size={14} color={theme.colors.accent} />
              </View>
              <Text
                style={{
                  fontSize: 22,
                  fontWeight: "700",
                  color: theme.colors.foreground,
                }}
              >
                {formatCompactTokens(tokens?.totalTokens ?? 0)}
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "500",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {" "}
                  tokens
                </Text>
              </Text>
              <Text
                style={{ fontSize: 11, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `输入 ${formatCompactTokens(tokens?.totalPromptTokens ?? 0)} · 输出 ${formatCompactTokens(tokens?.totalCompletionTokens ?? 0)} · 思考 ${formatCompactTokens(tokens?.totalReasoningTokens ?? 0)}`,
                  `In ${formatCompactTokens(tokens?.totalPromptTokens ?? 0)} · Out ${formatCompactTokens(tokens?.totalCompletionTokens ?? 0)} · Think ${formatCompactTokens(tokens?.totalReasoningTokens ?? 0)}`,
                )}
              </Text>
              <Text
                style={{ fontSize: 10.5, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `${tokens?.totalRuns ?? 0} 次运行 · ${tokens?.totalInnerTurns ?? 0} 轮推理 · ${tokens?.totalToolCalls ?? 0} 次工具调用`,
                  `${tokens?.totalRuns ?? 0} runs · ${tokens?.totalInnerTurns ?? 0} turns · ${tokens?.totalToolCalls ?? 0} tool calls`,
                )}
              </Text>
            </View>

            {/* Card 3: Prompt Cache Efficiency */}
            <View
              style={{
                flex: 1,
                minWidth: 210,
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 6,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr("Prompt 缓存命中率", "Prompt Cache Hit Rate")}
                </Text>
                <Icon name="Zap" size={14} color={cacheColor} />
              </View>
              <Text
                style={{
                  fontSize: 22,
                  fontWeight: "700",
                  color: cacheColor,
                }}
              >
                {cacheRate !== null ? `${cacheRate.toFixed(1)}%` : tr("暂无", "N/A")}
              </Text>
              <View
                style={{
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: theme.colors.surface2,
                  overflow: "hidden",
                }}
              >
                <View
                  style={{
                    height: "100%",
                    width: `${Math.min(Math.max(cacheRate ?? 0, 0), 100)}%`,
                    backgroundColor: cacheColor,
                    borderRadius: 3,
                  }}
                />
              </View>
              <Text
                style={{ fontSize: 10.5, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `缓存命中 ${formatCompactTokens(tokens?.totalCachedTokens ?? 0)} · 新增 ${formatCompactTokens(tokens?.totalUncachedInputTokens ?? 0)}（已计量 ${tokens?.measuredRuns ?? 0} 次）`,
                  `Hit ${formatCompactTokens(tokens?.totalCachedTokens ?? 0)} · Miss ${formatCompactTokens(tokens?.totalUncachedInputTokens ?? 0)} (${tokens?.measuredRuns ?? 0} measured)`,
                )}
              </Text>
            </View>

            {/* Card 4: Speed & Throughput */}
            <View
              style={{
                flex: 1,
                minWidth: 210,
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 6,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr("生成速度与吞吐", "Speed & Throughput")}
                </Text>
                <Icon name="Activity" size={14} color={theme.colors.accent} />
              </View>
              <Text
                style={{
                  fontSize: 22,
                  fontWeight: "700",
                  color: theme.colors.foreground,
                }}
              >
                {speed?.outputTokensPerSec !== null &&
                speed?.outputTokensPerSec !== undefined
                  ? `${speed.outputTokensPerSec}`
                  : speed?.avgSecondsPerArticle !== null &&
                      speed?.avgSecondsPerArticle !== undefined
                    ? `${speed.avgSecondsPerArticle}s`
                    : "—"}
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "500",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {speed?.outputTokensPerSec !== null &&
                  speed?.outputTokensPerSec !== undefined
                    ? " tok/s"
                    : speed?.avgSecondsPerArticle !== null &&
                        speed?.avgSecondsPerArticle !== undefined
                      ? tr("/篇", "/doc")
                      : ""}
                </Text>
              </Text>
              <Text
                style={{ fontSize: 11, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `总吞吐 ${speed?.totalTokensPerSec ? `${formatCompactTokens(speed.totalTokensPerSec)} tok/s` : "—"} · 篇均 ${speed?.avgSecondsPerArticle ? formatDuration(speed.avgSecondsPerArticle) : "—"}`,
                  `Total ${speed?.totalTokensPerSec ? `${formatCompactTokens(speed.totalTokensPerSec)} tok/s` : "—"} · Avg ${speed?.avgSecondsPerArticle ? formatDuration(speed.avgSecondsPerArticle) : "—"}`,
                )}
              </Text>
              <Text
                style={{ fontSize: 10.5, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `产能约 ${speed?.articlesPerHour ? `${speed.articlesPerHour} 篇/时` : "—"} · ${speed?.charsPerMinute ? `${speed.charsPerMinute.toLocaleString()} 字/分` : "—"}`,
                  `~${speed?.articlesPerHour ? `${speed.articlesPerHour} docs/h` : "—"} · ${speed?.charsPerMinute ? `${speed.charsPerMinute.toLocaleString()} chars/m` : "—"}`,
                )}
              </Text>
            </View>
          </View>

          {/* Row 2: Token Composition Stacked Bar */}
          {(tokens?.totalTokens ?? 0) > 0 && (
            <View
              style={{
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 10,
              }}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr("Token 构成明细", "Token Composition")}
              </Text>
              <View
                style={{
                  height: 10,
                  borderRadius: 5,
                  overflow: "hidden",
                  flexDirection: "row",
                  backgroundColor: theme.colors.surface2,
                }}
              >
                {cachedPct > 0 && (
                  <View
                    style={{
                      width: `${cachedPct}%`,
                      height: "100%",
                      backgroundColor: theme.colors.statusSuccess,
                    }}
                  />
                )}
                {uncachedPct > 0 && (
                  <View
                    style={{
                      width: `${uncachedPct}%`,
                      height: "100%",
                      backgroundColor: theme.colors.accent,
                    }}
                  />
                )}
                {reasoningPct > 0 && (
                  <View
                    style={{
                      width: `${reasoningPct}%`,
                      height: "100%",
                      backgroundColor: theme.colors.statusWarning,
                    }}
                  />
                )}
                {answerPct > 0 && (
                  <View
                    style={{
                      width: `${answerPct}%`,
                      height: "100%",
                      backgroundColor: theme.colors.foregroundMuted,
                    }}
                  />
                )}
              </View>
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: 14,
                }}
              >
                {[
                  {
                    color: theme.colors.statusSuccess,
                    label: tr("缓存命中输入", "Cached Read"),
                    val: tokens?.totalCachedTokens ?? 0,
                    pct: cachedPct,
                  },
                  {
                    color: theme.colors.accent,
                    label: tr("新增输入", "Uncached Input"),
                    val: tokens?.totalUncachedInputTokens ?? 0,
                    pct: uncachedPct,
                  },
                  {
                    color: theme.colors.statusWarning,
                    label: tr("思考 Token", "Reasoning"),
                    val: tokens?.totalReasoningTokens ?? 0,
                    pct: reasoningPct,
                  },
                  {
                    color: theme.colors.foregroundMuted,
                    label: tr("正文输出", "Answer Output"),
                    val: answerOutputTokens,
                    pct: answerPct,
                  },
                ].map((seg) => (
                  <View
                    key={seg.label}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: seg.color,
                      }}
                    />
                    <Text
                      style={{
                        fontSize: 11.5,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {seg.label}
                    </Text>
                    <Text
                      style={{
                        fontSize: 11.5,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                      }}
                    >
                      {formatCompactTokens(seg.val)} ({seg.pct.toFixed(1)}%)
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {/* Row 3: Model & Reasoning Effort Breakdown */}
          {data.models.length > 0 && (
            <View
              style={{
                padding: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 10,
              }}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr("模型与思考强度统计", "Models & Reasoning Effort")}
              </Text>
              <View style={{ gap: 8 }}>
                {data.models.map((m) => {
                  const tone = effortTone(m.reasoningEffort, theme);
                  return (
                    <View
                      key={`${m.model}-${m.reasoningEffort}-${m.executor}`}
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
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
                            gap: 6,
                            flexWrap: "wrap",
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 12.5,
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                          >
                            {m.model}
                          </Text>
                          <View
                            style={{
                              paddingHorizontal: 6,
                              paddingVertical: 1.5,
                              borderRadius: 4,
                              backgroundColor: tone.bg,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 10.5,
                                fontWeight: "600",
                                color: tone.fg,
                              }}
                            >
                              {tr("思考", "effort")}: {m.reasoningEffort}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontSize: 11,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {m.executor}
                          </Text>
                        </View>
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr(
                            `${m.runs} 次运行 · 发布 ${m.published} 篇${m.failed > 0 ? ` · 失败 ${m.failed}` : ""} · 耗时 ${formatDuration(m.seconds)}`,
                            `${m.runs} runs · ${m.published} published${m.failed > 0 ? ` · ${m.failed} failed` : ""} · ${formatDuration(m.seconds)}`,
                          )}
                        </Text>
                      </View>
                      <View
                        style={{
                          flexDirection: "row",
                          flexWrap: "wrap",
                          gap: 12,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          Token:{" "}
                          <Text
                            style={{
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                          >
                            {formatCompactTokens(m.totalTokens)}
                          </Text>{" "}
                          ({tr("入", "in")} {formatCompactTokens(m.promptTokens)} /{" "}
                          {tr("出", "out")} {formatCompactTokens(m.completionTokens)}
                          {m.reasoningTokens > 0
                            ? ` / ${tr("思", "think")} ${formatCompactTokens(m.reasoningTokens)}`
                            : ""}
                          )
                        </Text>
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("缓存命中", "Cache")}:{" "}
                          <Text
                            style={{
                              fontWeight: "600",
                              color:
                                m.cacheHitRate !== null
                                  ? theme.colors.statusSuccess
                                  : theme.colors.foregroundMuted,
                            }}
                          >
                            {m.cacheHitRate !== null
                              ? `${m.cacheHitRate.toFixed(1)}%`
                              : "—"}
                          </Text>
                        </Text>
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("速度", "Speed")}:{" "}
                          <Text
                            style={{
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                          >
                            {m.outputTokensPerSec !== null
                              ? `${m.outputTokensPerSec} tok/s`
                              : "—"}
                          </Text>
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          )}

          {/* Row 4: Categories + Top Articles */}
          {(content?.categories.length ?? 0) > 0 && (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 12,
              }}
            >
              {/* Categories Distribution */}
              <View
                style={{
                  flex: 1,
                  minWidth: 280,
                  padding: 14,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 10,
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("分类文章与字数分布", "Articles & Size by Section")}
                </Text>
                <View style={{ gap: 8 }}>
                  {content?.categories.slice(0, 10).map((cat) => {
                    const pct = Math.max((cat.chars / maxCatChars) * 100, 3);
                    return (
                      <View key={cat.id} style={{ gap: 4 }}>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foreground,
                              flex: 1,
                            }}
                          >
                            {cat.label}
                          </Text>
                          <Text
                            style={{
                              fontSize: 11,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {cat.articles}
                            {tr(" 篇", " docs")} ·{" "}
                            {formatChars(cat.chars, isZh)}
                          </Text>
                        </View>
                        <View
                          style={{
                            height: 5,
                            borderRadius: 3,
                            backgroundColor: theme.colors.surface2,
                            overflow: "hidden",
                          }}
                        >
                          <View
                            style={{
                              height: "100%",
                              width: `${pct}%`,
                              backgroundColor: theme.colors.accent,
                              borderRadius: 3,
                            }}
                          />
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>

              {/* Top Articles */}
              <View
                style={{
                  flex: 1,
                  minWidth: 280,
                  padding: 14,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 8,
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("篇幅最详尽的文档", "Largest Wiki Entries")}
                </Text>
                <View style={{ gap: 6 }}>
                  {content?.topArticles.map((art) => (
                    <Pressable
                      key={art.id}
                      accessibilityRole="button"
                      onPress={() => onOpenEntry(art.id)}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 9,
                        paddingVertical: 7,
                        borderRadius: 7,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                        gap: 8,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 12,
                            fontWeight: "500",
                            color: theme.colors.foreground,
                          }}
                        >
                          {art.title}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 10.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {art.id}
                        </Text>
                      </View>
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "600",
                          color: theme.colors.accent,
                        }}
                      >
                        {formatChars(art.chars, isZh)}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            </View>
          )}

          {/* Row 5: Recent Runs Table */}
          <View
            style={{
              padding: 14,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              gap: 10,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr("近期生成与更新记录", "Recent Generation & Update Runs")}
              </Text>
              <Text
                style={{ fontSize: 11, color: theme.colors.foregroundMuted }}
              >
                {tr(
                  `共 ${tokens?.totalRuns ?? 0} 次 · 累计耗时 ${formatDuration(tokens?.totalSeconds ?? 0)}`,
                  `${tokens?.totalRuns ?? 0} total · ${formatDuration(tokens?.totalSeconds ?? 0)} total`,
                )}
              </Text>
            </View>

            {data.recentRuns.length === 0 ? (
              <Text
                style={{ fontSize: 12, color: theme.colors.foregroundMuted }}
              >
                {tr("暂无历史运行记录。", "No recorded runs yet.")}
              </Text>
            ) : (
              <View style={{ gap: 7 }}>
                {data.recentRuns.map((r) => {
                  const st = statusTone(r.status, theme);
                  const eTone = effortTone(r.reasoningEffort || "default", theme);
                  const modelLabel =
                    r.observedModel || r.requestedModel || r.executor || "—";
                  return (
                    <View
                      key={r.runId}
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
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
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            flexWrap: "wrap",
                          }}
                        >
                          <View
                            style={{
                              paddingHorizontal: 6,
                              paddingVertical: 1.5,
                              borderRadius: 4,
                              backgroundColor: st.bg,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 10.5,
                                fontWeight: "600",
                                color: st.fg,
                              }}
                            >
                              {isZh ? st.labelZh : st.labelEn}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                          >
                            {r.operation}
                          </Text>
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.accent,
                              fontWeight: "500",
                            }}
                          >
                            {modelLabel}
                          </Text>
                          {r.reasoningEffort ? (
                            <View
                              style={{
                                paddingHorizontal: 5,
                                paddingVertical: 1,
                                borderRadius: 4,
                                backgroundColor: eTone.bg,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 10,
                                  fontWeight: "600",
                                  color: eTone.fg,
                                }}
                              >
                                {r.reasoningEffort}
                              </Text>
                            </View>
                          ) : null}
                          {r.concurrency > 0 && (
                            <Text
                              style={{
                                fontSize: 10.5,
                                color: theme.colors.foregroundMuted,
                              }}
                            >
                              c={r.concurrency}
                            </Text>
                          )}
                        </View>
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {formatShortTime(r.startedAt)} ·{" "}
                          {formatDuration(r.seconds)}
                        </Text>
                      </View>

                      <View
                        style={{
                          flexDirection: "row",
                          flexWrap: "wrap",
                          gap: 12,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("发布", "Pub")}:{" "}
                          <Text
                            style={{
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                          >
                            {r.published}/{r.planned}
                          </Text>
                          {r.failed > 0 ? (
                            <Text style={{ color: theme.colors.statusDanger }}>
                              {" "}
                              ({tr("失败", "fail")} {r.failed})
                            </Text>
                          ) : null}
                        </Text>
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          Token:{" "}
                          <Text
                            style={{
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                          >
                            {r.totalTokens > 0
                              ? formatCompactTokens(r.totalTokens)
                              : "—"}
                          </Text>
                          {r.reasoningTokens > 0
                            ? ` (${tr("思考", "think")} ${formatCompactTokens(r.reasoningTokens)})`
                            : ""}
                        </Text>
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("缓存", "Cache")}:{" "}
                          <Text
                            style={{
                              fontWeight: "600",
                              color:
                                r.cacheHitRate !== null
                                  ? theme.colors.statusSuccess
                                  : theme.colors.foregroundMuted,
                            }}
                          >
                            {r.cacheHitRate !== null
                              ? `${r.cacheHitRate.toFixed(1)}%`
                              : tr("未采集", "n/a")}
                          </Text>
                        </Text>
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("速度", "Speed")}:{" "}
                          <Text
                            style={{
                              fontWeight: "600",
                              color: theme.colors.foreground,
                            }}
                          >
                            {r.outputTokensPerSec !== null
                              ? `${r.outputTokensPerSec} tok/s`
                              : "—"}
                          </Text>
                        </Text>
                        {r.innerTurns > 0 && (
                          <Text
                            style={{
                              fontSize: 11,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {r.innerTurns}
                            {tr(" 轮", " turns")} · {r.toolCalls}
                            {tr(" 工具", " tools")}
                          </Text>
                        )}
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

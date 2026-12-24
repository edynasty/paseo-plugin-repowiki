import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  Icon,
  Loading,
  ScrollView,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type WikiPushTarget,
  type WikiPushTrigger,
  wikiTriggerAutoUpdateRpc,
  wikiTriggerHistoryRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";

export type TriggerHistoryTab = "runs" | "pushes" | "events" | "log";

export interface TriggerHistoryPanelProps {
  theme: PluginTheme;
  rootPath: string;
  projectName: string;
  initialTab?: TriggerHistoryTab;
  tabRequestSeq?: number;
  onBack(): void;
}

function formatShortTime(iso: string | undefined | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function shortSha(sha: string | undefined): string {
  if (!sha) return "";
  return sha.slice(0, 7);
}

export function TriggerHistoryPanel({
  theme,
  rootPath,
  projectName,
  initialTab,
  tabRequestSeq,
  onBack,
}: TriggerHistoryPanelProps) {
  const { tr } = useUiLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const fetchHistory = useRpc(wikiTriggerHistoryRpc);
  const triggerAuto = useRpc(wikiTriggerAutoUpdateRpc);

  const [activeTab, setActiveTab] = useState<TriggerHistoryTab>(
    initialTab ?? "runs",
  );
  const [pushTargetFilter, setPushTargetFilter] = useState<
    "all" | WikiPushTarget
  >("all");

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab, tabRequestSeq]);

  useEffect(() => {
    setPushTargetFilter("all");
  }, [rootPath]);

  const historyQuery = useQuery({
    queryKey: ["repowiki", "trigger-history", rootPath],
    queryFn: () => fetchHistory({ rootPath }),
    enabled: Boolean(rootPath),
    refetchInterval: (query) => (query.state.data?.autoRunning ? 4000 : false),
  });

  const triggerMutation = useMutation({
    mutationFn: () => triggerAuto({ rootPath }),
    onSuccess: (res) => {
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
      } else {
        toast.error(res.message);
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "trigger-history", rootPath],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "overview", rootPath],
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const data = historyQuery.data;
  const autoRuns = data?.autoHistory ?? [];
  const pushHistory = data?.pushHistory ?? [];
  const events = data?.events ?? [];
  const logTail = data?.logTail ?? "";
  const canTrigger = Boolean(data?.ok && data?.autoUpdateConfigured);
  const filteredPushHistory =
    pushTargetFilter === "all"
      ? pushHistory
      : pushHistory.filter((item) => item.target === pushTargetFilter);
  const presentPushTargets = Array.from(
    new Set(pushHistory.map((item) => item.target)),
  );
  const targetLabel = (target: WikiPushTarget): string => {
    switch (target) {
      case "github-pages":
        return "GitHub Pages";
      case "github-wiki":
        return "GitHub Wiki";
      case "git-sync":
        return tr("Git 同步", "Git Sync");
    }
  };
  const triggerLabel = (trigger: WikiPushTrigger): string => {
    switch (trigger) {
      case "manual":
        return tr("手动推送", "Manual");
      case "auto-job":
        return tr("生成后自动", "Auto (Post-Job)");
      case "auto-hook":
        return tr("Hook 自动", "Auto (Hook)");
      case "auto-sync":
        return tr("定时同步", "Auto (Sync)");
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      {/* Inline Panel Header Bar */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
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
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Icon name="ChevronLeft" size={13} color={theme.colors.foreground} />
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
              {tr("返回", "Back")}
            </Text>
          </Pressable>

          <Icon name="History" size={15} color={theme.colors.accent} />
          <Text
            numberOfLines={1}
            style={{
              fontSize: 14,
              fontWeight: "600",
              color: theme.colors.foreground,
              flexShrink: 1,
            }}
          >
            {tr(
              `触发与推送历史 · ${projectName}`,
              `Trigger & Push History · ${projectName}`,
            )}
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("立即触发测试", "Trigger Auto-Update Now")}
            disabled={!canTrigger || triggerMutation.isPending}
            onPress={() => triggerMutation.mutate()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 7,
              backgroundColor: canTrigger
                ? theme.colors.accent
                : theme.colors.surface2,
              opacity: !canTrigger || triggerMutation.isPending ? 0.5 : 1,
            }}
          >
            <Icon
              name={triggerMutation.isPending ? "Loader" : "Play"}
              size={12}
              color={
                canTrigger
                  ? theme.colors.accentForeground
                  : theme.colors.foregroundMuted
              }
            />
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: canTrigger
                  ? theme.colors.accentForeground
                  : theme.colors.foregroundMuted,
              }}
            >
              {triggerMutation.isPending
                ? tr("触发中...", "Triggering...")
                : tr("立即触发测试", "Trigger Now")}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("刷新历史", "Refresh History")}
            disabled={historyQuery.isFetching}
            onPress={() => void historyQuery.refetch()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 9,
              paddingVertical: 6,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              opacity: historyQuery.isFetching ? 0.5 : 1,
            }}
          >
            <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
            <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
              {tr("刷新", "Refresh")}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Main Scrollable Content */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: 18,
          gap: 14,
          maxWidth: 880,
          width: "100%",
          alignSelf: "center",
        }}
      >
        {/* Diagnostics Status Strip */}
        <View
          style={{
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
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 999,
                backgroundColor: data?.autoUpdateConfigured
                  ? `${theme.colors.statusSuccess}1c`
                  : theme.colors.surface2,
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: data?.autoRunning
                    ? theme.colors.accent
                    : data?.autoUpdateConfigured
                      ? theme.colors.statusSuccess
                      : theme.colors.foregroundMuted,
                }}
              />
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  color: data?.autoUpdateConfigured
                    ? theme.colors.statusSuccess
                    : theme.colors.foregroundMuted,
                }}
              >
                {data?.autoRunning
                  ? tr("后台自动更新运行中...", "Auto-Update Running...")
                  : data?.autoUpdateConfigured
                    ? tr(
                        `Hooks: ${data.hooksMode}（已授权）`,
                        `Hooks: ${data.hooksMode} (authorized)`,
                      )
                    : tr(
                        `Hooks: ${data?.hooksMode || "none"}（未启用自动更新）`,
                        `Hooks: ${data?.hooksMode || "none"} (auto disabled)`,
                      )}
              </Text>
            </View>

            {data && data.pendingEvents > 0 && (
              <View
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 999,
                  backgroundColor: `${theme.colors.statusWarning}1c`,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.statusWarning,
                  }}
                >
                  {tr(
                    `待处理事件: ${data.pendingEvents}`,
                    `Pending events: ${data.pendingEvents}`,
                  )}
                </Text>
              </View>
            )}

            {data?.lastUpdateMark && (
              <Text
                style={{
                  fontSize: 11.5,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr(
                  `最近完整覆盖：#${data.lastUpdateMark.seq}（by ${data.lastUpdateMark.by || "unknown"} · ${formatShortTime(data.lastUpdateMark.time)}）`,
                  `Last full mark: #${data.lastUpdateMark.seq} (by ${data.lastUpdateMark.by || "unknown"} · ${formatShortTime(data.lastUpdateMark.time)})`,
                )}
              </Text>
            )}
          </View>

          {data &&
            data.ok &&
            data.hooksMode === "auto" &&
            (!data.complete ||
              !data.coversProject ||
              !data.autoUpdateConfigured) && (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 6,
                  padding: 8,
                  borderRadius: 7,
                  backgroundColor: `${theme.colors.statusWarning}1c`,
                }}
              >
                <Icon
                  name="AlertTriangle"
                  size={14}
                  color={theme.colors.statusWarning}
                />
                <Text
                  style={{
                    flex: 1,
                    fontSize: 11.5,
                    lineHeight: 16,
                    color: theme.colors.statusWarning,
                  }}
                >
                  {!data.autoUpdateConfigured
                    ? tr(
                        "Hook 文件存在，但本地 git config (rwiki.autoupdate) 未开启授权。请先关闭再重新开启「自动更新」以修复。",
                        "Hook files exist, but local git config (rwiki.autoupdate) is not enabled. Toggle Auto-Update off and on to repair.",
                      )
                    : !data.complete
                      ? tr(
                          "部分 Git Hook 文件缺失或不可执行，请重新开启「自动更新」以重装。",
                          "Some Git hook files are missing or non-executable. Re-enable Auto-Update to reinstall.",
                        )
                      : tr(
                          "已安装的 Hooks 未覆盖当前项目子目录，请重新安装。",
                          "Installed hooks do not cover this project path. Reinstall hooks.",
                        )}
                </Text>
              </View>
            )}
        </View>

        {/* Tabs */}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 6,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            paddingBottom: 8,
          }}
        >
          {(
            [
              {
                id: "runs" as const,
                label: tr(
                  `自动更新记录 (${autoRuns.length})`,
                  `Auto Runs (${autoRuns.length})`,
                ),
              },
              {
                id: "pushes" as const,
                label: tr(
                  `推送历史 (${pushHistory.length})`,
                  `Push History (${pushHistory.length})`,
                ),
              },
              {
                id: "events" as const,
                label: tr(
                  `Git Hook 事件 (${events.length})`,
                  `Hook Events (${events.length})`,
                ),
              },
              {
                id: "log" as const,
                label: tr("后台日志 (auto.log)", "Background Log (auto.log)"),
              },
            ] as const
          ).map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="button"
                onPress={() => setActiveTab(tab.id)}
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 6,
                  borderRadius: 7,
                  backgroundColor: selected
                    ? `${theme.colors.accent}1a`
                    : "transparent",
                  borderWidth: 1,
                  borderColor: selected ? theme.colors.accent : "transparent",
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: selected ? "600" : "500",
                    color: selected
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted,
                  }}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Body */}
        {historyQuery.isLoading ? (
          <View style={{ paddingVertical: 32, alignItems: "center" }}>
            <Loading />
          </View>
        ) : activeTab === "pushes" ? (
          <View style={{ gap: 10 }}>
            {presentPushTargets.length > 1 && (
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                {(["all", ...presentPushTargets] as const).map((target) => {
                  const selected = pushTargetFilter === target;
                  const count =
                    target === "all"
                      ? pushHistory.length
                      : pushHistory.filter((item) => item.target === target)
                          .length;
                  return (
                    <Pressable
                      key={target}
                      accessibilityRole="button"
                      onPress={() => setPushTargetFilter(target)}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 4,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: selected
                          ? theme.colors.accent
                          : theme.colors.border,
                        backgroundColor: selected
                          ? `${theme.colors.accent}1a`
                          : theme.colors.surface1,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11.5,
                          fontWeight: selected ? "600" : "500",
                          color: selected
                            ? theme.colors.accent
                            : theme.colors.foregroundMuted,
                        }}
                      >
                        {target === "all"
                          ? tr(`全部 (${count})`, `All (${count})`)
                          : `${targetLabel(target)} (${count})`}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {filteredPushHistory.length === 0 ? (
              <Text
                style={{
                  fontSize: 12.5,
                  color: theme.colors.foregroundMuted,
                  paddingVertical: 16,
                }}
              >
                {tr(
                  "暂无推送记录。点击「手动推送」或开启自动发布/自动推送后会记录在这里。",
                  "No push history yet. Manual pushes and automatic publishes will be recorded here.",
                )}
              </Text>
            ) : (
              filteredPushHistory.map((rec) => {
                const isNoop = rec.ok && rec.changed === false;
                const badgeBg = !rec.ok
                  ? `${theme.colors.statusDanger}1c`
                  : isNoop
                    ? theme.colors.surface2
                    : `${theme.colors.statusSuccess}1c`;
                const badgeColor = !rec.ok
                  ? theme.colors.statusDanger
                  : isNoop
                    ? theme.colors.foregroundMuted
                    : theme.colors.statusSuccess;
                const statusLabel = !rec.ok
                  ? tr("失败", "Failed")
                  : isNoop
                    ? tr("无变更", "Up to date")
                    : tr("已推送", "Pushed");
                const durationLabel =
                  typeof rec.durationMs === "number"
                    ? rec.durationMs < 1000
                      ? `${rec.durationMs}ms`
                      : `${(rec.durationMs / 1000).toFixed(1)}s`
                    : null;

                return (
                  <View
                    key={rec.id}
                    style={{
                      padding: 12,
                      borderRadius: 9,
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
                        }}
                      >
                        <View
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 2,
                            borderRadius: 999,
                            backgroundColor: badgeBg,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 11,
                              fontWeight: "600",
                              color: badgeColor,
                            }}
                          >
                            {statusLabel}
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
                              fontSize: 11,
                              fontWeight: "600",
                              color: theme.colors.accent,
                            }}
                          >
                            {targetLabel(rec.target)}
                          </Text>
                        </View>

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
                              fontSize: 10.5,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {triggerLabel(rec.trigger)}
                          </Text>
                        </View>
                      </View>

                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {formatShortTime(rec.time)}
                      </Text>
                    </View>

                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 10,
                      }}
                    >
                      {typeof rec.pages === "number" && (
                        <Text
                          style={{
                            fontSize: 12,
                            color: theme.colors.foreground,
                          }}
                        >
                          {tr(`${rec.pages} 篇`, `${rec.pages} pages`)}
                        </Text>
                      )}
                      {rec.branch && (
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                            fontFamily: "monospace",
                          }}
                        >
                          {rec.branch}
                          {rec.commit ? `@${shortSha(rec.commit)}` : ""}
                        </Text>
                      )}
                      {!rec.branch && rec.commit && (
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                            fontFamily: "monospace",
                          }}
                        >
                          {shortSha(rec.commit)}
                        </Text>
                      )}
                      {durationLabel && (
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {durationLabel}
                        </Text>
                      )}
                      {rec.runId && (
                        <Text
                          style={{
                            fontSize: 11,
                            color: theme.colors.foregroundMuted,
                            fontFamily: "monospace",
                          }}
                        >
                          {rec.runId}
                        </Text>
                      )}
                      {rec.url && (
                        <ExternalLink
                          href={rec.url}
                          accessibilityLabel={tr(
                            `打开目标链接：${rec.url}`,
                            `Open target URL: ${rec.url}`,
                          )}
                        >
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.accent,
                            }}
                          >
                            {rec.target === "github-pages"
                              ? tr("打开 Pages ↗", "Open Pages ↗")
                              : tr("打开 Wiki ↗", "Open Wiki ↗")}
                          </Text>
                        </ExternalLink>
                      )}
                    </View>

                    {rec.message ? (
                      <Text
                        selectable
                        style={{
                          fontSize: 11.5,
                          lineHeight: 16,
                          color: rec.ok
                            ? theme.colors.foregroundMuted
                            : theme.colors.statusDanger,
                        }}
                      >
                        {rec.message}
                      </Text>
                    ) : null}
                  </View>
                );
              })
            )}
          </View>
        ) : data && !data.ok ? (
          <View
            style={{
              padding: 12,
              borderRadius: 8,
              backgroundColor: `${theme.colors.statusDanger}1c`,
            }}
          >
            <Text style={{ fontSize: 12.5, color: theme.colors.statusDanger }}>
              {data.error ||
                tr("读取触发历史失败", "Failed to load trigger history")}
            </Text>
          </View>
        ) : (
          <>
            {activeTab === "runs" && (
              <View style={{ gap: 10 }}>
                {autoRuns.length === 0 ? (
                  <Text
                    style={{
                      fontSize: 12.5,
                      color: theme.colors.foregroundMuted,
                      paddingVertical: 16,
                    }}
                  >
                    {tr(
                      "暂无自动更新执行记录。提交代码或点击上方「立即触发测试」后会记录在这里。",
                      "No auto-update runs recorded yet. Commit changes or click Trigger Now to test.",
                    )}
                  </Text>
                ) : (
                  autoRuns.map((run, idx) => {
                    const hasPartial = run.published > 0 && run.failed > 0;
                    const badgeBg = run.ok
                      ? `${theme.colors.statusSuccess}1c`
                      : hasPartial
                        ? `${theme.colors.statusWarning}1c`
                        : `${theme.colors.statusDanger}1c`;
                    const badgeColor = run.ok
                      ? theme.colors.statusSuccess
                      : hasPartial
                        ? theme.colors.statusWarning
                        : theme.colors.statusDanger;
                    const statusLabel = run.ok
                      ? tr("成功", "Succeeded")
                      : hasPartial
                        ? tr("部分失败", "Partial Failure")
                        : tr("失败", "Failed");

                    return (
                      <View
                        key={`${run.run ?? run.time}-${idx}`}
                        style={{
                          padding: 12,
                          borderRadius: 9,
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
                                paddingHorizontal: 7,
                                paddingVertical: 2,
                                borderRadius: 999,
                                backgroundColor: badgeBg,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11,
                                  fontWeight: "600",
                                  color: badgeColor,
                                }}
                              >
                                {statusLabel}
                              </Text>
                            </View>
                            {run.triggerEvent && (
                              <Text
                                style={{
                                  fontSize: 12,
                                  fontWeight: "500",
                                  color: theme.colors.foreground,
                                  fontFamily: "monospace",
                                }}
                              >
                                {run.triggerEvent}
                              </Text>
                            )}
                            {run.branch && (
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  color: theme.colors.foregroundMuted,
                                  fontFamily: "monospace",
                                }}
                              >
                                {run.branch}
                                {run.head ? `@${shortSha(run.head)}` : ""}
                              </Text>
                            )}
                          </View>
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {formatShortTime(run.time)}
                          </Text>
                        </View>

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
                              fontSize: 12,
                              color: theme.colors.foreground,
                            }}
                          >
                            {tr(
                              `发布 ${run.published} · 失败 ${run.failed}`,
                              `Published ${run.published} · Failed ${run.failed}`,
                            )}
                          </Text>
                          {typeof run.durationSeconds === "number" && (
                            <Text
                              style={{
                                fontSize: 11.5,
                                color: theme.colors.foregroundMuted,
                              }}
                            >
                              {`${run.durationSeconds}s`}
                            </Text>
                          )}
                          {(run.executor || run.model) && (
                            <Text
                              style={{
                                fontSize: 11.5,
                                color: theme.colors.foregroundMuted,
                                fontFamily: "monospace",
                              }}
                            >
                              {[run.executor, run.model]
                                .filter(Boolean)
                                .join(" / ")}
                            </Text>
                          )}
                          {run.run && (
                            <Text
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                                fontFamily: "monospace",
                              }}
                            >
                              {run.run}
                            </Text>
                          )}
                        </View>

                        {(run.error || run.stopped) && (
                          <Text
                            selectable
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.statusDanger,
                              fontFamily: "monospace",
                            }}
                          >
                            {run.error || `stopped: ${run.stopped}`}
                          </Text>
                        )}

                        {run.failedTasks.length > 0 && (
                          <View
                            style={{
                              padding: 9,
                              borderRadius: 6,
                              backgroundColor: theme.colors.surface0,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              gap: 4,
                            }}
                          >
                            {run.failedTasks.map((msg, i) => (
                              <Text
                                key={i}
                                selectable
                                style={{
                                  fontSize: 11.5,
                                  lineHeight: 16,
                                  color: theme.colors.statusDanger,
                                  fontFamily: "monospace",
                                }}
                              >
                                {msg}
                              </Text>
                            ))}
                          </View>
                        )}
                      </View>
                    );
                  })
                )}
              </View>
            )}

            {activeTab === "events" && (
              <View style={{ gap: 6 }}>
                {events.length === 0 ? (
                  <Text
                    style={{
                      fontSize: 12.5,
                      color: theme.colors.foregroundMuted,
                      paddingVertical: 16,
                    }}
                  >
                    {tr(
                      "暂无 Git Hook 触发事件记录。",
                      "No Git hook trigger events recorded yet.",
                    )}
                  </Text>
                ) : (
                  events.map((ev) => (
                    <View
                      key={ev.seq}
                      style={{
                        paddingVertical: 9,
                        paddingHorizontal: 11,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface1,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                          flex: 1,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                            fontFamily: "monospace",
                          }}
                        >
                          {`#${ev.seq}`}
                        </Text>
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
                              fontSize: 11.5,
                              fontWeight: "600",
                              color: theme.colors.foreground,
                              fontFamily: "monospace",
                            }}
                          >
                            {ev.event}
                          </Text>
                        </View>
                        {ev.branch && (
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foreground,
                              fontFamily: "monospace",
                            }}
                          >
                            {ev.branch}
                          </Text>
                        )}
                        {ev.head && (
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foregroundMuted,
                              fontFamily: "monospace",
                            }}
                          >
                            {shortSha(ev.head)}
                          </Text>
                        )}
                        {ev.detail && (
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {ev.detail}
                          </Text>
                        )}
                      </View>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 2,
                            borderRadius: 999,
                            backgroundColor: ev.covered
                              ? `${theme.colors.statusSuccess}1c`
                              : `${theme.colors.statusWarning}1c`,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 10.5,
                              fontWeight: "600",
                              color: ev.covered
                                ? theme.colors.statusSuccess
                                : theme.colors.statusWarning,
                            }}
                          >
                            {ev.covered
                              ? tr("已覆盖", "Covered")
                              : tr("待更新", "Pending")}
                          </Text>
                        </View>
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {formatShortTime(ev.time)}
                        </Text>
                      </View>
                    </View>
                  ))
                )}
              </View>
            )}

            {activeTab === "log" && (
              <View style={{ gap: 8 }}>
                {data?.stateDir ? (
                  <Text
                    selectable
                    style={{
                      fontSize: 11.5,
                      color: theme.colors.foregroundMuted,
                      fontFamily: "monospace",
                    }}
                  >
                    {`${data.stateDir}/auto.log`}
                  </Text>
                ) : null}
                <View
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                  }}
                >
                  <Text
                    selectable
                    style={{
                      fontSize: 11.5,
                      lineHeight: 17,
                      color: theme.colors.foreground,
                      fontFamily: "monospace",
                    }}
                  >
                    {logTail ||
                      tr("暂无 auto.log 日志输出", "No auto.log output yet")}
                  </Text>
                </View>
              </View>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}

import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  Modal,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type GitManualConflict,
  wikiGitMergeResolveRpc,
  wikiGitMergeStatusRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";

export interface WikiConflictModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: PluginTheme;
  rootPath: string;
  onTriggerUpdate?: () => void;
  onAskAssistantMerge?: (conflict: GitManualConflict) => void;
}

export function WikiConflictModal({
  open,
  onOpenChange,
  theme,
  rootPath,
  onTriggerUpdate,
  onAskAssistantMerge,
}: WikiConflictModalProps) {
  const { tr } = useUiLocale();
  const toast = useToast();
  const queryClient = useQueryClient();

  const getMergeStatus = useRpc(wikiGitMergeStatusRpc);
  const resolveConflicts = useRpc(wikiGitMergeResolveRpc);

  const [manualConflicts, setManualConflicts] = useState<GitManualConflict[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [viewTab, setViewTab] = useState<"edit" | "ours" | "theirs" | "base">("edit");
  const [draftContent, setDraftContent] = useState<string>("");
  const [lastSummary, setLastSummary] = useState<string>("");

  const statusQuery = useQuery({
    queryKey: ["repowiki", "git-merge-status", rootPath],
    queryFn: () => getMergeStatus({ rootPath }),
    enabled: open && Boolean(rootPath),
  });

  const activeConflict =
    manualConflicts.find((c) => c.path === selectedPath) ?? manualConflicts[0] ?? null;

  useEffect(() => {
    if (activeConflict) {
      setSelectedPath(activeConflict.path);
      setDraftContent(activeConflict.current || activeConflict.ours || "");
      setViewTab("edit");
    }
  }, [activeConflict?.path]);

  const autoResolveMutation = useMutation({
    mutationFn: () => resolveConflicts({ rootPath }),
    onSuccess: (res) => {
      setLastSummary(res.message);
      setManualConflicts(res.manualRequired ?? []);
      if (res.manualRequired?.length) {
        const first = res.manualRequired[0]!;
        setSelectedPath(first.path);
        setDraftContent(first.current || first.ours || "");
      }
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
      } else {
        toast.error(res.message);
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "git-merge-status", rootPath],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "git-sync-status", rootPath],
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const applyManualMutation = useMutation({
    mutationFn: async () => {
      if (!activeConflict) {
        throw new Error(tr("没有选中的冲突文件", "No conflict selected"));
      }
      return resolveConflicts({
        rootPath,
        applyPath: activeConflict.path,
        content: draftContent,
      });
    },
    onSuccess: (res) => {
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
      setManualConflicts((prev) =>
        prev.filter((c) => c.path !== activeConflict?.path),
      );
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "git-merge-status", rootPath],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "git-sync-status", rootPath],
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const st = statusQuery.data?.status;
  const totalConflicts =
    (st?.conflictedManaged.length ?? 0) +
    (st?.conflictedUnmanaged.length ?? 0) +
    (st?.conflictedMetadata.length ?? 0);

  return (
    <Modal
      title={tr("Wiki 合并冲突处理", "Wiki Merge Conflict Resolution")}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content>
        {statusQuery.isLoading ? (
          <View style={{ padding: 24, alignItems: "center" }}>
            <Loading />
          </View>
        ) : (
          <ScrollView style={{ maxHeight: 580 }}>
            <View style={{ gap: 12, paddingBottom: 10 }}>
              {/* Overview counts */}
              <View
                style={{
                  padding: 11,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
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
                  {totalConflicts > 0
                    ? tr(
                        `检测到 ${totalConflicts} 个 Wiki 冲突文件`,
                        `Detected ${totalConflicts} Wiki conflicts`,
                      )
                    : tr("当前工作区无未解决的 Wiki 冲突", "No unresolved Wiki conflicts")}
                </Text>
                <Text style={{ fontSize: 11.5, color: theme.colors.foregroundMuted }}>
                  {tr(
                    `AI 托管章节：${st?.conflictedManaged.length ?? 0} · 目录/元数据：${st?.conflictedMetadata.length ?? 0} · 人工文档 (managed: false)：${st?.conflictedUnmanaged.length ?? 0}`,
                    `AI-managed: ${st?.conflictedManaged.length ?? 0} · Metadata: ${st?.conflictedMetadata.length ?? 0} · Human-authored: ${st?.conflictedUnmanaged.length ?? 0}`,
                  )}
                </Text>
                {(st?.forceRegenerate.length ?? 0) > 0 && (
                  <Text style={{ fontSize: 11.5, color: theme.colors.accent }}>
                    {tr(
                      `待按最终代码重算的章节 (${st!.forceRegenerate.length})：${st!.forceRegenerate.join(", ")}`,
                      `Queued for regeneration (${st!.forceRegenerate.length}): ${st!.forceRegenerate.join(", ")}`,
                    )}
                  </Text>
                )}

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={autoResolveMutation.isPending}
                    onPress={() => autoResolveMutation.mutate()}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 7,
                      backgroundColor: theme.colors.accent,
                      opacity: autoResolveMutation.isPending ? 0.6 : 1,
                    }}
                  >
                    <Icon
                      name="GitMerge"
                      size={12}
                      color={theme.colors.accentForeground}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: theme.colors.accentForeground,
                      }}
                    >
                      {autoResolveMutation.isPending
                        ? tr("处理中...", "Resolving...")
                        : tr("自动处理 AI 冲突并检查人工冲突", "Auto-resolve AI & Inspect Manual")}
                    </Text>
                  </Pressable>

                  {(st?.forceRegenerate.length ?? 0) > 0 && onTriggerUpdate && (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        onTriggerUpdate();
                        onOpenChange(false);
                      }}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 7,
                        borderRadius: 7,
                        borderWidth: 1,
                        borderColor: theme.colors.accent,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "600",
                          color: theme.colors.accent,
                        }}
                      >
                        {tr("立即按最新代码增量重算", "Regenerate Affected Chapters")}
                      </Text>
                    </Pressable>
                  )}
                </View>
              </View>

              {lastSummary ? (
                <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                  {lastSummary}
                </Text>
              ) : null}

              {/* Human-authored (managed: false) conflict workbench */}
              {activeConflict && (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 9,
                    borderWidth: 1,
                    borderColor: theme.colors.statusWarning,
                    backgroundColor: theme.colors.surface1,
                    gap: 10,
                  }}
                >
                  <View style={{ gap: 2 }}>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                      }}
                    >
                      {tr("人工维护文档冲突：", "Human-authored conflict: ")}
                      {activeConflict.title || activeConflict.path}
                    </Text>
                    <Text
                      style={{
                        fontSize: 11.5,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {activeConflict.path}
                    </Text>
                  </View>

                  {manualConflicts.length > 1 && (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {manualConflicts.map((c) => {
                        const active = c.path === activeConflict.path;
                        return (
                          <Pressable
                            key={c.path}
                            onPress={() => setSelectedPath(c.path)}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: 6,
                              borderWidth: 1,
                              borderColor: active
                                ? theme.colors.accent
                                : theme.colors.border,
                              backgroundColor: active
                                ? theme.colors.accent
                                : theme.colors.surface0,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 11.5,
                                color: active
                                  ? theme.colors.accentForeground
                                  : theme.colors.foreground,
                              }}
                            >
                              {c.entryId || c.path}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  )}

                  {/* Quick tabs: Edit / Ours / Theirs / Base */}
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    {(
                      [
                        { key: "edit", label: tr("编辑合并结果", "Edit Merged") },
                        { key: "ours", label: tr("当前分支 (Ours)", "Ours") },
                        { key: "theirs", label: tr("合入分支 (Theirs)", "Theirs") },
                        { key: "base", label: tr("共同祖先 (Base)", "Base") },
                      ] as const
                    ).map((t) => (
                      <Pressable
                        key={t.key}
                        onPress={() => setViewTab(t.key)}
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 5,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor:
                            viewTab === t.key
                              ? theme.colors.accent
                              : theme.colors.border,
                          backgroundColor:
                            viewTab === t.key
                              ? theme.colors.surface2
                              : theme.colors.surface0,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontWeight: viewTab === t.key ? "600" : "400",
                            color: theme.colors.foreground,
                          }}
                        >
                          {t.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  {viewTab === "edit" ? (
                    <TextInput
                      multiline
                      value={draftContent}
                      onChangeText={setDraftContent}
                      style={{
                        minHeight: 210,
                        maxHeight: 280,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 7,
                        padding: 10,
                        fontSize: 12,
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        textAlignVertical: "top",
                      }}
                    />
                  ) : (
                    <ScrollView
                      style={{
                        maxHeight: 240,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        borderRadius: 7,
                        padding: 10,
                        backgroundColor: theme.colors.surface0,
                      }}
                    >
                      <Text
                        selectable
                        style={{ fontSize: 12, color: theme.colors.foreground }}
                      >
                        {viewTab === "ours"
                          ? activeConflict.ours
                          : viewTab === "theirs"
                            ? activeConflict.theirs
                            : activeConflict.base || tr("（无共同祖先内容）", "(No base content)")}
                      </Text>
                    </ScrollView>
                  )}

                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 8,
                      alignItems: "center",
                    }}
                  >
                    <Pressable
                      onPress={() => {
                        setDraftContent(activeConflict.ours);
                        setViewTab("edit");
                      }}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                        {tr("采用 Ours", "Use Ours")}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        setDraftContent(activeConflict.theirs);
                        setViewTab("edit");
                      }}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                        {tr("采用 Theirs", "Use Theirs")}
                      </Text>
                    </Pressable>
                    {onAskAssistantMerge && (
                      <Pressable
                        onPress={() => {
                          onAskAssistantMerge(activeConflict);
                          onOpenChange(false);
                        }}
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 6,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: theme.colors.accent,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontWeight: "600",
                            color: theme.colors.accent,
                          }}
                        >
                          {tr("交由 Wiki 助手语义合并", "Ask Wiki Assistant to Merge")}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      disabled={applyManualMutation.isPending}
                      onPress={() => applyManualMutation.mutate()}
                      style={{
                        marginLeft: "auto",
                        paddingHorizontal: 13,
                        paddingVertical: 7,
                        borderRadius: 7,
                        backgroundColor: theme.colors.accent,
                        opacity: applyManualMutation.isPending ? 0.6 : 1,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "600",
                          color: theme.colors.accentForeground,
                        }}
                      >
                        {applyManualMutation.isPending
                          ? tr("写入中...", "Applying...")
                          : tr("确认写入并暂存", "Confirm & Stage")}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              )}
            </View>
          </ScrollView>
        )}
      </Modal.Content>
    </Modal>
  );
}

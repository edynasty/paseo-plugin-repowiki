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
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type GitSyncEffectiveConfig,
  type GitSyncMode,
  type GitSyncRole,
  type GitSyncTargetType,
  wikiGitMergeSetupRpc,
  wikiGitSyncConfigGetRpc,
  wikiGitSyncConfigSaveRpc,
  wikiGitSyncMigrateCheckRpc,
  wikiGitSyncTestRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";
import { createModalPalette } from "./modalTheme";

export interface GitSyncModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: PluginTheme;
  rootPath: string;
  spaceName: string;
  onSaved?: () => void;
}

const DEFAULT_CONFIG: GitSyncEffectiveConfig = {
  mode: "local",
  targetType: "same-repo-branch",
  remote: "origin",
  remoteUrl: "",
  branch: "rwiki-docs",
  sourceBranch: "main",
  hookBranches: ["main"],
  role: "maintainer",
  autoPull: false,
  autoUpdate: false,
  autoEvolve: true,
  autoPush: false,
  autoCheckRemote: false,
  autoCommitInRepo: false,
  excludeLocally: true,
};

function CheckboxRow({
  theme,
  checked,
  label,
  hint,
  disabled,
  onToggle,
}: {
  theme: PluginTheme;
  checked: boolean;
  label: string;
  hint?: string;
  disabled?: boolean;
  onToggle(): void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onToggle}
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 9,
        paddingVertical: 5,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <View
        style={{
          width: 17,
          height: 17,
          marginTop: 1,
          borderRadius: 4,
          borderWidth: 1.5,
          borderColor: checked ? theme.colors.accent : theme.colors.border,
          backgroundColor: checked ? theme.colors.accent : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {checked && (
          <Icon
            name="Check"
            size={11}
            color={theme.colors.accentForeground}
          />
        )}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          style={{
            fontSize: 13,
            color: theme.colors.foreground,
            fontWeight: "500",
          }}
        >
          {label}
        </Text>
        {hint ? (
          <Text
            style={{
              fontSize: 11.5,
              color: theme.colors.foregroundMuted,
            }}
          >
            {hint}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export function GitSyncModal({
  open,
  onOpenChange,
  theme,
  rootPath,
  spaceName,
  onSaved,
}: GitSyncModalProps) {
  const { tr } = useUiLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const palette = useMemo(() => createModalPalette(theme), [theme]);

  const getConfig = useRpc(wikiGitSyncConfigGetRpc);
  const saveConfig = useRpc(wikiGitSyncConfigSaveRpc);
  const testConnection = useRpc(wikiGitSyncTestRpc);
  const migrateCheck = useRpc(wikiGitSyncMigrateCheckRpc);
  const setupMerge = useRpc(wikiGitMergeSetupRpc);

  const [draft, setDraft] = useState<GitSyncEffectiveConfig>(DEFAULT_CONFIG);
  const [hookBranchesText, setHookBranchesText] = useState("main");
  const [initialMode, setInitialMode] = useState<GitSyncMode>("local");
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const configQuery = useQuery({
    queryKey: ["repowiki", "git-sync-config", rootPath],
    queryFn: () => getConfig({ rootPath }),
    enabled: open && Boolean(rootPath),
  });

  useEffect(() => {
    if (open && configQuery.data?.config) {
      const cfg = configQuery.data.config;
      setDraft(cfg);
      setInitialMode(cfg.mode);
      setHookBranchesText((cfg.hookBranches ?? []).join(","));
      setTestResult(null);
    }
  }, [open, configQuery.data]);

  const migrationQuery = useQuery({
    queryKey: ["repowiki", "git-sync-migrate-check", rootPath, draft.mode],
    queryFn: () => migrateCheck({ rootPath, targetMode: draft.mode }),
    enabled: open && Boolean(rootPath) && draft.mode !== initialMode,
  });

  const buildPayload = (): GitSyncEffectiveConfig => ({
    ...draft,
    remote: draft.remote.trim() || "origin",
    remoteUrl: draft.remoteUrl.trim(),
    branch: draft.branch.trim() || "rwiki-docs",
    sourceBranch: draft.sourceBranch.trim() || "main",
    hookBranches: hookBranchesText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  });

  const handleSelectRole = (role: GitSyncRole) => {
    setDraft((prev) => {
      if (role === "reader") {
        return {
          ...prev,
          role,
          autoPull: prev.mode !== "local",
          autoUpdate: false,
          autoPush: false,
          autoCheckRemote: false,
        };
      }
      if (role === "maintainer") {
        return {
          ...prev,
          role,
          autoPull: prev.mode !== "local",
          autoUpdate: false,
          autoPush: false,
          autoCheckRemote: false,
        };
      }
      return {
        ...prev,
        role,
        autoPull: prev.mode !== "local",
        autoUpdate: true,
        autoEvolve: true,
      };
    });
  };

  const testMutation = useMutation({
    mutationFn: async () => {
      const payload = buildPayload();
      return testConnection({
        rootPath,
        mode: payload.mode,
        targetType: payload.targetType,
        remote: payload.remote,
        remoteUrl: payload.remoteUrl,
        branch: payload.branch,
      });
    },
    onSuccess: (res) => {
      setTestResult({ ok: res.ok, message: res.message });
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
      } else {
        toast.error(res.message);
      }
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, message: msg });
      toast.error(msg);
    },
  });

  const saveMutation = useMutation({
    mutationFn: async () =>
      saveConfig({
        rootPath,
        config: buildPayload(),
        applyHooks: true,
      }),
    onSuccess: (res) => {
      if (!res.ok) {
        toast.error(res.error || tr("保存同步配置失败", "Failed to save sync config"));
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "git-sync-config", rootPath],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "git-sync-status", rootPath],
      });
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "overview", rootPath],
      });
      if (res.hookWarning) {
        toast.show(
          tr(
            `同步配置已保存（Hook 提示：${res.hookWarning}）`,
            `Sync config saved (hook notice: ${res.hookWarning})`,
          ),
        );
      } else {
        toast.show(tr("Wiki 存储与同步配置已保存并应用", "Sync settings saved and applied"), {
          variant: "success",
        });
      }
      onSaved?.();
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : tr("保存失败", "Save failed"));
    },
  });

  const mergeSetupMutation = useMutation({
    mutationFn: async (uninstall: boolean) =>
      setupMerge({ rootPath, uninstall }),
    onSuccess: (res) => {
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        void queryClient.invalidateQueries({
          queryKey: ["repowiki", "git-sync-config", rootPath],
        });
      } else {
        toast.error(res.message);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const repoLabel =
    configQuery.data?.repoLabel || spaceName || rootPath;
  const currentBranch = configQuery.data?.currentBranch || "—";
  const mergeStatus = configQuery.data?.mergeStatus;
  const migCheck = migrationQuery.data?.check;

  const modeCards: Array<{
    mode: GitSyncMode;
    title: string;
    desc: string;
    recommended?: boolean;
  }> = [
    {
      mode: "local",
      title: tr("仅保存在本地", "Local only"),
      desc: tr("不与其他团队成员同步", "Do not sync with teammates"),
    },
    {
      mode: "in-repo",
      title: tr("随代码仓库提交", "Commit with code repository"),
      desc: tr(
        "拉取代码时自动获得 Wiki，配内置合并驱动避免冲突",
        "Ships inside code branches with built-in merge driver",
      ),
    },
    {
      mode: "git-branch",
      title: tr("独立 Git 分支 / 仓库", "Dedicated Git branch / repo"),
      desc: tr(
        "独立维护 Wiki，不影响代码提交与分支合并（兼容 Codeup / GitLab / Gitee / GitHub）",
        "Dedicated Wiki branch or repo, zero code history noise (Codeup / GitLab / Gitee / GitHub)",
      ),
      recommended: true,
    },
  ];

  const roleOptions: Array<{ role: GitSyncRole; label: string; hint: string }> = [
    {
      role: "reader",
      label: tr("阅读者", "Reader"),
      hint: tr("自动拉取最新 Wiki，不消耗生成额度", "Auto-pull only"),
    },
    {
      role: "maintainer",
      label: tr("维护者", "Maintainer"),
      hint: tr("自动拉取，支持手动更新与推送", "Auto-pull + manual update/push"),
    },
    {
      role: "publisher",
      label: tr("自动发布者", "Publisher"),
      hint: tr("主干变更自动增量更新，可开启自动推送", "Auto-update + optional auto-push"),
    },
  ];

  return (
    <Modal
      title={tr("Wiki 存储与同步", "Wiki Storage & Sync")}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content
        scrollable={false}
        style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 16 }}
      >
        {configQuery.isLoading ? (
          <View style={{ padding: 24, alignItems: "center" }}>
            <Loading />
          </View>
        ) : (
          <View style={{ maxHeight: 590, minHeight: 0, flexShrink: 1 }}>
            <ScrollView
              style={{ flexShrink: 1 }}
              contentContainerStyle={{ gap: 14, paddingBottom: 14 }}
            >
              {/* Current repository metadata */}
              <View
                style={{
                  padding: 10,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 5,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                    {tr("当前仓库", "Repository")}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                      flexShrink: 1,
                    }}
                  >
                    {repoLabel}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                    {tr("当前分支", "Current branch")}
                  </Text>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: theme.colors.accent,
                    }}
                  >
                    {currentBranch}
                  </Text>
                </View>
              </View>

              {/* Storage mode selection */}
              <View style={{ gap: 7 }}>
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("存储方式", "Storage Mode")}
                </Text>
                {modeCards.map((card) => {
                  const selected = draft.mode === card.mode;
                  return (
                    <Pressable
                      key={card.mode}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() =>
                        setDraft((prev) => ({ ...prev, mode: card.mode }))
                      }
                      style={{
                        flexDirection: "row",
                        alignItems: "flex-start",
                        gap: 10,
                        padding: 11,
                        borderRadius: 9,
                        borderWidth: 1,
                        borderColor: selected
                          ? palette.accentSoftBorder
                          : theme.colors.border,
                        backgroundColor: selected
                          ? palette.accentRowBg
                          : palette.subtleSurface,
                      }}
                    >
                      <View
                        style={{
                          width: 16,
                          height: 16,
                          marginTop: 2,
                          borderRadius: 8,
                          borderWidth: 1.5,
                          borderColor: selected
                            ? theme.colors.accent
                            : theme.colors.foregroundMuted,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {selected && (
                          <View
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 4,
                              backgroundColor: theme.colors.accent,
                            }}
                          />
                        )}
                      </View>
                      <View style={{ flex: 1, gap: 3 }}>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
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
                            {card.title}
                          </Text>
                          {card.recommended && (
                            <View
                              style={{
                                paddingHorizontal: 7,
                                paddingVertical: 1.5,
                                borderRadius: 999,
                                borderWidth: 1,
                                borderColor: palette.accentSoftBorder,
                                backgroundColor: palette.accentSoftBg,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 10,
                                  fontWeight: "600",
                                  color: theme.colors.accent,
                                }}
                              >
                                {tr("推荐", "Recommended")}
                              </Text>
                            </View>
                          )}
                        </View>
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {card.desc}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>

              {/* Migration safety check warning when switching modes */}
              {migCheck &&
                (migCheck.warnings.length > 0 ||
                  migCheck.trackedWikiFiles.length > 0) && (
                  <View
                    style={{
                      padding: 11,
                      borderRadius: 9,
                      borderWidth: 1,
                      borderColor: palette.warningSoftBorder,
                      backgroundColor: palette.warningSoftBg,
                      gap: 6,
                    }}
                  >
                    <View
                      style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                    >
                      <Icon
                        name="AlertTriangle"
                        size={14}
                        color={theme.colors.statusWarning}
                      />
                      <Text
                        style={{
                          fontSize: 12.5,
                          fontWeight: "600",
                          color: theme.colors.foreground,
                        }}
                      >
                        {tr("模式切换安全提示", "Safe Migration Guidance")}
                      </Text>
                    </View>
                    {migCheck.warnings.map((w, idx) => (
                      <Text
                        key={idx}
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        • {w}
                      </Text>
                    ))}
                    {migCheck.suggestedCommands.length > 0 && (
                      <View
                        style={{
                          padding: 8,
                          borderRadius: 6,
                          backgroundColor: theme.colors.surface0,
                          gap: 3,
                        }}
                      >
                        {migCheck.suggestedCommands.map((cmd, idx) => (
                          <Text
                            key={idx}
                            selectable
                            style={{
                              fontSize: 11,
                              color: theme.colors.foreground,
                            }}
                          >
                            {cmd}
                          </Text>
                        ))}
                      </View>
                    )}
                  </View>
                )}

              {/* Mode-specific Git target configuration */}
              {draft.mode === "git-branch" && (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 9,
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
                    {tr("独立 Git 目标", "Dedicated Git Target")}
                  </Text>

                  <View
                    style={{
                      flexDirection: "row",
                      padding: 2,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: palette.recessedSurface,
                    }}
                  >
                    {(
                      [
                        {
                          key: "same-repo-branch" as GitSyncTargetType,
                          label: tr("当前仓库的独立分支", "Same repo branch"),
                        },
                        {
                          key: "external-repo" as GitSyncTargetType,
                          label: tr("外部独立仓库", "External Git repo"),
                        },
                      ]
                    ).map((opt) => {
                      const active = draft.targetType === opt.key;
                      return (
                        <Pressable
                          key={opt.key}
                          onPress={() =>
                            setDraft((prev) => ({
                              ...prev,
                              targetType: opt.key,
                            }))
                          }
                          style={{
                            flex: 1,
                            paddingVertical: 6,
                            paddingHorizontal: 10,
                            borderRadius: 6,
                            backgroundColor: active
                              ? palette.elevatedSurface
                              : "transparent",
                            alignItems: "center",
                          }}
                        >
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

                  {draft.targetType === "same-repo-branch" ? (
                    <View style={{ gap: 4 }}>
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr("远端仓库 (Remote)", "Git Remote")}
                      </Text>
                      <TextInput
                        value={draft.remote}
                        onChangeText={(t) =>
                          setDraft((prev) => ({ ...prev, remote: t }))
                        }
                        placeholder="origin"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={{
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          borderRadius: 7,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          fontSize: 12.5,
                          color: theme.colors.foreground,
                          backgroundColor: theme.colors.surface0,
                        }}
                      />
                    </View>
                  ) : (
                    <View style={{ gap: 4 }}>
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr(
                          "外部 Git 仓库地址 (SSH 或 HTTPS)",
                          "External Git Repo URL (SSH or HTTPS)",
                        )}
                      </Text>
                      <TextInput
                        value={draft.remoteUrl}
                        onChangeText={(t) =>
                          setDraft((prev) => ({ ...prev, remoteUrl: t }))
                        }
                        placeholder="git@codeup.aliyun.com:org/project-wiki.git"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={{
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          borderRadius: 7,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          fontSize: 12.5,
                          color: theme.colors.foreground,
                          backgroundColor: theme.colors.surface0,
                        }}
                      />
                    </View>
                  )}

                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr("Wiki 分支", "Wiki Branch")}
                      </Text>
                      <TextInput
                        value={draft.branch}
                        onChangeText={(t) =>
                          setDraft((prev) => ({ ...prev, branch: t }))
                        }
                        placeholder="rwiki-docs"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={{
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          borderRadius: 7,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          fontSize: 12.5,
                          color: theme.colors.foreground,
                          backgroundColor: theme.colors.surface0,
                        }}
                      />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr("代码主干", "Source Branch")}
                      </Text>
                      <TextInput
                        value={draft.sourceBranch}
                        onChangeText={(t) =>
                          setDraft((prev) => ({ ...prev, sourceBranch: t }))
                        }
                        placeholder="main"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={{
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          borderRadius: 7,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          fontSize: 12.5,
                          color: theme.colors.foreground,
                          backgroundColor: theme.colors.surface0,
                        }}
                      />
                    </View>
                  </View>

                  <CheckboxRow
                    theme={theme}
                    checked={draft.excludeLocally}
                    label={tr(
                      "在 .git/info/exclude 中本地忽略 .rwiki/",
                      "Ignore .rwiki/ locally via .git/info/exclude",
                    )}
                    hint={tr(
                      "保持业务代码分支与 git status 100% 干净",
                      "Keeps code branches and git status clean",
                    )}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        excludeLocally: !prev.excludeLocally,
                      }))
                    }
                  />
                </View>
              )}

              {/* Mode 1: in-repo merge driver card */}
              {draft.mode === "in-repo" && (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 9,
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
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                      }}
                    >
                      {tr("Git Wiki 合并驱动 (merge=rwiki)", "Git Wiki Merge Driver")}
                    </Text>
                    <Text
                      style={{
                        fontSize: 11.5,
                        fontWeight: "600",
                        color:
                          mergeStatus?.mergeDriverInstalled &&
                          mergeStatus?.gitattributesConfigured
                            ? theme.colors.statusSuccess
                            : theme.colors.statusWarning,
                      }}
                    >
                      {mergeStatus?.mergeDriverInstalled &&
                      mergeStatus?.gitattributesConfigured
                        ? tr("已安装", "Installed")
                        : tr("未安装", "Not installed")}
                    </Text>
                  </View>
                  <Text
                    style={{
                      fontSize: 11.5,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tr(
                      "本地 git merge 撞上 AI 托管文档冲突时自动放行并加入重算队列；人工维护文档 (managed: false) 保留标准三方合并。",
                      "Auto-resolves AI-managed docs and queues regeneration; preserves 3-way merge for human-authored docs.",
                    )}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Pressable
                      disabled={mergeSetupMutation.isPending}
                      onPress={() => mergeSetupMutation.mutate(false)}
                      style={{
                        paddingHorizontal: 11,
                        paddingVertical: 6,
                        borderRadius: 7,
                        backgroundColor: theme.colors.accent,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: "600",
                          color: theme.colors.accentForeground,
                        }}
                      >
                        {tr("一键安装合并驱动", "Install Merge Driver")}
                      </Text>
                    </Pressable>
                    {mergeStatus?.mergeDriverInstalled && (
                      <Pressable
                        disabled={mergeSetupMutation.isPending}
                        onPress={() => mergeSetupMutation.mutate(true)}
                        style={{
                          paddingHorizontal: 11,
                          paddingVertical: 6,
                          borderRadius: 7,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("卸载", "Uninstall")}
                        </Text>
                      </Pressable>
                    )}
                  </View>

                  <CheckboxRow
                    theme={theme}
                    checked={draft.autoCommitInRepo}
                    label={tr(
                      "自动更新后自动 commit .rwiki/（默认关闭）",
                      "Auto-commit .rwiki/ after updates (off by default)",
                    )}
                    hint={tr(
                      "仅在主干分支、无其他暂存文件、无进行中合并时生效",
                      "Only runs on allowed branch with clean staging area",
                    )}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        autoCommitInRepo: !prev.autoCommitInRepo,
                      }))
                    }
                  />
                </View>
              )}

              {/* Branch allowlist + machine role + automation toggles */}
              <View
                style={{
                  padding: 12,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 10,
                }}
              >
                <View style={{ gap: 4 }}>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                    }}
                  >
                    {tr("Hook 生效分支白名单", "Hook Allowed Branches")}
                  </Text>
                  <TextInput
                    value={hookBranchesText}
                    onChangeText={setHookBranchesText}
                    placeholder="main,master,release/*"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={{
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      borderRadius: 7,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      fontSize: 12.5,
                      color: theme.colors.foreground,
                      backgroundColor: theme.colors.surface0,
                    }}
                  />
                  <Text
                    style={{
                      fontSize: 11,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tr(
                      "逗号分隔，支持通配符（如 main,release/*）。开发分支 feature/* 自动跳过，不触发更新。",
                      "Comma-separated patterns (e.g. main,release/*). Feature branches are skipped.",
                    )}
                  </Text>
                </View>

                <View style={{ gap: 6 }}>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                    }}
                  >
                    {tr("本机角色（仅保存在本机，不提交入库）", "Machine Role (local only)")}
                  </Text>
                  <View
                    style={{
                      flexDirection: "row",
                      padding: 2,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: palette.recessedSurface,
                    }}
                  >
                    {roleOptions.map((opt) => {
                      const active = draft.role === opt.role;
                      return (
                        <Pressable
                          key={opt.role}
                          onPress={() => handleSelectRole(opt.role)}
                          style={{
                            flex: 1,
                            paddingVertical: 6,
                            paddingHorizontal: 8,
                            borderRadius: 6,
                            backgroundColor: active
                              ? palette.elevatedSurface
                              : "transparent",
                            alignItems: "center",
                          }}
                        >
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
                  <Text
                    style={{
                      fontSize: 11,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {roleOptions.find((r) => r.role === draft.role)?.hint}
                  </Text>
                </View>

                <View style={{ gap: 2 }}>
                  <CheckboxRow
                    theme={theme}
                    checked={draft.autoPull}
                    disabled={draft.mode === "local"}
                    label={tr("自动拉取远端 Wiki", "Auto-pull remote Wiki")}
                    onToggle={() =>
                      setDraft((prev) => ({ ...prev, autoPull: !prev.autoPull }))
                    }
                  />
                  <CheckboxRow
                    theme={theme}
                    checked={draft.autoUpdate}
                    disabled={draft.role === "reader"}
                    label={tr(
                      "主干代码变更后自动更新",
                      "Auto-update when source branch changes",
                    )}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        autoUpdate: !prev.autoUpdate,
                      }))
                    }
                  />
                  <CheckboxRow
                    theme={theme}
                    checked={draft.autoEvolve}
                    disabled={draft.role === "reader"}
                    label={tr(
                      "自动发现新增模块（增量演进目录）",
                      "Auto-discover new modules (incremental catalog evolution)",
                    )}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        autoEvolve: !prev.autoEvolve,
                      }))
                    }
                  />
                  <CheckboxRow
                    theme={theme}
                    checked={draft.autoPush}
                    disabled={
                      draft.mode === "local" || draft.role !== "publisher"
                    }
                    label={tr(
                      "更新成功后自动推送（仅自动发布者可开启）",
                      "Auto-push after successful updates (Publisher only)",
                    )}
                    onToggle={() =>
                      setDraft((prev) => ({ ...prev, autoPush: !prev.autoPush }))
                    }
                  />
                  <CheckboxRow
                    theme={theme}
                    checked={draft.autoCheckRemote}
                    disabled={
                      draft.mode === "local" || draft.role !== "publisher"
                    }
                    label={tr(
                      "定时检查远端代码变更并自动同步",
                      "Periodically check remote source changes",
                    )}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        autoCheckRemote: !prev.autoCheckRemote,
                      }))
                    }
                  />
                </View>
              </View>

              {testResult && (
                <View
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: testResult.ok
                      ? palette.successSoftBorder
                      : palette.dangerSoftBorder,
                    backgroundColor: testResult.ok
                      ? palette.successSoftBg
                      : palette.dangerSoftBg,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      color: testResult.ok
                        ? theme.colors.statusSuccess
                        : theme.colors.statusDanger,
                    }}
                  >
                    {testResult.message}
                  </Text>
                </View>
              )}
            </ScrollView>

            {/* Sticky footer buttons */}
            <View
              style={{
                flexShrink: 0,
                flexDirection: "row",
                justifyContent: "flex-end",
                gap: 8,
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
              }}
            >
              <Pressable
                accessibilityRole="button"
                disabled={testMutation.isPending || saveMutation.isPending}
                onPress={() => testMutation.mutate()}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 7,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: palette.subtleSurface,
                  opacity: testMutation.isPending ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {testMutation.isPending
                    ? tr("测试中...", "Testing...")
                    : tr("测试连接", "Test Connection")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={saveMutation.isPending}
                onPress={() => saveMutation.mutate()}
                style={{
                  paddingHorizontal: 16,
                  paddingVertical: 7,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity: saveMutation.isPending ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {saveMutation.isPending
                    ? tr("保存中...", "Saving...")
                    : tr("保存并应用", "Save & Apply")}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}

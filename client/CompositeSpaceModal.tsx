import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  Icon,
  Modal,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type CompositeSpace,
  type ProjectSpaceFolder,
  wikiProjectSpacesRemoveCompositeRpc,
  wikiProjectSpacesUpsertCompositeRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";
import { createModalPalette, getModalInputStyle } from "./modalTheme";

export interface DraftCompositeMember {
  id?: string;
  moduleName: string;
  sourcePath: string;
  isGitRepo: boolean;
  enabled: boolean;
  exportDir: string;
}

export interface CompositeSpaceModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: PluginTheme;
  projectRootPath: string;
  projectName: string;
  availableFolders: ProjectSpaceFolder[];
  editingComposite?: CompositeSpace | null;
  initialMembers?: Array<{
    moduleName: string;
    sourcePath: string;
    isGitRepo: boolean;
  }>;
  onSaved?(composite: CompositeSpace): void;
  onRemoved?(): void;
}

function guessModuleName(sourcePath: string, projectRoot: string): string {
  const normProj = projectRoot.replace(/\/+$/, "");
  const normSrc = sourcePath.replace(/\/+$/, "");
  if (normSrc.startsWith(normProj + "/")) {
    return normSrc.slice(normProj.length + 1);
  }
  const parts = normSrc.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || "module";
}

export function CompositeSpaceModal({
  open,
  onOpenChange,
  theme,
  projectRootPath,
  projectName,
  availableFolders,
  editingComposite,
  initialMembers,
  onSaved,
  onRemoved,
}: CompositeSpaceModalProps) {
  const { isZh, tr } = useUiLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const palette = useMemo(() => createModalPalette(theme), [theme]);
  const upsertComposite = useRpc(wikiProjectSpacesUpsertCompositeRpc);
  const removeComposite = useRpc(wikiProjectSpacesRemoveCompositeRpc);

  const [name, setName] = useState("");
  const [forceMirror, setForceMirror] = useState(false);
  const [members, setMembers] = useState<DraftCompositeMember[]>([]);
  const [extraPathsInput, setExtraPathsInput] = useState("");
  const [cleanupMirrorOnDelete, setCleanupMirrorOnDelete] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editingComposite) {
      setName(editingComposite.name);
      setForceMirror(editingComposite.mode === "composite-mirror");
      setMembers(
        editingComposite.members.map((m) => ({
          id: m.id,
          moduleName: m.moduleName,
          sourcePath: m.sourcePath,
          isGitRepo: m.isGitRepo,
          enabled: m.enabled,
          exportDir: m.exportDir ?? "",
        })),
      );
    } else if (initialMembers && initialMembers.length > 0) {
      setName(isZh ? `${projectName} 汇总 Wiki` : `${projectName} Composite Wiki`);
      setForceMirror(false);
      setMembers(
        initialMembers.map((m) => ({
          moduleName: m.moduleName,
          sourcePath: m.sourcePath,
          isGitRepo: m.isGitRepo,
          enabled: true,
          exportDir: "",
        })),
      );
    } else {
      setName(isZh ? `${projectName} 汇总 Wiki` : `${projectName} Composite Wiki`);
      setForceMirror(false);
      setMembers(
        availableFolders.map((f) => ({
          moduleName: f.relativePath || f.name,
          sourcePath: f.path,
          isGitRepo: f.isGitRepo,
          enabled: true,
          exportDir: "",
        })),
      );
    }
    setExtraPathsInput("");
    setCleanupMirrorOnDelete(false);
  }, [open, editingComposite, initialMembers, projectName, availableFolders]);

  const memberPathSet = useMemo(
    () => new Set(members.map((m) => m.sourcePath)),
    [members],
  );

  const unaddedProjectFolders = useMemo(
    () => availableFolders.filter((f) => !memberPathSet.has(f.path)),
    [availableFolders, memberPathSet],
  );

  const saveMutation = useMutation({
    mutationFn: async () => {
      return upsertComposite({
        projectRootPath,
        id: editingComposite?.id,
        name: name.trim(),
        forceMirror,
        members: members.map((m) => ({
          id: m.id,
          moduleName: m.moduleName.trim() || guessModuleName(m.sourcePath, projectRootPath),
          sourcePath: m.sourcePath.trim(),
          enabled: m.enabled,
          exportDir: m.exportDir.trim() || undefined,
        })),
      });
    },
    onSuccess: (res) => {
      if (!res.ok || !res.composite) {
        toast.error(res.error || tr("保存组合 Wiki 失败", "Failed to save composite Wiki"));
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "registry"] });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "lobby-summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "overview"] });
      const modeLabel =
        res.composite.mode === "shared-parent"
          ? tr("同父目录零拷贝", "shared-parent zero-copy")
          : tr("跨路径增量镜像", "composite mirror");
      toast.show(
        tr(
          `已保存组合「${res.composite.name}」（${modeLabel}）`,
          `Saved composite "${res.composite.name}" (${modeLabel})`,
        ),
        { variant: "success" },
      );
      onSaved?.(res.composite);
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(
        err instanceof Error
          ? err.message
          : tr("保存组合失败", "Failed to save composite"),
      );
    },
  });

  const removeMutation = useMutation({
    mutationFn: async () => {
      if (!editingComposite) return null;
      return removeComposite({
        projectRootPath,
        compositeId: editingComposite.id,
        cleanupMirror: cleanupMirrorOnDelete,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "registry"] });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "lobby-summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "summaries"] });
      toast.show(tr("已移除组合 Wiki", "Composite Wiki removed"), { variant: "success" });
      onRemoved?.();
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : tr("移除失败", "Remove failed"));
    },
  });

  const handleAddManualPaths = () => {
    const lines = extraPathsInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    setMembers((prev) => {
      const existing = new Set(prev.map((m) => m.sourcePath));
      const added: DraftCompositeMember[] = [];
      for (const p of lines) {
        if (existing.has(p)) continue;
        existing.add(p);
        added.push({
          moduleName: guessModuleName(p, projectRootPath),
          sourcePath: p,
          isGitRepo: false,
          enabled: true,
          exportDir: "",
        });
      }
      return [...prev, ...added];
    });
    setExtraPathsInput("");
  };

  return (
    <Modal
      title={
        editingComposite
          ? tr(`编辑组合 Wiki · ${editingComposite.name}`, `Edit Composite Wiki · ${editingComposite.name}`)
          : tr("新建组合大 Wiki", "New Composite Wiki")
      }
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content
        scrollable={false}
        style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 16 }}
      >
        <View style={{ maxHeight: 580, minHeight: 0, flexShrink: 1 }}>
          <ScrollView
            style={{ flexShrink: 1 }}
            contentContainerStyle={{ gap: 14, paddingBottom: 14 }}
          >
            <Text
              style={{
                fontSize: 12.5,
                lineHeight: 18,
                color: theme.colors.foregroundMuted,
              }}
            >
              {tr(
                "像配置 module 一样自由组合多个目录或 .git 仓库生成一份汇总大 Wiki。所有成员在同一父目录下时自动使用零拷贝模式；跨任意路径或需独立隔离时自动使用增量镜像模式。",
                "Combine multiple folders or Git repositories into one unified Wiki. Uses zero-copy shared-parent mode when all members share a parent folder, or incremental composite-mirror mode across paths.",
              )}
            </Text>

            {/* Name */}
            <View style={{ gap: 6 }}>
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr("组合名称", "Composite Name")}
              </Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder={tr("例如：MyProject 汇总 Wiki", "e.g., MyProject Composite Wiki")}
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCorrect={false}
                style={getModalInputStyle(theme)}
              />
            </View>

            {/* Force mirror toggle */}
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: forceMirror }}
              onPress={() => setForceMirror((v) => !v)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                paddingHorizontal: 11,
                paddingVertical: 9,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: forceMirror
                  ? palette.accentSoftBorder
                  : theme.colors.border,
                backgroundColor: forceMirror
                  ? palette.accentRowBg
                  : palette.subtleSurface,
              }}
            >
              <View
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 4,
                  borderWidth: 1,
                  borderColor: forceMirror
                    ? theme.colors.accent
                    : theme.colors.border,
                  backgroundColor: forceMirror
                    ? theme.colors.accent
                    : palette.recessedSurface,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {forceMirror && (
                  <Icon
                    name="Check"
                    size={11}
                    color={theme.colors.accentForeground}
                  />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr(
                    "强制使用独立镜像空间（不修改父目录的 .rwiki/config.yaml）",
                    "Force isolated mirror space (do not modify parent .rwiki/config.yaml)",
                  )}
                </Text>
                <Text
                  style={{
                    fontSize: 11,
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr(
                    "适合在同一父目录下创建多套不同子集组合，或完全不想动原目录文件时开启。",
                    "Useful for multiple overlapping subsets under the same parent or keeping source folders untouched.",
                  )}
                </Text>
              </View>
            </Pressable>

            {/* Members list */}
            <View style={{ gap: 8 }}>
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr(
                  `包含的模块 / 仓库成员（已启用 ${members.filter((m) => m.enabled).length}/${members.length}）`,
                  `Members (${members.filter((m) => m.enabled).length}/${members.length} enabled)`,
                )}
              </Text>

              {members.length === 0 ? (
                <View
                  style={{
                    padding: 14,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tr(
                      "暂无成员，请从下方快速添加本项目子空间，或手动输入目录路径。",
                      "No members yet. Quick-add sub-spaces below or enter directory paths manually.",
                    )}
                  </Text>
                </View>
              ) : (
                <View style={{ gap: 8 }}>
                  {members.map((m, idx) => (
                    <View
                      key={`${m.sourcePath}-${idx}`}
                      style={{
                        padding: 10,
                        borderRadius: 9,
                        borderWidth: 1,
                        borderColor: m.enabled
                          ? theme.colors.border
                          : theme.colors.surface2,
                        backgroundColor: theme.colors.surface1,
                        opacity: m.enabled ? 1 : 0.6,
                        gap: 8,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <Pressable
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: m.enabled }}
                          onPress={() =>
                            setMembers((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, enabled: !item.enabled }
                                  : item,
                              ),
                            )
                          }
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 4,
                            borderWidth: 1,
                            borderColor: m.enabled
                              ? theme.colors.accent
                              : theme.colors.border,
                            backgroundColor: m.enabled
                              ? theme.colors.accent
                              : palette.recessedSurface,
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {m.enabled && (
                            <Icon
                              name="Check"
                              size={11}
                              color={theme.colors.accentForeground}
                            />
                          )}
                        </Pressable>

                        <View style={{ flex: 1 }}>
                          <TextInput
                            value={m.moduleName}
                            onChangeText={(val) =>
                              setMembers((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, moduleName: val } : item,
                                ),
                              )
                            }
                            placeholder={tr("模块别名 (如 core)", "Module alias (e.g. core)")}
                            placeholderTextColor={theme.colors.foregroundMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            spellCheck={false}
                            style={getModalInputStyle(theme, { compact: true })}
                          />
                        </View>

                        {m.isGitRepo && (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 7,
                              paddingVertical: 2,
                              borderRadius: 999,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                              backgroundColor: palette.elevatedSurface,
                            }}
                          >
                            <Icon
                              name="GitBranch"
                              size={10}
                              color={theme.colors.foregroundMuted}
                            />
                            <Text
                              style={{
                                fontSize: 10.5,
                                color: theme.colors.foregroundMuted,
                              }}
                            >
                              Git
                            </Text>
                          </View>
                        )}

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={tr("移除成员", "Remove member")}
                          onPress={() =>
                            setMembers((prev) => prev.filter((_, i) => i !== idx))
                          }
                          style={{ padding: 4 }}
                        >
                          <Icon
                            name="Trash2"
                            size={14}
                            color={theme.colors.statusDanger}
                          />
                        </Pressable>
                      </View>

                      <Text
                        numberOfLines={1}
                        style={{
                          fontSize: 11,
                          color: theme.colors.foregroundMuted,
                          fontFamily: "monospace",
                        }}
                      >
                        {tr(`源码：${m.sourcePath}`, `Source: ${m.sourcePath}`)}
                      </Text>

                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: theme.colors.foregroundMuted,
                          }}
                        >
                          {tr("模块导出目录（可选）", "Module export dir (optional)")}
                        </Text>
                        <View style={{ flex: 1 }}>
                          <TextInput
                            value={m.exportDir}
                            onChangeText={(val) =>
                              setMembers((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, exportDir: val } : item,
                                ),
                              )
                            }
                            placeholder={tr("如 docs/wiki 或绝对路径", "e.g. docs/wiki or absolute path")}
                            placeholderTextColor={theme.colors.foregroundMuted}
                            autoCapitalize="none"
                            autoCorrect={false}
                            spellCheck={false}
                            style={getModalInputStyle(theme, {
                              mono: true,
                              compact: true,
                            })}
                          />
                        </View>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </View>

            {/* Quick-add from existing project sub-folders */}
            {unaddedProjectFolders.length > 0 && (
              <View style={{ gap: 6 }}>
                <Text
                  style={{
                    fontSize: 12,
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr("从本项目已扫描子空间快速加入：", "Quick-add from project sub-spaces:")}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {unaddedProjectFolders.map((f) => (
                    <Pressable
                      key={f.id}
                      accessibilityRole="button"
                      onPress={() =>
                        setMembers((prev) => [
                          ...prev,
                          {
                            moduleName: f.relativePath || f.name,
                            sourcePath: f.path,
                            isGitRepo: f.isGitRepo,
                            enabled: true,
                            exportDir: "",
                          },
                        ])
                      }
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 9,
                        paddingVertical: 5,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface1,
                      }}
                    >
                      <Icon name="Plus" size={11} color={theme.colors.accent} />
                      <Text
                        style={{ fontSize: 12, color: theme.colors.foreground }}
                      >
                        {f.name}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}

            {/* Add arbitrary paths */}
            <View style={{ gap: 6 }}>
              <Text
                style={{
                  fontSize: 12,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr("手动添加其他目录（支持跨任意磁盘路径，每行一个）：", "Add other paths manually (one per line):")}
              </Text>
              <TextInput
                multiline
                numberOfLines={2}
                value={extraPathsInput}
                onChangeText={setExtraPathsInput}
                placeholder={"/Users/.../repo-a\n/Users/.../repo-b"}
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                style={getModalInputStyle(theme, {
                  multiline: true,
                  mono: true,
                  minHeight: 58,
                  compact: true,
                })}
              />
              <Pressable
                accessibilityRole="button"
                onPress={handleAddManualPaths}
                style={{
                  alignSelf: "flex-start",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Icon name="Plus" size={12} color={theme.colors.foreground} />
                <Text style={{ fontSize: 12, color: theme.colors.foreground }}>
                  {tr("添加到成员列表", "Add to members")}
                </Text>
              </Pressable>
            </View>

          </ScrollView>

          {/* Sticky footer actions */}
          <View
            style={{
              flexShrink: 0,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
              paddingTop: 12,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            {editingComposite ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  disabled={removeMutation.isPending}
                  onPress={() => removeMutation.mutate()}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 7,
                    borderWidth: 1,
                    borderColor: palette.dangerSoftBorder,
                    backgroundColor: palette.dangerSoftBg,
                  }}
                >
                  <Icon
                    name="Trash2"
                    size={13}
                    color={theme.colors.statusDanger}
                  />
                  <Text
                    style={{
                      fontSize: 12,
                      color: theme.colors.statusDanger,
                    }}
                  >
                    {tr("移除组合", "Remove Composite")}
                  </Text>
                </Pressable>
                {editingComposite.mode === "composite-mirror" && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setCleanupMirrorOnDelete((v) => !v)}
                    style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                  >
                    <Icon
                      name={cleanupMirrorOnDelete ? "CheckSquare" : "Square"}
                      size={12}
                      color={theme.colors.foregroundMuted}
                    />
                    <Text
                      style={{
                        fontSize: 11,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {tr("清理镜像缓存", "Clean mirror cache")}
                    </Text>
                  </Pressable>
                )}
              </View>
            ) : (
              <View />
            )}

            <View style={{ flexDirection: "row", gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => onOpenChange(false)}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: palette.subtleSurface,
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
                    : tr("保存组合 Wiki", "Save Composite Wiki")}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

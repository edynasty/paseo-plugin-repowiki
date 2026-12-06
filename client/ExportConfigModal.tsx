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
  type CompositeSpace,
  type ModuleExportRule,
  type SpaceExportConfig,
  type WikiExportResultItem,
  wikiExportConfigGetRpc,
  wikiExportConfigSaveRpc,
  wikiExportRpc,
} from "../shared/rpc";

export interface ExportConfigModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: PluginTheme;
  rootPath: string;
  spaceName: string;
  language: string;
  initialized: boolean;
  catalogPrefixes: string[];
  compositeSpace?: CompositeSpace | null;
}

export function ExportConfigModal({
  open,
  onOpenChange,
  theme,
  rootPath,
  spaceName,
  language,
  initialized,
  catalogPrefixes,
  compositeSpace,
}: ExportConfigModalProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const getExportConfig = useRpc(wikiExportConfigGetRpc);
  const saveExportConfig = useRpc(wikiExportConfigSaveRpc);
  const runExport = useRpc(wikiExportRpc);

  const [defaultDir, setDefaultDir] = useState("docs/wiki");
  const [format, setFormat] = useState<"markdown" | "json">("markdown");
  const [splitByLanguage, setSplitByLanguage] = useState(false);
  const [moduleExports, setModuleExports] = useState<ModuleExportRule[]>([]);
  const [lastResults, setLastResults] = useState<WikiExportResultItem[]>([]);
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    mode: "whole" | "modules";
    moduleRuleIds?: string[];
    conflictingFiles: string[];
  } | null>(null);

  const configQuery = useQuery({
    queryKey: ["repowiki", "export-config", rootPath],
    queryFn: () => getExportConfig({ rootPath }),
    enabled: open && Boolean(rootPath),
  });

  useEffect(() => {
    if (!open) {
      setPendingOverwrite(null);
    }
  }, [open]);

  useEffect(() => {
    if (open && configQuery.data?.config) {
      const cfg = configQuery.data.config;
      setDefaultDir(cfg.defaultDir || "docs/wiki");
      setFormat(cfg.format || "markdown");
      setSplitByLanguage(Boolean(cfg.splitByLanguage));
      setModuleExports(cfg.moduleExports ?? []);
    }
  }, [open, configQuery.data]);

  const buildCurrentConfig = (): SpaceExportConfig => ({
    defaultDir: defaultDir.trim() || "docs/wiki",
    format,
    splitByLanguage,
    moduleExports: moduleExports
      .map((r) => ({
        ...r,
        label: r.label.trim() || r.entryPrefix.trim() || "全部",
        entryPrefix: r.entryPrefix.trim(),
        targetDir: r.targetDir.trim(),
      }))
      .filter((r) => Boolean(r.targetDir)),
  });

  const saveMutation = useMutation({
    mutationFn: async () =>
      saveExportConfig({
        rootPath,
        config: buildCurrentConfig(),
      }),
    onSuccess: (res) => {
      if (!res.ok) {
        toast.error(res.error || "保存导出配置失败");
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "export-config", rootPath],
      });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "registry"] });
      toast.show("导出配置已保存", { variant: "success" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "保存失败");
    },
  });

  const exportMutation = useMutation({
    mutationFn: async (opts: {
      mode: "whole" | "modules";
      moduleRuleIds?: string[];
      allowOverwrite?: boolean;
    }) => {
      // Persist config first so module rules / defaultDir are always up-to-date
      const saved = await saveExportConfig({
        rootPath,
        config: buildCurrentConfig(),
      });
      if (!saved.ok) {
        throw new Error(saved.error || "导出配置校验失败");
      }
      return runExport({
        rootPath,
        language,
        mode: opts.mode,
        targetDir: opts.mode === "whole" ? defaultDir.trim() || "docs/wiki" : undefined,
        format,
        splitByLanguage,
        moduleRuleIds: opts.moduleRuleIds,
        allowOverwrite: Boolean(opts.allowOverwrite),
      });
    },
    onSuccess: (res, vars) => {
      setLastResults(res.results ?? []);
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "export-config", rootPath],
      });
      if (res.requiresConfirmation && (res.conflictingFiles?.length ?? 0) > 0) {
        setPendingOverwrite({
          mode: vars.mode,
          moduleRuleIds: vars.moduleRuleIds,
          conflictingFiles: res.conflictingFiles ?? [],
        });
        toast.show("目标目录存在冲突文件，请先核对并确认是否覆盖", {
          variant: "warning",
        });
        return;
      }
      setPendingOverwrite(null);
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
      } else {
        toast.error(res.message);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "导出失败");
    },
  });

  const handleAddRule = () => {
    setModuleExports((prev) => [
      ...prev,
      {
        id: `mod-${Date.now().toString(36)}-${prev.length}`,
        label: "",
        entryPrefix: "",
        targetDir: "docs/wiki-module",
        enabled: true,
      },
    ]);
  };

  const handleSeedFromCompositeMembers = () => {
    if (!compositeSpace) return;
    setModuleExports((prev) => {
      const existingPrefixes = new Set(prev.map((r) => r.entryPrefix));
      const added: ModuleExportRule[] = [];
      for (const m of compositeSpace.members) {
        if (!m.enabled || existingPrefixes.has(m.moduleName)) continue;
        added.push({
          id: `member-${m.id}`,
          label: m.moduleName,
          entryPrefix: m.moduleName,
          targetDir: m.exportDir?.trim() || "docs/wiki",
          enabled: true,
        });
      }
      return [...prev, ...added];
    });
  };

  const handleSeedFromCatalogGroups = () => {
    if (catalogPrefixes.length === 0) {
      toast.show("当前 Wiki 暂无可填充的模块前缀", { variant: "info" });
      return;
    }
    setModuleExports((prev) => {
      const existingPrefixes = new Set(prev.map((r) => r.entryPrefix));
      const added: ModuleExportRule[] = [];
      for (const prefix of catalogPrefixes) {
        if (existingPrefixes.has(prefix)) continue;
        added.push({
          id: `cat-${prefix}`,
          label: prefix,
          entryPrefix: prefix,
          targetDir: `docs/wiki/${prefix}`,
          enabled: true,
        });
      }
      return [...prev, ...added];
    });
  };

  return (
    <Modal
      title={`导出配置与执行 · ${spaceName}`}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content>
        <ScrollView style={{ maxHeight: 580 }}>
          <View style={{ gap: 16, paddingBottom: 8 }}>
            {/* Overwrite Confirmation Banner (shown only when target contains unowned/modified files) */}
            {pendingOverwrite && (
              <View
                style={{
                  padding: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.statusWarning,
                  backgroundColor: theme.colors.surface1,
                  gap: 10,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Icon
                    name="AlertTriangle"
                    size={15}
                    color={theme.colors.statusWarning}
                  />
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 13,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                    }}
                  >
                    确认覆盖以下 {pendingOverwrite.conflictingFiles.length} 个已有文件？
                  </Text>
                </View>

                <Text
                  style={{
                    fontSize: 11.5,
                    color: theme.colors.foregroundMuted,
                    lineHeight: 17,
                  }}
                >
                  以下文件并非由 RepoWiki 生成，或在上次导出后被本地修改过。本次导出尚未写入任何文件；请核对具体路径后再决定是否覆盖：
                </Text>

                <View
                  style={{
                    maxHeight: 160,
                    padding: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface0,
                    gap: 4,
                  }}
                >
                  <ScrollView nestedScrollEnabled style={{ maxHeight: 144 }}>
                    <View style={{ gap: 4 }}>
                      {pendingOverwrite.conflictingFiles.map((filePath) => (
                        <Text
                          key={filePath}
                          selectable
                          style={{
                            fontSize: 11.5,
                            fontFamily: "monospace",
                            color: theme.colors.statusWarning,
                          }}
                        >
                          {filePath}
                        </Text>
                      ))}
                    </View>
                  </ScrollView>
                </View>

                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "flex-end",
                    gap: 8,
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="取消覆盖导出"
                    onPress={() => setPendingOverwrite(null)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 7,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface2,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        color: theme.colors.foreground,
                      }}
                    >
                      取消
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="确认覆盖以上文件并导出"
                    disabled={exportMutation.isPending}
                    onPress={() =>
                      exportMutation.mutate({
                        mode: pendingOverwrite.mode,
                        moduleRuleIds: pendingOverwrite.moduleRuleIds,
                        allowOverwrite: true,
                      })
                    }
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 7,
                      backgroundColor: theme.colors.statusWarning,
                      opacity: exportMutation.isPending ? 0.5 : 1,
                    }}
                  >
                    <Icon
                      name={exportMutation.isPending ? "Loader" : "AlertTriangle"}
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
                      {exportMutation.isPending
                        ? "覆盖导出中..."
                        : "确认覆盖以上文件并导出"}
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}

            {/* Section 1: Whole-space export */}
            <View
              style={{
                padding: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 10,
              }}
            >
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                整库导出目录
              </Text>
              <Text
                style={{
                  fontSize: 11.5,
                  color: theme.colors.foregroundMuted,
                }}
              >
                支持相对当前空间根目录（如 docs/wiki）或任意绝对路径。注意：不能导出到 .rwiki/ 内部。
              </Text>

              <TextInput
                value={defaultDir}
                onChangeText={setDefaultDir}
                placeholder="docs/wiki 或 /Users/.../wiki-output"
                style={{ fontSize: 12.5, fontFamily: "monospace" }}
              />

              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", gap: 6 }}>
                  {(["markdown", "json"] as const).map((fmt) => {
                    const active = format === fmt;
                    return (
                      <Pressable
                        key={fmt}
                        accessibilityRole="button"
                        onPress={() => setFormat(fmt)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: active
                            ? theme.colors.accent
                            : theme.colors.border,
                          backgroundColor: active
                            ? theme.colors.surface2
                            : theme.colors.surface0,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: active ? "600" : "400",
                            color: active
                              ? theme.colors.accent
                              : theme.colors.foregroundMuted,
                          }}
                        >
                          {fmt === "markdown" ? "Markdown" : "JSON"}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSplitByLanguage((v) => !v)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Icon
                    name={splitByLanguage ? "CheckSquare" : "Square"}
                    size={13}
                    color={
                      splitByLanguage
                        ? theme.colors.accent
                        : theme.colors.foregroundMuted
                    }
                  />
                  <Text
                    style={{ fontSize: 12, color: theme.colors.foreground }}
                  >
                    按语言分目录（/{language}）
                  </Text>
                </Pressable>
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  disabled={!initialized || exportMutation.isPending}
                  onPress={() => exportMutation.mutate({ mode: "whole" })}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 8,
                    backgroundColor: theme.colors.accent,
                    opacity: !initialized || exportMutation.isPending ? 0.5 : 1,
                  }}
                >
                  {exportMutation.isPending ? (
                    <Icon
                      name="Loader"
                      size={13}
                      color={theme.colors.accentForeground}
                    />
                  ) : (
                    <Icon
                      name="Download"
                      size={13}
                      color={theme.colors.accentForeground}
                    />
                  )}
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: "600",
                      color: theme.colors.accentForeground,
                    }}
                  >
                    立即导出整库
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  disabled={saveMutation.isPending}
                  onPress={() => saveMutation.mutate()}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface0,
                  }}
                >
                  <Text
                    style={{ fontSize: 12.5, color: theme.colors.foreground }}
                  >
                    仅保存配置
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Section 2: Module-level export rules */}
            <View
              style={{
                padding: 12,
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
                  flexWrap: "wrap",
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
                  按模块映射导出（像 module 一样指定目标目录）
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {compositeSpace && (
                    <Pressable
                      accessibilityRole="button"
                      onPress={handleSeedFromCompositeMembers}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                      }}
                    >
                      <Text
                        style={{ fontSize: 11.5, color: theme.colors.accent }}
                      >
                        从组合子成员填充
                      </Text>
                    </Pressable>
                  )}
                  {catalogPrefixes.length > 0 && (
                    <Pressable
                      accessibilityRole="button"
                      onPress={handleSeedFromCatalogGroups}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        从目录大纲填充
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    onPress={handleAddRule}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface0,
                    }}
                  >
                    <Icon name="Plus" size={11} color={theme.colors.foreground} />
                    <Text
                      style={{ fontSize: 11.5, color: theme.colors.foreground }}
                    >
                      新增规则
                    </Text>
                  </Pressable>
                </View>
              </View>

              <Text
                style={{
                  fontSize: 11.5,
                  color: theme.colors.foregroundMuted,
                }}
              >
                按词条目录前缀或组合子成员匹配文档，分别导出到各自指定目录（组合子成员的相对路径默认相对于该子仓库自身根目录）。
              </Text>

              {moduleExports.length === 0 ? (
                <Text
                  style={{
                    fontSize: 12,
                    color: theme.colors.foregroundMuted,
                    paddingVertical: 6,
                  }}
                >
                  暂无模块导出规则，点击上方按钮添加或一键填充。
                </Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {moduleExports.map((rule, idx) => (
                    <View
                      key={rule.id}
                      style={{
                        padding: 9,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: theme.colors.surface0,
                        opacity: rule.enabled ? 1 : 0.55,
                        gap: 6,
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
                          accessibilityRole="button"
                          onPress={() =>
                            setModuleExports((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, enabled: !r.enabled } : r,
                              ),
                            )
                          }
                        >
                          <Icon
                            name={rule.enabled ? "CheckSquare" : "Square"}
                            size={14}
                            color={
                              rule.enabled
                                ? theme.colors.accent
                                : theme.colors.foregroundMuted
                            }
                          />
                        </Pressable>

                        <View style={{ flex: 1 }}>
                          <TextInput
                            value={rule.entryPrefix}
                            onChangeText={(val) =>
                              setModuleExports((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        entryPrefix: val,
                                        label: r.label || val,
                                      }
                                    : r,
                                ),
                              )
                            }
                            placeholder="模块前缀（如 core / cli-commands，留空=全部）"
                            style={{ fontSize: 12 }}
                          />
                        </View>

                        <Pressable
                          accessibilityRole="button"
                          disabled={!initialized || exportMutation.isPending}
                          onPress={() =>
                            exportMutation.mutate({
                              mode: "modules",
                              moduleRuleIds: [rule.id],
                            })
                          }
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: theme.colors.accent,
                          }}
                        >
                          <Text
                            style={{ fontSize: 11, color: theme.colors.accent }}
                          >
                            导出
                          </Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            setModuleExports((prev) =>
                              prev.filter((_, i) => i !== idx),
                            )
                          }
                          style={{ padding: 3 }}
                        >
                          <Icon
                            name="Trash2"
                            size={13}
                            color={theme.colors.statusDanger}
                          />
                        </Pressable>
                      </View>

                      <TextInput
                        value={rule.targetDir}
                        onChangeText={(val) =>
                          setModuleExports((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, targetDir: val } : r,
                            ),
                          )
                        }
                        placeholder="导出目标目录（如 docs/wiki 或 /abs/path）"
                        style={{ fontSize: 11.5, fontFamily: "monospace" }}
                      />
                    </View>
                  ))}

                  <Pressable
                    accessibilityRole="button"
                    disabled={
                      !initialized ||
                      exportMutation.isPending ||
                      moduleExports.filter((r) => r.enabled).length === 0
                    }
                    onPress={() => exportMutation.mutate({ mode: "modules" })}
                    style={{
                      alignSelf: "flex-start",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      paddingHorizontal: 13,
                      paddingVertical: 8,
                      borderRadius: 8,
                      backgroundColor: theme.colors.statusSuccess,
                      opacity:
                        !initialized ||
                        exportMutation.isPending ||
                        moduleExports.filter((r) => r.enabled).length === 0
                          ? 0.45
                          : 1,
                    }}
                  >
                    <Icon
                      name="FolderOutput"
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
                      一键导出全部已启用模块 ({moduleExports.filter((r) => r.enabled).length})
                    </Text>
                  </Pressable>
                </View>
              )}
            </View>

            {/* Export Results */}
            {lastResults.length > 0 && (
              <View
                style={{
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 6,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  最近导出结果
                </Text>
                {lastResults.map((item) => (
                  <View key={item.id} style={{ gap: 2 }}>
                    <Text
                      style={{
                        fontSize: 12,
                        color: item.ok
                          ? theme.colors.statusSuccess
                          : theme.colors.statusDanger,
                      }}
                    >
                      {item.ok ? "✓" : "✗"} {item.label}：{item.message}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        </ScrollView>
      </Modal.Content>
    </Modal>
  );
}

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
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type ProjectSpaceFolder,
  type ScannedDirectory,
  wikiProjectSpacesUpsertFoldersRpc,
  wikiScanDirectoriesRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";

export interface DirectoryScannerModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: PluginTheme;
  projectRootPath: string;
  projectName: string;
  existingFolders: ProjectSpaceFolder[];
  onFoldersAdded?(firstAddedPath?: string): void;
  onCreateCompositeFromItems?(
    items: Array<{ moduleName: string; sourcePath: string; isGitRepo: boolean }>,
  ): void;
}

function parseInputPaths(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function DirectoryScannerModal({
  open,
  onOpenChange,
  theme,
  projectRootPath,
  projectName,
  existingFolders,
  onFoldersAdded,
  onCreateCompositeFromItems,
}: DirectoryScannerModalProps) {
  const { tr } = useUiLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const scanDirectories = useRpc(wikiScanDirectoriesRpc);
  const upsertFolders = useRpc(wikiProjectSpacesUpsertFoldersRpc);

  const [pathsInput, setPathsInput] = useState(projectRootPath);
  const [maxDepth, setMaxDepth] = useState<number>(3);
  const [includeNonGit, setIncludeNonGit] = useState<boolean>(true);
  const [scannedItems, setScannedItems] = useState<ScannedDirectory[]>([]);
  const [scanErrors, setScanErrors] = useState<string[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [hasScanned, setHasScanned] = useState(false);

  useEffect(() => {
    if (open) {
      setPathsInput(projectRootPath);
      setScannedItems([]);
      setScanErrors([]);
      setSelectedPaths(new Set());
      setHasScanned(false);
    }
  }, [open, projectRootPath]);

  const existingPathSet = useMemo(
    () => new Set(existingFolders.map((f) => f.path)),
    [existingFolders],
  );

  const scanMutation = useMutation({
    mutationFn: async () => {
      const paths = parseInputPaths(pathsInput);
      if (paths.length === 0) {
        throw new Error(tr("请至少输入一个目录路径", "Please enter at least one directory path"));
      }
      return scanDirectories({
        paths,
        maxDepth,
        includeNonGitDirectChildren: includeNonGit,
      });
    },
    onSuccess: (res) => {
      setHasScanned(true);
      setScannedItems(res.items);
      setScanErrors(res.errors);
      // Pre-select all discovered Git repos by default
      const defaultSelected = new Set(
        res.items.filter((i) => i.isGitRepo).map((i) => i.path),
      );
      setSelectedPaths(defaultSelected);
      if (res.items.length === 0 && res.errors.length === 0) {
        toast.show(
          tr("未在指定目录下扫描到子 Git 仓库或子目录", "No nested Git repos or subdirectories found"),
          { variant: "info" },
        );
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : tr("扫描失败", "Scan failed"));
    },
  });

  const addFoldersMutation = useMutation({
    mutationFn: async (folders: Array<{ path: string; name?: string }>) => {
      return upsertFolders({
        projectRootPath,
        folders,
      });
    },
    onSuccess: (res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "registry"] });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "lobby-summaries"] });
      void queryClient.invalidateQueries({ queryKey: ["repowiki", "summaries"] });
      if (res.errors.length > 0) {
        toast.error(res.errors.join(tr("；", "; ")));
      } else {
        toast.show(
          tr(
            `已添加 ${vars.length} 个子空间到 ${projectName}`,
            `Added ${vars.length} sub-space(s) to ${projectName}`,
          ),
          { variant: "success" },
        );
      }
      onFoldersAdded?.(vars[0]?.path);
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : tr("添加目录失败", "Failed to add folders"));
    },
  });

  const toggleSelect = (itemPath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(itemPath)) next.delete(itemPath);
      else next.add(itemPath);
      return next;
    });
  };

  const selectedItems = useMemo(
    () => scannedItems.filter((i) => selectedPaths.has(i.path)),
    [scannedItems, selectedPaths],
  );

  const handleDirectAddTypedPaths = () => {
    const rawPaths = parseInputPaths(pathsInput).filter(
      (p) => p !== projectRootPath,
    );
    if (rawPaths.length === 0) {
      toast.show(
        tr(
          "请输入除当前项目根目录以外的其他目录路径（每行一个）",
          "Enter directory paths other than the project root (one per line)",
        ),
        { variant: "info" },
      );
      return;
    }
    addFoldersMutation.mutate(rawPaths.map((p) => ({ path: p })));
  };

  const handleAddSelectedAsSpaces = () => {
    if (selectedItems.length === 0) {
      toast.show(
        tr("请先勾选至少一个目录或 Git 仓库", "Select at least one folder or Git repo first"),
        { variant: "info" },
      );
      return;
    }
    addFoldersMutation.mutate(
      selectedItems.map((item) => ({
        path: item.path,
        name: item.relativePath || item.name,
      })),
    );
  };

  const handleCombineSelected = () => {
    if (selectedItems.length === 0) {
      toast.show(
        tr("请先勾选至少一个要组合的目录或 Git 仓库", "Select at least one folder or Git repo to combine"),
        { variant: "info" },
      );
      return;
    }
    onOpenChange(false);
    onCreateCompositeFromItems?.(
      selectedItems.map((item) => ({
        moduleName: item.relativePath || item.name,
        sourcePath: item.path,
        isGitRepo: item.isGitRepo,
      })),
    );
  };

  return (
    <Modal
      title={tr(`扫描 Git 与管理目录 · ${projectName}`, `Scan Git & Folders · ${projectName}`)}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content>
        <ScrollView style={{ maxHeight: 560 }}>
          <View style={{ gap: 14, paddingBottom: 8 }}>
            <Text
              style={{
                fontSize: 12.5,
                lineHeight: 18,
                color: theme.colors.foregroundMuted,
              }}
            >
              {tr(
                "输入一个或多个目录路径（每行一个）。可以一键扫描其中的嵌套 .git 仓库和普通子目录，将它们作为独立 Wiki 子空间加入本项目，或灵活组合成汇总大 Wiki。",
                "Enter one or more directory paths (one per line) to discover nested Git repositories and subdirectories, add them as standalone sub-spaces, or combine them into a composite Wiki.",
              )}
            </Text>

            {/* Multi-line path input */}
            <View style={{ gap: 6 }}>
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                {tr("目标目录路径（每行一个）", "Directory paths (one per line)")}
              </Text>
              <TextInput
                multiline
                numberOfLines={3}
                value={pathsInput}
                onChangeText={setPathsInput}
                placeholder="/path/to/workspace&#10;/path/to/another-repo"
                style={{
                  minHeight: 72,
                  fontSize: 12.5,
                  fontFamily: "monospace",
                }}
              />
            </View>

            {/* Scan options row */}
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text
                  style={{ fontSize: 12, color: theme.colors.foregroundMuted }}
                >
                  {tr("扫描深度", "Max depth")}
                </Text>
                {[1, 2, 3, 4].map((d) => {
                  const active = maxDepth === d;
                  return (
                    <Pressable
                      key={d}
                      accessibilityRole="button"
                      onPress={() => setMaxDepth(d)}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 4,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: active
                          ? theme.colors.accent
                          : theme.colors.border,
                        backgroundColor: active
                          ? theme.colors.surface2
                          : theme.colors.surface1,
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
                        {tr(`${d}层`, `Depth ${d}`)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable
                accessibilityRole="button"
                onPress={() => setIncludeNonGit((v) => !v)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: includeNonGit
                    ? theme.colors.accent
                    : theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Icon
                  name={includeNonGit ? "CheckSquare" : "Square"}
                  size={13}
                  color={
                    includeNonGit
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted
                  }
                />
                <Text
                  style={{
                    fontSize: 12,
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("包含一级普通子目录", "Include non-Git direct children")}
                </Text>
              </Pressable>
            </View>

            {/* Primary scan + direct add buttons */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                disabled={scanMutation.isPending}
                onPress={() => scanMutation.mutate()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity: scanMutation.isPending ? 0.6 : 1,
                }}
              >
                {scanMutation.isPending ? (
                  <Icon
                    name="Loader"
                    size={13}
                    color={theme.colors.accentForeground}
                  />
                ) : (
                  <Icon
                    name="Search"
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
                  {scanMutation.isPending
                    ? tr("扫描中...", "Scanning...")
                    : tr("扫描子目录与 Git 仓库", "Scan Subfolders & Git Repos")}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={addFoldersMutation.isPending}
                onPress={handleDirectAddTypedPaths}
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
                  name="FolderPlus"
                  size={13}
                  color={theme.colors.foreground}
                />
                <Text
                  style={{
                    fontSize: 12.5,
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("直接添加输入路径为子空间", "Add entered paths directly")}
                </Text>
              </Pressable>
            </View>

            {/* Errors */}
            {scanErrors.length > 0 && (
              <View
                style={{
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.statusDanger,
                  backgroundColor: theme.colors.surface1,
                  gap: 4,
                }}
              >
                {scanErrors.map((err, idx) => (
                  <Text
                    key={idx}
                    style={{ fontSize: 12, color: theme.colors.statusDanger }}
                  >
                    {err}
                  </Text>
                ))}
              </View>
            )}

            {/* Scan Results */}
            {hasScanned && (
              <View style={{ gap: 8 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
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
                    {tr(
                      `扫描结果（共 ${scannedItems.length} 项，已选 ${selectedPaths.size} 项）`,
                      `Results (${scannedItems.length} found, ${selectedPaths.size} selected)`,
                    )}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() =>
                        setSelectedPaths(new Set(scannedItems.map((i) => i.path)))
                      }
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 5,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr("全选", "All")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() =>
                        setSelectedPaths(
                          new Set(
                            scannedItems
                              .filter((i) => i.isGitRepo)
                              .map((i) => i.path),
                          ),
                        )
                      }
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 5,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr("仅选 Git", "Git only")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setSelectedPaths(new Set())}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 5,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr("清空", "Clear")}
                      </Text>
                    </Pressable>
                  </View>
                </View>

                {scannedItems.length === 0 ? (
                  <View
                    style={{
                      padding: 16,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface1,
                      alignItems: "center",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {tr("未发现符合条件的 Git 仓库或子目录", "No matching Git repos or subdirectories found")}
                    </Text>
                  </View>
                ) : (
                  <View
                    style={{
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: theme.colors.surface1,
                      overflow: "hidden",
                    }}
                  >
                    {scannedItems.map((item, idx) => {
                      const checked = selectedPaths.has(item.path);
                      const alreadyAdded = existingPathSet.has(item.path);
                      return (
                        <Pressable
                          key={item.path}
                          accessibilityRole="button"
                          onPress={() => toggleSelect(item.path)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 10,
                            paddingHorizontal: 12,
                            paddingVertical: 9,
                            borderTopWidth: idx === 0 ? 0 : 1,
                            borderTopColor: theme.colors.border,
                            backgroundColor: checked
                              ? theme.colors.surface2
                              : "transparent",
                          }}
                        >
                          <Icon
                            name={checked ? "CheckSquare" : "Square"}
                            size={14}
                            color={
                              checked
                                ? theme.colors.accent
                                : theme.colors.foregroundMuted
                            }
                          />
                          <View style={{ flex: 1, gap: 2 }}>
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                flexWrap: "wrap",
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
                                {item.relativePath || item.name}
                              </Text>
                              {item.isGitRepo && (
                                <View
                                  style={{
                                    paddingHorizontal: 6,
                                    paddingVertical: 1,
                                    borderRadius: 4,
                                    backgroundColor: theme.colors.surface0,
                                    borderWidth: 1,
                                    borderColor: theme.colors.accent,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 10.5,
                                      color: theme.colors.accent,
                                    }}
                                  >
                                    Git{item.branch ? ` · ${item.branch}` : ""}
                                  </Text>
                                </View>
                              )}
                              {item.hasRwiki && (
                                <View
                                  style={{
                                    paddingHorizontal: 6,
                                    paddingVertical: 1,
                                    borderRadius: 4,
                                    borderWidth: 1,
                                    borderColor: theme.colors.statusSuccess,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 10.5,
                                      color: theme.colors.statusSuccess,
                                    }}
                                  >
                                    {tr("已有 .rwiki", "Has .rwiki")}
                                  </Text>
                                </View>
                              )}
                              {alreadyAdded && (
                                <Text
                                  style={{
                                    fontSize: 10.5,
                                    color: theme.colors.foregroundMuted,
                                  }}
                                >
                                  {tr("已加入子空间", "Already added")}
                                </Text>
                              )}
                            </View>
                            <Text
                              numberOfLines={1}
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                                fontFamily: "monospace",
                              }}
                            >
                              {item.path}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                {/* Action buttons for selected scan items */}
                {scannedItems.length > 0 && (
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 8,
                      paddingTop: 4,
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      disabled={
                        selectedItems.length === 0 || addFoldersMutation.isPending
                      }
                      onPress={handleAddSelectedAsSpaces}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 13,
                        paddingVertical: 8,
                        borderRadius: 8,
                        backgroundColor: theme.colors.statusSuccess,
                        opacity:
                          selectedItems.length === 0 || addFoldersMutation.isPending
                            ? 0.45
                            : 1,
                      }}
                    >
                      <Icon
                        name="GitBranch"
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
                        {tr(
                          `加入独立子空间 (${selectedItems.length})`,
                          `Add as Sub-spaces (${selectedItems.length})`,
                        )}
                      </Text>
                    </Pressable>

                    {onCreateCompositeFromItems && (
                      <Pressable
                        accessibilityRole="button"
                        disabled={selectedItems.length === 0}
                        onPress={handleCombineSelected}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 6,
                          paddingHorizontal: 13,
                          paddingVertical: 8,
                          borderRadius: 8,
                          backgroundColor: theme.colors.accent,
                          opacity: selectedItems.length === 0 ? 0.45 : 1,
                        }}
                      >
                        <Icon
                          name="Layers"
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
                          {tr(
                            `组合为大 Wiki (${selectedItems.length})`,
                            `Combine into Composite (${selectedItems.length})`,
                          )}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            )}
          </View>
        </ScrollView>
      </Modal.Content>
    </Modal>
  );
}

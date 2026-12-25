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
  type ProjectSpaceFolder,
  type ScannedDirectory,
  wikiProjectSpacesUpsertFoldersRpc,
  wikiScanDirectoriesRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";
import { createModalPalette, getModalInputStyle } from "./modalTheme";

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
  const palette = useMemo(() => createModalPalette(theme), [theme]);

  const [pathsInput, setPathsInput] = useState(projectRootPath);
  const [inputFocused, setInputFocused] = useState(false);
  const [maxDepth, setMaxDepth] = useState<number>(3);
  const [includeNonGit, setIncludeNonGit] = useState<boolean>(true);
  const [scannedItems, setScannedItems] = useState<ScannedDirectory[]>([]);
  const [scanErrors, setScanErrors] = useState<string[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [hasScanned, setHasScanned] = useState(false);

  useEffect(() => {
    if (open) {
      setPathsInput(projectRootPath);
      setInputFocused(false);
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
        throw new Error(
          tr(
            "请至少输入一个目录路径",
            "Please enter at least one directory path",
          ),
        );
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
          tr(
            "未在指定目录下扫描到子 Git 仓库或子目录",
            "No nested Git repos or subdirectories found",
          ),
          { variant: "info" },
        );
      }
    },
    onError: (err) => {
      toast.error(
        err instanceof Error ? err.message : tr("扫描失败", "Scan failed"),
      );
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
      void queryClient.invalidateQueries({
        queryKey: ["repowiki", "lobby-summaries"],
      });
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
      toast.error(
        err instanceof Error
          ? err.message
          : tr("添加目录失败", "Failed to add folders"),
      );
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
        tr(
          "请先勾选至少一个目录或 Git 仓库",
          "Select at least one folder or Git repo first",
        ),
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
        tr(
          "请先勾选至少一个要组合的目录或 Git 仓库",
          "Select at least one folder or Git repo to combine",
        ),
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

  const showingResultsActions = hasScanned && scannedItems.length > 0;

  return (
    <Modal
      title={tr(
        `扫描 Git 与管理目录 · ${projectName}`,
        `Scan Git & Folders · ${projectName}`,
      )}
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
                "输入一个或多个目录路径（每行一个），一键扫描嵌套的 .git 仓库与普通子目录，作为独立 Wiki 子空间加入或组合成汇总大 Wiki。",
                "Enter one or more directory paths (one per line) to discover nested Git repositories and subdirectories, add them as standalone sub-spaces, or combine them into a composite Wiki.",
              )}
            </Text>

            {/* Configuration card */}
            <View
              style={{
                padding: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: palette.subtleSurface,
                gap: 11,
              }}
            >
              <View style={{ gap: 6 }}>
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr(
                    "目标目录路径（每行一个）",
                    "Directory paths (one per line)",
                  )}
                </Text>
                <TextInput
                  multiline
                  numberOfLines={3}
                  value={pathsInput}
                  onChangeText={setPathsInput}
                  placeholder={"/path/to/workspace\n/path/to/another-repo"}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  onFocus={() => setInputFocused(true)}
                  onBlur={() => setInputFocused(false)}
                  style={getModalInputStyle(theme, {
                    multiline: true,
                    mono: true,
                    focused: inputFocused,
                    minHeight: 72,
                  })}
                />
              </View>

              {/* Options row */}
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tr("扫描深度", "Max depth")}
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
                    {[1, 2, 3, 4].map((d) => {
                      const active = maxDepth === d;
                      return (
                        <Pressable
                          key={d}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => setMaxDepth(d)}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                            borderRadius: 6,
                            backgroundColor: active
                              ? palette.elevatedSurface
                              : "transparent",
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
                            {tr(`${d}层`, `${d}`)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: includeNonGit }}
                  onPress={() => setIncludeNonGit((v) => !v)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: palette.recessedSurface,
                  }}
                >
                  <View
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 4,
                      borderWidth: 1,
                      borderColor: includeNonGit
                        ? theme.colors.accent
                        : theme.colors.border,
                      backgroundColor: includeNonGit
                        ? theme.colors.accent
                        : palette.recessedSurface,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {includeNonGit && (
                      <Icon
                        name="Check"
                        size={11}
                        color={theme.colors.accentForeground}
                      />
                    )}
                  </View>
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

              {/* Scan + direct add action row */}
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                }}
              >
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
                    borderWidth: showingResultsActions ? 1 : 0,
                    borderColor: theme.colors.border,
                    backgroundColor: showingResultsActions
                      ? palette.elevatedSurface
                      : theme.colors.accent,
                    opacity: scanMutation.isPending ? 0.6 : 1,
                  }}
                >
                  <Icon
                    name={scanMutation.isPending ? "Loader" : "Search"}
                    size={13}
                    color={
                      showingResultsActions
                        ? theme.colors.foreground
                        : theme.colors.accentForeground
                    }
                  />
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: "600",
                      color: showingResultsActions
                        ? theme.colors.foreground
                        : theme.colors.accentForeground,
                    }}
                  >
                    {scanMutation.isPending
                      ? tr("扫描中...", "Scanning...")
                      : showingResultsActions
                        ? tr("重新扫描", "Rescan")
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
                    backgroundColor: palette.recessedSurface,
                    opacity: addFoldersMutation.isPending ? 0.6 : 1,
                  }}
                >
                  <Icon
                    name="FolderPlus"
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text
                    style={{
                      fontSize: 12.5,
                      color: theme.colors.foreground,
                    }}
                  >
                    {tr("直接添加输入路径", "Add entered paths directly")}
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Errors */}
            {scanErrors.length > 0 && (
              <View
                style={{
                  padding: 11,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: palette.dangerSoftBorder,
                  backgroundColor: palette.dangerSoftBg,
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
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                      }}
                    >
                      {tr("扫描结果", "Results")}
                    </Text>
                    <View
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 1.5,
                        borderRadius: 999,
                        backgroundColor: palette.elevatedSurface,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "500",
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {tr(
                          `${scannedItems.length} 项 · 已选 ${selectedPaths.size}`,
                          `${scannedItems.length} found · ${selectedPaths.size} selected`,
                        )}
                      </Text>
                    </View>
                  </View>

                  {scannedItems.length > 0 && (
                    <View
                      style={{
                        flexDirection: "row",
                        borderRadius: 7,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                        backgroundColor: palette.recessedSurface,
                        overflow: "hidden",
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setSelectedPaths(
                            new Set(scannedItems.map((i) => i.path)),
                          )
                        }
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 4,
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
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderLeftWidth: 1,
                          borderLeftColor: palette.divider,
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
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderLeftWidth: 1,
                          borderLeftColor: palette.divider,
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
                  )}
                </View>

                {scannedItems.length === 0 ? (
                  <View
                    style={{
                      padding: 18,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: palette.recessedSurface,
                      alignItems: "center",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12.5,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {tr(
                        "未发现符合条件的 Git 仓库或子目录",
                        "No matching Git repos or subdirectories found",
                      )}
                    </Text>
                  </View>
                ) : (
                  <View
                    style={{
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                      backgroundColor: palette.recessedSurface,
                      overflow: "hidden",
                    }}
                  >
                    {scannedItems.map((item, idx) => {
                      const checked = selectedPaths.has(item.path);
                      const alreadyAdded = existingPathSet.has(item.path);
                      return (
                        <Pressable
                          key={item.path}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked }}
                          onPress={() => toggleSelect(item.path)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 10,
                            paddingHorizontal: 12,
                            paddingVertical: 10,
                            borderTopWidth: idx === 0 ? 0 : 1,
                            borderTopColor: palette.divider,
                            borderLeftWidth: 2.5,
                            borderLeftColor: checked
                              ? theme.colors.accent
                              : "transparent",
                            backgroundColor: checked
                              ? palette.accentRowBg
                              : "transparent",
                          }}
                        >
                          <View
                            style={{
                              width: 16,
                              height: 16,
                              borderRadius: 4,
                              borderWidth: 1,
                              borderColor: checked
                                ? theme.colors.accent
                                : theme.colors.border,
                              backgroundColor: checked
                                ? theme.colors.accent
                                : palette.subtleSurface,
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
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

                          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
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
                                  flex: 1,
                                  minWidth: 0,
                                  fontSize: 13,
                                  fontWeight: "600",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {item.relativePath || item.name}
                              </Text>

                              <View
                                style={{
                                  flexShrink: 0,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                }}
                              >
                                {item.isGitRepo && (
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
                                      maxWidth: 140,
                                    }}
                                  >
                                    <Icon
                                      name="GitBranch"
                                      size={10}
                                      color={theme.colors.foregroundMuted}
                                    />
                                    <Text
                                      numberOfLines={1}
                                      style={{
                                        fontSize: 10.5,
                                        color: theme.colors.foregroundMuted,
                                      }}
                                    >
                                      {item.branch || "Git"}
                                    </Text>
                                  </View>
                                )}
                                {item.hasRwiki && (
                                  <View
                                    style={{
                                      paddingHorizontal: 7,
                                      paddingVertical: 2,
                                      borderRadius: 999,
                                      borderWidth: 1,
                                      borderColor: palette.successSoftBorder,
                                      backgroundColor: palette.successSoftBg,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 10.5,
                                        fontWeight: "500",
                                        color: theme.colors.statusSuccess,
                                      }}
                                    >
                                      .rwiki
                                    </Text>
                                  </View>
                                )}
                                {alreadyAdded && (
                                  <View
                                    style={{
                                      paddingHorizontal: 7,
                                      paddingVertical: 2,
                                      borderRadius: 999,
                                      backgroundColor: palette.elevatedSurface,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 10.5,
                                        color: theme.colors.foregroundMuted,
                                      }}
                                    >
                                      {tr("已加入", "Added")}
                                    </Text>
                                  </View>
                                )}
                              </View>
                            </View>

                            <Text
                              numberOfLines={1}
                              ellipsizeMode="middle"
                              style={{
                                fontSize: 11,
                                color: theme.colors.foregroundMuted,
                                opacity: 0.75,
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
              </View>
            )}
          </ScrollView>

          {/* Sticky footer */}
          <View
            style={{
              flexShrink: 0,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
              paddingTop: 12,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                color: theme.colors.foregroundMuted,
              }}
            >
              {showingResultsActions
                ? tr(
                    `已选 ${selectedPaths.size} / ${scannedItems.length} 项`,
                    `${selectedPaths.size} / ${scannedItems.length} selected`,
                  )
                : tr(
                    "输入路径后扫描或直接添加",
                    "Enter paths to scan or add directly",
                  )}
            </Text>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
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
                  style={{
                    fontSize: 12.5,
                    color: theme.colors.foreground,
                  }}
                >
                  {tr("取消", "Cancel")}
                </Text>
              </Pressable>

              {showingResultsActions && onCreateCompositeFromItems && (
                <Pressable
                  accessibilityRole="button"
                  disabled={selectedItems.length === 0}
                  onPress={handleCombineSelected}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: palette.elevatedSurface,
                    opacity: selectedItems.length === 0 ? 0.45 : 1,
                  }}
                >
                  <Icon
                    name="Layers"
                    size={13}
                    color={theme.colors.accent}
                  />
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                    }}
                  >
                    {tr(
                      `组合为大 Wiki (${selectedItems.length})`,
                      `Combine (${selectedItems.length})`,
                    )}
                  </Text>
                </Pressable>
              )}

              {showingResultsActions && (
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
                    paddingHorizontal: 14,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: theme.colors.accent,
                    opacity:
                      selectedItems.length === 0 || addFoldersMutation.isPending
                        ? 0.45
                        : 1,
                  }}
                >
                  <Icon
                    name="FolderPlus"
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
                      `Add Sub-spaces (${selectedItems.length})`,
                    )}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

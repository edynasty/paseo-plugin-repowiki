import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { WikiCatalogEntry, WikiProgressTask } from "../shared/rpc";
import { freshnessColor } from "./format";
import { useUiLocale } from "./i18n";

export interface WikiTreeNode {
  key: string;
  name: string;
  isFolder: boolean;
  entry?: WikiCatalogEntry;
  children: WikiTreeNode[];
  entryCount: number;
  staleCount: number;
  invalidCount: number;
}

const FOLDER_LABELS_ZH: Record<string, string> = {
  modules: "核心模块",
  decisions: "架构决策",
  guides: "使用指南",
  workflows: "工作流",
  concepts: "核心概念",
};

const FOLDER_LABELS_EN: Record<string, string> = {
  modules: "Core Modules",
  decisions: "Architecture Decisions",
  guides: "Guides",
  workflows: "Workflows",
  concepts: "Core Concepts",
};

function getFolderLabel(part: string, language?: string): string {
  const isZh = (language ?? "").trim().toLowerCase().startsWith("zh");
  const table = isZh ? FOLDER_LABELS_ZH : FOLDER_LABELS_EN;
  return table[part] ?? part;
}

export function buildWikiTree(
  entries: readonly WikiCatalogEntry[],
  orderMap?: ReadonlyMap<string, number>,
  language?: string,
): WikiTreeNode[] {
  interface MutableNode {
    key: string;
    name: string;
    isFolder: boolean;
    entry?: WikiCatalogEntry;
    childrenMap: Map<string, MutableNode>;
  }

  const rootMap = new Map<string, MutableNode>();

  for (const entry of entries) {
    const rawPath = entry.id.replace(/^\/+|\/+$/g, "");
    const parts = rawPath.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let currentMap = rootMap;
    let prefix = "";

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const isLast = i === parts.length - 1;
      prefix = prefix ? `${prefix}/${part}` : part;

      let node = currentMap.get(part);
      if (!node) {
        node = {
          key: isLast ? entry.id : `dir:${prefix}`,
          name: isLast ? entry.title || part : getFolderLabel(part, language),
          isFolder: !isLast,
          entry: isLast ? entry : undefined,
          childrenMap: new Map(),
        };
        currentMap.set(part, node);
      } else if (isLast) {
        node.entry = entry;
        node.name = entry.title || part;
      } else {
        node.isFolder = true;
      }
      currentMap = node.childrenMap;
    }
  }

  const nodeOrder = (node: WikiTreeNode): number => {
    if (orderMap && node.entry) {
      const ord = orderMap.get(node.entry.id);
      if (typeof ord === "number" && ord > 0) return ord;
    }
    if (orderMap && node.children.length > 0) {
      let best = Number.POSITIVE_INFINITY;
      for (const ch of node.children) {
        best = Math.min(best, nodeOrder(ch));
      }
      if (Number.isFinite(best)) return best;
    }
    return Number.POSITIVE_INFINITY;
  };

  const finalize = (map: Map<string, MutableNode>): WikiTreeNode[] => {
    const nodes: WikiTreeNode[] = [];
    for (const raw of map.values()) {
      const children = finalize(raw.childrenMap);
      const isFolder = raw.isFolder || children.length > 0;

      let entryCount = raw.entry ? 1 : 0;
      let staleCount = raw.entry?.freshness === "stale" ? 1 : 0;
      let invalidCount = raw.entry?.freshness === "invalid" ? 1 : 0;
      for (const child of children) {
        entryCount += child.entryCount;
        staleCount += child.staleCount;
        invalidCount += child.invalidCount;
      }

      nodes.push({
        key: raw.key,
        name: raw.name,
        isFolder,
        entry: raw.entry,
        children,
        entryCount,
        staleCount,
        invalidCount,
      });
    }

    nodes.sort((a, b) => {
      const oa = nodeOrder(a);
      const ob = nodeOrder(b);
      if (Number.isFinite(oa) && Number.isFinite(ob) && oa !== ob) {
        return oa - ob;
      }
      const priority = (id?: string) => {
        if (id === "overview") return 0;
        if (id === "architecture") return 1;
        if (id === "testing") return 2;
        return 10;
      };
      const pa = priority(a.entry?.id);
      const pb = priority(b.entry?.id);
      if (pa !== pb) return pa - pb;
      if (a.isFolder !== b.isFolder) {
        return a.isFolder ? 1 : -1;
      }
      return a.name.localeCompare(b.name);
    });

    return nodes;
  };

  return finalize(rootMap);
}

/** Flatten the sorted tree into exact reading order for Prev/Next navigation. */
export function flattenWikiTreeEntries(
  entries: readonly WikiCatalogEntry[],
  orderMap?: ReadonlyMap<string, number>,
  language?: string,
): WikiCatalogEntry[] {
  const tree = buildWikiTree(entries, orderMap, language);
  const out: WikiCatalogEntry[] = [];
  const walk = (nodes: readonly WikiTreeNode[]) => {
    for (const node of nodes) {
      if (node.entry) out.push(node.entry);
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(tree);
  return out;
}

function collectFolderKeys(nodes: readonly WikiTreeNode[]): string[] {
  const keys: string[] = [];
  const walk = (list: readonly WikiTreeNode[]) => {
    for (const node of list) {
      if (node.isFolder) {
        keys.push(node.key);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return keys;
}

function findAncestorFolderKeys(
  nodes: readonly WikiTreeNode[],
  targetEntryId: string,
  ancestors: string[] = [],
): string[] | null {
  for (const node of nodes) {
    if (node.entry?.id === targetEntryId) {
      return ancestors;
    }
    if (node.children.length > 0) {
      const found = findAncestorFolderKeys(
        node.children,
        targetEntryId,
        node.isFolder ? [...ancestors, node.key] : ancestors,
      );
      if (found) return found;
    }
  }
  return null;
}

function TreeNodeRow({
  node,
  isChild,
  selectedEntryId,
  collapsedFolders,
  forceExpanded,
  taskStatusMap,
  existingEntryIds,
  theme,
  onToggleFolder,
  onSelectEntry,
  onRetryEntry,
}: {
  node: WikiTreeNode;
  isChild: boolean;
  selectedEntryId: string;
  collapsedFolders: ReadonlySet<string>;
  forceExpanded: boolean;
  taskStatusMap?: ReadonlyMap<string, WikiProgressTask>;
  existingEntryIds?: ReadonlySet<string>;
  theme: PluginTheme;
  onToggleFolder(key: string): void;
  onSelectEntry(entryId: string): void;
  onRetryEntry?(entryId: string): void;
}) {
  const { tr } = useUiLocale();
  const isCollapsed = !forceExpanded && collapsedFolders.has(node.key);
  const isActive = Boolean(node.entry && node.entry.id === selectedEntryId);
  const task = node.entry ? taskStatusMap?.get(node.entry.id) : undefined;
  const isPublished = node.entry
    ? !existingEntryIds ||
      existingEntryIds.has(node.entry.id) ||
      task?.status === "published" ||
      task?.status === "unchanged"
    : false;
  const isRunning = task?.status === "running";
  const isFailed = task?.status === "failed" || task?.status === "rejected";
  const isPending =
    Boolean(node.entry) && !isPublished && !isRunning && !isFailed;

  const hasIssue = node.isFolder
    ? node.invalidCount > 0 || node.staleCount > 0
    : isPublished &&
      (node.entry?.freshness === "stale" ||
        node.entry?.freshness === "invalid");
  const issueColor = node.isFolder
    ? node.invalidCount > 0
      ? theme.colors.statusDanger
      : theme.colors.statusWarning
    : freshnessColor(node.entry?.freshness, theme);

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={node.name}
        onPress={() => {
          if (node.isFolder && !node.entry) {
            onToggleFolder(node.key);
          } else if (node.entry) {
            onSelectEntry(node.entry.id);
          }
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingLeft: node.isFolder ? 6 : isChild ? 12 : 18,
          paddingRight: 8,
          paddingVertical: 6,
          borderRadius: 6,
          backgroundColor: isActive ? theme.colors.surface2 : "transparent",
          opacity: isPending ? 0.55 : 1,
          gap: 6,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            flex: 1,
          }}
        >
          {node.isFolder && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr(`折叠或展开 ${node.name}`, `Toggle ${node.name}`)}
              onPress={() => onToggleFolder(node.key)}
              style={{
                width: 14,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon
                name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                size={12}
                color={theme.colors.foregroundMuted}
              />
            </Pressable>
          )}

          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: 12.5,
              fontWeight: isActive || node.isFolder || isRunning ? "500" : "400",
              color: isActive
                ? theme.colors.foreground
                : isRunning
                  ? theme.colors.foreground
                  : isFailed
                    ? theme.colors.statusDanger
                    : node.isFolder
                      ? theme.colors.foreground
                      : isPublished
                        ? theme.colors.foregroundMuted
                        : theme.colors.foregroundMuted,
            }}
          >
            {node.name}
          </Text>
          {node.entry?.preview && (
            <View
              style={{
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 4,
                backgroundColor: theme.colors.surface2,
                borderWidth: 1,
                borderColor: theme.colors.accent,
              }}
            >
              <Text
                style={{
                  fontSize: 9.5,
                  fontWeight: "600",
                  color: theme.colors.accent,
                }}
              >
                {tr("预览", "Preview")}
              </Text>
            </View>
          )}
        </View>

        {isRunning ? (
          <Icon name="Loader" size={12} color={theme.colors.accent} />
        ) : isFailed && node.entry ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: theme.colors.statusDanger,
              }}
            />
            {onRetryEntry && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr(`重试生成 ${node.name}`, `Retry generating ${node.name}`)}
                hitSlop={4}
                onPress={() => onRetryEntry(node.entry!.id)}
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Icon
                  name="RefreshCw"
                  size={10}
                  color={theme.colors.statusDanger}
                />
              </Pressable>
            )}
          </View>
        ) : isPending ? (
          <View
            style={{
              width: 5,
              height: 5,
              borderRadius: 2.5,
              backgroundColor: theme.colors.border,
            }}
          />
        ) : hasIssue ? (
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: issueColor,
            }}
          />
        ) : null}
      </Pressable>

      {node.isFolder && !isCollapsed && node.children.length > 0 && (
        <View
          style={{
            marginLeft: 13,
            borderLeftWidth: 1,
            borderLeftColor: theme.colors.border,
            paddingLeft: 4,
            marginVertical: 2,
          }}
        >
          {node.children.map((child) => (
            <TreeNodeRow
              key={child.key}
              node={child}
              isChild
              selectedEntryId={selectedEntryId}
              collapsedFolders={collapsedFolders}
              forceExpanded={forceExpanded}
              taskStatusMap={taskStatusMap}
              existingEntryIds={existingEntryIds}
              theme={theme}
              onToggleFolder={onToggleFolder}
              onSelectEntry={onSelectEntry}
              onRetryEntry={onRetryEntry}
            />
          ))}
        </View>
      )}
    </View>
  );
}

export function WikiTree({
  entries,
  selectedEntryId,
  language,
  filterText = "",
  collapseCommand,
  taskStatusMap,
  existingEntryIds,
  orderMap,
  theme,
  onSelectEntry,
  onRetryEntry,
  onAllCollapsedChange,
}: {
  entries: readonly WikiCatalogEntry[];
  selectedEntryId: string;
  language?: string;
  filterText?: string;
  collapseCommand?: { mode: "expand" | "collapse"; seq: number } | null;
  taskStatusMap?: ReadonlyMap<string, WikiProgressTask>;
  existingEntryIds?: ReadonlySet<string>;
  orderMap?: ReadonlyMap<string, number>;
  theme: PluginTheme;
  onSelectEntry(entryId: string): void;
  onRetryEntry?(entryId: string): void;
  onAllCollapsedChange?(allCollapsed: boolean): void;
}) {
  const { tr } = useUiLocale();
  const normalizedFilter = filterText.trim().toLowerCase();

  const filteredEntries = useMemo(() => {
    if (!normalizedFilter) return entries;
    return entries.filter((e) => {
      const hay = `${e.title} ${e.id} ${e.summary ?? ""} ${e.kind ?? ""}`.toLowerCase();
      return hay.includes(normalizedFilter);
    });
  }, [entries, normalizedFilter]);

  const tree = useMemo(
    () => buildWikiTree(filteredEntries, orderMap, language),
    [filteredEntries, orderMap, language],
  );
  const allFolderKeys = useMemo(() => collectFolderKeys(tree), [tree]);

  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(
    () => new Set(),
  );

  // Respond to external Expand All / Collapse All button
  useEffect(() => {
    if (!collapseCommand) return;
    if (collapseCommand.mode === "collapse") {
      setCollapsedFolders(new Set(allFolderKeys));
    } else {
      setCollapsedFolders(new Set());
    }
  }, [collapseCommand, allFolderKeys]);

  // Auto-expand ancestor folders when selecting an entry (e.g. from tabs or related links)
  useEffect(() => {
    if (!selectedEntryId) return;
    const ancestors = findAncestorFolderKeys(tree, selectedEntryId);
    if (!ancestors || ancestors.length === 0) return;
    setCollapsedFolders((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const k of ancestors) {
        if (next.has(k)) {
          next.delete(k);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectedEntryId, tree]);

  // Report whether all folders are currently collapsed so the toolbar icon stays in sync
  useEffect(() => {
    if (!onAllCollapsedChange) return;
    const allCollapsed =
      allFolderKeys.length > 0 &&
      allFolderKeys.every((k) => collapsedFolders.has(k));
    onAllCollapsedChange(allCollapsed);
  }, [allFolderKeys, collapsedFolders, onAllCollapsedChange]);

  const toggleFolder = (key: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (normalizedFilter && tree.length === 0) {
    return (
      <View style={{ paddingHorizontal: 10, paddingVertical: 14, gap: 4 }}>
        <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
          {tr(
            `目录中无匹配「${filterText.trim()}」的页面`,
            `No pages matching "${filterText.trim()}"`,
          )}
        </Text>
        <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
          {tr(
            "按回车键可在正文中进行全文检索",
            "Press Enter to search full page contents",
          )}
        </Text>
      </View>
    );
  }

  return (
    <View style={{ gap: 2 }}>
      {tree.map((node) => (
        <TreeNodeRow
          key={node.key}
          node={node}
          isChild={false}
          selectedEntryId={selectedEntryId}
          collapsedFolders={collapsedFolders}
          forceExpanded={Boolean(normalizedFilter)}
          taskStatusMap={taskStatusMap}
          existingEntryIds={existingEntryIds}
          theme={theme}
          onToggleFolder={toggleFolder}
          onSelectEntry={onSelectEntry}
          onRetryEntry={onRetryEntry}
        />
      ))}
    </View>
  );
}

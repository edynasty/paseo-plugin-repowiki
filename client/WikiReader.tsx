import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import {
  copyText,
  Icon,
  Markdown,
  ScrollView,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  type ScrollView as NativeScrollView,
  Text,
  View,
} from "react-native";
import type { WikiCatalogEntry, wikiReadRpc } from "../shared/rpc";
import { formatDateTime, freshnessColor } from "./format";
import { useUiLocale } from "./i18n";

export type WikiDocument = RpcOutput<typeof wikiReadRpc>;

export interface WikiTab {
  id: string;
  title: string;
}

interface ParsedHeading {
  id: string;
  level: number;
  text: string;
}

interface MarkdownChunk {
  key: string;
  headingId?: string;
  markdown: string;
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+#+\s*$/, "")
    .trim();
}

/**
 * Splits a Markdown document into heading-anchored chunks (ignoring `#` inside
 * fenced code blocks) so each heading can register its exact Y-offset in RN.
 */
function parseMarkdownSections(content: string): {
  headings: ParsedHeading[];
  chunks: MarkdownChunk[];
  hasExplicitToc: boolean;
} {
  const lines = content.split(/\r?\n/);
  const headings: ParsedHeading[] = [];
  const chunks: MarkdownChunk[] = [];

  let currentLines: string[] = [];
  let currentHeadingId: string | undefined;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let chunkIndex = 0;

  const flush = () => {
    const md = currentLines.join("\n").trim();
    if (md) {
      chunks.push({
        key: currentHeadingId
          ? `sec-${currentHeadingId}`
          : `pre-${chunkIndex++}`,
        headingId: currentHeadingId,
        markdown: md,
      });
    }
    currentLines = [];
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      currentLines.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,4})\s+(.+?)\s*$/);
      if (headingMatch) {
        flush();
        const level = headingMatch[1]!.length;
        const cleanText = stripInlineMarkdown(headingMatch[2]!);
        const id = `h-${headings.length}-${cleanText
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
          .replace(/^-|-$/g, "")}`;
        headings.push({ id, level, text: cleanText });
        currentHeadingId = id;
        currentLines.push(line);
        continue;
      }
    }

    currentLines.push(line);
  }

  flush();

  const hasExplicitToc = headings.some((h) => {
    const lower = h.text.toLowerCase();
    return lower === "目录" || lower === "table of contents" || lower === "toc";
  });

  return { headings, chunks, hasExplicitToc };
}

export function WikiTabBar({
  tabs,
  activeEntryId,
  theme,
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
}: {
  tabs: readonly WikiTab[];
  activeEntryId: string;
  theme: PluginTheme;
  onSelectTab(entryId: string): void;
  onCloseTab(entryId: string): void;
  onCloseAllTabs(): void;
}) {
  const { tr } = useUiLocale();
  if (tabs.length === 0) return null;

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
        minHeight: 38,
      }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 8,
          paddingVertical: 4,
          gap: 4,
        }}
      >
        {tabs.map((tab) => {
          const active = tab.id === activeEntryId;
          return (
            <View
              key={tab.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                borderRadius: 7,
                borderWidth: 1,
                borderColor: active ? theme.colors.border : "transparent",
                backgroundColor: active
                  ? theme.colors.surface2
                  : "transparent",
                paddingLeft: 9,
                paddingRight: 5,
                paddingVertical: 4,
                gap: 6,
                maxWidth: 230,
              }}
            >
              <Pressable
                accessibilityRole="tab"
                accessibilityLabel={tr(`切换到 ${tab.title}`, `Switch to ${tab.title}`)}
                onPress={() => onSelectTab(tab.id)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  flexShrink: 1,
                }}
              >
                <Icon
                  name="Sparkles"
                  size={11}
                  color={
                    active
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted
                  }
                />
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                    color: active
                      ? theme.colors.foreground
                      : theme.colors.foregroundMuted,
                    maxWidth: 175,
                  }}
                >
                  {tab.title}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr(`关闭标签 ${tab.title}`, `Close tab ${tab.title}`)}
                onPress={() => onCloseTab(tab.id)}
                hitSlop={4}
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 4,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon
                  name="X"
                  size={11}
                  color={theme.colors.foregroundMuted}
                />
              </Pressable>
            </View>
          );
        })}
      </ScrollView>

      {tabs.length >= 2 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("关闭全部标签页", "Close all tabs")}
          onPress={onCloseAllTabs}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderLeftWidth: 1,
            borderLeftColor: theme.colors.border,
          }}
        >
          <Text
            style={{
              fontSize: 11,
              color: theme.colors.foregroundMuted,
            }}
          >
            {tr("关闭全部", "Close all")}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

export function WikiReader({
  doc,
  orderedEntries,
  existingEntryIds,
  isJobRunning = false,
  activeEntryId = null,
  queuedEntries,
  compact,
  theme,
  onSelectEntry,
  onGenerateSingleEntry,
}: {
  doc: WikiDocument;
  orderedEntries: readonly WikiCatalogEntry[];
  existingEntryIds?: ReadonlySet<string>;
  isJobRunning?: boolean;
  activeEntryId?: string | null;
  queuedEntries?: readonly string[];
  compact: boolean;
  theme: PluginTheme;
  onSelectEntry(entryId: string): void;
  onGenerateSingleEntry?(entryId: string): void;
}) {
  const { locale, tr } = useUiLocale();
  const toast = useToast();
  const queuePositionMap = useMemo(() => {
    const map = new Map<string, number>();
    if (queuedEntries) {
      queuedEntries.forEach((id, idx) => {
        if (!map.has(id)) map.set(id, idx + 1);
      });
    }
    return map;
  }, [queuedEntries]);
  const scrollRef = useRef<NativeScrollView>(null);
  const bodyTopOffset = useRef(0);
  const headingOffsets = useRef<Record<string, number>>({});

  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [showToc, setShowToc] = useState(true);
  const [showSources, setShowSources] = useState(false);
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string>("");

  const { headings, chunks, hasExplicitToc } = useMemo(
    () => parseMarkdownSections(doc.content),
    [doc.content],
  );

  // Top-level headings for the Qoder-style inline "目录" block
  const inlineTocHeadings = useMemo(() => {
    const minLevel = headings.reduce(
      (min, h) => Math.min(min, h.level),
      Infinity,
    );
    if (!Number.isFinite(minLevel)) return [];
    return headings.filter((h) => h.level === minLevel);
  }, [headings]);

  // Reset scroll & anchor offsets when switching document
  useEffect(() => {
    headingOffsets.current = {};
    bodyTopOffset.current = 0;
    setShowSources(false);
    setCopiedDoc(false);
    setActiveHeadingId(headings[0]?.id ?? "");
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [doc.id, headings]);

  const scrollToTop = useCallback(() => {
    setActiveHeadingId(headings[0]?.id ?? "");
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [headings]);

  const scrollToHeading = useCallback((headingId: string) => {
    setActiveHeadingId(headingId);
    const localY = headingOffsets.current[headingId];
    if (typeof localY === "number") {
      const targetY = Math.max(0, bodyTopOffset.current + localY - 14);
      scrollRef.current?.scrollTo({ y: targetY, animated: true });
    }
  }, []);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (headings.length === 0) return;
      const scrollY = e.nativeEvent.contentOffset.y;
      let current = headings[0]?.id ?? "";
      for (const h of headings) {
        const localY = headingOffsets.current[h.id];
        if (typeof localY !== "number") continue;
        const absY = bodyTopOffset.current + localY;
        if (absY - 40 <= scrollY) {
          current = h.id;
        } else {
          break;
        }
      }
      if (current && current !== activeHeadingId) {
        setActiveHeadingId(current);
      }
    },
    [headings, activeHeadingId],
  );

  const handleCopyMarkdown = async () => {
    try {
      await copyText(`# ${doc.title}\n\n${doc.content}`);
      setCopiedDoc(true);
      toast.show(tr("已复制 Markdown 到剪贴板", "Markdown copied to clipboard"), { variant: "success" });
      setTimeout(() => setCopiedDoc(false), 1800);
    } catch {
      toast.error(tr("复制失败", "Copy failed"));
    }
  };

  const handleCopySourceRef = async (refText: string) => {
    try {
      await copyText(refText);
      toast.show(tr(`已复制 ${refText}`, `Copied ${refText}`), { variant: "success" });
    } catch {
      toast.error(tr("复制失败", "Copy failed"));
    }
  };

  const { prevEntry, nextEntry } = useMemo(() => {
    const idx = orderedEntries.findIndex((e) => e.id === doc.id);
    if (idx < 0) return { prevEntry: null, nextEntry: null };
    return {
      prevEntry: idx > 0 ? orderedEntries[idx - 1] ?? null : null,
      nextEntry:
        idx < orderedEntries.length - 1
          ? orderedEntries[idx + 1] ?? null
          : null,
    };
  }, [orderedEntries, doc.id]);

  const updatedText = formatDateTime(doc.origin?.at, locale);
  const showRightOutline =
    !compact && showToc && viewMode === "preview" && headings.length > 0;

  return (
    <View style={{ flex: 1 }}>
      {/* Qoder-Style Document Sub-Toolbar */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          paddingHorizontal: compact ? 14 : 24,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        }}
      >
        {/* Left: Updated timestamp + Freshness + L4 Source Citations */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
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
            {updatedText ? tr(`最近更新: ${updatedText}`, `Updated: ${updatedText}`) : doc.id}
          </Text>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 5,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: freshnessColor(doc.freshness, theme),
              }}
            />
            <Text
              style={{
                fontSize: 11,
                fontWeight: "600",
                color: freshnessColor(doc.freshness, theme),
              }}
            >
              {doc.freshness}
            </Text>
          </View>

          {doc.sources.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("查看 L4 源码引用", "Toggle L4 source citations")}
              onPress={() => setShowSources((v) => !v)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: showSources
                  ? theme.colors.accent
                  : theme.colors.border,
                backgroundColor: showSources
                  ? theme.colors.surface2
                  : theme.colors.surface1,
              }}
            >
              <Icon
                name="FileCode"
                size={12}
                color={
                  showSources
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted
                }
              />
              <Text
                style={{
                  fontSize: 11.5,
                  color: showSources
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted,
                }}
              >
                {tr(`源码引用 (${doc.sources.length})`, `Sources (${doc.sources.length})`)}
              </Text>
            </Pressable>
          )}
        </View>

        {/* Right: Regenerate + Copy + [Preview | Source] Segmented Toggle + Right Outline Toggle */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {onGenerateSingleEntry && (() => {
            const isDocGenerating = activeEntryId === doc.id;
            const docQueuePos = queuePositionMap.get(doc.id);
            const isDocQueued = docQueuePos !== undefined;
            const regenDisabled = isDocGenerating || isDocQueued;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr(`重新生成 ${doc.title}`, `Regenerate ${doc.title}`)}
                disabled={regenDisabled}
                onPress={() => onGenerateSingleEntry(doc.id)}
                style={{
                  height: 28,
                  paddingHorizontal: 8,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor:
                    isDocGenerating || isDocQueued
                      ? theme.colors.accent
                      : theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  opacity: regenDisabled ? 0.65 : 1,
                }}
              >
                <Icon
                  name={
                    isDocGenerating
                      ? "Loader"
                      : isDocQueued
                        ? "Clock"
                        : "RotateCcw"
                  }
                  size={12}
                  color={
                    isDocGenerating || isDocQueued
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted
                  }
                />
                {!compact && (
                  <Text
                    style={{
                      fontSize: 11,
                      color:
                        isDocGenerating || isDocQueued
                          ? theme.colors.accent
                          : theme.colors.foregroundMuted,
                    }}
                  >
                    {isDocGenerating
                      ? tr("生成中...", "Generating...")
                      : isDocQueued
                        ? tr(`排队中 #${docQueuePos}`, `Queued #${docQueuePos}`)
                        : isJobRunning
                          ? tr("加入队列重生成", "Queue regenerate")
                          : tr("重新生成", "Regenerate")}
                  </Text>
                )}
              </Pressable>
            );
          })()}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("复制 Markdown", "Copy Markdown")}
            onPress={() => void handleCopyMarkdown()}
            style={{
              height: 28,
              paddingHorizontal: 8,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Icon
              name={copiedDoc ? "Check" : "Copy"}
              size={12}
              color={
                copiedDoc
                  ? theme.colors.statusSuccess
                  : theme.colors.foregroundMuted
              }
            />
            {!compact && (
              <Text
                style={{
                  fontSize: 11,
                  color: copiedDoc
                    ? theme.colors.statusSuccess
                    : theme.colors.foregroundMuted,
                }}
              >
                {copiedDoc ? tr("已复制", "Copied") : tr("复制", "Copy")}
              </Text>
            )}
          </Pressable>

          {/* [Eye | Code] Preview / Markdown Source Segmented Switch */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              padding: 2,
              gap: 2,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("预览模式", "Preview mode")}
              onPress={() => setViewMode("preview")}
              style={{
                width: 28,
                height: 24,
                borderRadius: 5,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor:
                  viewMode === "preview"
                    ? theme.colors.surface2
                    : "transparent",
              }}
            >
              <Icon
                name="Eye"
                size={13}
                color={
                  viewMode === "preview"
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted
                }
              />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("Markdown 源码模式", "Markdown source mode")}
              onPress={() => setViewMode("source")}
              style={{
                width: 28,
                height: 24,
                borderRadius: 5,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor:
                  viewMode === "source" ? theme.colors.surface2 : "transparent",
              }}
            >
              <Icon
                name="Code"
                size={13}
                color={
                  viewMode === "source"
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted
                }
              />
            </Pressable>
          </View>

          {/* Right Page Outline ("页内目录") Toggle */}
          {!compact && headings.length > 0 && viewMode === "preview" && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                showToc
                  ? tr("隐藏页内目录", "Hide page outline")
                  : tr("显示页内目录", "Show page outline")
              }
              onPress={() => setShowToc((v) => !v)}
              style={{
                width: 28,
                height: 28,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: showToc
                  ? theme.colors.accent
                  : theme.colors.border,
                backgroundColor: showToc
                  ? theme.colors.surface2
                  : theme.colors.surface1,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon
                name="ListTree"
                size={13}
                color={
                  showToc ? theme.colors.foreground : theme.colors.foregroundMuted
                }
              />
            </Pressable>
          )}
        </View>
      </View>

      {/* Main Content + Right "页内目录" Split */}
      <View style={{ flex: 1, flexDirection: "row" }}>
        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          scrollEventThrottle={64}
          onScroll={handleScroll}
          contentContainerStyle={{
            paddingHorizontal: compact ? 16 : 36,
            paddingVertical: 22,
            maxWidth: 880,
            width: "100%",
            alignSelf: "center",
            gap: 16,
          }}
        >
          {/* Document Title & Summary Header */}
          <View
            style={{
              gap: 8,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.border,
            }}
          >
            <Text
              style={{
                fontSize: 24,
                fontWeight: "700",
                color: theme.colors.foreground,
                lineHeight: 32,
              }}
            >
              {doc.title}
            </Text>

            {doc.summary ? (
              <Text
                style={{
                  fontSize: 13.5,
                  lineHeight: 21,
                  color: theme.colors.foregroundMuted,
                }}
              >
                {doc.summary}
              </Text>
            ) : null}

            {(() => {
              const relatedList =
                doc.relatedItems && doc.relatedItems.length > 0
                  ? doc.relatedItems
                  : doc.related.map((id) => ({
                      id,
                      status: (!existingEntryIds || existingEntryIds.has(id)
                        ? "existing"
                        : "planned") as
                        | "existing"
                        | "planned"
                        | "covered"
                        | "unavailable",
                      targetEntryId: undefined,
                      targetTitle: undefined,
                    }));
              if (relatedList.length === 0) return null;
              const directRelatedIds = new Set<string>();
              for (const item of relatedList) {
                if (
                  item.status === "existing" ||
                  !existingEntryIds ||
                  existingEntryIds.has(item.id)
                ) {
                  directRelatedIds.add(item.id);
                }
              }
              const seenCoveredTargets = new Set<string>();
              const visibleRelated = relatedList.filter((item) => {
                if (item.status === "covered" && item.targetEntryId) {
                  const targetId = item.targetEntryId;
                  if (
                    targetId === doc.id ||
                    directRelatedIds.has(targetId) ||
                    seenCoveredTargets.has(targetId)
                  ) {
                    return false;
                  }
                  seenCoveredTargets.add(targetId);
                }
                return true;
              });
              if (visibleRelated.length === 0) return null;
              return (
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    gap: 6,
                    paddingTop: 4,
                  }}
                >
                  {visibleRelated.map((item) => {
                    const relId = item.id;
                    const existsDirectly =
                      item.status === "existing" ||
                      !existingEntryIds ||
                      existingEntryIds.has(relId);
                    if (existsDirectly) {
                      return (
                        <Pressable
                          key={relId}
                          accessibilityRole="button"
                          accessibilityLabel={tr(
                            `打开相关条目 ${relId}`,
                            `Open related entry ${relId}`,
                          )}
                          onPress={() => onSelectEntry(relId)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface1,
                          }}
                        >
                          <Icon
                            name="ArrowUpRight"
                            size={11}
                            color={theme.colors.accent}
                          />
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.accent,
                            }}
                          >
                            {relId}
                          </Text>
                        </Pressable>
                      );
                    }
                    if (item.status === "covered" && item.targetEntryId) {
                      const targetId = item.targetEntryId;
                      const targetLabel = item.targetTitle || targetId;
                      return (
                        <Pressable
                          key={relId}
                          accessibilityRole="button"
                          accessibilityLabel={tr(
                            `打开涵盖 ${relId} 的章节：${targetLabel}`,
                            `Open chapter covering ${relId}: ${targetLabel}`,
                          )}
                          onPress={() => {
                            onSelectEntry(targetId);
                            toast.show(
                              tr(
                                `「${relId}」已由章节「${targetLabel}」涵盖`,
                                `"${relId}" is covered by "${targetLabel}"`,
                              ),
                              { variant: "info" },
                            );
                          }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface1,
                          }}
                        >
                          <Icon
                            name="ArrowUpRight"
                            size={11}
                            color={theme.colors.accent}
                          />
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.accent,
                            }}
                          >
                            {targetLabel}
                          </Text>
                        </Pressable>
                      );
                    }
                    if (item.status === "unavailable") {
                      return (
                        <Pressable
                          key={relId}
                          accessibilityRole="button"
                          accessibilityLabel={tr(
                            `相关条目 ${relId} 为旧版残留引用，不在当前目录结构中`,
                            `Related entry ${relId} is a legacy reference not in current catalog`,
                          )}
                          onPress={() => {
                            toast.show(
                              tr(
                                `「${relId}」为旧版文档残留的关联引用，未纳入当前目录结构；点击右上角「重新生成」可刷新本页关联链接`,
                                `"${relId}" is a legacy reference not in the current catalog; click "Regenerate" to refresh this page's links`,
                              ),
                              { variant: "info" },
                            );
                          }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderStyle: "dashed",
                            borderColor: theme.colors.border,
                            backgroundColor: theme.colors.surface0,
                            opacity: 0.6,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {relId}
                          </Text>
                        </Pressable>
                      );
                    }
                    const isRelGenerating = activeEntryId === relId;
                    const relQueuePos = queuePositionMap.get(relId);
                    const isRelQueued = relQueuePos !== undefined;
                    return (
                      <Pressable
                        key={relId}
                        accessibilityRole="button"
                        accessibilityLabel={
                          isRelGenerating
                            ? tr(`条目 ${relId} 正在生成`, `Entry ${relId} is generating`)
                            : isRelQueued
                              ? tr(
                                  `条目 ${relId} 排队中第 ${relQueuePos} 位`,
                                  `Entry ${relId} queued at position ${relQueuePos}`,
                                )
                              : tr(
                                  `生成缺失条目 ${relId}`,
                                  `Generate missing entry ${relId}`,
                                )
                        }
                        onPress={() => {
                          if (isRelGenerating) {
                            toast.show(
                              tr(
                                `「${relId}」正在生成中`,
                                `"${relId}" is currently generating`,
                              ),
                              { variant: "info" },
                            );
                            return;
                          }
                          if (isRelQueued) {
                            toast.show(
                              tr(
                                `「${relId}」已在生成队列中（第 ${relQueuePos} 位）`,
                                `"${relId}" is already queued (#${relQueuePos})`,
                              ),
                              { variant: "info" },
                            );
                            return;
                          }
                          if (onGenerateSingleEntry) {
                            onGenerateSingleEntry(relId);
                          } else {
                            toast.show(
                              tr(
                                `「${relId}」尚未生成`,
                                `"${relId}" is not generated yet`,
                              ),
                              { variant: "info" },
                            );
                          }
                        }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 3,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderStyle:
                            isRelGenerating || isRelQueued ? "solid" : "dashed",
                          borderColor:
                            isRelGenerating || isRelQueued
                              ? theme.colors.accent
                              : theme.colors.border,
                          backgroundColor:
                            isRelGenerating || isRelQueued
                              ? theme.colors.surface1
                              : theme.colors.surface0,
                          opacity: isRelGenerating || isRelQueued ? 0.95 : 0.78,
                        }}
                      >
                        <Icon
                          name={
                            isRelGenerating
                              ? "Loader"
                              : isRelQueued
                                ? "Clock"
                                : "Sparkles"
                          }
                          size={11}
                          color={
                            isRelGenerating || isRelQueued
                              ? theme.colors.accent
                              : theme.colors.foregroundMuted
                          }
                        />
                        <Text
                          style={{
                            fontSize: 11.5,
                            color:
                              isRelGenerating || isRelQueued
                                ? theme.colors.accent
                                : theme.colors.foregroundMuted,
                          }}
                        >
                          {isRelGenerating
                            ? tr(`${relId}（生成中...）`, `${relId} (generating...)`)
                            : isRelQueued
                              ? tr(
                                  `${relId}（排队中 #${relQueuePos}）`,
                                  `${relId} (queued #${relQueuePos})`,
                                )
                              : tr(`${relId}（待生成）`, `${relId} (pending)`)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              );
            })()}
          </View>

          {/* Collapsible L4 Source Citations Drawer (click any item to copy path:lines) */}
          {showSources && doc.sources.length > 0 && (
            <View
              style={{
                padding: 12,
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
                    fontSize: 12,
                    fontWeight: "600",
                    color: theme.colors.foreground,
                  }}
                >
                  {tr(
                    "L4 源码引用与漂移状态（点击可复制路径）",
                    "L4 source citations & freshness (click to copy)",
                  )}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr("收起源码引用", "Close source citations")}
                  onPress={() => setShowSources(false)}
                >
                  <Icon
                    name="X"
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              </View>
              {doc.sources.map((src, idx) => {
                const label = `${src.path}${src.lines ? `:${src.lines}` : ""}`;
                return (
                  <Pressable
                    key={`${src.ref}-${idx}`}
                    accessibilityRole="button"
                    accessibilityLabel={tr(`复制 ${label}`, `Copy ${label}`)}
                    onPress={() => void handleCopySourceRef(label)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingVertical: 3,
                      paddingHorizontal: 6,
                      borderRadius: 5,
                      backgroundColor: theme.colors.surface0,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        flex: 1,
                        fontSize: 12,
                        fontFamily: "monospace",
                        color: theme.colors.foreground,
                      }}
                    >
                      {label}
                    </Text>
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: "600",
                        color: freshnessColor(src.state, theme),
                      }}
                    >
                      {src.state}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {viewMode === "source" ? (
            /* Raw Markdown Source View */
            <View
              style={{
                padding: 16,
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
                  paddingBottom: 8,
                  borderBottomWidth: 1,
                  borderBottomColor: theme.colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    fontFamily: "monospace",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  .rwiki/knowledge/{doc.id}.md
                </Text>
                <Text
                  style={{
                    fontSize: 11,
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr(
                    `${doc.content.split(/\r?\n/).length} 行`,
                    `${doc.content.split(/\r?\n/).length} lines`,
                  )}
                </Text>
              </View>
              <Text
                selectable
                style={{
                  fontSize: 12.5,
                  lineHeight: 20,
                  fontFamily: "monospace",
                  color: theme.colors.foreground,
                }}
              >
                {doc.content}
              </Text>
            </View>
          ) : (
            <>
              {/* Qoder-Style Clickable In-Body "目录" Block */}
              {!hasExplicitToc && inlineTocHeadings.length >= 2 && (
                <View
                  style={{
                    paddingVertical: 12,
                    paddingHorizontal: 14,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    gap: 6,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                      marginBottom: 2,
                    }}
                  >
                    {tr("目录", "Contents")}
                  </Text>
                  {inlineTocHeadings.map((h, idx) => (
                    <Pressable
                      key={`inline-toc-${h.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={tr(`跳转到章节 ${h.text}`, `Jump to ${h.text}`)}
                      onPress={() => scrollToHeading(h.id)}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingVertical: 2,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          color: theme.colors.accent,
                          lineHeight: 20,
                        }}
                      >
                        {/^\d+[\.\s]/.test(h.text)
                          ? h.text
                          : `${idx + 1}. ${h.text}`}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}

              {/* Heading-Anchored Markdown Body */}
              <View
                onLayout={(e) => {
                  bodyTopOffset.current = e.nativeEvent.layout.y;
                }}
                style={{ gap: 10 }}
              >
                {chunks.map((chunk) => (
                  <View
                    key={chunk.key}
                    onLayout={(e) => {
                      if (chunk.headingId) {
                        headingOffsets.current[chunk.headingId] =
                          e.nativeEvent.layout.y;
                      }
                    }}
                  >
                    <Markdown>{chunk.markdown}</Markdown>
                  </View>
                ))}
              </View>
            </>
          )}

          {/* Prev / Next Sequential Reading Navigation */}
          {(prevEntry || nextEntry) && (
            <View
              style={{
                flexDirection: compact ? "column" : "row",
                gap: 10,
                marginTop: 18,
                paddingTop: 16,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
              }}
            >
              {prevEntry ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr(`上一篇：${prevEntry.title}`, `Previous: ${prevEntry.title}`)}
                  onPress={() => onSelectEntry(prevEntry.id)}
                  style={{
                    flex: 1,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    gap: 4,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <Icon
                      name="ChevronLeft"
                      size={12}
                      color={theme.colors.foregroundMuted}
                    />
                    <Text
                      style={{
                        fontSize: 11,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {tr("上一篇", "Previous")}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: 13,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                    }}
                  >
                    {prevEntry.title}
                  </Text>
                </Pressable>
              ) : (
                !compact && <View style={{ flex: 1 }} />
              )}

              {nextEntry ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tr(`下一篇：${nextEntry.title}`, `Next: ${nextEntry.title}`)}
                  onPress={() => onSelectEntry(nextEntry.id)}
                  style={{
                    flex: 1,
                    padding: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    alignItems: "flex-end",
                    gap: 4,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        color: theme.colors.foregroundMuted,
                      }}
                    >
                      {tr("下一篇", "Next")}
                    </Text>
                    <Icon
                      name="ChevronRight"
                      size={12}
                      color={theme.colors.foregroundMuted}
                    />
                  </View>
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: 13,
                      fontWeight: "600",
                      color: theme.colors.foreground,
                    }}
                  >
                    {nextEntry.title}
                  </Text>
                </Pressable>
              ) : (
                !compact && <View style={{ flex: 1 }} />
              )}
            </View>
          )}
        </ScrollView>

        {/* Right Collapsible "页内目录" Outline Sidebar (Qoder style) */}
        {showRightOutline && (
          <View
            style={{
              width: 224,
              borderLeftWidth: 1,
              borderLeftColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
            }}
          >
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{
                paddingHorizontal: 14,
                paddingVertical: 16,
                gap: 4,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                  marginBottom: 6,
                }}
              >
                {tr("页内目录", "On this page")}
              </Text>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("回到文档顶部", "Back to top")}
                onPress={scrollToTop}
                style={{
                  paddingVertical: 4,
                  paddingLeft: 8,
                  borderLeftWidth: 2,
                  borderLeftColor: "transparent",
                }}
              >
                <Text
                  numberOfLines={2}
                  style={{
                    fontSize: 12,
                    fontWeight: "500",
                    color: theme.colors.foreground,
                    lineHeight: 17,
                  }}
                >
                  {doc.title}
                </Text>
              </Pressable>

              {headings.map((h) => {
                const isActive = h.id === activeHeadingId;
                const indent = Math.max(0, h.level - 2) * 11;
                return (
                  <Pressable
                    key={`outline-${h.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={tr(`跳转到 ${h.text}`, `Jump to ${h.text}`)}
                    onPress={() => scrollToHeading(h.id)}
                    style={{
                      paddingVertical: 4,
                      paddingLeft: 8 + indent,
                      paddingRight: 4,
                      borderLeftWidth: 2,
                      borderLeftColor: isActive
                        ? theme.colors.accent
                        : theme.colors.border,
                      backgroundColor: isActive
                        ? theme.colors.surface1
                        : "transparent",
                      borderTopRightRadius: 5,
                      borderBottomRightRadius: 5,
                    }}
                  >
                    <Text
                      numberOfLines={2}
                      style={{
                        fontSize: h.level <= 2 ? 12 : 11.5,
                        fontWeight: isActive ? "600" : "400",
                        color: isActive
                          ? theme.colors.foreground
                          : theme.colors.foregroundMuted,
                        lineHeight: 17,
                      }}
                    >
                      {h.text}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        )}
      </View>
    </View>
  );
}

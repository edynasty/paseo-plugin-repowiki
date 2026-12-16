import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type WikiChatProposal,
  type WikiChatToolTrace,
  wikiChatProposalActionRpc,
  wikiChatResetRpc,
  wikiChatSendRpc,
} from "../shared/rpc";
import { useUiLocale } from "./i18n";

export interface WikiChatDrawerProps {
  theme: PluginTheme;
  rootPath: string;
  language: string;
  initialized: boolean;
  activeEntryId: string;
  compact: boolean;
  width?: number;
  height?: number;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  onClose(): void;
  onOpenEntry(entryId: string): void;
  onWikiMutated(entryId: string, refreshTriggered?: boolean): void;
}

interface ChatTurnMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  engine?: string;
  model?: string;
  toolTraces?: WikiChatToolTrace[];
  proposals?: WikiChatProposal[];
}

function makeSessionId(rootPath: string, language: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const tail = rootPath.split(/[\\/]/).filter(Boolean).pop() || "wiki";
  return `chat-${tail.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20)}-${language || "default"}-${rand}`;
}

function toolDisplayName(name: string, tr: (zh: string, en: string) => string): string {
  switch (name) {
    case "repowiki_list_entries":
      return tr("列出词条", "List Entries");
    case "repowiki_read_entry":
      return tr("读取词条", "Read Entry");
    case "repowiki_search":
      return tr("搜索知识库", "Search Wiki");
    case "repowiki_propose_edit":
      return tr("生成修改建议", "Propose Edit");
    case "repowiki_propose_create":
      return tr("生成新建建议", "Propose Create");
    case "repowiki_refresh_entry":
      return tr("请求重新生成", "Propose Refresh");
    case "repowiki_verify":
      return tr("校验知识库", "Verify Wiki");
    default:
      return name;
  }
}

export function WikiChatDrawer({
  theme,
  rootPath,
  language,
  initialized,
  activeEntryId,
  compact,
  width,
  height,
  isExpanded,
  onToggleExpand,
  onClose,
  onOpenEntry,
  onWikiMutated,
}: WikiChatDrawerProps) {
  const { tr } = useUiLocale();
  const toast = useToast();
  const sendRpc = useRpc(wikiChatSendRpc);
  const proposalActionRpc = useRpc(wikiChatProposalActionRpc);
  const resetRpc = useRpc(wikiChatResetRpc);

  const [sessionId, setSessionId] = useState(() =>
    makeSessionId(rootPath, language),
  );
  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [autoApply, setAutoApply] = useState(false);
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const prevRootKeyRef = useRef(`${rootPath}::${language}`);

  // Reset session cleanly when switching repo space or language
  useEffect(() => {
    const nextKey = `${rootPath}::${language}`;
    if (prevRootKeyRef.current !== nextKey) {
      const oldSession = sessionId;
      prevRootKeyRef.current = nextKey;
      setSessionId(makeSessionId(rootPath, language));
      setMessages([]);
      setDraft("");
      void resetRpc({ sessionId: oldSession }).catch(() => {});
    }
  }, [rootPath, language, sessionId, resetRpc]);

  const updateProposalInMessages = (updated: WikiChatProposal) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.proposals?.some((p) => p.id === updated.id)
          ? {
              ...m,
              proposals: m.proposals.map((p) =>
                p.id === updated.id ? updated : p,
              ),
            }
          : m,
      ),
    );
  };

  const sendMutation = useMutation({
    mutationFn: (text: string) =>
      sendRpc({
        sessionId,
        rootPath,
        language,
        activeEntryId: activeEntryId || null,
        message: text,
        autoApply,
      }),
    onSuccess: (res) => {
      if (!res.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "error",
            text: res.error || tr("助手调用失败", "Assistant request failed"),
            toolTraces: res.toolTraces,
            proposals: res.proposals,
          },
        ]);
        return;
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `asst-${Date.now()}`,
          role: "assistant",
          text: res.reply,
          engine: res.engine,
          model: res.model,
          toolTraces: res.toolTraces,
          proposals: res.proposals,
        },
      ]);

      // If any proposal was auto-applied during the turn, immediately refresh the Wiki reader!
      for (const p of res.proposals) {
        if (p.status === "applied") {
          onWikiMutated(p.entryId, p.kind === "refresh_entry");
        }
      }
    },
    onError: (err) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "error",
          text: err instanceof Error ? err.message : String(err),
        },
      ]);
    },
  });

  const handleSend = (overrideText?: string) => {
    const text = (overrideText ?? draft).trim();
    if (!text || sendMutation.isPending || !initialized) return;
    if (!overrideText) setDraft("");
    setMessages((prev) => [
      ...prev,
      { id: `user-${Date.now()}`, role: "user", text },
    ]);
    sendMutation.mutate(text);
  };

  const handleProposalAction = async (
    proposal: WikiChatProposal,
    action: "apply" | "discard" | "revert",
  ) => {
    setBusyProposalId(proposal.id);
    try {
      const res = await proposalActionRpc({
        sessionId,
        proposalId: proposal.id,
        action,
      });
      if (res.proposal) {
        updateProposalInMessages(res.proposal);
      }
      if (res.ok) {
        toast.show(res.message, { variant: "success" });
        if (action === "apply" || action === "revert") {
          onWikiMutated(proposal.entryId, Boolean(res.refreshTriggered));
        }
      } else {
        toast.error(res.message);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleReset = async () => {
    const oldId = sessionId;
    setSessionId(makeSessionId(rootPath, language));
    setMessages([]);
    setExpandedDiffs({});
    await resetRpc({ sessionId: oldId }).catch(() => {});
  };

  const quickPrompts = activeEntryId
    ? [
        tr("精简并优化当前页面的结构与表述", "Tighten and improve this page's structure"),
        tr("补充关键流程或代码示例", "Add key workflow details or code examples"),
        tr("检查当前页面是否有遗漏或过时内容", "Check this page for missing or outdated info"),
        tr("基于最新代码重新生成当前条目", "Regenerate this entry from latest code"),
      ]
    : [
        tr("总结这个项目的核心架构与模块分工", "Summarize this repo's architecture & modules"),
        tr("检查知识库还有哪些值得补充的页面", "Suggest missing Wiki pages to add"),
        tr("校验知识库并列出需要修复的问题", "Verify the knowledge base and list issues"),
      ];

  return (
    <View
      style={{
        width: compact ? "100%" : (width ?? 380),
        maxWidth: compact ? "100%" : "75%",
        height: compact ? (height ?? 400) : undefined,
        flexShrink: 0,
        backgroundColor: theme.colors.surface0,
      }}
    >
      {/* Header */}
      <View
        style={{
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          gap: 8,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <Icon name="Sparkles" size={14} color={theme.colors.accent} />
            <Text
              style={{
                fontSize: 13,
                fontWeight: "600",
                color: theme.colors.foreground,
              }}
            >
              {tr("Wiki 编辑助手", "Wiki Assistant")}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {onToggleExpand && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  isExpanded
                    ? tr("恢复默认尺寸", "Restore Default Size")
                    : tr("展开更宽视图", "Expand Width")
                }
                onPress={onToggleExpand}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 6,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Icon
                  name={isExpanded ? "Minimize2" : "Maximize2"}
                  size={12}
                  color={theme.colors.foregroundMuted}
                />
              </Pressable>
            )}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("清空会话", "Clear Chat")}
              disabled={messages.length === 0 || sendMutation.isPending}
              onPress={() => void handleReset()}
              style={{
                width: 26,
                height: 26,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
                opacity: messages.length === 0 || sendMutation.isPending ? 0.4 : 1,
              }}
            >
              <Icon name="Trash2" size={12} color={theme.colors.foregroundMuted} />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("收起右侧助手", "Close Assistant")}
              onPress={onClose}
              style={{
                width: 26,
                height: 26,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        </View>

        {/* Active context chip + Auto-Apply switch */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View
            style={{
              flex: 1,
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Icon
              name={activeEntryId ? "FileText" : "BookOpen"}
              size={11}
              color={theme.colors.foregroundMuted}
            />
            <Text
              numberOfLines={1}
              style={{
                fontSize: 11,
                color: theme.colors.foregroundMuted,
                fontFamily: activeEntryId ? "monospace" : undefined,
                flex: 1,
              }}
            >
              {activeEntryId
                ? activeEntryId
                : tr("上下文：整个 Wiki", "Context: Entire Wiki")}
            </Text>
          </View>

          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: autoApply }}
            accessibilityLabel={tr("自动应用修改", "Auto-apply edits")}
            onPress={() => setAutoApply((v) => !v)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: autoApply
                ? theme.colors.accent
                : theme.colors.border,
              backgroundColor: autoApply
                ? `${theme.colors.accent}1a`
                : theme.colors.surface1,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: autoApply
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted,
              }}
            />
            <Text
              style={{
                fontSize: 11,
                fontWeight: "600",
                color: autoApply
                  ? theme.colors.accent
                  : theme.colors.foregroundMuted,
              }}
            >
              {autoApply
                ? tr("自动应用: 开", "Auto-Apply: On")
                : tr("确认后应用", "Confirm Edits")}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Message Feed */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 12, gap: 12 }}
      >
        {!initialized ? (
          <View
            style={{
              padding: 14,
              borderRadius: 10,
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
              {tr("尚未初始化知识库", "Knowledge base not initialized")}
            </Text>
            <Text
              style={{
                fontSize: 12,
                lineHeight: 17,
                color: theme.colors.foregroundMuted,
              }}
            >
              {tr(
                "请先初始化并生成 Repo Wiki，之后即可在此直接提问或让助手修改/新增 Wiki 页面。",
                "Initialize and generate the Repo Wiki first, then chat here to inspect or edit Wiki pages.",
              )}
            </Text>
          </View>
        ) : messages.length === 0 ? (
          <View style={{ gap: 10, paddingTop: 6 }}>
            <Text
              style={{
                fontSize: 12,
                lineHeight: 17,
                color: theme.colors.foregroundMuted,
              }}
            >
              {tr(
                "助手会自动读取当前 Wiki 页面，并通过编辑工具输出可审查的 Diff 修改卡片（点击「应用」才写入磁盘，支持一键撤销）。",
                "The assistant reads your Wiki context and emits reviewable Diff proposal cards before writing to disk (with 1-click Undo).",
              )}
            </Text>

            <View style={{ gap: 6 }}>
              {quickPrompts.map((prompt) => (
                <Pressable
                  key={prompt}
                  accessibilityRole="button"
                  onPress={() => handleSend(prompt)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      color: theme.colors.foreground,
                      flex: 1,
                    }}
                  >
                    {prompt}
                  </Text>
                  <Icon
                    name="ArrowUpRight"
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          messages.map((msg) => {
            if (msg.role === "user") {
              return (
                <View
                  key={msg.id}
                  style={{
                    alignSelf: "flex-end",
                    maxWidth: "88%",
                    paddingHorizontal: 11,
                    paddingVertical: 8,
                    borderRadius: 11,
                    backgroundColor: `${theme.colors.accent}1a`,
                    borderWidth: 1,
                    borderColor: theme.colors.accent,
                  }}
                >
                  <Text
                    selectable
                    style={{
                      fontSize: 12.5,
                      lineHeight: 18,
                      color: theme.colors.foreground,
                    }}
                  >
                    {msg.text}
                  </Text>
                </View>
              );
            }

            const isErr = msg.role === "error";
            return (
              <View key={msg.id} style={{ gap: 8 }}>
                {/* Tool Call Chips */}
                {msg.toolTraces && msg.toolTraces.length > 0 && (
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 4,
                    }}
                  >
                    {msg.toolTraces.map((trace, idx) => (
                      <View
                        key={`${trace.name}-${idx}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 7,
                          paddingVertical: 2.5,
                          borderRadius: 999,
                          backgroundColor: trace.ok
                            ? theme.colors.surface1
                            : `${theme.colors.statusDanger}1c`,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                        }}
                      >
                        <Icon
                          name={trace.ok ? "Check" : "AlertTriangle"}
                          size={10}
                          color={
                            trace.ok
                              ? theme.colors.statusSuccess
                              : theme.colors.statusDanger
                          }
                        />
                        <Text
                          numberOfLines={1}
                          style={{
                            fontSize: 10.5,
                            color: theme.colors.foregroundMuted,
                            maxWidth: 220,
                          }}
                        >
                          {`${toolDisplayName(trace.name, tr)} · ${trace.summary}`}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}

                {/* Assistant / Error Text Bubble */}
                <View
                  style={{
                    paddingHorizontal: 11,
                    paddingVertical: 9,
                    borderRadius: 11,
                    backgroundColor: isErr
                      ? `${theme.colors.statusDanger}1c`
                      : theme.colors.surface1,
                    borderWidth: 1,
                    borderColor: isErr
                      ? theme.colors.statusDanger
                      : theme.colors.border,
                    gap: 6,
                  }}
                >
                  <Text
                    selectable
                    style={{
                      fontSize: 12.5,
                      lineHeight: 18.5,
                      color: isErr
                        ? theme.colors.statusDanger
                        : theme.colors.foreground,
                    }}
                  >
                    {msg.text}
                  </Text>
                  {(msg.engine || msg.model) && (
                    <Text
                      style={{
                        fontSize: 10,
                        color: theme.colors.foregroundMuted,
                        fontFamily: "monospace",
                      }}
                    >
                      {[msg.engine, msg.model].filter(Boolean).join(" · ")}
                    </Text>
                  )}
                </View>

                {/* Proposal Cards */}
                {msg.proposals &&
                  msg.proposals.map((prop) => {
                    const isBusy = busyProposalId === prop.id;
                    const diffOpen =
                      expandedDiffs[prop.id] ?? prop.status === "pending";
                    const kindLabel =
                      prop.kind === "create_entry"
                        ? tr("新建页面", "Create")
                        : prop.kind === "refresh_entry"
                          ? tr("重新生成", "Refresh")
                          : tr("修改页面", "Edit");
                    const statusBadge =
                      prop.status === "applied"
                        ? {
                            label: tr("已应用", "Applied"),
                            bg: `${theme.colors.statusSuccess}1c`,
                            color: theme.colors.statusSuccess,
                          }
                        : prop.status === "discarded"
                          ? {
                              label: tr("已放弃", "Discarded"),
                              bg: theme.colors.surface2,
                              color: theme.colors.foregroundMuted,
                            }
                          : prop.status === "reverted"
                            ? {
                                label: tr("已撤销", "Reverted"),
                                bg: `${theme.colors.statusWarning}1c`,
                                color: theme.colors.statusWarning,
                              }
                            : {
                                label: tr("待确认", "Pending"),
                                bg: `${theme.colors.accent}1a`,
                                color: theme.colors.accent,
                              };

                    return (
                      <View
                        key={prop.id}
                        style={{
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor:
                            prop.status === "pending"
                              ? theme.colors.accent
                              : theme.colors.border,
                          backgroundColor: theme.colors.surface1,
                          overflow: "hidden",
                        }}
                      >
                        {/* Proposal Card Header */}
                        <View
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 8,
                            gap: 5,
                            borderBottomWidth: 1,
                            borderBottomColor: theme.colors.border,
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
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
                              <View
                                style={{
                                  paddingHorizontal: 6,
                                  paddingVertical: 1.5,
                                  borderRadius: 5,
                                  backgroundColor: theme.colors.surface2,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: "600",
                                    color: theme.colors.foreground,
                                  }}
                                >
                                  {kindLabel}
                                </Text>
                              </View>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => onOpenEntry(prop.entryId)}
                                style={{ flexShrink: 1 }}
                              >
                                <Text
                                  numberOfLines={1}
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: "600",
                                    color: theme.colors.accent,
                                    fontFamily: "monospace",
                                  }}
                                >
                                  {prop.entryId}
                                </Text>
                              </Pressable>
                            </View>

                            <View
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 1.5,
                                borderRadius: 999,
                                backgroundColor: statusBadge.bg,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: "600",
                                  color: statusBadge.color,
                                }}
                              >
                                {statusBadge.label}
                              </Text>
                            </View>
                          </View>

                          <Text
                            style={{
                              fontSize: 11.5,
                              color: theme.colors.foreground,
                            }}
                          >
                            {prop.summary}
                          </Text>

                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                            }}
                          >
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 8,
                              }}
                            >
                              {prop.addedLines > 0 && (
                                <Text
                                  style={{
                                    fontSize: 11,
                                    fontWeight: "600",
                                    color: theme.colors.statusSuccess,
                                    fontFamily: "monospace",
                                  }}
                                >
                                  {`+${prop.addedLines}`}
                                </Text>
                              )}
                              {prop.removedLines > 0 && (
                                <Text
                                  style={{
                                    fontSize: 11,
                                    fontWeight: "600",
                                    color: theme.colors.statusDanger,
                                    fontFamily: "monospace",
                                  }}
                                >
                                  {`-${prop.removedLines}`}
                                </Text>
                              )}
                            </View>

                            {prop.diffLines.length > 0 && (
                              <Pressable
                                accessibilityRole="button"
                                onPress={() =>
                                  setExpandedDiffs((prev) => ({
                                    ...prev,
                                    [prop.id]: !diffOpen,
                                  }))
                                }
                              >
                                <Text
                                  style={{
                                    fontSize: 11,
                                    color: theme.colors.foregroundMuted,
                                  }}
                                >
                                  {diffOpen
                                    ? tr("收起 Diff", "Hide Diff")
                                    : tr("展开 Diff", "Show Diff")}
                                </Text>
                              </Pressable>
                            )}
                          </View>
                        </View>

                        {/* Compact Diff Preview */}
                        {diffOpen && prop.diffLines.length > 0 && (
                          <ScrollView
                            style={{
                              maxHeight: 190,
                              backgroundColor: theme.colors.surface0,
                              borderBottomWidth: 1,
                              borderBottomColor: theme.colors.border,
                            }}
                          >
                            <View style={{ paddingVertical: 6 }}>
                              {prop.diffLines.map((line, i) => {
                                const bg =
                                  line.type === "add"
                                    ? `${theme.colors.statusSuccess}1c`
                                    : line.type === "remove"
                                      ? `${theme.colors.statusDanger}1c`
                                      : "transparent";
                                const fg =
                                  line.type === "add"
                                    ? theme.colors.statusSuccess
                                    : line.type === "remove"
                                      ? theme.colors.statusDanger
                                      : theme.colors.foregroundMuted;
                                const prefix =
                                  line.type === "add"
                                    ? "+ "
                                    : line.type === "remove"
                                      ? "- "
                                      : "  ";
                                return (
                                  <View
                                    key={i}
                                    style={{
                                      paddingHorizontal: 8,
                                      paddingVertical: 1,
                                      backgroundColor: bg,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 10.5,
                                        lineHeight: 15,
                                        color: fg,
                                        fontFamily: "monospace",
                                      }}
                                    >
                                      {`${prefix}${line.text}`}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>
                          </ScrollView>
                        )}

                        {/* Verify note */}
                        {prop.verifyMessage && (
                          <View
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              backgroundColor: theme.colors.surface0,
                              borderBottomWidth: 1,
                              borderBottomColor: theme.colors.border,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 10.5,
                                color:
                                  prop.verifyOk === false
                                    ? theme.colors.statusWarning
                                    : theme.colors.foregroundMuted,
                                fontFamily: "monospace",
                              }}
                            >
                              {prop.verifyMessage}
                            </Text>
                          </View>
                        )}

                        {/* Proposal Action Footer */}
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "flex-end",
                            gap: 6,
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                          }}
                        >
                          {prop.status === "pending" && (
                            <>
                              <Pressable
                                accessibilityRole="button"
                                disabled={isBusy}
                                onPress={() =>
                                  void handleProposalAction(prop, "discard")
                                }
                                style={{
                                  paddingHorizontal: 9,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  borderWidth: 1,
                                  borderColor: theme.colors.border,
                                  backgroundColor: theme.colors.surface0,
                                  opacity: isBusy ? 0.5 : 1,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    color: theme.colors.foregroundMuted,
                                  }}
                                >
                                  {tr("放弃", "Discard")}
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                disabled={isBusy}
                                onPress={() =>
                                  void handleProposalAction(prop, "apply")
                                }
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 4,
                                  paddingHorizontal: 10,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  backgroundColor: theme.colors.accent,
                                  opacity: isBusy ? 0.6 : 1,
                                }}
                              >
                                <Icon
                                  name={isBusy ? "Loader" : "Check"}
                                  size={11}
                                  color={theme.colors.accentForeground}
                                />
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: "600",
                                    color: theme.colors.accentForeground,
                                  }}
                                >
                                  {prop.kind === "refresh_entry"
                                    ? tr("执行重生成", "Run Refresh")
                                    : tr("应用修改", "Apply")}
                                </Text>
                              </Pressable>
                            </>
                          )}

                          {prop.status === "applied" && (
                            <>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => onOpenEntry(prop.entryId)}
                                style={{
                                  paddingHorizontal: 9,
                                  paddingVertical: 5,
                                  borderRadius: 6,
                                  borderWidth: 1,
                                  borderColor: theme.colors.border,
                                  backgroundColor: theme.colors.surface0,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 11.5,
                                    color: theme.colors.foreground,
                                  }}
                                >
                                  {tr("打开页面", "Open")}
                                </Text>
                              </Pressable>
                              {prop.canRevert && (
                                <Pressable
                                  accessibilityRole="button"
                                  disabled={isBusy}
                                  onPress={() =>
                                    void handleProposalAction(prop, "revert")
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
                                    backgroundColor: theme.colors.surface0,
                                    opacity: isBusy ? 0.5 : 1,
                                  }}
                                >
                                  <Icon
                                    name="RotateCcw"
                                    size={11}
                                    color={theme.colors.statusWarning}
                                  />
                                  <Text
                                    style={{
                                      fontSize: 11.5,
                                      color: theme.colors.statusWarning,
                                    }}
                                  >
                                    {tr("撤销", "Undo")}
                                  </Text>
                                </Pressable>
                              )}
                            </>
                          )}

                          {prop.status === "reverted" && (
                            <Pressable
                              accessibilityRole="button"
                              disabled={isBusy}
                              onPress={() =>
                                void handleProposalAction(prop, "apply")
                              }
                              style={{
                                paddingHorizontal: 9,
                                paddingVertical: 5,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: theme.colors.accent,
                                backgroundColor: `${theme.colors.accent}1a`,
                                opacity: isBusy ? 0.5 : 1,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: "600",
                                  color: theme.colors.accent,
                                }}
                              >
                                {tr("重新应用", "Re-apply")}
                              </Text>
                            </Pressable>
                          )}
                        </View>
                      </View>
                    );
                  })}
              </View>
            );
          })
        )}

        {sendMutation.isPending && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 11,
              paddingVertical: 9,
              borderRadius: 10,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Loading />
            <Text
              style={{
                fontSize: 12,
                color: theme.colors.foregroundMuted,
              }}
            >
              {tr(
                "助手正在读取 Wiki 并准备修改工具...",
                "Reading Wiki & preparing tools...",
              )}
            </Text>
          </View>
        )}
      </ScrollView>

      {/* Composer */}
      <View
        style={{
          padding: 10,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          gap: 6,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-end",
            gap: 6,
            paddingHorizontal: 9,
            paddingVertical: 7,
            borderRadius: 9,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <TextInput
            multiline
            editable={initialized && !sendMutation.isPending}
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={() => handleSend()}
            placeholder={
              activeEntryId
                ? tr(
                    `向助手提问或修改 ${activeEntryId}...`,
                    `Ask or request edits for ${activeEntryId}...`,
                  )
                : tr(
                    "向助手提问或让它新增/修改 Wiki...",
                    "Ask a question or request Wiki edits...",
                  )
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              flex: 1,
              minHeight: 36,
              maxHeight: 110,
              fontSize: 12.5,
              lineHeight: 18,
              color: theme.colors.foreground,
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr("发送消息", "Send Message")}
            disabled={!initialized || !draft.trim() || sendMutation.isPending}
            onPress={() => handleSend()}
            style={{
              width: 30,
              height: 30,
              borderRadius: 7,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor:
                initialized && draft.trim() && !sendMutation.isPending
                  ? theme.colors.accent
                  : theme.colors.surface2,
              opacity:
                !initialized || !draft.trim() || sendMutation.isPending
                  ? 0.5
                  : 1,
            }}
          >
            <Icon
              name={sendMutation.isPending ? "Loader" : "ArrowUp"}
              size={14}
              color={
                initialized && draft.trim() && !sendMutation.isPending
                  ? theme.colors.accentForeground
                  : theme.colors.foregroundMuted
              }
            />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

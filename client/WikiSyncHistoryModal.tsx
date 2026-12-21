import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import { wikiGitSyncHistoryRpc } from "../shared/rpc";
import { useUiLocale } from "./i18n";

export interface WikiSyncHistoryModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: PluginTheme;
  rootPath: string;
}

export function WikiSyncHistoryModal({
  open,
  onOpenChange,
  theme,
  rootPath,
}: WikiSyncHistoryModalProps) {
  const { tr } = useUiLocale();
  const getHistory = useRpc(wikiGitSyncHistoryRpc);

  const historyQuery = useQuery({
    queryKey: ["repowiki", "git-sync-history", rootPath],
    queryFn: () => getHistory({ rootPath, limit: 30 }),
    enabled: open && Boolean(rootPath),
  });

  const commits = historyQuery.data?.commits ?? [];

  return (
    <Modal
      title={tr("Wiki 历史版本", "Wiki Version History")}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content>
        <View style={{ gap: 10 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
              {historyQuery.data?.branch
                ? tr(
                    `存储分支：${historyQuery.data.branch}（${historyQuery.data.mode}）`,
                    `Branch: ${historyQuery.data.branch} (${historyQuery.data.mode})`,
                  )
                : tr("Git 提交记录", "Git commit history")}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void historyQuery.refetch()}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Icon name="RefreshCw" size={11} color={theme.colors.foregroundMuted} />
              <Text style={{ fontSize: 11.5, color: theme.colors.foreground }}>
                {tr("刷新", "Refresh")}
              </Text>
            </Pressable>
          </View>

          {historyQuery.isLoading ? (
            <View style={{ padding: 24, alignItems: "center" }}>
              <Loading />
            </View>
          ) : historyQuery.data && !historyQuery.data.ok ? (
            <View
              style={{
                padding: 14,
                borderRadius: 8,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Text style={{ fontSize: 12.5, color: theme.colors.statusDanger }}>
                {historyQuery.data.error || tr("无法读取历史版本", "Unable to load history")}
              </Text>
            </View>
          ) : commits.length === 0 ? (
            <View
              style={{
                padding: 20,
                borderRadius: 8,
                backgroundColor: theme.colors.surface1,
                alignItems: "center",
              }}
            >
              <Text style={{ fontSize: 12.5, color: theme.colors.foregroundMuted }}>
                {tr("暂无 Wiki 同步历史提交", "No Wiki sync commits yet")}
              </Text>
            </View>
          ) : (
            <ScrollView style={{ maxHeight: 460 }}>
              <View style={{ gap: 8, paddingBottom: 6 }}>
                {commits.map((c) => (
                  <View
                    key={c.sha}
                    style={{
                      padding: 10,
                      borderRadius: 8,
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
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <Text
                        selectable
                        style={{
                          fontSize: 11.5,
                          fontWeight: "700",
                          color: theme.colors.accent,
                        }}
                      >
                        {c.shortSha}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={{
                          fontSize: 11,
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {c.author} · {c.date}
                      </Text>
                    </View>
                    <Text
                      style={{
                        fontSize: 12.5,
                        color: theme.colors.foreground,
                      }}
                    >
                      {c.message}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          )}
        </View>
      </Modal.Content>
    </Modal>
  );
}

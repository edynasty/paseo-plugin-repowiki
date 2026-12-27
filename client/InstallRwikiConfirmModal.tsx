import type { PluginTheme } from "@getpaseo/plugin";
import { Modal } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { useUiLocale } from "./i18n";

export interface InstallRwikiConfirmModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  theme: PluginTheme;
  pending?: boolean;
  isUpdate?: boolean;
  currentVersion?: string;
  latestVersion?: string;
  targetPath?: string;
  onConfirm(): void;
}

export function InstallRwikiConfirmModal({
  open,
  onOpenChange,
  theme,
  pending,
  isUpdate,
  currentVersion,
  latestVersion,
  targetPath,
  onConfirm,
}: InstallRwikiConfirmModalProps) {
  const { tr } = useUiLocale();
  const displayLatest = latestVersion
    ? latestVersion.startsWith("v")
      ? latestVersion
      : `v${latestVersion}`
    : "";

  return (
    <Modal
      title={
        isUpdate
          ? displayLatest
            ? tr(`确认升级 rwiki CLI 至 ${displayLatest}`, `Confirm Upgrading rwiki CLI to ${displayLatest}`)
            : tr("确认更新 rwiki CLI", "Confirm Updating rwiki CLI")
          : displayLatest
            ? tr(`确认下载并安装 rwiki CLI (${displayLatest})`, `Confirm Installing rwiki CLI (${displayLatest})`)
            : tr("确认下载并安装 rwiki CLI", "Confirm Downloading & Installing rwiki CLI")
      }
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content>
        <View style={{ gap: 14 }}>
          <Text
            style={{
              fontSize: 12.5,
              lineHeight: 19,
              color: theme.colors.foreground,
            }}
          >
            {isUpdate
              ? tr(
                  "即将从 GitHub Releases 下载最新预编译 rwiki 二进制包，校验 SHA-256 后原子替换本地可执行文件。如果取消，将保持当前版本不变。",
                  "This will download the latest prebuilt rwiki archive from GitHub Releases, verify its SHA-256 checksum, and atomically upgrade your local binary. Declining keeps your current version.",
                )
              : tr(
                  "即将从 GitHub Releases 下载与本机操作系统和架构匹配的预编译 rwiki 二进制包，并安装到本机用户目录。如果取消，将不会下载或安装任何软件。",
                  "This will download the prebuilt rwiki archive matching your OS and architecture from GitHub Releases and install it into your local user directory. Declining leaves rwiki uninstalled.",
                )}
          </Text>

          <View
            style={{
              padding: 12,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              gap: 8,
            }}
          >
            {(currentVersion || displayLatest) ? (
              <View style={{ gap: 2 }}>
                <Text
                  style={{
                    fontSize: 11.5,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  {tr("版本变更", "Version")}
                </Text>
                <Text
                  selectable
                  style={{
                    fontSize: 12,
                    fontFamily: "monospace",
                    color: theme.colors.statusSuccess,
                  }}
                >
                  {isUpdate && currentVersion && displayLatest
                    ? `${currentVersion} → ${displayLatest}`
                    : displayLatest || currentVersion}
                </Text>
              </View>
            ) : null}

            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr("下载来源", "Download source")}
              </Text>
              <Text
                selectable
                style={{
                  fontSize: 12,
                  fontFamily: "monospace",
                  color: theme.colors.accent,
                }}
              >
                https://github.com/edynasty/RepoWiki/releases
              </Text>
            </View>

            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr("完整性校验", "Integrity check")}
              </Text>
              <Text
                style={{
                  fontSize: 12,
                  color: theme.colors.foreground,
                  lineHeight: 17,
                }}
              >
                {tr(
                  "强制校验同一 Release 中的 checksums.txt SHA-256 哈希；缺失或不匹配时自动中止安装。",
                  "Verifies the archive SHA-256 hash against checksums.txt from the same release and aborts if missing or mismatched.",
                )}
              </Text>
            </View>

            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {tr("安装位置", "Install path")}
              </Text>
              <Text
                selectable
                style={{
                  fontSize: 12,
                  fontFamily: "monospace",
                  color: theme.colors.foreground,
                }}
              >
                {targetPath || "~/.local/bin/rwiki"}
              </Text>
            </View>
          </View>

          <View
            style={{
              flexDirection: "row",
              justifyContent: "flex-end",
              gap: 8,
              paddingTop: 4,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr("取消安装", "Cancel installation")}
              onPress={() => onOpenChange(false)}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Text style={{ fontSize: 12.5, color: theme.colors.foreground }}>
                {tr("取消", "Cancel")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                isUpdate
                  ? tr("确认下载并升级", "Confirm Download & Upgrade")
                  : tr("确认下载并安装", "Confirm Download & Install")
              }
              disabled={pending}
              onPress={() => {
                onOpenChange(false);
                onConfirm();
              }}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                backgroundColor: theme.colors.accent,
                opacity: pending ? 0.5 : 1,
              }}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: "600",
                  color: theme.colors.accentForeground,
                }}
              >
                {isUpdate
                  ? tr("确认下载并升级", "Confirm Download & Upgrade")
                  : tr("确认下载并安装", "Confirm Download & Install")}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

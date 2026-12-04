import type { PluginTheme } from "@getpaseo/plugin";

export function formatZhDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}年${m}月${day}日`;
}

export function formatZhDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}年${m}月${day}日 ${hh}:${mm}`;
}

export function freshnessColor(
  freshness: string | undefined,
  theme: PluginTheme,
): string {
  switch (freshness) {
    case "fresh":
    case "ok":
      return theme.colors.statusSuccess;
    case "stale":
    case "drifted":
    case "moved":
      return theme.colors.statusWarning;
    case "invalid":
    case "missing":
    case "broken":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

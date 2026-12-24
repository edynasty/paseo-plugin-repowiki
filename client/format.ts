import type { PluginTheme } from "@getpaseo/plugin";

export function formatDate(
  iso: string | null | undefined,
  locale?: string,
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const isZh = (locale ?? "").trim().toLowerCase().startsWith("zh");
  return isZh ? `${y}年${m}月${day}日` : `${y}-${m}-${day}`;
}

export function formatDateTime(
  iso: string | null | undefined,
  locale?: string,
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const isZh = (locale ?? "").trim().toLowerCase().startsWith("zh");
  return isZh ? `${y}年${m}月${day}日 ${hh}:${mm}` : `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatTimeWithSeconds(
  iso: string | null | undefined,
  utcOffsetMinutes?: number,
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (typeof utcOffsetMinutes === "number" && Number.isFinite(utcOffsetMinutes)) {
    const shifted = new Date(d.getTime() + utcOffsetMinutes * 60_000);
    const hh = String(shifted.getUTCHours()).padStart(2, "0");
    const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
    const ss = String(shifted.getUTCSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatDateTimeWithSeconds(
  iso: string | null | undefined,
  locale?: string,
  utcOffsetMinutes?: number,
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  let y: number;
  let m: string;
  let day: string;
  let hh: string;
  let mm: string;
  let ss: string;
  if (typeof utcOffsetMinutes === "number" && Number.isFinite(utcOffsetMinutes)) {
    const shifted = new Date(d.getTime() + utcOffsetMinutes * 60_000);
    y = shifted.getUTCFullYear();
    m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    day = String(shifted.getUTCDate()).padStart(2, "0");
    hh = String(shifted.getUTCHours()).padStart(2, "0");
    mm = String(shifted.getUTCMinutes()).padStart(2, "0");
    ss = String(shifted.getUTCSeconds()).padStart(2, "0");
  } else {
    y = d.getFullYear();
    m = String(d.getMonth() + 1).padStart(2, "0");
    day = String(d.getDate()).padStart(2, "0");
    hh = String(d.getHours()).padStart(2, "0");
    mm = String(d.getMinutes()).padStart(2, "0");
    ss = String(d.getSeconds()).padStart(2, "0");
  }
  const isZh = (locale ?? "").trim().toLowerCase().startsWith("zh");
  return isZh
    ? `${y}年${m}月${day}日 ${hh}:${mm}:${ss}`
    : `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

export function getLocalTimezoneLabel(): string {
  const offsetMin = -new Date().getTimezoneOffset();
  if (offsetMin === 0) return "UTC";
  const sign = offsetMin > 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins === 0
    ? `UTC${sign}${hours}`
    : `UTC${sign}${hours}:${String(mins).padStart(2, "0")}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

export function formatCompactTokens(n: number | null | undefined): string {
  if (!n || n <= 0 || !Number.isFinite(n)) return "0";
  if (n < 1000) return `${Math.round(n)}`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function formatZhDate(
  iso: string | null | undefined,
  locale?: string,
): string {
  return formatDate(iso, locale);
}

export function formatZhDateTime(
  iso: string | null | undefined,
  locale?: string,
): string {
  return formatDateTime(iso, locale);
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

import type { PluginTheme } from "@getpaseo/plugin";
import type { TextStyle } from "react-native";

function clampAlpha(alpha: number): number {
  if (!Number.isFinite(alpha)) return 1;
  if (alpha < 0) return 0;
  if (alpha > 1) return 1;
  return alpha;
}

function formatAlpha(alpha: number): string {
  return String(Number(clampAlpha(alpha).toFixed(3)));
}

/**
 * Converts #rgb, #rrggbb, #rrggbbaa, rgb(...) or rgba(...) strings into an
 * rgba(...) color with the requested alpha. Unknown formats are returned as-is.
 */
export function withAlpha(color: string, alpha: number): string {
  const raw = color.trim();
  const a = formatAlpha(alpha);

  const shortHex = raw.match(/^#([0-9a-fA-F]{3})$/);
  if (shortHex) {
    const h = shortHex[1];
    const r = Number.parseInt(h[0] + h[0], 16);
    const g = Number.parseInt(h[1] + h[1], 16);
    const b = Number.parseInt(h[2] + h[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  const hex = raw.match(/^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
  if (hex) {
    const h = hex[1];
    const r = Number.parseInt(h.slice(0, 2), 16);
    const g = Number.parseInt(h.slice(2, 4), 16);
    const b = Number.parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  const rgb = raw.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i,
  );
  if (rgb) {
    const r = Math.min(255, Number.parseInt(rgb[1], 10));
    const g = Math.min(255, Number.parseInt(rgb[2], 10));
    const b = Math.min(255, Number.parseInt(rgb[3], 10));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  return color;
}

export interface ModalPalette {
  accentSoftBg: string;
  accentRowBg: string;
  accentSoftBorder: string;
  accentFocusBorder: string;
  successSoftBg: string;
  successSoftBorder: string;
  warningSoftBg: string;
  warningSoftBorder: string;
  dangerSoftBg: string;
  dangerSoftBorder: string;
  divider: string;
  subtleSurface: string;
  recessedSurface: string;
  elevatedSurface: string;
}

/**
 * Restrained semantic tints derived from the host Paseo theme so modals feel
 * cohesive in both dark and light modes without harsh neon outlines.
 */
export function createModalPalette(theme: PluginTheme): ModalPalette {
  return {
    accentSoftBg: withAlpha(theme.colors.accent, 0.12),
    accentRowBg: withAlpha(theme.colors.accent, 0.09),
    accentSoftBorder: withAlpha(theme.colors.accent, 0.38),
    accentFocusBorder: withAlpha(theme.colors.accent, 0.65),
    successSoftBg: withAlpha(theme.colors.statusSuccess, 0.13),
    successSoftBorder: withAlpha(theme.colors.statusSuccess, 0.34),
    warningSoftBg: withAlpha(theme.colors.statusWarning, 0.13),
    warningSoftBorder: withAlpha(theme.colors.statusWarning, 0.36),
    dangerSoftBg: withAlpha(theme.colors.statusDanger, 0.12),
    dangerSoftBorder: withAlpha(theme.colors.statusDanger, 0.38),
    divider: withAlpha(theme.colors.border, 0.7),
    subtleSurface: theme.colors.surface1,
    recessedSurface: theme.colors.surface0,
    elevatedSurface: theme.colors.surface2,
  };
}

export interface ModalInputStyleOptions {
  multiline?: boolean;
  mono?: boolean;
  focused?: boolean;
  minHeight?: number;
  compact?: boolean;
}

/**
 * Explicit theme-aware TextInput styling preventing dark-on-dark defaults and
 * keeping borders, padding, and focus highlights consistent across modals.
 */
export function getModalInputStyle(
  theme: PluginTheme,
  opts?: ModalInputStyleOptions,
): TextStyle {
  const base: TextStyle = {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: opts?.focused
      ? withAlpha(theme.colors.accent, 0.65)
      : theme.colors.border,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: opts?.compact ? 6 : 8,
    fontSize: opts?.compact ? 12 : 12.5,
  };
  if (opts?.multiline) {
    base.minHeight = opts.minHeight ?? 74;
    base.lineHeight = 19;
    base.textAlignVertical = "top";
  }
  if (opts?.mono) {
    base.fontFamily = "monospace";
  }
  return base;
}

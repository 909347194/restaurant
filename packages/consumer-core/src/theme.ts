import type { ConsumerStorePublic, ConsumerThemePreset } from "@restaurant/shared";

/** 门店主题配置（传入 preset 字符串或含主题字段的门店快照） */
export type ConsumerThemeConfig = Pick<ConsumerStorePublic, "themePreset"> &
  Partial<
    Pick<ConsumerStorePublic, "accentColor" | "logoUrl" | "coverUrl" | "heroTitle" | "announcement">
  >;

/** 6 套主题预设的主色（与 H5/小程序样式层 CSS 变量保持一致） */
export const CONSUMER_THEME_COLORS: Record<ConsumerThemePreset, string> = {
  CLASSIC: "#C8452D",
  TEA: "#1C564B",
  COFFEE: "#0B6B4B",
  BISTRO: "#2B2B2B",
  BBQ: "#9A3E1F",
  HOTPOT: "#B42318",
};

export function themeColor(preset: ConsumerThemePreset | undefined | null): string {
  return CONSUMER_THEME_COLORS[preset ?? "CLASSIC"] ?? CONSUMER_THEME_COLORS.CLASSIC;
}

export function parseHex(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const num = Number.parseInt(match[1]!, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function readableOn(hex: string): string {
  const rgb = parseHex(hex);
  if (!rgb) return "#ffffff";
  const [r, g, b] = rgb;
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 160 ? "#1f1f1f" : "#ffffff";
}

/** 把字符串/门店快照/空值归一化为完整的主题配置（空值回到默认 CLASSIC） */
export function normalizeThemeConfig(
  config?: ConsumerThemePreset | ConsumerThemeConfig | null,
): ConsumerThemeConfig {
  if (typeof config === "string") return { themePreset: config };
  if (config && config.themePreset) return config;
  return { themePreset: "CLASSIC" };
}

export interface AccentThemeVars {
  "--c-primary"?: string;
  "--c-on-primary"?: string;
  "--c-primary-weak"?: string;
}

/**
 * 门店强调色覆盖（严格 #RRGGBB，后端已校验）：
 * - 合法强调色 → 主色/前景色/弱底色三个 CSS 变量；
 * - 无强调色或非法值 → 空对象（回落到预设主题色）。
 * H5 与小程序共用该规则，保证同一门店两壳配色一致。
 */
export function accentThemeVars(accentColor: string | null | undefined): AccentThemeVars {
  const rgb = accentColor ? parseHex(accentColor) : null;
  if (!rgb) return {};
  const [r, g, b] = rgb;
  const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  return {
    "--c-primary": hex,
    "--c-on-primary": readableOn(hex),
    "--c-primary-weak": `rgba(${r}, ${g}, ${b}, 0.12)`,
  };
}

export type { ConsumerThemePreset };

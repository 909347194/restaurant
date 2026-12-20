import {
  accentThemeVars,
  normalizeThemeConfig,
  type AccentThemeVars,
  type ConsumerThemeConfig,
} from "@restaurant/consumer-core";
import type { ConsumerThemePreset } from "@restaurant/shared";

export interface StoreThemeResult {
  /** 挂到页面根节点 View 上的主题 class：`theme-classic` / `theme-tea` ... */
  themeClass: string;
  /** 门店强调色覆盖用的 CSS 变量（内联到根节点，样式层再消费） */
  themeStyle: AccentThemeVars;
}

/**
 * 门店主题（小程序壳）：
 * - 预设色由 theme.css 的 `.theme-*` 变量类提供；
 * - 强调色覆盖规则与 H5 共用 consumer-core 的 accentThemeVars()；
 * - 页面根节点使用 `className={`${themeClass} min-h-screen bg-[var(--c-bg)] text-[var(--c-text)]`}`。
 */
export function useStoreTheme(config?: ConsumerThemeConfig | string | null): StoreThemeResult {
  const normalized = normalizeThemeConfig(config as ConsumerThemeConfig | null | undefined);
  return {
    themeClass: `theme-${normalized.themePreset.toLowerCase()}`,
    themeStyle: accentThemeVars(normalized.accentColor),
  };
}

export type { ConsumerThemePreset };
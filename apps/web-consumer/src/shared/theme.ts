import {
  accentThemeVars,
  normalizeThemeConfig,
  type ConsumerThemeConfig,
  type ConsumerThemePreset,
} from "@restaurant/consumer-core";

export {
  CONSUMER_THEME_COLORS,
  accentThemeVars,
  normalizeThemeConfig,
  parseHex,
  readableOn,
  themeColor,
  type ConsumerThemeConfig,
  type ConsumerThemePreset,
} from "@restaurant/consumer-core";

/**
 * H5 应用门店主题（DOM 层）：
 * - 基础配色由 html[data-theme] 对应的 CSS 变量决定；
 * - 强调色通过内联 CSS 变量覆盖（规则来自 consumer-core，H5/小程序共用）；
 * - 传 null / undefined 回到默认 CLASSIC 主题并清理覆盖。
 */
export function applyTheme(config?: ConsumerThemePreset | ConsumerThemeConfig | null): void {
  const root = document.documentElement;
  const normalized = normalizeThemeConfig(config);
  root.dataset.theme = normalized.themePreset;

  const vars = accentThemeVars(normalized.accentColor);
  for (const key of ["--c-primary", "--c-on-primary", "--c-primary-weak"] as const) {
    const value = vars[key];
    if (value) root.style.setProperty(key, value);
    else root.style.removeProperty(key);
  }

  const bg = getComputedStyle(root).getPropertyValue("--c-bg").trim();
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && bg) meta.setAttribute("content", bg);
}
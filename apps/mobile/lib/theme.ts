import { DarkTheme, DefaultTheme, type Theme } from "expo-router/react-navigation";

/**
 * 主题令牌（原生侧）。
 *
 * 为什么还要一份 TS 常量：className 只作用于 RN 组件，而 StatusBar、系统导航栏底色、
 * 启动屏、原生头部这些东西吃的是**十六进制**。为避免两套颜色漂移，这里的值必须与
 * global.css 的 HSL 变量逐一对应——改色时两处一起改（已在 README 的"改色清单"里列为一步）。
 */
export const THEME = {
  light: {
    background: "hsl(0 0% 100%)",
    foreground: "hsl(240 10% 4%)",
    card: "hsl(0 0% 100%)",
    cardForeground: "hsl(240 10% 4%)",
    popover: "hsl(0 0% 100%)",
    popoverForeground: "hsl(240 10% 4%)",
    primary: "hsl(15 90% 48%)",
    primaryForeground: "hsl(0 0% 100%)",
    secondary: "hsl(240 5% 96%)",
    secondaryForeground: "hsl(240 6% 10%)",
    muted: "hsl(240 5% 96%)",
    mutedForeground: "hsl(240 4% 46%)",
    accent: "hsl(240 5% 96%)",
    accentForeground: "hsl(240 6% 10%)",
    destructive: "hsl(0 72% 51%)",
    border: "hsl(240 6% 90%)",
    input: "hsl(240 6% 90%)",
    ring: "hsl(15 90% 48%)",
    radius: "0.75rem",
    success: "hsl(152 60% 36%)",
    warning: "hsl(38 92% 50%)",
    info: "hsl(217 76% 52%)",
  },
  dark: {
    background: "hsl(240 10% 6%)",
    foreground: "hsl(0 0% 96%)",
    card: "hsl(240 8% 10%)",
    cardForeground: "hsl(0 0% 96%)",
    popover: "hsl(240 8% 10%)",
    popoverForeground: "hsl(0 0% 96%)",
    primary: "hsl(15 90% 55%)",
    primaryForeground: "hsl(0 0% 100%)",
    secondary: "hsl(240 5% 16%)",
    secondaryForeground: "hsl(0 0% 96%)",
    muted: "hsl(240 5% 16%)",
    mutedForeground: "hsl(240 5% 65%)",
    accent: "hsl(240 5% 18%)",
    accentForeground: "hsl(0 0% 96%)",
    destructive: "hsl(0 70% 50%)",
    border: "hsl(240 5% 20%)",
    input: "hsl(240 5% 20%)",
    ring: "hsl(15 90% 55%)",
    radius: "0.75rem",
    success: "hsl(152 55% 42%)",
    warning: "hsl(38 88% 56%)",
    info: "hsl(217 70% 60%)",
  },
} as const;

/** 供给导航容器：只取导航真正消费的几个色角色 */
export const NAV_THEME: Record<"light" | "dark", Theme> = {
  light: {
    ...DefaultTheme,
    colors: {
      ...DefaultTheme.colors,
      background: THEME.light.background,
      border: THEME.light.border,
      card: THEME.light.card,
      notification: THEME.light.destructive,
      primary: THEME.light.primary,
      text: THEME.light.foreground,
    },
  },
  dark: {
    ...DarkTheme,
    colors: {
      ...DarkTheme.colors,
      background: THEME.dark.background,
      border: THEME.dark.border,
      card: THEME.dark.card,
      notification: THEME.dark.destructive,
      primary: THEME.dark.primary,
      text: THEME.dark.foreground,
    },
  },
};

/** 原生系统 UI 用的实色（十六进制），与 THEME 同值 */
export const SYSTEM_COLORS = {
  light: { background: "#ffffff", statusBar: "dark" as const },
  dark: { background: "#0f1116", statusBar: "light" as const },
};

/**
 * 底部 Tab 与场景底色（原生导航要十六进制，无法用 className 的语义色）。
 * 与 global.css 的 :root / .dark 对齐；暗色下用略高于 background 的 card 色，
 * 让 Tab 栏与内容有层次（微信/京东都是"栏比页面浅一点"）。
 */
export const TAB_COLORS = {
  light: {
    background: "#ffffff",
    border: "#e5e5ea",
    active: "#e85618",
    inactive: "#8e8e93",
    scene: "#f7f7f8",
  },
  dark: {
    background: "#15171c",
    border: "#26282f",
    active: "#f97316",
    inactive: "#7d8087",
    scene: "#0f1116",
  },
} as const;

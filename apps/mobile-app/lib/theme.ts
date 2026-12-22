import { DarkTheme, DefaultTheme, type Theme } from "expo-router/react-navigation";

/**
 * 主题令牌（原生侧）· 视觉改版 v3「清爽白灰 + 品牌绿」（参考 iOS / 微信 / 支付宝 / 京东）。
 *
 * 为什么还要一份 TS 常量：className 只作用于 RN 组件，而 StatusBar、系统导航栏底色、
 * 启动屏、原生头部这些东西吃的是**十六进制**。为避免两套颜色漂移，这里的值必须与
 * global.css 的 HSL 变量逐一对应——改色时两处一起改（外加 app.config.ts 的启动屏底色）。
 * 页面底色是冷浅灰白 background，卡片是纯白 card；品牌绿只用于主按钮、选中态与关键数字。
 */
export const THEME = {
  light: {
    background: "hsl(220 20% 96%)",
    foreground: "hsl(220 13% 10%)",
    card: "hsl(0 0% 100%)",
    cardForeground: "hsl(220 13% 10%)",
    popover: "hsl(0 0% 100%)",
    popoverForeground: "hsl(220 13% 10%)",
    primary: "hsl(152 90% 30%)",
    primaryForeground: "hsl(0 0% 100%)",
    secondary: "hsl(150 55% 94%)",
    secondaryForeground: "hsl(160 30% 16%)",
    muted: "hsl(216 20% 95%)",
    mutedForeground: "hsl(215 12% 46%)",
    accent: "hsl(152 50% 94%)",
    accentForeground: "hsl(160 30% 16%)",
    destructive: "hsl(4 78% 55%)",
    border: "hsl(220 13% 91%)",
    input: "hsl(220 13% 91%)",
    ring: "hsl(152 90% 30%)",
    radius: "1rem",
    success: "hsl(145 65% 34%)",
    warning: "hsl(28 95% 40%)",
    info: "hsl(215 90% 50%)",
  },
  dark: {
    background: "hsl(220 7% 9%)",
    foreground: "hsl(220 12% 92%)",
    card: "hsl(220 7% 13%)",
    cardForeground: "hsl(220 12% 92%)",
    popover: "hsl(220 7% 13%)",
    popoverForeground: "hsl(220 12% 92%)",
    primary: "hsl(152 62% 45%)",
    primaryForeground: "hsl(0 0% 100%)",
    secondary: "hsl(152 20% 17%)",
    secondaryForeground: "hsl(220 12% 92%)",
    muted: "hsl(220 7% 17%)",
    mutedForeground: "hsl(218 8% 63%)",
    accent: "hsl(152 25% 18%)",
    accentForeground: "hsl(220 12% 92%)",
    destructive: "hsl(4 72% 58%)",
    border: "hsl(220 7% 21%)",
    input: "hsl(220 7% 21%)",
    ring: "hsl(152 62% 45%)",
    radius: "1rem",
    success: "hsl(145 55% 48%)",
    warning: "hsl(32 90% 58%)",
    info: "hsl(215 85% 62%)",
  },
} as const;

/** 供导航容器：只取导航真正消费的几个色角色 */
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
  light: { background: "#F3F4F7", statusBar: "dark" as const },
  dark: { background: "#151619", statusBar: "light" as const },
};

/**
 * 底部悬浮胶囊 Tab 栏的实色（原生导航吃十六进制）。
 * 浅色：白底胶囊浮在浅灰白页面上，选中项是品牌绿、未选中是中性灰；
 * 暗色：深灰卡片底 + 亮绿选中。
 */
export const TAB_COLORS = {
  light: {
    background: "#FFFFFF",
    border: "#E5E7EB",
    active: "#089151",
    activeForeground: "#FFFFFF",
    inactive: "#8A93A0",
    scene: "#F3F4F7",
    shadow: "#000000",
  },
  dark: {
    background: "#1F2023",
    border: "#323439",
    active: "#2CBA77",
    activeForeground: "#FFFFFF",
    inactive: "#8D949E",
    scene: "#151619",
    shadow: "#000000",
  },
} as const;

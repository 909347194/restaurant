import { DarkTheme, DefaultTheme, type Theme } from "expo-router/react-navigation";

/**
 * 主题令牌（原生侧）· 视觉改版 v2「茶墨绿 + 宣纸米白」。
 *
 * 为什么还要一份 TS 常量：className 只作用于 RN 组件，而 StatusBar、系统导航栏底色、
 * 启动屏、原生头部这些东西吃的是**十六进制**。为避免两套颜色漂移，这里的值必须与
 * global.css 的 HSL 变量逐一对应——改色时两处一起改（外加 app.config.ts 的启动屏底色）。
 * 品牌头图区（hero）、主按钮、选中态用 primary；页面底色是暖米白 background，
 * 卡片是纯白 card —— 这是霸王茶姬 / 星巴克的「深色头图 + 浅色圆角内容页」层次。
 */
export const THEME = {
  light: {
    background: "hsl(42 39% 94%)",
    foreground: "hsl(144 8% 12%)",
    card: "hsl(0 0% 100%)",
    cardForeground: "hsl(144 8% 12%)",
    popover: "hsl(0 0% 100%)",
    popoverForeground: "hsl(144 8% 12%)",
    primary: "hsl(162 67% 18%)",
    primaryForeground: "hsl(0 0% 100%)",
    secondary: "hsl(41 40% 88%)",
    secondaryForeground: "hsl(152 15% 17%)",
    muted: "hsl(41 37% 90%)",
    mutedForeground: "hsl(40 9% 45%)",
    accent: "hsl(39 45% 91%)",
    accentForeground: "hsl(152 15% 17%)",
    destructive: "hsl(5 59% 44%)",
    border: "hsl(39 34% 85%)",
    input: "hsl(39 34% 85%)",
    ring: "hsl(162 67% 18%)",
    radius: "1rem",
    success: "hsl(154 46% 34%)",
    warning: "hsl(38 61% 47%)",
    info: "hsl(204 42% 40%)",
  },
  dark: {
    background: "hsl(158 27% 6%)",
    foreground: "hsl(140 17% 93%)",
    card: "hsl(150 21% 9%)",
    cardForeground: "hsl(140 17% 93%)",
    popover: "hsl(150 21% 9%)",
    popoverForeground: "hsl(140 17% 93%)",
    primary: "hsl(161 49% 34%)",
    primaryForeground: "hsl(0 0% 100%)",
    secondary: "hsl(154 21% 13%)",
    secondaryForeground: "hsl(140 17% 93%)",
    muted: "hsl(155 21% 11%)",
    mutedForeground: "hsl(150 8% 64%)",
    accent: "hsl(154 21% 15%)",
    accentForeground: "hsl(140 17% 93%)",
    destructive: "hsl(8 51% 50%)",
    border: "hsl(150 17% 18%)",
    input: "hsl(150 17% 18%)",
    ring: "hsl(161 43% 43%)",
    radius: "1rem",
    success: "hsl(156 44% 44%)",
    warning: "hsl(38 60% 56%)",
    info: "hsl(204 39% 54%)",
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
  light: { background: "#F5F1E8", statusBar: "dark" as const },
  dark: { background: "#0B1310", statusBar: "light" as const },
};

/**
 * 底部悬浮胶囊 Tab 栏的实色（原生导航吃十六进制）。
 * 浅色：白底胶囊浮在米白页面上，选中项是茶墨绿实心胶囊 + 白字（类星巴克选中态、微信的克制）；
 * 暗色：深墨绿卡片底 + 亮薄荷绿选中。
 */
export const TAB_COLORS = {
  light: {
    background: "#FFFFFF",
    border: "#E9E1D0",
    active: "#0F4C3A",
    activeForeground: "#FFFFFF",
    inactive: "#948C7C",
    scene: "#F5F1E8",
    shadow: "#0B2E24",
  },
  dark: {
    background: "#131D18",
    border: "#26362E",
    active: "#2C8066",
    activeForeground: "#FFFFFF",
    inactive: "#8C9A93",
    scene: "#0B1310",
    shadow: "#000000",
  },
} as const;

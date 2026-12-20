import type { CSSProperties, PropsWithChildren } from "react";

import { View } from "@tarojs/components";

import type { ConsumerThemeConfig } from "@restaurant/consumer-core";
import type { ConsumerThemePreset } from "@restaurant/shared";

import { useStoreTheme } from "@/shared/theme/use-store-theme";

interface PageRootProps extends PropsWithChildren {
  /** 传入 'CLASSIC' 或门店快照（含 themePreset/accentColor），缺省为 CLASSIC */
  theme?: ConsumerThemePreset | ConsumerThemeConfig | null;
  className?: string;
}

/** 页面根节点：统一挂主题 class（CSS 变量）+ 强调色内联覆盖 + 基础背景/文字色 */
export function PageRoot({ theme, className = "", children }: PageRootProps) {
  const { themeClass, themeStyle } = useStoreTheme(theme);
  return (
    <View
      className={`${themeClass} min-h-screen bg-[var(--c-bg)] text-[var(--c-text)] ${className}`}
      style={themeStyle as CSSProperties}
    >
      {children}
    </View>
  );
}
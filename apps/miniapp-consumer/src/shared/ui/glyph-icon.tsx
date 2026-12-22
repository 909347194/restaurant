import { View } from "@tarojs/components";

export type GlyphIconName =
  | "scan"
  | "bag"
  | "search"
  | "close"
  | "chevron-right"
  | "chevron-left"
  | "refresh"
  | "service"
  | "image"
  | "bell"
  | "chat"
  | "phone"
  | "arrow-left";

/** 小程序统一线性图标：纯 CSS 绘制，尺寸跟随字号（1em），颜色继承 currentColor。 */
export function GlyphIcon({
  name,
  className = "",
}: {
  name: GlyphIconName;
  className?: string;
}) {
  return <View aria-hidden="true" className={`glyph-icon glyph-${name} ${className}`.trim()} />;
}

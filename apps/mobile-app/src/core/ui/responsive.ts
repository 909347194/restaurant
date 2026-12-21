import { useWindowDimensions } from "react-native";

/**
 * 横屏 / 宽屏判定（App 端唯一口径）。
 *
 * 移动端不锁竖屏（`app.config.ts` → `orientation: "default"`）：员工横着手机看销售趋势、
 * 服务员横屏把手机摆在桌上扫码点单时，页面要能吃下「矮而宽」的视口。
 * 两档：
 * - 竖屏手机（compact）：双列宫格、底部弹层全宽贴底；
 * - 横屏或宽度 ≥ 600dp（wide）：宫格升 3～4 列、底部弹层收成居中卡片（最大宽 560）、
 *   扫码取景框按短边缩放，避免在矮视口里顶出屏幕。
 *
 * 只做布局收敛，不按横竖屏切换任何业务逻辑或隐藏功能。
 */
export const WIDE_WIDTH_BREAKPOINT = 600;

export interface ResponsiveState {
  width: number;
  height: number;
  /** 视口宽 > 高（手机横屏） */
  isLandscape: boolean;
  /** 横屏或宽度 ≥ 600dp（横屏手机 / 平板）：按宽屏档渲染 */
  isWide: boolean;
}

export function useResponsive(): ResponsiveState {
  const { width, height } = useWindowDimensions();
  return {
    width,
    height,
    isLandscape: width > height,
    isWide: width > height || width >= WIDE_WIDTH_BREAKPOINT,
  };
}

/** 宽屏下内容 / 弹层最大宽度：居中后不横跨整屏，阅读行宽可控 */
export const SHEET_MAX_WIDTH = 560;

/**
 * 宫格列数：竖屏 2 列；宽屏 ≥ 600 为 3 列，≥ 900 为 4 列。
 * `horizontalPadding` 为容器左右内边距之和（如页面 `px-4` → 32），`gap` 为列间距。
 */
export function gridTileWidth(
  windowWidth: number,
  horizontalPadding = 32,
  gap = 10,
  maxColumns = 4,
): { columns: number; width: number } {
  const columns =
    windowWidth >= 900
      ? Math.min(4, maxColumns)
      : windowWidth >= WIDE_WIDTH_BREAKPOINT
        ? Math.min(3, maxColumns)
        : 2;
  const usable = windowWidth - horizontalPadding - gap * (columns - 1);
  return { columns, width: Math.max(0, Math.floor(usable / columns)) };
}

export interface SheetFrameStyle {
  width?: "100%";
  maxWidth?: number;
  alignSelf?: "center";
  borderRadius?: number;
  borderBottomLeftRadius?: number;
  borderBottomRightRadius?: number;
  marginBottom?: number;
  overflow?: "hidden";
}

/**
 * 底部弹层的横屏收敛：宽屏下从「贴底全宽」变成「底部居中的四角圆角卡片」，
 * 两侧留白、底部让开安全区；竖屏保持原样（返回空对象，不覆盖 className 的 rounded-t-3xl）。
 */
export function sheetFrameStyle(isWide: boolean, bottomInset: number): SheetFrameStyle {
  if (!isWide) return {};
  return {
    width: "100%",
    maxWidth: SHEET_MAX_WIDTH,
    alignSelf: "center",
    borderRadius: 24,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
    marginBottom: Math.max(bottomInset, 12),
    overflow: "hidden",
  };
}

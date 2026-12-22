import { createElement } from "react";
import { RefreshControl } from "react-native";

/** 下拉刷新指示器统一品牌色（iOS tintColor / Android colors 同一口径） */
export const REFRESH_TINT = "#089151";

/**
 * App 统一的下拉刷新控件：只承载「下拉」这一个惯性手势，不放任何刷新按钮。
 * 各页统一品牌绿，避免同一 App 里有的页灰、有的页绿。
 */
export function appRefreshControl(refreshing: boolean, onRefresh: () => void) {
  return createElement(RefreshControl, {
    refreshing,
    onRefresh,
    tintColor: REFRESH_TINT,
    colors: [REFRESH_TINT],
  });
}

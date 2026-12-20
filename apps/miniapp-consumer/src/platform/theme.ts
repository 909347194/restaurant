export interface PlatformTheme {
  /** 导航栏背景色（hex） */
  navigationBarBackgroundColor: string;
  /** 导航栏文字色：黑色或白色 */
  navigationBarTextStyle: "black" | "white";
  /** 页面下拉/窗口背景色（hex） */
  backgroundColor: string;
}

export interface ThemeAdapter {
  /** 把当前会话对应的门店主题同步到宿主导航栏/窗口（CSS 变量由样式层负责） */
  apply(theme: PlatformTheme): void;
}

export const themeAdapter: ThemeAdapter = {
  apply() {
    // 非 weapp 端由各自端实现
  },
};
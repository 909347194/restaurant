import Taro from "@tarojs/taro";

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

/**
 * 跨端导航栏主题：Taro.setNavigationBarColor 在支付宝端映射到 my.setNavigationBar，
 * 微信/抖音端走原生同名 API；不支持的端由 Taro 自动忽略，不影响页面内 CSS 变量主题。
 */
export const themeAdapter: ThemeAdapter = {
  apply(theme: PlatformTheme) {
    void Taro.setNavigationBarColor({
      frontColor: theme.navigationBarTextStyle === "white" ? "#ffffff" : "#000000",
      backgroundColor: theme.navigationBarBackgroundColor,
      animation: { duration: 200, timingFunc: "easeIn" },
    });
  },
};

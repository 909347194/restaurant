import Taro from "@tarojs/taro";

import type { PlatformTheme, ThemeAdapter } from "./theme";

export const themeAdapter: ThemeAdapter = {
  apply(theme: PlatformTheme) {
    void Taro.setNavigationBarColor({
      frontColor: theme.navigationBarTextStyle === "white" ? "#ffffff" : "#000000",
      backgroundColor: theme.navigationBarBackgroundColor,
      animation: { duration: 200, timingFunc: "easeIn" },
    });
  },
};
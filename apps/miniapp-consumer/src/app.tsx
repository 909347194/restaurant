import { useEffect, type PropsWithChildren } from "react";

import { QueryClientProvider } from "@tanstack/react-query";
import Taro from "@tarojs/taro";

import { setUnauthorizedHandler } from "@/platform";

import { queryClient } from "@/shared/query/client";

import { useGuestStore } from "@/shared/stores/guest";
import { useMemberStore } from "@/shared/stores/member";

import "@/styles/index.css";

/**
 * 应用入口：只挂全局 Provider，不包页面壳（Taro 会把每个页面渲染为独立 page）。
 * - 启动时恢复最近一次桌会话与会员态；
 * - 任意消费端接口 401：清空本地游客凭据并回到扫码页（扫码页负责提示过期）。
 */
function App({ children }: PropsWithChildren) {
  useEffect(() => {
    useGuestStore.getState().hydrateCurrent();
    useMemberStore.getState().hydrate();

    setUnauthorizedHandler(() => {
      useGuestStore.getState().clear();
      queryClient.clear();
      void Taro.reLaunch({ url: "/modules/scan/index?expired=1" });
    });

    return () => {
      setUnauthorizedHandler(null);
    };
  }, []);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

export default App;
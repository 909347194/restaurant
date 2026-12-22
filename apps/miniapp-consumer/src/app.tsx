import { useEffect, type PropsWithChildren } from "react";

import { QueryClientProvider, focusManager } from "@tanstack/react-query";
import Taro from "@tarojs/taro";

import { consumerMemberQueryKeys } from "@restaurant/consumer-core";

import { setMemberUnauthorizedHandler, setUnauthorizedHandler } from "@/platform";

import { toast } from "@/shared/lib/toast";
import { queryClient } from "@/shared/query/client";

import { useGuestStore } from "@/shared/stores/guest";
import { useMemberStore } from "@/shared/stores/member";

import "@/styles/index.css";

/**
 * 应用入口：只挂全局 Provider，不包页面壳（Taro 会把每个页面渲染为独立 page）。
 * - 启动时恢复最近一次桌会话与会员态；
 * - 游客接口 401：清空本地游客凭据并回到扫码页（扫码页负责提示过期）；
 * - 会员接口 401：只清会员态与会员缓存，不打断当前桌会话与购物车；
 * - 前后台切换同步 React Query 焦点：切后台暂停轮询（实时连接由页面生命周期自动断开/重连），回前台恢复。
 */
function App({ children }: PropsWithChildren) {
  useEffect(() => {
    useGuestStore.getState().hydrateCurrent();
    useMemberStore.getState().hydrate();

    let unauthorizedHandling = false;
    setUnauthorizedHandler(() => {
      // 页面并发查询可能同时 401：只清理/重启一次，避免重复 reLaunch
      if (unauthorizedHandling) return;
      unauthorizedHandling = true;
      useGuestStore.getState().clear();
      queryClient.clear();
      const reset = () => {
        setTimeout(() => {
          unauthorizedHandling = false;
        }, 1000);
      };
      // 首页探活发现已结束的旧凭证时，只清理并留在首页，不强制跳到“页面已过期”
      const pages = Taro.getCurrentPages();
      const currentRoute = pages[pages.length - 1]?.route;
      if (currentRoute === "modules/home/index") {
        reset();
        return;
      }
      void Taro.reLaunch({ url: "/modules/scan/index?expired=1" }).finally(reset);
    });
    setMemberUnauthorizedHandler(() => {
      useMemberStore.getState().clear();
      queryClient.removeQueries({ queryKey: consumerMemberQueryKeys.all() });
      toast("登录已过期，请重新登录");
    });

    const handleAppShow = () => focusManager.setFocused(true);
    const handleAppHide = () => focusManager.setFocused(false);
    Taro.onAppShow(handleAppShow);
    Taro.onAppHide(handleAppHide);
    focusManager.setFocused(true);

    return () => {
      setUnauthorizedHandler(null);
      setMemberUnauthorizedHandler(null);
      Taro.offAppShow(handleAppShow);
      Taro.offAppHide(handleAppHide);
      focusManager.setFocused(undefined);
    };
  }, []);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

export default App;
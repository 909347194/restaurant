import { useEffect } from "react";
import { create } from "zustand";

/**
 * 底部悬浮 Tab 栏的临时隐藏开关（沉浸式子流程 / 贴底弹层用）。
 *
 * 为什么需要：`(tabs)/_layout.tsx` 的 `FloatingTabBar` 是绝对定位的浮层（胶囊 64 + 底部安全区），
 * 画在场景内容之上。Tab 页里一旦进入子流程（点单 → 选桌 / 打包外带 / 扫码 / 顾客点单 WebView），
 * 这些界面自身是「整屏 + 贴底动作行」的弹层结构，动作行就落进底栏背后——表现为按钮贴着屏幕
 * 最底部、甚至被底栏压住。子流程进行中隐藏底栏，界面按自身的 `insets.bottom` 贴底即可。
 *
 * 用引用计数支持「子流程里再弹弹层」的叠加：内层关闭只抵消自己那一次，不会提前把底栏叫回来。
 */
interface TabBarVisibilityState {
  /** 隐藏请求计数（> 0 时底栏不渲染） */
  hiddenBy: number;
  hide: () => void;
  show: () => void;
}

export const useTabBarVisibility = create<TabBarVisibilityState>((set) => ({
  hiddenBy: 0,
  hide: () => set((state) => ({ hiddenBy: state.hiddenBy + 1 })),
  show: () => set((state) => ({ hiddenBy: Math.max(0, state.hiddenBy - 1) })),
}));

/** 底栏当前是否被隐藏（计数 > 0） */
export function isTabBarHidden(state: Pick<TabBarVisibilityState, "hiddenBy">): boolean {
  return state.hiddenBy > 0;
}

/**
 * `active` 为 true 期间隐藏底部 Tab 栏；卸载或 `active` 变 false 自动恢复。
 * 不在 Tab 页调用也无害（如栈路由 `/pos/tables`）：那里根本没有底栏可隐藏。
 */
export function useHideTabBar(active = true): void {
  useEffect(() => {
    if (!active) return undefined;
    useTabBarVisibility.getState().hide();
    return () => useTabBarVisibility.getState().show();
  }, [active]);
}

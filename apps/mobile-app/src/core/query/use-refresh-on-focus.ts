import { useCallback, useRef } from "react";
import { useFocusEffect } from "expo-router";

/**
 * 回到页面即静默同步（微信 / 企业微信 / 抖音式）：
 * - 切回某个 Tab、从二级页返回时，页面看到的就是最新数据，不摆刷新按钮；
 * - 首次聚焦不触发（交给 useQuery 的首屏请求，避免重复打接口）；
 * - 静默：不闪 loading、不清空旧数据；失败由各查询自己的错误态兜底；
 * - 调用方只传稳定的 refetch / 无参回调（TanStack Query 的 refetch 引用稳定），不要传查询结果对象。
 */
export function useRefreshOnFocus(sync: () => unknown, enabled = true): void {
  const firstFocusRef = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocusRef.current) {
        firstFocusRef.current = false;
        return;
      }
      if (!enabled) return;
      void sync();
    }, [enabled, sync]),
  );
}

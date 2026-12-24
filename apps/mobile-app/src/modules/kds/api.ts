import type { KdsEmbedTicket } from "@restaurant/shared";
import { http } from "@/src/core/http/client";

/**
 * 门店后厨看板入口：App 只向服务端申请一次性换票，WebView 打开管理端 `/kds/entry` 兑换
 * 只读看板会话。员工登录令牌不进 WebView，App 也不直接读取 KDS 工单/配置接口。
 */
export const kdsApi = {
  embedTicket: (storeId: string) =>
    http.post<KdsEmbedTicket>("/kds/embed-ticket", { storeId }),
};

/** 管理端内嵌看板入口地址：只拼站内相对路径，不解析内容 */
export function buildKdsEntryUrl(managementAppUrl: string, entryPath: string): string {
  const base = managementAppUrl.replace(/\/+$/, "");
  const path = entryPath.startsWith("/") ? entryPath : `/${entryPath}`;
  return `${base}${path}`;
}

/** 仅允许加载管理端的后厨免登录入口页（路径限定 /kds/entry），站内其他页面与外部链接一律拦下 */
export function isAllowedKdsEntryUrl(url: string, managementAppUrl: string): boolean {
  if (url === "about:blank") return true;
  try {
    const allowed = new URL(managementAppUrl);
    const target = new URL(url);
    if (target.origin !== allowed.origin) return false;
    return target.pathname === "/kds/entry" || target.pathname.startsWith("/kds/entry/");
  } catch {
    return false;
  }
}

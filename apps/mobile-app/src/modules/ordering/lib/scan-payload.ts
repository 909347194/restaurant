import { buildTableQrScanPath, parseTableQrScanPath } from "@restaurant/shared";

/**
 * 桌码扫码解析（纯函数，无副作用）。
 *
 * 点单模式在 App 内是 web-consumer H5 的 WebView 壳：App 只认「本店点单页的桌码」。
 * 因此扫码内容必须同时满足两条：
 * 1. 结构合法：能解析出 storeId / tableId / sig 三元组（与收银台扫码枪同一套 parseTableQrScanPath）；
 * 2. 同源：若码里带域名，必须与配置的点单页地址同源，防止外部二维码把陌生站点带进 WebView。
 * 通过校验后用规范路径重建 URL，不信任扫码原文里除三元组以外的任何参数。
 */
export type OrderingScanResult = { ok: true; url: string } | { ok: false; reason: string };

/** 取 http(s) 地址的 origin（scheme://host[:port]，小写）；非 http(s) 或非法返回 null */
function originOf(url: string): string | null {
  const match = /^(https?):\/\/([^/?#\s]+)/i.exec(url.trim());
  if (!match) return null;
  return `${match[1]!.toLowerCase()}://${match[2]!.toLowerCase()}`;
}

/** 点单页地址的 origin（WebView 白名单与扫码同源校验共用这一个口径） */
export function orderingOrigin(consumerAppUrl: string): string | null {
  return originOf(consumerAppUrl);
}

export function resolveOrderingUrl(raw: string, consumerAppUrl: string): OrderingScanResult {
  const text = raw.trim();
  if (!text) return { ok: false, reason: "二维码内容为空，请重新扫描。" };

  const parsed = parseTableQrScanPath(text);
  if (!parsed) {
    return { ok: false, reason: "不是有效的桌台二维码，请扫描桌台上贴的点单码。" };
  }

  const allowedOrigin = orderingOrigin(consumerAppUrl);
  if (!allowedOrigin) {
    return { ok: false, reason: "点单页地址配置有误，请联系管理员。" };
  }

  // 绝对地址（带 scheme://）必须与点单页同源
  const isAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  if (isAbsolute && originOf(text) !== allowedOrigin) {
    return { ok: false, reason: "这张码不是本店的点单码，请扫描店内的桌台二维码。" };
  }

  const base = consumerAppUrl.replace(/\/+$/, "");
  return {
    ok: true,
    url: `${base}${buildTableQrScanPath(parsed.storeId, parsed.tableId, parsed.signature)}`,
  };
}

/** WebView 导航白名单：只放行与点单页同源的地址（初始 about:blank 放行） */
export function isAllowedOrderingUrl(url: string, consumerAppUrl: string): boolean {
  if (url === "about:blank") return true;
  const allowed = orderingOrigin(consumerAppUrl);
  return allowed !== null && originOf(url) === allowed;
}

/**
 * 代客点单 WebView 里，H5 是否已经跳出「本桌会话」：落到 `/scan`、`/` 等顾客扫码首页 / 门店信息页。
 *
 * 为什么 App 要接管：代客点单是 App 选桌换票进入的，没有顾客扫码这一步；WebView 里也没有相机。
 * 一旦 H5 把人甩回扫码首页（会话已清台/已结束、点了「重新扫码」、凭证过期被路由守卫踢回 /scan），
 * 留在 WebView 里就是「请扫描桌台二维码」的死路——App 必须退出 WebView 回到选桌页重新换票。
 * 只认本桌会话内地址：`/entry`（换票入口）与 `/s/...`（菜单/购物车/订单/门店信息）。
 */
export function isOutsideSessionPath(url: string, consumerAppUrl: string): boolean {
  const allowed = orderingOrigin(consumerAppUrl);
  if (allowed === null || originOf(url) !== allowed) return false;
  const match = /^https?:\/\/[^/?#]+(\/[^?#]*)?/i.exec(url.trim());
  const path = match?.[1] ?? "/";
  if (path === "/entry" || path.startsWith("/entry/")) return false;
  if (path === "/s" || path.startsWith("/s/")) return false;
  return true;
}

/**
 * 代客点单：把后端给的站内路径拼成 WebView 地址。
 *
 * 为什么还要校验：entryPath 由服务端下发，正常是 `/entry?ticket=…`；
 * 但既然要交给 WebView 打开，就必须再确认拼出来的地址与点单页同源——
 * 这条校验保证「配置写错 / 下发异常」时不会把 WebView 带到站外。
 */
export function buildStaffEntryUrl(consumerAppUrl: string, entryPath: string): OrderingScanResult {
  const trimmed = entryPath.trim();
  // 绝对地址 / 协议相对地址（`//host`）不是「站内路径」：直接拒绝，比"拼完再校验"更早暴露配置错误
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || trimmed.startsWith("//")) {
    return { ok: false, reason: "点单页地址配置有误，请联系管理员。" };
  }
  const base = consumerAppUrl.replace(/\/+$/, "");
  const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const url = `${base}${path}`;
  if (!isAllowedOrderingUrl(url, consumerAppUrl)) {
    return { ok: false, reason: "点单页地址配置有误，请联系管理员。" };
  }
  return { ok: true, url };
}

/**
 * WebView 打开点单页前的「放行打点」请求头（没有就是 undefined）。
 *
 * 为什么是打点而不是一次带过：云主机真机调试走 pinggy 免费隧道时，pinggy 会对浏览器类请求
 * 插一页英文警告（「Caution … Enter site / Go back」）。实测（curl 逐头对照）：
 * - 带 `X-Pinggy-No-Screen: 1` 只让**主文档那一跳**拿到真页面；页面自己再发起的 JS/CSS 子请求
 *   不带这个头（Android WebView 的 `loadUrl(url, headers)` 只作用于主文档）→ 子资源又被插
 *   警告页（HTTP 200 + text/html，约 15KB）→ 脚本根本不执行 → 真机点单页整页空白；
 * - 带 `X-Pinggy-No-Screen-Cookie: true` 的那次请求，pinggy 回 **200 空体 + Set-Cookie**
 *   （`PinggyFreeValidationCookie_…`，10 分钟），此后该域名的所有请求（文档 / JS / CSS / XHR）
 *   凭这个 Cookie 直接放行（与在警告页上点一次 Enter site 的机制完全相同）。
 * 所以真机流程是：先带这个头打点一次，把放行 Cookie 存进 WebView 的 CookieJar，再加载真实点单页。
 *
 * 只在点单页是 pinggy 隧道域名时才带：正式域名不带这个陌生头。
 */
export function orderingBootstrapHeaders(
  consumerAppUrl: string,
): Record<string, string> | undefined {
  const origin = orderingOrigin(consumerAppUrl);
  if (!origin) return undefined;
  const host = origin.replace(/^https?:\/\//, "");
  const isPinggy = /(^|\.)pinggy\.(io|net)$/.test(host) || /(^|\.)pinggy-free\.link$/.test(host);
  return isPinggy ? { "X-Pinggy-No-Screen-Cookie": "true" } : undefined;
}

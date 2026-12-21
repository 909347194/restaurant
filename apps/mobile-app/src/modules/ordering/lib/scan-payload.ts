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
 * WebView 首屏请求要带的额外请求头（没有就是 undefined）。
 *
 * 为什么需要：云主机真机调试走 pinggy 免费隧道时，pinggy 会对**浏览器文档请求**插一页英文警告
 * （「Caution: Make sure you trust this website before entering / Enter site」），WebView 首次打开
 * 点单页会先看到它、点一下 Enter site 才继续。pinggy 官方给的跳过方式就是带
 * `X-Pinggy-No-Screen: 任意值`。该页只拦文档导航、不拦接口请求，所以只需给 WebView 的 source 带。
 *
 * 只在点单页是 pinggy 隧道域名时才带：正式域名不带这个陌生头。
 */
export function orderingRequestHeaders(consumerAppUrl: string): Record<string, string> | undefined {
  const origin = orderingOrigin(consumerAppUrl);
  if (!origin) return undefined;
  const host = origin.replace(/^https?:\/\//, "");
  const isPinggy = /(^|\.)pinggy\.(io|net)$/.test(host) || /(^|\.)pinggy-free\.link$/.test(host);
  return isPinggy ? { "X-Pinggy-No-Screen": "1" } : undefined;
}

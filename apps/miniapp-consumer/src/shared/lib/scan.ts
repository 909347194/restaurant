import {
  parseTableQrScanPath,
} from "@restaurant/shared/constants";

import { decodeOnce } from "@/shared/lib/format";

export interface TableQrParams {
  storeId: string;
  tableId: string;
  signature: string;
}

/**
 * 解析二维码/普通链接里的桌台参数：
 * - 微信「扫普通链接二维码打开小程序」会给 q 参数带一层 URL 编码，先解一次；
 * - 兼容扫码得到的原始路径 `/scan?storeId=&tableId=&sig=` 或纯 query 串；
 * - 缺任一参数视为非本店桌码，返回 null（调用方不调用 qr/resolve）。
 */
export function parseQrContent(raw: string): TableQrParams | null {
  const decoded = decodeOnce(raw);
  return parseTableQrScanPath(decoded) ?? parseTableQrScanPath(raw);
}
/**
 * 桌台档案与会话常量（《收银端 desktop 设计》D2/D11）。
 * 桌台占用态是派生态：存在 OPEN 会话即占用，不落库；同桌同时只允许一个 OPEN 会话。
 */

/** 桌台档案状态 */
export const DINING_TABLE_STATUSES = ["ENABLED", "DISABLED"] as const;
export type DiningTableStatus = (typeof DINING_TABLE_STATUSES)[number];

export const DINING_TABLE_STATUS_LABELS: Record<DiningTableStatus, string> = {
  ENABLED: "启用",
  DISABLED: "停用",
};

/** 桌台会话状态：OPEN → SETTLED → CLOSED；超时未落单 → ABANDONED（D11） */
export const TABLE_SESSION_STATUSES = ["OPEN", "SETTLED", "CLOSED", "ABANDONED"] as const;
export type TableSessionStatus = (typeof TABLE_SESSION_STATUSES)[number];

export const TABLE_SESSION_STATUS_LABELS: Record<TableSessionStatus, string> = {
  OPEN: "用餐中",
  SETTLED: "待清台",
  CLOSED: "已清台",
  ABANDONED: "已放弃",
};

/**
 * 桌台出餐状态（由订单行 served_at 与订单等叫态实时派生，不落库）：
 * - NONE：无有效菜；
 * - HELD：还有待上菜，但全部来自等叫中订单（后厨暂不制作）；
 * - SERVING：还有未叫起的待上菜（含部分已上）；
 * - SERVED：全部有效菜已上。
 */
export const TABLE_SERVING_STATES = ["NONE", "HELD", "SERVING", "SERVED"] as const;
export type TableServingState = (typeof TABLE_SERVING_STATES)[number];

export const TABLE_SERVING_STATE_LABELS: Record<TableServingState, string> = {
  NONE: "未点单",
  HELD: "等叫",
  SERVING: "出餐中",
  SERVED: "已上齐",
};

/** 占用桌台的会话状态：OPEN=用餐中，SETTLED=待清台（派生桌卡占用态） */
export const TABLE_SESSION_ACTIVE_STATUSES: readonly TableSessionStatus[] = ["OPEN", "SETTLED"];

/** 开台来源：收银台服务员开台 / 顾客扫桌码开台 */
export const TABLE_SESSION_SOURCES = ["POS", "QR"] as const;
export type TableSessionSource = (typeof TABLE_SESSION_SOURCES)[number];

export const TABLE_SESSION_SOURCE_LABELS: Record<TableSessionSource, string> = {
  POS: "收银台开台",
  QR: "扫码开台",
};

/** 就餐人数范围与点选快捷档位（1–12+ 点选不手输，D11） */
export const TABLE_SESSION_PARTY_SIZE_MIN = 1;
export const TABLE_SESSION_PARTY_SIZE_MAX = 99;
export const TABLE_SESSION_QUICK_PARTY_SIZES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

/** 幽灵会话治理：开台后无任何落单超过 30 分钟自动 ABANDONED 释放桌台（D11） */
export const TABLE_SESSION_IDLE_TIMEOUT_MINUTES = 30;

/**
 * 桌码扫码路径（D11 P3）：二维码内容 = /scan?storeId=&tableId=&sig=。
 * sig = HMAC-SHA256(QR_TOKEN_SECRET, `${storeId}:${tableId}`) 的 hex，验签在服务端做。
 * 顾客端扫码走浏览器，收银台扫码枪/摄像头把内容敲入输入框后由 parseTableQrScanPath 解析。
 */
export const TABLE_QR_SCAN_PATH = "/scan";

/** 组装桌码扫码路径（管理端签发后写入二维码） */
export function buildTableQrScanPath(storeId: string, tableId: string, signature: string): string {
  // shared 包同时被浏览器与 Node 消费，手工编码避免依赖 DOM 的 URLSearchParams
  return `${TABLE_QR_SCAN_PATH}?storeId=${encodeURIComponent(storeId)}&tableId=${encodeURIComponent(tableId)}&sig=${encodeURIComponent(signature)}`;
}

/** 解析扫码内容：兼容整段路径或纯 query 串；缺任一参数返回 null（调用方提示重新扫码） */
export function parseTableQrScanPath(
  raw: string,
): { storeId: string; tableId: string; signature: string } | null {
  const text = raw.trim();
  const queryStart = text.indexOf("?");
  const query = queryStart === -1 ? text : text.slice(queryStart + 1);
  const params = new Map<string, string>();
  for (const pair of query.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = (eq === -1 ? pair : pair.slice(0, eq)).trim().toLowerCase();
    if (!key) continue;
    try {
      params.set(key, decodeURIComponent(eq === -1 ? "" : pair.slice(eq + 1)));
    } catch {
      return null; // 非法编码：视为无效桌码
    }
  }
  const storeId = params.get("storeid") ?? "";
  const tableId = params.get("tableid") ?? "";
  const signature = params.get("sig") ?? "";
  if (!storeId || !tableId || !signature) return null;
  return { storeId, tableId, signature };
}

/** 顾客自助开台/自助支付的署名（不冒领员工，空白比假数据可信） */
export const SELF_SERVICE_NAME = "顾客自助";

/** 桌卡占用态（由会话派生的 UI 口径） */
export const TABLE_OCCUPANCY_STATES = ["IDLE", "OCCUPIED", "TO_CLEAR"] as const;
export type TableOccupancyState = (typeof TABLE_OCCUPANCY_STATES)[number];

export const TABLE_OCCUPANCY_LABELS: Record<TableOccupancyState, string> = {
  IDLE: "空闲",
  OCCUPIED: "用餐中",
  TO_CLEAR: "待清台",
};

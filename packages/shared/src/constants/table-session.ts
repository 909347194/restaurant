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

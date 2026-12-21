/**
 * 写操作来源端（多端写可排查的基石）：服务端从访问令牌来源（jwt src）或请求上下文推导，绝不由客户端入参声明。
 *
 * - web：网页管理端（web-management）登录令牌（无 src 声明）
 * - desktop-workbench：收银台桌面端（POS 主窗、店长工作台、KDS）令牌 src=desktop-workbench
 * - mobile-app：员工 App 令牌 src=mobile-app
 * - system：系统自动写入（打印派发/ACK/超时、无员工上下文的内部流转）
 * - unknown：仅用于迁移前的历史数据 / 未显式写来源的兜底（正常不应新增）
 *
 * 命名约定：本枚举与 `WriteSource` / `writeSource` 只用于「写入来源端」审计；
 * `orders.source`（`OrderSource` = STAFF / CUSTOMER_QR / CUSTOMER_MINI）是「订单业务来源」，
 * 两者语义不同、报表层严禁混用或互相分组。
 */
export const WRITE_SOURCE = Object.freeze({
  WEB: "web",
  DESKTOP_WORKBENCH: "desktop-workbench",
  MOBILE_APP: "mobile-app",
  SYSTEM: "system",
  UNKNOWN: "unknown",
} as const);

export type WriteSource = (typeof WRITE_SOURCE)[keyof typeof WRITE_SOURCE];

/** 枚举顺序即界面下拉选项顺序（unknown 放最后，仅筛选历史数据用） */
export const WRITE_SOURCES: readonly WriteSource[] = Object.freeze([
  WRITE_SOURCE.WEB,
  WRITE_SOURCE.DESKTOP_WORKBENCH,
  WRITE_SOURCE.MOBILE_APP,
  WRITE_SOURCE.SYSTEM,
  WRITE_SOURCE.UNKNOWN,
]);

export const WRITE_SOURCE_LABELS: Readonly<Record<WriteSource, string>> = Object.freeze({
  [WRITE_SOURCE.WEB]: "网页管理端",
  [WRITE_SOURCE.DESKTOP_WORKBENCH]: "收银台桌面端",
  [WRITE_SOURCE.MOBILE_APP]: "员工 App",
  [WRITE_SOURCE.SYSTEM]: "系统自动",
  [WRITE_SOURCE.UNKNOWN]: "未标注（历史）",
});

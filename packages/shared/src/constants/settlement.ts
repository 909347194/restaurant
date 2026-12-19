/**
 * 日结锁定链路契约（前后端单一事实源）。
 * 边界：按门店 × 北京自然日锁定，锁后拒绝收款/售后写入；开班/结班/交接归 desktop 店内端。
 * 架构依据：《系统架构设计》§8.3、《业务场景与领域设计》§8、《门店资金日报设计》。
 */

/** 日结状态 */
export const SETTLEMENT_STATUS = Object.freeze({
  /** 可写入 */
  OPEN: "OPEN",
  /** 已锁定：拒绝该店该日收款与售后写入 */
  LOCKED: "LOCKED",
} as const);
export type SettlementStatus = (typeof SETTLEMENT_STATUS)[keyof typeof SETTLEMENT_STATUS];

export const SETTLEMENT_STATUS_LABELS: Readonly<Record<SettlementStatus, string>> = Object.freeze({
  OPEN: "营业中",
  LOCKED: "已日结",
});

/** 审计动作 */
export const SETTLEMENT_ACTION = Object.freeze({
  LOCK: "LOCK",
  UNLOCK: "UNLOCK",
} as const);
export type SettlementAction = (typeof SETTLEMENT_ACTION)[keyof typeof SETTLEMENT_ACTION];

export const SETTLEMENT_ACTION_LABELS: Readonly<Record<SettlementAction, string>> = Object.freeze({
  LOCK: "日结锁定",
  UNLOCK: "反结解锁",
});

/**
 * 北京自然日（Asia/Shanghai）YYYY-MM-DD。
 * 资金日报、日结锁定、单号口径共用这一实现，杜绝各处 +8h 产生边界漂移。
 */
export function beijingBizDate(value: Date = new Date()): string {
  const shifted = new Date(value.getTime() + 8 * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 北京时区 `YYYY-MM-DD HH:mm`（小票/交班单票面时间口径，不依赖服务器与门店时钟） */
export function beijingDateTime(value: Date = new Date()): string {
  const shifted = new Date(value.getTime() + 8 * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ` +
    `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
  );
}

/** 管理端口径说明：日结锁定与店内班次边界一次性讲清。 */
export const SETTLEMENT_SCOPE_NOTE =
  "日结按门店 × 北京自然日锁定，锁定后该日不再接受收款与售后登记；反结须填写原因并留痕。" +
  "开班、结班、交接班由店内 desktop 端执行，本页只做店外锁定/反结与审计，不产生收银动作。";

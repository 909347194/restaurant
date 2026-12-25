/**
 * 总部工作台（超管 / 财务）的纯计算：环比、门店排行占比、上一等长周期区间。
 * 纯函数、零依赖，口径与移动端总部数据 Tab（2026-12-21）一致，可直接单测。
 *
 * 口径：
 * - 环比 = (本期 − 上期) / 上期；上期 ≤ 0 时不给百分比（「上期 0 → +∞」没有业务含义），返回 null → 显示「—」；
 * - 门店占比分母 = 数据范围内全部门店合计净额（不是第一名），合计 ≤ 0 时占比记 0；
 * - 排序按净销售额降序，同值按店名（zh-Hans-CN）排，保证多次渲染顺序稳定。
 */

export interface StoreSalesRowLike {
  storeId: string;
  storeName: string;
  orderCount: number;
  totalAmount: number;
  refundAmount: number;
  discountAmount: number;
  netAmount: number;
}

/** 环比百分比（保留 1 位小数）。上期 ≤ 0 或数据非法时返回 null（无基期）。 */
export function deltaPct(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** 环比展示：+12.4% / -3.2% / 0.0% / —（无基期） */
export function formatDeltaPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value > 0) return `+${value.toFixed(1)}%`;
  return `${value.toFixed(1)}%`;
}

/** 环比方向：用于着色（涨/跌/持平/无基期） */
export function deltaTone(value: number | null | undefined): "up" | "down" | "flat" | "none" {
  if (value === null || value === undefined || !Number.isFinite(value)) return "none";
  if (value > 0) return "up";
  if (value < 0) return "down";
  return "flat";
}

/** 门店排行（净销售额降序 + 占全部门店合计净额的比），不改入参。 */
export function storeRanking<T extends StoreSalesRowLike>(
  rows: readonly T[],
): Array<T & { share: number }> {
  const total = rows.reduce((sum, r) => sum + r.netAmount, 0);
  return [...rows]
    .sort(
      (a, b) =>
        b.netAmount - a.netAmount || a.storeName.localeCompare(b.storeName, "zh-Hans-CN"),
    )
    .map((r) => ({
      ...r,
      share: total > 0 ? Math.max(0, r.netAmount) / total : 0,
    }));
}

/** 占比 → 展示文案（0..1 → "29.7%"） */
export function formatShare(share: number): string {
  if (!Number.isFinite(share)) return "0.0%";
  return `${(Math.max(0, share) * 100).toFixed(1)}%`;
}

/**
 * 与 [startDate, endDate] 等长、紧邻在前的上一周期（北京自然日、纯字符串运算不涉时区）。
 * 例：2026-12-25 ~ 2026-12-25 → 2026-12-24 ~ 2026-12-24；
 *     2026-12-01 ~ 2026-12-30（30 天）→ 2026-11-01 ~ 2026-11-30。
 * 入参非法或区间倒挂时返回 null。
 */
export function previousRange(
  startDate: string,
  endDate: string,
): { startDate: string; endDate: string } | null {
  const DAY_MS = 86_400_000;
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const spanDays = Math.round((end - start) / DAY_MS) + 1;
  const prevEnd = new Date(start - DAY_MS);
  const prevStart = new Date(start - spanDays * DAY_MS);
  return {
    startDate: prevStart.toISOString().slice(0, 10),
    endDate: prevEnd.toISOString().slice(0, 10),
  };
}
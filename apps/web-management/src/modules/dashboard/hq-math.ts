/**
 * 总部工作台（超管 / 财务）的纯计算：门店排行占比。
 * 环比与「上一等长周期」已抽到 `@/shared/utils/kpi-delta`（报表页也要用），此处转出以保持既有导入路径。
 *
 * 口径：
 * - 门店占比分母 = 数据范围内全部门店合计净额（不是第一名），合计 ≤ 0 时占比记 0；
 * - 排序按净销售额降序，同值按店名（zh-Hans-CN）排，保证多次渲染顺序稳定。
 */

export {
  deltaPct,
  deltaPoint,
  formatDeltaPct,
  formatDeltaPoint,
  deltaTone,
  previousRange,
} from "@/shared/utils/kpi-delta";

export interface StoreSalesRowLike {
  storeId: string;
  storeName: string;
  orderCount: number;
  totalAmount: number;
  refundAmount: number;
  discountAmount: number;
  netAmount: number;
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

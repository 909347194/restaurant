/**
 * 总部数据 Tab 用的纯函数：门店排序、占比、环比、排名。
 *
 * 为什么单独成文件：这些是"算错了没人看得出来"的逻辑（占比分母取错、环比基期为 0 时炸成 Infinity、
 * 排序键与展示键不一致），必须能在 node 环境直接单测，不依赖 React Native。
 */
import type { StoreSales } from "@restaurant/shared";

/** 门店列表排序键：与卡片上展示的指标一一对应，避免"按流水排、按净额看"的口径错位 */
export const STORE_SORT_OPTIONS = [
  { key: "NET", label: "净销售额" },
  { key: "ORDERS", label: "订单数" },
  { key: "AVERAGE", label: "客单价" },
] as const;

export type StoreSortKey = (typeof STORE_SORT_OPTIONS)[number]["key"];

/** 客单价：与后端同口径（净额 / 单数），单数为 0 时为 0，不产生 NaN */
export function storeAverage(store: Pick<StoreSales, "netAmount" | "orderCount">): number {
  if (store.orderCount <= 0) return 0;
  return store.netAmount / store.orderCount;
}

/** 按排序键降序排（同值按店名，保证多次渲染顺序稳定，列表不会自己抖） */
export function sortStores(stores: readonly StoreSales[], key: StoreSortKey): StoreSales[] {
  const value = (store: StoreSales): number => {
    switch (key) {
      case "ORDERS":
        return store.orderCount;
      case "AVERAGE":
        return storeAverage(store);
      case "NET":
      default:
        return store.netAmount;
    }
  };
  return [...stores].sort(
    (a, b) => value(b) - value(a) || a.storeName.localeCompare(b.storeName, "zh-Hans-CN"),
  );
}

/** 某店占合计的比例（0..1）；合计为 0 或负数时返回 0，进度条不会画出反方向 */
export function shareOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(1, part / total));
}

/**
 * 环比：`(当前 - 上期) / 上期`。
 * 上期 ≤ 0 时返回 null ——「上期为 0 → 增长无穷大」在手机上一行放不下也没有业务意义，
 * 用「—」表达"没有可比基期"，比编一个 +100% 诚实。
 */
export function deltaRate(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return (current - previous) / previous;
}

export interface DeltaText {
  /** `+12.4%` / `-3.1%` / `—` */
  text: string;
  /** up 绿（店里赚钱是好事）/ down 红 / flat 持平 / none 无基期 */
  tone: "up" | "down" | "flat" | "none";
}

/** 环比展示：保留一位小数；|rate| < 0.05% 按持平处理，避免 `+0.0%` 还染成绿色 */
export function formatDelta(rate: number | null): DeltaText {
  if (rate === null) return { text: "—", tone: "none" };
  const percent = rate * 100;
  if (Math.abs(percent) < 0.05) return { text: "持平", tone: "flat" };
  const sign = percent > 0 ? "+" : "-";
  return { text: `${sign}${Math.abs(percent).toFixed(1)}%`, tone: percent > 0 ? "up" : "down" };
}

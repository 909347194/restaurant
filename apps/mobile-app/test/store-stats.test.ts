import { describe, expect, it } from "vitest";
import type { StoreSales } from "@restaurant/shared";

import {
  deltaRate,
  formatDelta,
  shareOf,
  sortStores,
  storeAverage,
} from "@/src/modules/report/lib/store-stats";
import { previousRange, resolveRange } from "@/src/modules/report/lib/sales-range";

function store(over: Partial<StoreSales> & { storeId: string }): StoreSales {
  return {
    storeName: over.storeId,
    orderCount: 0,
    totalAmount: 0,
    refundAmount: 0,
    discountAmount: 0,
    netAmount: 0,
    ...over,
  };
}

describe("门店统计：客单价 / 排序 / 占比", () => {
  it("客单价按净额除以单数；0 单时为 0 而不是 NaN/Infinity", () => {
    expect(storeAverage({ netAmount: 3000, orderCount: 30 })).toBe(100);
    expect(storeAverage({ netAmount: 0, orderCount: 0 })).toBe(0);
    expect(storeAverage({ netAmount: 12, orderCount: 0 })).toBe(0);
  });

  it("三种排序键各自降序，且与卡片展示的指标一致（不是按流水排）", () => {
    const stores = [
      store({ storeId: "A", storeName: "A 店", netAmount: 5000, totalAmount: 9000, orderCount: 50 }),
      store({ storeId: "B", storeName: "B 店", netAmount: 8000, totalAmount: 8000, orderCount: 20 }),
      store({ storeId: "C", storeName: "C 店", netAmount: 3000, totalAmount: 3000, orderCount: 60 }),
    ];
    expect(sortStores(stores, "NET").map((s) => s.storeId)).toEqual(["B", "A", "C"]);
    expect(sortStores(stores, "ORDERS").map((s) => s.storeId)).toEqual(["C", "A", "B"]);
    // 客单价：A=100, B=400, C=50
    expect(sortStores(stores, "AVERAGE").map((s) => s.storeId)).toEqual(["B", "A", "C"]);
  });

  it("排序不改变入参数组，同值按店名稳定", () => {
    const stores = [
      store({ storeId: "1", storeName: "乙店", netAmount: 100 }),
      store({ storeId: "2", storeName: "甲店", netAmount: 100 }),
    ];
    const sorted = sortStores(stores, "NET");
    expect(stores.map((s) => s.storeName)).toEqual(["乙店", "甲店"]);
    expect(sorted.map((s) => s.storeName)).toEqual(["甲店", "乙店"]);
  });

  it("占比夹在 0..1；合计为 0 时返回 0（不画反方向进度条）", () => {
    expect(shareOf(25, 100)).toBe(0.25);
    expect(shareOf(120, 100)).toBe(1);
    expect(shareOf(-5, 100)).toBe(0);
    expect(shareOf(10, 0)).toBe(0);
  });
});

describe("环比", () => {
  it("正常增减；上期为 0 或负时无基期（null），不产生 Infinity", () => {
    expect(deltaRate(110, 100)).toBeCloseTo(0.1);
    expect(deltaRate(90, 100)).toBeCloseTo(-0.1);
    expect(deltaRate(100, 0)).toBeNull();
    expect(deltaRate(100, -1)).toBeNull();
  });

  it("展示文案：一位小数、带符号、微小变化算持平、无基期给破折号", () => {
    expect(formatDelta(0.1234)).toEqual({ text: "+12.3%", tone: "up" });
    expect(formatDelta(-0.031)).toEqual({ text: "-3.1%", tone: "down" });
    expect(formatDelta(0.0001)).toEqual({ text: "持平", tone: "flat" });
    expect(formatDelta(null)).toEqual({ text: "—", tone: "none" });
  });
});

describe("环比区间：与当前区间等长且紧邻其前", () => {
  it("近 7 天：12/15-12/21 → 12/08-12/14", () => {
    expect(previousRange({ startDate: "2026-12-15", endDate: "2026-12-21" })).toEqual({
      startDate: "2026-12-08",
      endDate: "2026-12-14",
    });
  });

  it("跨年跨月也对：本月 1 号到今天 → 上月 1 号起同天数", () => {
    expect(previousRange({ startDate: "2026-01-01", endDate: "2026-01-10" })).toEqual({
      startDate: "2025-12-22",
      endDate: "2025-12-31",
    });
  });

  it("与 resolveRange 的快捷区间长度一致（天数相同）", () => {
    const range = resolveRange("DAYS_30", new Date("2026-12-21T02:00:00Z"));
    const prev = previousRange(range);
    const days = (r: { startDate: string; endDate: string }) =>
      (Date.parse(`${r.endDate}T00:00:00Z`) - Date.parse(`${r.startDate}T00:00:00Z`)) / 86_400_000 + 1;
    expect(days(prev)).toBe(days(range));
    expect(prev.endDate < range.startDate).toBe(true);
  });
});

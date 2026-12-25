import { describe, expect, it } from "vitest";
import {
  deltaPct,
  deltaTone,
  formatDeltaPct,
  formatShare,
  previousRange,
  storeRanking,
} from "@/modules/dashboard/hq-math";
import { initialStatus } from "@/shared/utils/route-status";

describe("hq-math 环比", () => {
  it("正常涨跌按 1 位小数四舍五入", () => {
    expect(deltaPct(120, 100)).toBe(20);
    expect(deltaPct(80, 100)).toBe(-20);
    expect(deltaPct(1.234, 1)).toBe(23.4);
    expect(deltaPct(10, 30)).toBe(-66.7);
  });

  it("上期 ≤ 0 或数据非法 → null（无基期，不给 +∞）", () => {
    expect(deltaPct(500, 0)).toBeNull();
    expect(deltaPct(0, 0)).toBeNull();
    expect(deltaPct(5, -3)).toBeNull();
    expect(deltaPct(Number.NaN, 100)).toBeNull();
  });

  it("展示与方向", () => {
    expect(formatDeltaPct(12.4)).toBe("+12.4%");
    expect(formatDeltaPct(-3.2)).toBe("-3.2%");
    expect(formatDeltaPct(0)).toBe("0.0%");
    expect(formatDeltaPct(null)).toBe("—");
    expect(formatDeltaPct(undefined)).toBe("—");

    expect(deltaTone(1)).toBe("up");
    expect(deltaTone(-1)).toBe("down");
    expect(deltaTone(0)).toBe("flat");
    expect(deltaTone(null)).toBe("none");
  });
});

describe("hq-math 门店排行与占比", () => {
  const row = (
    storeId: string,
    storeName: string,
    netAmount: number,
    totalAmount = netAmount,
  ) => ({
    storeId,
    storeName,
    orderCount: 1,
    totalAmount,
    refundAmount: 0,
    discountAmount: 0,
    netAmount,
  });

  it("按净销售额降序，占比分母为全部门店合计净额", () => {
    const ranked = storeRanking([row("a", "甲店", 100), row("b", "乙店", 300), row("c", "丙店", 100)]);
    expect(ranked.map((r) => r.storeId)).toEqual(["b", "c", "a"]); // 同值按店名 zh 排：丙(b) < 甲(j)
    expect(ranked[0]!.share).toBeCloseTo(0.6);
    expect(ranked[1]!.share + ranked[2]!.share).toBeCloseTo(0.4);
    expect(ranked.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1);
  });

  it("合计净额 ≤ 0 时占比记 0（不出现负数或 NaN）", () => {
    const ranked = storeRanking([row("a", "甲店", -50), row("b", "乙店", 50)]);
    expect(ranked.every((r) => r.share === 0)).toBe(true);
    expect(storeRanking([])).toEqual([]);
  });

  it("占比展示", () => {
    expect(formatShare(0.2974)).toBe("29.7%");
    expect(formatShare(-1)).toBe("0.0%");
    expect(formatShare(Number.NaN)).toBe("0.0%");
  });
});

describe("hq-math 上一等长周期", () => {
  it("单日 → 前一天", () => {
    expect(previousRange("2026-12-25", "2026-12-25")).toEqual({
      startDate: "2026-12-24",
      endDate: "2026-12-24",
    });
  });

  it("30 天窗口 → 紧邻的前 30 天（跨月/跨年）", () => {
    expect(previousRange("2026-12-01", "2026-12-30")).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    });
    expect(previousRange("2026-01-01", "2026-01-07")).toEqual({
      startDate: "2025-12-25",
      endDate: "2025-12-31",
    });
  });

  it("非法或倒挂区间 → null", () => {
    expect(previousRange("2026-12-25", "2026-12-24")).toBeNull();
    expect(previousRange("not-a-date", "2026-12-25")).toBeNull();
  });
});

describe("列表页 ?status= 初始筛选", () => {
  const allowed = ["DRAFT", "APPROVED"] as const;

  it("白名单内才生效，非法/缺省/数组首项规则", () => {
    expect(initialStatus("DRAFT", allowed)).toBe("DRAFT");
    expect(initialStatus("HACK", allowed)).toBe("");
    expect(initialStatus(undefined, allowed)).toBe("");
    expect(initialStatus(123, allowed)).toBe("");
    expect(initialStatus(["APPROVED", "DRAFT"], allowed)).toBe("APPROVED");
  });
});
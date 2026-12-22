import { describe, expect, it } from "vitest";

import {
  amount,
  compactAmount,
  daysBetween,
  quantity,
  rangeText,
  resolveRange,
  storeToday,
  trendLabel,
} from "@/src/modules/report/lib/sales-range";

/**
 * 经营数据区间的纯函数测试。
 *
 * 这类逻辑最容易在「跨月/跨年/月末」上错，而错了界面上看不出来（少一天、多一天都像正常数据），
 * 所以用固定「今天」查边界：2026-12-31、2027-01-01、闰年 2 月。
 */
describe("经营数据：区间快捷计算", () => {
  it("近 7 天含今天，是 7 个自然日", () => {
    const range = resolveRange("DAYS_7", new Date("2026-12-21T03:00:00Z")); // 北京时间 11:00
    expect(range).toEqual({ startDate: "2026-12-15", endDate: "2026-12-21" });
    expect(daysBetween(range)).toBe(7);
  });

  it("近 30 天含今天，是 30 个自然日", () => {
    const range = resolveRange("DAYS_30", new Date("2026-12-21T03:00:00Z"));
    expect(range).toEqual({ startDate: "2026-11-22", endDate: "2026-12-21" });
    expect(daysBetween(range)).toBe(30);
  });

  it("近 7 天跨月：12/03 起算要回到 11 月", () => {
    expect(resolveRange("DAYS_7", new Date("2026-12-03T03:00:00Z"))).toEqual({
      startDate: "2026-11-27",
      endDate: "2026-12-03",
    });
  });

  it("本月：从 1 号到今天，不含未来日期", () => {
    expect(resolveRange("THIS_MONTH", new Date("2026-12-21T03:00:00Z"))).toEqual({
      startDate: "2026-12-01",
      endDate: "2026-12-21",
    });
  });

  it("上月：整月，1 月时回到上一年 12 月", () => {
    expect(resolveRange("LAST_MONTH", new Date("2026-12-21T03:00:00Z"))).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    });
    expect(resolveRange("LAST_MONTH", new Date("2027-01-05T03:00:00Z"))).toEqual({
      startDate: "2026-12-01",
      endDate: "2026-12-31",
    });
  });

  it("上月遇到闰年 2 月是 29 天", () => {
    expect(resolveRange("LAST_MONTH", new Date("2028-03-10T03:00:00Z"))).toEqual({
      startDate: "2028-02-01",
      endDate: "2028-02-29",
    });
  });

  it("「今天」按门店时区（Asia/Shanghai）算，UTC 16:00 之后已经是次日", () => {
    // UTC 2026-12-20 16:30 = 北京时间 2026-12-21 00:30
    expect(storeToday(new Date("2026-12-20T16:30:00Z"))).toEqual({
      year: 2026,
      month: 12,
      day: 21,
    });
    expect(resolveRange("THIS_MONTH", new Date("2026-12-20T16:30:00Z")).endDate).toBe(
      "2026-12-21",
    );
  });

  it("区间文本：同年只给月/日，跨年补年份", () => {
    expect(rangeText({ startDate: "2026-12-15", endDate: "2026-12-21" })).toBe("12/15 - 12/21");
    expect(rangeText({ startDate: "2026-12-28", endDate: "2027-01-03" })).toBe(
      "2026/12/28 - 1/3",
    );
  });
});

describe("经营数据：展示格式", () => {
  it("趋势标签按粒度缩写", () => {
    expect(trendLabel("2026-12-21")).toBe("12/21");
    expect(trendLabel("2026-12")).toBe("12 月");
    expect(trendLabel("2026")).toBe("2026 年");
    expect(trendLabel("异常")).toBe("异常");
  });

  it("金额两位小数 + 千分位，负数保留符号", () => {
    expect(amount(1234.5)).toBe("1,234.50");
    expect(amount(-20)).toBe("-20.00");
    expect(amount(Number.NaN)).toBe("0.00");
  });

  it("紧凑金额用万/亿，十万以下取整", () => {
    expect(compactAmount(1234)).toBe("1234");
    expect(compactAmount(12345)).toBe("1.2万");
    expect(compactAmount(123_456_789)).toBe("1.2亿");
  });

  it("数量整数不带小数，非整数保留一位", () => {
    expect(quantity(3)).toBe("3");
    expect(quantity(3.25)).toBe("3.3");
  });
});

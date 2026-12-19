import { describe, expect, it } from "vitest";
import { recentDateRange, todayIsoDate } from "@/shared/utils/date";

/**
 * 收银台所有「业务日」口径必须与后端 beijingBizDate 同源（D10 口径同源）。
 * 测试用固定 UTC 时刻，覆盖北京时间与本机 UTC 日不一致的边界。
 */
describe("业务日口径（北京时区）", () => {
  it("UTC 16:00 对应北京次日 00:00，todayIsoDate 取北京日而非本机 UTC 日", () => {
    // 2026-12-19T16:00:00Z = 北京 2026-12-20 00:00
    const now = new Date("2026-12-19T16:00:00.000Z");
    expect(todayIsoDate(now)).toBe("2026-12-20");
  });

  it("近 7 天区间以北京今日为终点、往前推 6 天", () => {
    const now = new Date("2026-12-19T16:00:00.000Z"); // 北京 12-20
    expect(recentDateRange(7, now)).toEqual({
      startDate: "2026-12-14",
      endDate: "2026-12-20",
    });
  });

  it("不跨日的普通时刻区间正常", () => {
    const now = new Date("2026-12-19T04:00:00.000Z"); // 北京 12-19 12:00
    expect(recentDateRange(3, now)).toEqual({
      startDate: "2026-12-17",
      endDate: "2026-12-19",
    });
  });
});

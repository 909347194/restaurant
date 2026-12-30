import { describe, expect, it } from "vitest";
import type { TableSession } from "@restaurant/shared";

import { tableCardSummaryText, takeoutBadgeOf } from "@/src/modules/pos/lib/store-overview";

const sessionOf = (input: {
  status?: TableSession["status"];
  state?: TableSession["serving"]["state"];
  total?: number;
  served?: number;
  orderCount?: number;
  unpaidAmount?: number;
}): TableSession =>
  ({
    status: input.status ?? "OPEN",
    orderCount: input.orderCount ?? 1,
    unpaidAmount: input.unpaidAmount ?? 0,
    serving: {
      state: input.state ?? "NONE",
      total: input.total ?? 0,
      served: input.served ?? 0,
      pending: Math.max(0, (input.total ?? 0) - (input.served ?? 0)),
    },
  }) as TableSession;

describe("现场页桌卡摘要（与状态徽标去重）", () => {
  it("等叫 / 出餐中只报还差几道，不重复状态词也不把进度挤成省略号", () => {
    expect(tableCardSummaryText(sessionOf({ state: "HELD", total: 3, served: 1 }))).toBe("待上 2 道");
    expect(tableCardSummaryText(sessionOf({ state: "SERVING", total: 3, served: 2 }))).toBe(
      "待上 1 道",
    );
    expect(tableCardSummaryText(sessionOf({ state: "SERVED", total: 2, served: 2 }))).toBe(
      "已上 2/2 道",
    );
  });

  it("已开台未点单不再出现“已结清”，待清台摘要不再重复“待清台”", () => {
    expect(tableCardSummaryText(sessionOf({ orderCount: 0 }))).toBe("尚未点单");
    expect(tableCardSummaryText(sessionOf({ orderCount: 2, state: "NONE" }))).toBe("已点 2 单");
    expect(
      tableCardSummaryText(sessionOf({ status: "SETTLED", state: "SERVING", total: 2, served: 1 })),
    ).toBe("待上 1 道");
    expect(
      tableCardSummaryText(sessionOf({ status: "SETTLED", state: "SERVED", total: 2, served: 2 })),
    ).toBe("已上 2/2 道");
  });
});

describe("外带单唯一状态徽标", () => {
  it("合并订单状态与收款状态，不再同时叠“已下单 + 待收款”", () => {
    expect(takeoutBadgeOf("CREATED")).toEqual({ label: "待收款", tone: "warning" });
    expect(takeoutBadgeOf("PAID")).toEqual({ label: "待制作", tone: "info" });
    expect(takeoutBadgeOf("PREPARING")).toEqual({ label: "制作中", tone: "primary" });
  });
});
import { describe, expect, it } from "vitest";
import type { TableSession } from "@restaurant/shared";

import {
  tableAttentionOf,
  tableCardSummaryText,
  takeoutBadgeOf,
} from "@/src/modules/pos/lib/store-overview";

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

describe("优先处理提醒条", () => {
  it("按待清台 → 等叫 → 待上菜 → 待收款 排序", () => {
    const toClear = tableAttentionOf(sessionOf({ status: "SETTLED", state: "SERVED", total: 2, served: 2 }));
    const held = tableAttentionOf(sessionOf({ state: "HELD", total: 2 }));
    const serving = tableAttentionOf(sessionOf({ state: "SERVING", total: 3, served: 1 }));
    const collect = tableAttentionOf(
      sessionOf({ state: "SERVED", total: 1, served: 1, unpaidAmount: 88 }),
    );
    expect(toClear).toEqual({ priority: 0, label: "待清台", tone: "warning" });
    expect(held).toEqual({ priority: 1, label: "等叫 · 待上 2 道", tone: "sky" });
    expect(serving).toEqual({ priority: 2, label: "待上 2 道", tone: "primary" });
    expect(collect).toEqual({ priority: 3, label: "待收款", tone: "warning" });
    expect([collect, serving, held, toClear].map((item) => item?.priority)).toEqual([3, 2, 1, 0]);
  });

  it("空闲、已开台未点单、还有菜待上时未收款都不进提醒条", () => {
    expect(tableAttentionOf(null)).toBeNull();
    expect(tableAttentionOf(sessionOf({ orderCount: 0 }))).toBeNull();
    expect(
      tableAttentionOf(sessionOf({ state: "SERVING", total: 2, served: 0, unpaidAmount: 60 })),
    ).toEqual({ priority: 2, label: "待上 2 道", tone: "primary" });
    expect(
      tableAttentionOf(sessionOf({ state: "SERVED", total: 2, served: 2, unpaidAmount: 0 })),
    ).toBeNull();
  });
});

describe("外带单唯一状态徽标", () => {
  it("合并订单状态与收款状态，不再同时叠“已下单 + 待收款”", () => {
    expect(takeoutBadgeOf("CREATED")).toEqual({ label: "待收款", tone: "warning" });
    expect(takeoutBadgeOf("PAID")).toEqual({ label: "待制作", tone: "info" });
    expect(takeoutBadgeOf("PREPARING")).toEqual({ label: "制作中", tone: "primary" });
  });
});
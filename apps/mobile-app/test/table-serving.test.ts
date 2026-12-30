import { describe, expect, it } from "vitest";
import type { Order, TableSession } from "@restaurant/shared";

import {
  deriveTableDisplayState,
  isOrderOnKitchenHold,
  patchOrderInPage,
  singleOrderServing,
  splitPendingServingItems,
  TABLE_DISPLAY_STATE_LABELS,
  tableServingSummaryText,
} from "@/src/modules/pos/lib/table-serving";

const sessionOf = (input: {
  status?: TableSession["status"];
  state?: TableSession["serving"]["state"];
  total?: number;
  served?: number;
  orderCount?: number;
}): TableSession =>
  ({
    status: input.status ?? "OPEN",
    orderCount: input.orderCount ?? 1,
    serving: {
      state: input.state ?? "NONE",
      total: input.total ?? 0,
      served: input.served ?? 0,
      pending: Math.max(0, (input.total ?? 0) - (input.served ?? 0)),
    },
  }) as TableSession;

describe("桌台出餐展示态（由会话 serving 实时派生）", () => {
  it("无会话=空闲；已开台未点单=已开台", () => {
    expect(deriveTableDisplayState(null)).toBe("IDLE");
    expect(TABLE_DISPLAY_STATE_LABELS[deriveTableDisplayState(null)]).toBe("空闲");
    expect(deriveTableDisplayState(sessionOf({ orderCount: 0 }))).toBe("OPENED");
    expect(TABLE_DISPLAY_STATE_LABELS.OPENED).toBe("已开台");
  });

  it("下单后进入出餐中；全部上齐=已上齐；加菜回到出餐中", () => {
    const serving = sessionOf({ state: "SERVING", total: 2, served: 0 });
    expect(deriveTableDisplayState(serving)).toBe("SERVING");
    expect(tableServingSummaryText(serving)).toBe("待上 2 道 · 已上 0/2");

    const served = sessionOf({ state: "SERVED", total: 2, served: 2 });
    expect(deriveTableDisplayState(served)).toBe("SERVED");
    expect(tableServingSummaryText(served)).toBe("已上 2/2 道");

    const added = sessionOf({ state: "SERVING", total: 3, served: 2 });
    expect(deriveTableDisplayState(added)).toBe("SERVING");
    expect(tableServingSummaryText(added)).toBe("待上 1 道 · 已上 2/3");
  });

  it("整桌等叫显示等叫；待清台的等叫桌仍以待清台优先并保留等叫口径", () => {
    const held = sessionOf({ state: "HELD", total: 3, served: 0 });
    expect(deriveTableDisplayState(held)).toBe("HELD");
    expect(TABLE_DISPLAY_STATE_LABELS.HELD).toBe("等叫");
    expect(tableServingSummaryText(held)).toBe("等叫中 · 待上 3 道");

    const heldToClear = sessionOf({ status: "SETTLED", state: "HELD", total: 3, served: 1 });
    expect(deriveTableDisplayState(heldToClear)).toBe("TO_CLEAR");
    expect(tableServingSummaryText(heldToClear)).toBe("等叫 2 道 · 待清台");
  });

  it("待清台优先于出餐状态（SETTLED 是占用态），摘要仍保留出餐口径", () => {
    const toClear = sessionOf({ status: "SETTLED", state: "SETTLED" as never, total: 2, served: 1 });
    expect(deriveTableDisplayState(toClear)).toBe("TO_CLEAR");
    expect(TABLE_DISPLAY_STATE_LABELS.TO_CLEAR).toBe("待清台");
    expect(tableServingSummaryText(toClear)).toBe("已点 1 单");

    const servedToClear = sessionOf({ status: "SETTLED", state: "SERVED", total: 2, served: 2 });
    expect(tableServingSummaryText(servedToClear)).toBe("已上齐 · 待清台");

    const servingToClear = sessionOf({ status: "SETTLED", state: "SERVING", total: 2, served: 1 });
    expect(tableServingSummaryText(servingToClear)).toBe("待上 1 道 · 待清台");
  });
});

describe("等叫单待上菜拆分（叫起前不可上菜）", () => {
  const orderOf = (input: {
    id: string;
    status?: Order["status"];
    holdAt?: string | null;
    calledAt?: string | null;
    items: Array<{ id: string; quantity: number; voidedQuantity?: number; servedAt?: string | null }>;
  }): Order =>
    ({
      id: input.id,
      status: input.status ?? "CREATED",
      holdAt: input.holdAt ?? null,
      calledAt: input.calledAt ?? null,
      items: input.items.map((item) => ({
        id: item.id,
        quantity: item.quantity,
        voidedQuantity: item.voidedQuantity ?? 0,
        servedAt: item.servedAt ?? null,
      })),
    }) as Order;

  it("只认已等叫且未叫起的订单；已叫起/立即做/已取消不算", () => {
    expect(isOrderOnKitchenHold(orderOf({ id: "o1", holdAt: "2026-12-30T10:00:00Z", items: [] }))).toBe(true);
    expect(
      isOrderOnKitchenHold(
        orderOf({ id: "o2", holdAt: "2026-12-30T10:00:00Z", calledAt: "2026-12-30T10:05:00Z", items: [] }),
      ),
    ).toBe(false);
    expect(isOrderOnKitchenHold(orderOf({ id: "o3", items: [] }))).toBe(false);
  });

  it("等叫单的待上菜行归入 held，不进入可上菜范围；叫起后回到 servable", () => {
    const heldOrder = orderOf({
      id: "held",
      holdAt: "2026-12-30T10:00:00Z",
      items: [
        { id: "h1", quantity: 1 },
        { id: "h2", quantity: 2, voidedQuantity: 1 },
        { id: "h3", quantity: 1, servedAt: "2026-12-30T10:01:00Z" },
        { id: "h4", quantity: 1, voidedQuantity: 1 },
      ],
    });
    const splitHeld = splitPendingServingItems([heldOrder]);
    expect(splitHeld.servable).toHaveLength(0);
    expect(splitHeld.held.map((i) => i.id)).toEqual(["h1", "h2"]);

    const calledOrder = { ...heldOrder, calledAt: "2026-12-30T10:05:00Z" } as Order;
    const splitCalled = splitPendingServingItems([calledOrder]);
    expect(splitCalled.held).toHaveLength(0);
    expect(splitCalled.servable.map((i) => i.id)).toEqual(["h1", "h2"]);
  });

  it("同桌混合：普通单可上，等叫单不可上，取消单忽略", () => {
    const split = splitPendingServingItems([
      orderOf({ id: "normal", items: [{ id: "n1", quantity: 1 }] }),
      orderOf({ id: "held", holdAt: "2026-12-30T10:00:00Z", items: [{ id: "h1", quantity: 1 }] }),
      orderOf({ id: "cancelled", status: "CANCELLED", items: [{ id: "c1", quantity: 1 }] }),
    ]);
    expect(split.servable.map((i) => i.id)).toEqual(["n1"]);
    expect(split.held.map((i) => i.id)).toEqual(["h1"]);
  });
});

describe("外带单单据出餐汇总（singleOrderServing）", () => {
  const orderOf = (input: {
    status?: Order["status"];
    items: Array<{ quantity: number; voidedQuantity?: number; servedAt?: string | null }>;
  }): Order =>
    ({
      status: input.status ?? "PAID",
      items: input.items.map((item, index) => ({
        id: `item-${index + 1}`,
        quantity: item.quantity,
        voidedQuantity: item.voidedQuantity ?? 0,
        servedAt: item.servedAt ?? null,
      })),
    }) as Order;

  it("按有效行计数，全退/取消单不计入", () => {
    expect(singleOrderServing(null)).toEqual({ state: "NONE", total: 0, served: 0, pending: 0 });
    const partial = orderOf({
      items: [
        { quantity: 1, servedAt: "2026-12-25T10:00:00.000Z" },
        { quantity: 2 },
        { quantity: 1, voidedQuantity: 1 },
      ],
    });
    expect(singleOrderServing(partial)).toEqual({
      state: "SERVING",
      total: 2,
      served: 1,
      pending: 1,
    });

    const cancelled = orderOf({ status: "CANCELLED", items: [{ quantity: 1 }] });
    expect(singleOrderServing(cancelled)).toEqual({
      state: "NONE",
      total: 0,
      served: 0,
      pending: 0,
    });
  });

  it("最后一道也标已上 → SERVED", () => {
    const done = orderOf({
      items: [
        { quantity: 1, servedAt: "2026-12-25T10:00:00.000Z" },
        { quantity: 1, servedAt: "2026-12-25T10:05:00.000Z" },
      ],
    });
    expect(singleOrderServing(done)).toEqual({ state: "SERVED", total: 2, served: 2, pending: 0 });
  });
});

describe("外带列表分页缓存替换（patchOrderInPage）", () => {
  it("替换同名单、保留其他单与总数；不在列表里不插入", () => {
    const a = { id: "o-1", status: "PAID" } as Order;
    const b = { id: "o-2", status: "PAID" } as Order;
    const page = { list: [a, b], total: 2 };

    const updatedA = { id: "o-1", status: "PREPARING" } as Order;
    expect(patchOrderInPage(page, updatedA)).toEqual({ list: [updatedA, b], total: 2 });

    const stranger = { id: "o-9", status: "PAID" } as Order;
    expect(patchOrderInPage(page, stranger)).toEqual(page);
    expect(patchOrderInPage(undefined, updatedA)).toBeUndefined();
  });
});

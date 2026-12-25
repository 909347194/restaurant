import { describe, expect, it } from "vitest";
import type { Order, OrderItem, TableServingSummary } from "@restaurant/shared";

import {
  effectiveQuantity,
  groupServingRows,
  mergeServing,
  patchItemsServed,
} from "@/src/modules/pos/lib/table-serving";

const item = (input: Partial<OrderItem> & { id: string }): OrderItem =>
  ({
    lineNo: 1,
    storeGoodsId: null,
    goodsId: null,
    goodsName: input.id,
    unitPrice: 10,
    pricingType: "FIXED",
    unit: "份",
    quantity: 1,
    weight: null,
    lineAmount: 10,
    remark: null,
    skuId: null,
    skuName: null,
    skuPriceAdjust: 0,
    modifiersSnapshot: [],
    voidedQuantity: 0,
    voidedAmount: 0,
    servedAt: null,
    servedByName: null,
    ...input,
  }) as OrderItem;

const order = (input: Partial<Order> & { id: string; items: OrderItem[] }): Order =>
  ({
    orderNo: `SO-${input.id}`,
    storeId: "store-1",
    status: "PAID",
    dineType: "DINE_IN",
    tableNo: "A01",
    totalAmount: 10,
    createdBy: null,
    source: "STAFF",
    remark: null,
    createdAt: "2026-12-25T04:00:00.000Z",
    paidAt: null,
    paymentMethod: null,
    paidByName: null,
    holdAt: null,
    calledAt: null,
    ...input,
  }) as Order;

const serving = (input: Partial<TableServingSummary>): TableServingSummary => ({
  state: "SERVING",
  total: 0,
  served: 0,
  pending: 0,
  ...input,
});

describe("桌台上菜行的分组与乐观更新", () => {
  it("待上在前、已上其次、退菜垫底，组内保持点单顺序", () => {
    const groups = groupServingRows([
      item({ id: "a", servedAt: "2026-12-25T04:10:00.000Z" }),
      item({ id: "b" }),
      item({ id: "c", quantity: 2, voidedQuantity: 2 }),
      item({ id: "d" }),
    ]);
    expect(groups.pending.map((i) => i.id)).toEqual(["b", "d"]);
    expect(groups.served.map((i) => i.id)).toEqual(["a"]);
    expect(groups.voided.map((i) => i.id)).toEqual(["c"]);
  });

  it("部分退菜仍算待上（有效数量 > 0）", () => {
    const [only] = [item({ id: "a", quantity: 3, voidedQuantity: 1 })];
    expect(effectiveQuantity(only!)).toBe(2);
    expect(groupServingRows([only!]).pending).toHaveLength(1);
  });

  it("标记已上只改显式 itemIds，撤销时清掉操作人", () => {
    const orders = [
      order({ id: "o1", items: [item({ id: "a" }), item({ id: "b" })] }),
      order({ id: "o2", items: [item({ id: "c" })] }),
    ];
    const served = patchItemsServed(orders, ["a"], true, "张三", new Date("2026-12-25T04:20:00.000Z"));
    expect(served[0]!.items![0]!.servedAt).toBe("2026-12-25T04:20:00.000Z");
    expect(served[0]!.items![0]!.servedByName).toBe("张三");
    expect(served[0]!.items![1]!.servedAt).toBeNull();
    expect(served[1]!.items![0]!.servedAt).toBeNull();
    // 原对象不被改写（React Query 缓存里只替换到变化的订单）
    expect(orders[0]!.items![0]!.servedAt).toBeNull();

    const undone = patchItemsServed(served, ["a"], false, null);
    expect(undone[0]!.items![0]!.servedAt).toBeNull();
    expect(undone[0]!.items![0]!.servedByName).toBeNull();
  });

  it("本地汇总口径与后端一致：按有效行计数、取消单不计、全上齐= SERVED", () => {
    const orders = [
      order({
        id: "o1",
        items: [item({ id: "a", servedAt: "2026-12-25T04:10:00.000Z" }), item({ id: "b" })],
      }),
      order({ id: "o2", status: "CANCELLED", items: [item({ id: "c" })] }),
      order({ id: "o3", items: [item({ id: "d", quantity: 1, voidedQuantity: 1 })] }),
    ];
    expect(mergeServing(serving({ total: 2, served: 1, pending: 1 }), orders)).toEqual({
      state: "SERVING",
      total: 2,
      served: 1,
      pending: 1,
    });

    const allServed = patchItemsServed(orders, ["b"], true, "李四");
    expect(mergeServing(serving({ total: 2, served: 1, pending: 1 }), allServed)).toEqual({
      state: "SERVED",
      total: 2,
      served: 2,
      pending: 0,
    });
  });

  it("等叫桌在还有待上时保持 HELD，上齐后转 SERVED", () => {
    const held = serving({ state: "HELD", total: 2, served: 0, pending: 2 });
    const orders = [order({ id: "o1", items: [item({ id: "a" }), item({ id: "b" })] })];
    expect(mergeServing(held, patchItemsServed(orders, ["a"], true, "张三")).state).toBe("HELD");
    expect(
      mergeServing(held, patchItemsServed(orders, ["a", "b"], true, "张三")).state,
    ).toBe("SERVED");
  });
});

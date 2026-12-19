/**
 * 店内退菜口径单测（与后端 order.service / order-adjustment.service 同口径）：
 * 可划/可退数量 = 原数量 - 未收款已划数量 - 已售后退菜数量；售后净额 = 订单金额 - 累计调整。
 */
import { describe, expect, it } from "vitest";
import { orderNetAmount, type Order, type OrderItem } from "@restaurant/shared";
import {
  returnableQuantity,
  returnedAmountByItem,
  returnedQuantityByItem,
  voidableQuantity,
} from "../src/modules/order/order-ops";

function item(overrides: Partial<OrderItem> = {}): OrderItem {
  return {
    id: "item-1",
    orderId: "order-1",
    lineNo: 1,
    goodsId: "goods-1",
    goodsName: "宫保鸡丁",
    pricingType: "FIXED",
    unit: "份",
    quantity: 3,
    weight: null,
    unitPrice: 30,
    priceAdjust: 0,
    lineAmount: 90,
    remark: null,
    storeGoodsId: "sg-1",
    skuId: null,
    skuName: null,
    skuPriceAdjust: 0,
    modifiersSnapshot: [],
    voidedQuantity: 0,
    voidedAmount: 0,
    voidReason: null,
    ...overrides,
  } as OrderItem;
}

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: "order-1",
    storeId: "store-1",
    orderNo: "SO-1",
    tableNo: "A01",
    tableSessionId: "session-1",
    dineType: "DINE_IN",
    status: "PAID",
    totalAmount: 90,
    paymentMethod: "CASH",
    receivedAmount: 90,
    changeAmount: 0,
    paidAt: "2026-12-20T12:00:00.000Z",
    paidBy: "emp-1",
    paidByName: "店长",
    remark: null,
    createdAt: "2026-12-20T11:50:00.000Z",
    updatedAt: "2026-12-20T12:00:00.000Z",
    cancelledAt: null,
    cancelReason: null,
    createdBy: "emp-2",
    items: [item()],
    adjustments: [],
    ...overrides,
  } as Order;
}

describe("未收款划菜：可划数量", () => {
  it("未划菜时等于原数量；部分划菜后为剩余量；全部划完为 0；缺省字段按 0 处理", () => {
    expect(voidableQuantity(item({ quantity: 3, voidedQuantity: 0 }))).toBe(3);
    expect(voidableQuantity(item({ quantity: 3, voidedQuantity: 1 }))).toBe(2);
    expect(voidableQuantity(item({ quantity: 3, voidedQuantity: 3 }))).toBe(0);
    expect(voidableQuantity(item({ quantity: 1, voidedQuantity: 1, pricingType: "WEIGHTED" }))).toBe(0);
    const legacy = item();
    delete (legacy as Partial<OrderItem>).voidedQuantity;
    expect(voidableQuantity(legacy)).toBe(3);
  });
});

describe("已收款售后退菜：可退数量与已退累计", () => {
  it("按 RETURN_ITEM 明细累计已售后退数量与金额（忽略无明细的 REFUND）", () => {
    const orderWithAdjust = order({
      adjustments: [
        {
          id: "adj-1",
          orderId: "order-1",
          storeId: "store-1",
          type: "RETURN_ITEM",
          amount: 30,
          reason: "退一份",
          operatorId: "emp-1",
          operatorName: "店长",
          createdAt: "2026-12-20T12:10:00.000Z",
          items: [
            {
              id: "ai-1",
              orderAdjustmentId: "adj-1",
              orderItemId: "item-1",
              lineNo: 1,
              goodsName: "宫保鸡丁",
              quantity: 1,
              amount: 30,
            },
          ],
        },
        {
          id: "adj-2",
          orderId: "order-1",
          storeId: "store-1",
          type: "RETURN_ITEM",
          amount: 30,
          reason: "再退一份",
          operatorId: "emp-1",
          operatorName: "店长",
          createdAt: "2026-12-20T12:20:00.000Z",
          items: [
            {
              id: "ai-2",
              orderAdjustmentId: "adj-2",
              orderItemId: "item-1",
              lineNo: 1,
              goodsName: "宫保鸡丁",
              quantity: 1,
              amount: 30,
            },
          ],
        },
        {
          id: "adj-3",
          orderId: "order-1",
          storeId: "store-1",
          type: "REFUND",
          amount: 10,
          reason: "部分退款",
          operatorId: "emp-1",
          operatorName: "店长",
          createdAt: "2026-12-20T12:30:00.000Z",
        },
      ],
    });
    expect(returnedQuantityByItem(orderWithAdjust).get("item-1")).toBe(2);
    expect(returnedAmountByItem(orderWithAdjust).get("item-1")).toBe(60);
    expect(returnedQuantityByItem(order()).size).toBe(0);
  });

  it("可退数量 = 原数量 - 未收款已划数量 - 已售后退菜数量；已划掉的份数不可再退", () => {
    const returnAdjustment = {
      id: "adj-1",
      orderId: "order-1",
      storeId: "store-1",
      type: "RETURN_ITEM" as const,
      amount: 30,
      reason: "退一份",
      operatorId: "emp-1",
      operatorName: "店长",
      createdAt: "2026-12-20T12:10:00.000Z",
      items: [
        {
          id: "ai-1",
          orderAdjustmentId: "adj-1",
          orderItemId: "item-1",
          lineNo: 1,
          goodsName: "宫保鸡丁",
          quantity: 1,
          amount: 30,
        },
      ],
    };
    const plain = order();
    // 未划菜、未售后：整行 3 份可退
    expect(returnableQuantity(plain, item({ quantity: 3 }))).toBe(3);
    // 收款前已划 1 份：只剩 2 份可退
    expect(returnableQuantity(plain, item({ quantity: 3, voidedQuantity: 1, voidedAmount: 30 }))).toBe(2);
    // 已售后又退 1 份：还剩 1 份可退
    expect(
      returnableQuantity(order({ adjustments: [returnAdjustment] }), item({ quantity: 3, voidedQuantity: 1, voidedAmount: 30 })),
    ).toBe(1);
    // 已划 2 份 + 售后 1 份：无可退
    expect(
      returnableQuantity(order({ adjustments: [returnAdjustment] }), item({ quantity: 3, voidedQuantity: 2, voidedAmount: 60 })),
    ).toBe(0);
    // 整行已划：无可退
    expect(returnableQuantity(plain, item({ quantity: 3, voidedQuantity: 3, voidedAmount: 90 }))).toBe(0);
    // null / undefined 订单安全返回 0
    expect(returnableQuantity(null, item())).toBe(0);
  });
});

describe("售后净额口径", () => {
  it("净额 = 订单金额 - 累计售后调整，不小于 0", () => {
    const base = order({ totalAmount: 90 });
    expect(orderNetAmount(base)).toBe(90);
    expect(
      orderNetAmount({
        totalAmount: 90,
        adjustments: [{ amount: 30 }, { amount: 12.5 }],
      }),
    ).toBe(47.5);
    expect(orderNetAmount({ totalAmount: 90, adjustments: [{ amount: 90 }] })).toBe(0);
    expect(orderNetAmount({ totalAmount: 90, adjustments: [{ amount: 100 }] })).toBe(0);
  });
});
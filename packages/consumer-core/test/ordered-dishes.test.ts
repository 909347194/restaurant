import { describe, expect, it } from "vitest";
import type { ConsumerOrder, ConsumerOrderItem } from "@restaurant/shared";
import { aggregateOrderedDishes, orderedDishQuantity } from "../src/domain.js";

function item(overrides: Partial<ConsumerOrderItem> = {}): ConsumerOrderItem {
  return {
    id: "oi-1",
    storeGoodsId: "sg-1",
    skuId: null,
    optionIds: [],
    goodsName: "招牌牛肉面",
    skuName: null,
    optionNames: [],
    quantity: 1,
    effectiveQuantity: 1,
    voidedQuantity: 0,
    unitPrice: 28,
    lineAmount: 28,
    effectiveAmount: 28,
    remark: null,
    ...overrides,
  };
}

function order(overrides: Partial<ConsumerOrder> = {}): ConsumerOrder {
  return {
    orderId: "o-1",
    orderNo: "NO-1",
    roundNo: 1,
    isAddOn: false,
    status: "CREATED",
    totalAmount: 28,
    adjustmentAmount: 0,
    netAmount: 28,
    paidAmount: 0,
    unpaidAmount: 28,
    paymentMethod: null,
    source: "CUSTOMER_QR",
    remark: null,
    createdAt: "2026-12-21T12:00:00.000Z",
    paidAt: null,
    items: [item()],
    adjustments: [],
    ...overrides,
  };
}

describe("用餐中「本桌已点」聚合", () => {
  it("跨多轮加菜按菜品+规格+选项+备注合并，数量与金额累加，保留首次点单顺序", () => {
    const dishes = aggregateOrderedDishes([
      order({
        orderId: "o-1",
        items: [
          item({
            id: "a",
            storeGoodsId: "sg-1",
            goodsName: "米饭",
            unitPrice: 2,
            lineAmount: 4,
            effectiveAmount: 4,
            quantity: 2,
            effectiveQuantity: 2,
          }),
          item({
            id: "b",
            storeGoodsId: "sg-2",
            goodsName: "酸梅汤",
            skuId: "sku-big",
            skuName: "大杯",
            optionIds: ["opt-ice", "opt-sugar"],
            optionNames: ["少冰", "少糖"],
            unitPrice: 10,
            lineAmount: 10,
            effectiveAmount: 10,
          }),
        ],
      }),
      order({
        orderId: "o-2",
        roundNo: 2,
        isAddOn: true,
        items: [
          item({
            id: "c",
            storeGoodsId: "sg-1",
            goodsName: "米饭",
            unitPrice: 2,
            lineAmount: 2,
            effectiveAmount: 2,
            quantity: 1,
            effectiveQuantity: 1,
          }),
          item({
            id: "d",
            storeGoodsId: "sg-2",
            goodsName: "酸梅汤",
            skuId: "sku-big",
            skuName: "大杯",
            optionIds: ["opt-sugar", "opt-ice"],
            optionNames: ["少糖", "少冰"],
            unitPrice: 10,
            lineAmount: 10,
            effectiveAmount: 10,
          }),
        ],
      }),
    ]);

    expect(dishes).toHaveLength(2);
    expect(dishes[0]).toMatchObject({ storeGoodsId: "sg-1", name: "米饭", quantity: 3, amount: 6 });
    expect(dishes[1]).toMatchObject({
      storeGoodsId: "sg-2",
      skuId: "sku-big",
      optionIds: ["opt-ice", "opt-sugar"],
      optionNames: ["少冰", "少糖"],
      quantity: 2,
      amount: 20,
    });
    expect(orderedDishQuantity(dishes)).toBe(5);
  });

  it("备注不同视为两道菜（复点时原样带入，避免点错口味）", () => {
    const dishes = aggregateOrderedDishes([
      order({
        items: [
          item({ id: "a", remark: "少辣" }),
          item({ id: "b", remark: null }),
          item({ id: "c", remark: "少辣" }),
        ],
      }),
    ]);
    expect(dishes).toHaveLength(2);
    expect(dishes.find((d) => d.remark === "少辣")?.quantity).toBe(2);
    expect(dishes.find((d) => d.remark === null)?.quantity).toBe(1);
  });

  it("已取消订单与已退数量不计入（退菜后按有效数量与有效金额统计）", () => {
    const dishes = aggregateOrderedDishes([
      order({
        items: [
          item({
            id: "a",
            quantity: 2,
            effectiveQuantity: 1,
            voidedQuantity: 1,
            lineAmount: 56,
            effectiveAmount: 28,
          }),
          item({
            id: "b",
            storeGoodsId: "sg-3",
            goodsName: "已退整行",
            quantity: 1,
            effectiveQuantity: 0,
            voidedQuantity: 1,
            lineAmount: 18,
            effectiveAmount: 0,
          }),
        ],
      }),
      order({
        orderId: "o-cancelled",
        status: "CANCELLED",
        items: [item({ id: "c", storeGoodsId: "sg-9" })],
      }),
    ]);
    expect(dishes).toHaveLength(1);
    expect(dishes[0]).toMatchObject({ storeGoodsId: "sg-1", quantity: 1, amount: 28 });
  });

  it("历史订单行没有商品/选项 ID 时按名称与选项文案兜底合并", () => {
    const dishes = aggregateOrderedDishes([
      order({
        items: [
          item({
            id: "a",
            storeGoodsId: null,
            goodsName: "老订单菜",
            optionIds: [],
            optionNames: ["微辣"],
          }),
          item({
            id: "b",
            storeGoodsId: null,
            goodsName: "老订单菜",
            optionIds: [],
            optionNames: ["微辣"],
          }),
        ],
      }),
    ]);
    expect(dishes).toHaveLength(1);
    expect(dishes[0]).toMatchObject({
      storeGoodsId: null,
      name: "老订单菜",
      quantity: 2,
      optionNames: ["微辣"],
    });
  });

  it("空订单列表返回空数组", () => {
    expect(aggregateOrderedDishes([])).toEqual([]);
    expect(orderedDishQuantity([])).toBe(0);
  });
});

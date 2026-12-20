import { describe, expect, it } from "vitest";
import type { Order } from "@restaurant/shared";
import {
  calcCashDiff,
  calcChange,
  describeCashDiff,
  formatMoney,
  isPaymentSufficient,
  summarizeOrders,
} from "@/shared/utils/money";
import { buildCartKey, cartCount, cartTotal, createCartLine, lineAmount, toCreateOrderItems } from "@/modules/order/cart";

function makeOrder(partial: Partial<Order> & { id: string; status: Order["status"]; totalAmount: number }): Order {
  return {
    orderNo: `NO-${partial.id}`,
    storeId: "store-1",
    dineType: "DINE_IN",
    tableNo: "A1",
    createdBy: "emp-1",
    remark: null,
    createdAt: "2026-12-19T10:00:00.000Z",
    paidAt: null,
    paymentMethod: null,
    paidBy: null,
    paidByName: null,
    receivedAmount: null,
    changeAmount: null,
    preparingAt: null,
    completedAt: null,
    cancelledAt: null,
    ...partial,
  } as Order;
}

describe("金额与找零", () => {
  it("找零按分四舍五入", () => {
    expect(calcChange(100, 37.5)).toBe(62.5);
    expect(calcChange(0.3, 0.1)).toBe(0.2);
    expect(calcChange(10, 12)).toBe(-2);
  });

  it("实收是否足够按分比较", () => {
    expect(isPaymentSufficient(0.1 + 0.2, 0.3)).toBe(true);
    expect(isPaymentSufficient(9.99, 10)).toBe(false);
    expect(isPaymentSufficient(Number.NaN, 10)).toBe(false);
  });

  it("金额格式化", () => {
    expect(formatMoney(12.5)).toBe("¥12.50");
    expect(formatMoney(-3)).toBe("-¥3.00");
    expect(formatMoney(null)).toBe("¥0.00");
  });
});

describe("交班长短款", () => {
  it("长短款 = 实收 - 备用金 - 应收", () => {
    expect(calcCashDiff(1000, 500, 400)).toBe(100);
    expect(calcCashDiff(800, 500, 400)).toBe(-100);
    expect(calcCashDiff(900, 500, 400)).toBe(0);
  });

  it("长短款文案如实展示，不以长补短", () => {
    expect(describeCashDiff(12.5)).toBe("长款 ¥12.50");
    expect(describeCashDiff(-3)).toBe("短款 ¥3.00");
    expect(describeCashDiff(0)).toBe("平账");
  });
});

describe("会话账单聚合", () => {
  it("忽略取消单，未收=CREATED 订单合计", () => {
    const summary = summarizeOrders([
      makeOrder({ id: "1", status: "CREATED", totalAmount: 30 }),
      makeOrder({ id: "2", status: "PAID", totalAmount: 20 }),
      makeOrder({ id: "3", status: "CANCELLED", totalAmount: 99 }),
      makeOrder({ id: "4", status: "CREATED", totalAmount: 10.5 }),
    ]);
    expect(summary).toEqual({
      orderCount: 3,
      totalAmount: 60.5,
      paidAmount: 20,
      unpaidAmount: 40.5,
      unpaidCount: 2,
    });
  });
});

describe("点单购物车", () => {
  const fixedGoods = {
    id: "sg-1",
    storeId: "store-1",
    goodsId: "g-1",
    price: 28,
    status: "ON_SALE",
    priceOutOfRange: false,
    createdAt: "2026-12-19T00:00:00.000Z",
    goods: {
      id: "g-1",
      code: "DISH001",
      name: "宫保鸡丁",
      category: "热菜",
      categoryId: null,
      description: null,
      imageUrl: null,
      pricingType: "FIXED",
      unit: "份",
      guidePrice: 28,
      minPrice: 20,
      maxPrice: 40,
      distributionScope: "ALL",
      status: "ENABLED",
      createdAt: "2026-12-19T00:00:00.000Z",
    },
  } as const;

  it("行金额含规格与选项差价", () => {
    const line = createCartLine({
      storeGoods: fixedGoods,
      skuId: "sku-1",
      skuName: "大份",
      optionIds: ["opt-1", "opt-2"],
      optionNames: ["微辣", "加花生"],
      priceAdjust: 6.5,
      qty: 2,
    });
    expect(lineAmount(line)).toBe(69);
    expect(cartTotal([line])).toBe(69);
    expect(cartCount([line])).toBe(2);
    expect(line.key).toBe(buildCartKey("sg-1", "sku-1", ["opt-1", "opt-2"]));
  });

  it("称重商品按重量计价并转 weight 入参", () => {
    const weightedGoods = {
      ...fixedGoods,
      id: "sg-2",
      price: 38,
      goods: { ...fixedGoods.goods, id: "g-2", name: "清蒸鲈鱼", pricingType: "WEIGHTED", unit: "斤" },
    } as never;
    const line = createCartLine({ storeGoods: weightedGoods, weight: 1.25 });
    expect(lineAmount(line)).toBe(47.5);
    const items = toCreateOrderItems([line]);
    expect(items[0]).toEqual({ storeGoodsId: "sg-2", weight: 1.25 });
  });

  it("按份商品转 quantity 入参，备注随行", () => {
    const line = { ...createCartLine({ storeGoods: fixedGoods, qty: 2 }), remark: "不要香菜" };
    expect(toCreateOrderItems([line])).toEqual([
      { storeGoodsId: "sg-1", quantity: 2, remark: "不要香菜" },
    ]);
  });
});

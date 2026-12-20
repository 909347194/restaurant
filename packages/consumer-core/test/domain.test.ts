import { describe, expect, it } from "vitest";
import {
  canSubmitCart,
  cartItemSummary,
  defaultOptionIds,
  formatMoney,
  isSessionOrderable,
  lineAmount,
  menuItemFromPrice,
  missingRequiredOptionGroup,
  needsOptionSheet,
  newOpId,
  orderStatusLabel,
  previewUnitPrice,
  sessionStatusLabel,
  toggleOptionId,
} from "../src/domain.js";
import type { ConsumerCart, ConsumerCartItem, ConsumerMenuItem, ConsumerOrder, ConsumerSession } from "@restaurant/shared";

function menuItem(overrides: Partial<ConsumerMenuItem> = {}): ConsumerMenuItem {
  return {
    storeGoodsId: "sg-1",
    goodsId: "g-1",
    name: "招牌牛肉面",
    description: null,
    imageUrl: null,
    categoryId: "cat-1",
    pricingType: "FIXED",
    unit: "份",
    price: 30,
    status: "ON_SALE",
    soldOut: false,
    orderable: true,
    orderableReason: null,
    skus: [],
    optionGroups: [],
    ...overrides,
  };
}

function cartItem(overrides: Partial<ConsumerCartItem> = {}): ConsumerCartItem {
  return {
    id: "i-1",
    storeGoodsId: "sg-1",
    goodsId: "g-1",
    goodsName: "招牌牛肉面",
    skuId: null,
    skuName: null,
    optionIds: [],
    optionNames: [],
    quantity: 1,
    remark: null,
    unitPrice: 30,
    lineAmount: 30,
    available: true,
    unavailableReason: null,
    ...overrides,
  };
}

describe("金额与状态", () => {
  it("金额四舍五入到分并保持两位小数", () => {
    expect(formatMoney(0.1 + 0.2)).toBe("¥0.30");
    expect(formatMoney(40)).toBe("¥40.00");
    expect(formatMoney(19.995)).toBe("¥20.00");
    expect(lineAmount(35.5, 3)).toBe(106.5);
    expect(lineAmount(0.1, 3)).toBe(0.3);
  });

  it("订单/会话状态标签有映射，未知状态原样返回", () => {
    expect(orderStatusLabel("CREATED" as ConsumerOrder["status"])).toBe("已下单");
    expect(orderStatusLabel("UNKNOWN" as ConsumerOrder["status"])).toBe("UNKNOWN");
    expect(sessionStatusLabel("OPEN" as ConsumerSession["status"])).toBe("用餐中");
    expect(sessionStatusLabel("X" as ConsumerSession["status"])).toBe("X");
  });

  it("会话是否可点单由 OPEN 且接单中共同决定", () => {
    expect(isSessionOrderable({ status: "OPEN", settings: { acceptingOrders: true } })).toBe(true);
    expect(isSessionOrderable({ status: "OPEN", settings: { acceptingOrders: false } })).toBe(false);
    expect(isSessionOrderable({ status: "SETTLED", settings: { acceptingOrders: true } })).toBe(false);
    expect(isSessionOrderable({ status: "CLOSED", settings: { acceptingOrders: true } })).toBe(false);
  });
});

describe("菜品起售价与规格选项", () => {
  it("无规格售价为基础价，多规格取最低差价展示起售价", () => {
    expect(menuItemFromPrice(menuItem())).toBe(30);
    const withSkus = menuItem({
      skus: [
        { id: "s1", name: "大份", priceAdjust: 5 },
        { id: "s2", name: "小份", priceAdjust: -2 },
      ],
    });
    expect(menuItemFromPrice(withSkus)).toBe(28);
  });

  it("规格与选项组合单价与后端加价口径一致", () => {
    const item = menuItem({
      skus: [
        { id: "s1", name: "大份", priceAdjust: 5 },
        { id: "s2", name: "小份", priceAdjust: 0 },
      ],
      optionGroups: [
        {
          id: "g1",
          name: "辣度",
          selectMode: "SINGLE",
          required: true,
          options: [{ id: "o1", name: "微辣", priceAdjust: 0 }, { id: "o2", name: "特辣", priceAdjust: 0 }],
        },
        {
          id: "g2",
          name: "加料",
          selectMode: "MULTIPLE",
          required: false,
          options: [{ id: "o3", name: "加蛋", priceAdjust: 2 }, { id: "o4", name: "加面", priceAdjust: 3.5 }],
        },
      ],
    });
    expect(previewUnitPrice(item, "s1", ["o2", "o3", "o4"])).toBe(40.5);
    expect(previewUnitPrice(item, "s2", ["o1"])).toBe(30);
    expect(previewUnitPrice(item, null, ["o1", "o3"])).toBe(32);
  });

  it("是否需要弹层：多规格或存在选项组需要；单规格无选项不需要", () => {
    expect(needsOptionSheet(menuItem())).toBe(false);
    expect(needsOptionSheet(menuItem({ skus: [{ id: "s1", name: "标准", priceAdjust: 0 }] }))).toBe(false);
    expect(needsOptionSheet(menuItem({ skus: [{ id: "s1", name: "大", priceAdjust: 0 }, { id: "s2", name: "小", priceAdjust: -5 }] }))).toBe(true);
    expect(
      needsOptionSheet(
        menuItem({ optionGroups: [{ id: "g1", name: "甜度", selectMode: "SINGLE", required: false, options: [] }] }),
      ),
    ).toBe(true);
  });

  it("默认只选必选单选组的第一项", () => {
    const item = menuItem({
      optionGroups: [
        { id: "req", name: "辣度", selectMode: "SINGLE", required: true, options: [{ id: "a", name: "微辣", priceAdjust: 0 }, { id: "b", name: "中辣", priceAdjust: 0 }] },
        { id: "optional", name: "温度", selectMode: "SINGLE", required: false, options: [{ id: "c", name: "冰", priceAdjust: 0 }] },
        { id: "multiReq", name: "小料", selectMode: "MULTIPLE", required: true, options: [{ id: "d", name: "香菜", priceAdjust: 0 }] },
      ],
    });
    expect(defaultOptionIds(item)).toEqual(["a"]);
  });

  it("单选替换、必选单选不可取消、选填单选可取消、多选可勾选/取消", () => {
    const item = menuItem({
      optionGroups: [
        { id: "req", name: "辣度", selectMode: "SINGLE", required: true, options: [{ id: "a", name: "微辣", priceAdjust: 0 }, { id: "b", name: "中辣", priceAdjust: 0 }] },
        { id: "opt", name: "温度", selectMode: "SINGLE", required: false, options: [{ id: "c", name: "冰", priceAdjust: 0 }, { id: "d", name: "热", priceAdjust: 0 }] },
        { id: "multi", name: "加料", selectMode: "MULTIPLE", required: false, options: [{ id: "e", name: "加蛋", priceAdjust: 2 }, { id: "f", name: "不要香菜", priceAdjust: 0 }] },
      ],
    });
    let selected = ["a"];
    // 必选单选点已选项不取消
    selected = toggleOptionId(item, selected, "req", "a");
    expect(selected).toEqual(["a"]);
    // 必选单选点其他项替换
    selected = toggleOptionId(item, selected, "req", "b");
    expect(selected).toEqual(["b"]);
    // 选填单选：选中后再次点击可取消
    selected = toggleOptionId(item, selected, "opt", "c");
    expect(selected).toEqual(["b", "c"]);
    selected = toggleOptionId(item, selected, "opt", "c");
    expect(selected).toEqual(["b"]);
    // 选填单选切换其他项是替换不是并存
    selected = toggleOptionId(item, selected, "opt", "c");
    selected = toggleOptionId(item, selected, "opt", "d");
    expect(selected).toEqual(["b", "d"]);
    // 多选切换
    selected = toggleOptionId(item, selected, "multi", "e");
    selected = toggleOptionId(item, selected, "multi", "f");
    expect(selected).toEqual(["b", "d", "e", "f"]);
    selected = toggleOptionId(item, selected, "multi", "e");
    expect(selected).toEqual(["b", "d", "f"]);
    // 不存在的组/选项为 no-op
    expect(toggleOptionId(item, selected, "nope", "e")).toEqual(["b", "d", "f"]);
    expect(toggleOptionId(item, selected, "multi", "nope")).toEqual(["b", "d", "f"]);
  });

  it("必选组缺失检测返回具体组，满足后返回 null", () => {
    const item = menuItem({
      optionGroups: [
        { id: "req", name: "辣度", selectMode: "SINGLE", required: true, options: [{ id: "a", name: "微辣", priceAdjust: 0 }] },
        { id: "opt", name: "加料", selectMode: "MULTIPLE", required: false, options: [{ id: "b", name: "加蛋", priceAdjust: 2 }] },
      ],
    });
    expect(missingRequiredOptionGroup(item, [])?.id).toBe("req");
    expect(missingRequiredOptionGroup(item, ["a"])).toBeNull();
  });
});

describe("购物车摘要与可提交判断", () => {
  it("摘要拼接规格与选项，空选择返回空串", () => {
    expect(cartItemSummary(cartItem())).toBe("");
    expect(cartItemSummary(cartItem({ skuName: "大份", optionNames: ["微辣", "加蛋"] }))).toBe("大份 / 微辣 / 加蛋");
    expect(cartItemSummary(cartItem({ optionNames: ["加蛋"] }))).toBe("加蛋");
  });

  it("空车、仅有不可用菜品都不可提交；有菜且全部可用才可提交", () => {
    const cart = (overrides: Partial<ConsumerCart> = {}): ConsumerCart => ({
      sessionId: "s",
      version: 1,
      itemCount: 0,
      totalAmount: 0,
      hasUnavailable: false,
      items: [],
      ...overrides,
    });
    expect(canSubmitCart(undefined)).toBe(false);
    expect(canSubmitCart(cart())).toBe(false);
    expect(canSubmitCart(cart({ itemCount: 2, items: [cartItem({ quantity: 2 })] }))).toBe(true);
    expect(canSubmitCart(cart({ itemCount: 2, hasUnavailable: true, items: [cartItem({ quantity: 2 })] }))).toBe(false);
  });

  it("客户端幂等 opId 非空且每次不同", () => {
    const a = newOpId();
    const b = newOpId();
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a).not.toBe(b);
  });
});

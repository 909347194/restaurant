import { describe, expect, it } from "vitest";
import {
  CONSUMER_CALL_UP_LATER_LABEL,
  CONSUMER_CALL_UP_NOW_LABEL,
  CONSUMER_HOLD_LATER_LABEL,
  canSubmitCart,
  cartItemSummary,
  countConsumerOrderStatuses,
  customerOrderStatusLabel,
  defaultOptionIds,
  formatMoney,
  groupConsumerMenu,
  heldOrdersOf,
  isCalledUpAwaitingKitchen,
  isCredentialExpired,
  isHeldOrder,
  isSessionOrderable,
  lineAmount,
  menuItemFromPrice,
  missingRequiredOptionGroup,
  needsOptionSheet,
  isPartySizeInputInvalid,
  newOpId,
  orderStatusLabel,
  parsePartySizeInput,
  previewUnitPrice,
  qrResolveErrorCopy,
  reconcileOptionSelection,
  sessionOrderBlockReason,
  sessionStatusLabel,
  toggleOptionId,
} from "../src/domain.js";
import { appendQuickChatDraft } from "../src/guest-chat.js";
import {
  ERROR_CODES,
  type ConsumerCart,
  type ConsumerCartItem,
  type ConsumerMenuItem,
  type ConsumerOrder,
  type ConsumerSession,
} from "@restaurant/shared";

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
    portionNote: null,
    saleWindows: [],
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

describe("稍后上菜与起菜", () => {
  const base = { status: "CREATED" as const, unpaidAmount: 0, holdAt: "2026-12-25T10:00:00.000Z" };

  it("只有进行中且已选稍后上菜、尚未叫起的订单属于等叫中", () => {
    expect(isHeldOrder({ status: "CREATED", holdAt: base.holdAt, calledAt: null })).toBe(true);
    expect(isHeldOrder({ status: "PAID", holdAt: base.holdAt })).toBe(true);
    expect(isHeldOrder({ status: "PREPARING", holdAt: base.holdAt })).toBe(true);
    expect(isHeldOrder({ status: "CREATED", holdAt: base.holdAt, calledAt: new Date().toISOString() })).toBe(false);
    expect(isHeldOrder({ status: "CREATED", holdAt: null, calledAt: null })).toBe(false);
    expect(isHeldOrder({ status: "CANCELLED", holdAt: base.holdAt })).toBe(false);
    expect(isHeldOrder({ status: "COMPLETED", holdAt: base.holdAt })).toBe(false);
    expect(
      heldOrdersOf([
        { orderId: "a", ...base },
        { orderId: "b", status: "PAID" as const, holdAt: null },
        { orderId: "c", status: "CANCELLED" as const, holdAt: base.holdAt },
      ]).map((order) => order.orderId),
    ).toEqual(["a"]);
  });

  it("叫起后未进入制作中的订单显示「制作中」，不再退回「已下单」", () => {
    const called = { ...base, calledAt: "2026-12-25T10:05:00.000Z" };
    expect(isCalledUpAwaitingKitchen(called)).toBe(true);
    expect(customerOrderStatusLabel(called, "ON_TIME")).toBe("制作中");
    expect(customerOrderStatusLabel({ ...called, status: "PREPARING" }, "ON_TIME")).toBe("制作中");
    expect(customerOrderStatusLabel({ ...called, status: "COMPLETED" }, "ON_TIME")).toBe("已完成");
    expect(customerOrderStatusLabel({ ...called, status: "CANCELLED" }, "ON_TIME")).toBe("已取消");
  });

  it("顾客视角状态按上菜安排与付款时机修正，不叠两个冲突标签", () => {
    expect(customerOrderStatusLabel(base, "ON_TIME")).toBe(CONSUMER_HOLD_LATER_LABEL);
    const called = { ...base, calledAt: "2026-12-25T10:05:00.000Z" };
    expect(customerOrderStatusLabel({ ...called, status: "PAID" }, "ON_TIME")).toBe("制作中");
    // 先付款后制作未付款：没有等叫时仍提示去前台付款
    expect(customerOrderStatusLabel({ status: "CREATED", unpaidAmount: 88 }, "ON_PAY")).toBe("待前台付款");
    // 等叫优先展示「稍后上菜」，付款提示仍在订单卡内单独显示
    expect(customerOrderStatusLabel({ ...base, unpaidAmount: 88 }, "ON_PAY")).toBe(CONSUMER_HOLD_LATER_LABEL);
    expect(CONSUMER_CALL_UP_LATER_LABEL).toBe("先等会再出餐");
    expect(CONSUMER_CALL_UP_NOW_LABEL).toBe("立即出餐");
  });

  it("快捷输入追加到草稿：保留已有内容、避免重复、超限不改动", () => {
    expect(appendQuickChatDraft("", "麻烦加壶水")).toBe("麻烦加壶水");
    expect(appendQuickChatDraft("   ", "麻烦加壶水")).toBe("麻烦加壶水");
    expect(appendQuickChatDraft("麻烦加壶水", "帮忙拿点纸巾")).toBe(
      "麻烦加壶水，帮忙拿点纸巾",
    );
    expect(appendQuickChatDraft("麻烦加壶水，", "帮忙拿点纸巾")).toBe(
      "麻烦加壶水，帮忙拿点纸巾",
    );
    expect(appendQuickChatDraft("麻烦加壶水", "麻烦加壶水")).toBe("麻烦加壶水");
    expect(appendQuickChatDraft("ab", "麻烦加壶水", 5)).toBe("ab");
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

  it("菜单刷新后校准已选规格与选项：失效项回退/剔除，新必选组补默认，有效选择保留", () => {
    const item = menuItem({
      skus: [
        { id: "s1", name: "大份", priceAdjust: 5 },
        { id: "s2", name: "小份", priceAdjust: 0 },
      ],
      optionGroups: [
        {
          id: "req",
          name: "辣度",
          selectMode: "SINGLE",
          required: true,
          options: [{ id: "a", name: "微辣", priceAdjust: 0 }, { id: "b", name: "中辣", priceAdjust: 0 }],
        },
        {
          id: "multi",
          name: "加料",
          selectMode: "MULTIPLE",
          required: false,
          options: [{ id: "e", name: "加蛋", priceAdjust: 2 }, { id: "f", name: "加面", priceAdjust: 3 }],
        },
      ],
    });
    // 已选仍有效：保持用户选择
    expect(reconcileOptionSelection(item, "s2", ["b", "e", "f"])).toEqual({
      skuId: "s2",
      optionIds: ["b", "e", "f"],
    });
    // SKU 被下架 → 回退第一个；失效选项被剔除，必选单选缺失自动补默认
    expect(reconcileOptionSelection(item, "gone", ["goneOption"])).toEqual({
      skuId: "s1",
      optionIds: ["a"],
    });
    // 无规格时 SKU 归 null
    const noSku = menuItem({ optionGroups: [] });
    expect(reconcileOptionSelection(noSku, "s1", [])).toEqual({ skuId: null, optionIds: [] });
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

  it("客户端幂等 opId 带 consumer: 命名空间、非空且每次不同", () => {
    const a = newOpId();
    const b = newOpId();
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(a.startsWith("consumer:")).toBe(true);
    expect(b.startsWith("consumer:")).toBe(true);
    expect(a).not.toBe(b);
  });
});

describe("两壳共用的业务规则", () => {
  it("菜单按分类顺序分组，空分类过滤，未知/缺失分类归入末尾「其他」", () => {
    const groups = groupConsumerMenu({
      categories: [
        { id: "c1", name: "热菜", parentId: null, sortOrder: 1 },
        { id: "c2", name: "主食", parentId: null, sortOrder: 2 },
        { id: "c3", name: "空分类", parentId: null, sortOrder: 3 },
      ],
      items: [
        menuItem({ storeGoodsId: "a", categoryId: "c2", name: "米饭" }),
        menuItem({ storeGoodsId: "b", categoryId: "c1", name: "小炒肉" }),
        menuItem({ storeGoodsId: "c", categoryId: null, name: "神秘菜" }),
        menuItem({ storeGoodsId: "d", categoryId: "missing", name: "旧分类菜" }),
        menuItem({ storeGoodsId: "e", categoryId: "c2", name: "面条" }),
      ],
    });
    expect(groups.map((g) => g.id)).toEqual(["c1", "c2", "other"]);
    expect(groups[0]!.items.map((i) => i.storeGoodsId)).toEqual(["b"]);
    expect(groups[1]!.items.map((i) => i.storeGoodsId)).toEqual(["a", "e"]);
    expect(groups[2]!.name).toBe("其他");
    expect(groups[2]!.items.map((i) => i.storeGoodsId)).toEqual(["c", "d"]);
  });

  it("多级分类树按顶级祖先聚合，子分类记录为 subGroups", () => {
    const groups = groupConsumerMenu({
      categories: [
        { id: "hot", name: "热菜", parentId: null, sortOrder: 1 },
        { id: "sichuan", name: "川湘", parentId: "hot", sortOrder: 1 },
        { id: "home", name: "家常", parentId: "hot", sortOrder: 2 },
        { id: "staple", name: "主食", parentId: null, sortOrder: 2 },
      ],
      items: [
        menuItem({ storeGoodsId: "1", categoryId: "sichuan", name: "毛血旺" }),
        menuItem({ storeGoodsId: "2", categoryId: "home", name: "回锅肉" }),
        menuItem({ storeGoodsId: "3", categoryId: "staple", name: "米饭" }),
      ],
    });
    expect(groups.map((g) => g.id)).toEqual(["hot", "staple"]);
    expect(groups[0]!.items.map((i) => i.storeGoodsId)).toEqual(["1", "2"]);
    expect(groups[0]!.subGroups).toEqual([
      { id: "sichuan", name: "川湘", sortOrder: 1 },
      { id: "home", name: "家常", sortOrder: 2 },
    ]);
    expect(groups[1]!.subGroups).toEqual([]);
  });

  it("订单进度统计只计入对应状态", () => {
    const counts = countConsumerOrderStatuses([
      { status: "CREATED" },
      { status: "PAID" },
      { status: "PREPARING" },
      { status: "COMPLETED" },
      { status: "CANCELLED" },
    ]);
    expect(counts).toEqual({ active: 2, preparing: 1, done: 1 });
  });

  it("游客凭据提前 10 秒失效，非法时间视为过期，缺省不过期", () => {
    const now = 1_000_000;
    expect(isCredentialExpired(undefined, now)).toBe(false);
    expect(isCredentialExpired(null, now)).toBe(false);
    expect(isCredentialExpired("not-a-date", now)).toBe(true);
    expect(isCredentialExpired(new Date(now + 10_001).toISOString(), now)).toBe(false);
    expect(isCredentialExpired(new Date(now + 10_000).toISOString(), now)).toBe(true);
    expect(isCredentialExpired(new Date(now + 5_000).toISOString(), now)).toBe(true);
    expect(isCredentialExpired(new Date(now + 5_000).toISOString(), now, 0)).toBe(false);
  });

  it("桌码错误码文案统一映射，未知错误给通用兜底", () => {
    expect(qrResolveErrorCopy(ERROR_CODES.SELF_OPEN_DISABLED).title).toBe("请先让服务员开台");
    expect(qrResolveErrorCopy(ERROR_CODES.CONSUMER_ORDERING_DISABLED).title).toBe("本店暂未开放扫码点单");
    expect(qrResolveErrorCopy(ERROR_CODES.CONSUMER_ORDERING_PAUSED).title).toBe("本店暂时停止接单");
    expect(qrResolveErrorCopy(ERROR_CODES.TABLE_PENDING_CLEAN).title).toBe("该桌正在结账清台");
    expect(qrResolveErrorCopy(ERROR_CODES.FORBIDDEN).title).toBe("桌码无效或已失效");
    expect(qrResolveErrorCopy(123456).title).toBe("暂时无法进入点单");
    expect(qrResolveErrorCopy(null).title).toBe("暂时无法进入点单");
  });

  it("会话不可点单原因：紧凑/详细两套文案与可点单空串", () => {
    const open = { status: "OPEN" as const, settings: { acceptingOrders: true } };
    expect(sessionOrderBlockReason(open, "compact")).toBe("");
    expect(sessionOrderBlockReason(open, "detail")).toBe("");

    const paused = { status: "OPEN" as const, settings: { acceptingOrders: false } };
    expect(sessionOrderBlockReason(paused, "compact")).toBe("暂停接单中");
    expect(sessionOrderBlockReason(paused, "detail")).toBe("本店暂时停止接单，请稍后再试");

    const settled = { status: "SETTLED" as const, settings: { acceptingOrders: true } };
    expect(sessionOrderBlockReason(settled, "compact")).toBe("已结账，待清台");
    expect(sessionOrderBlockReason(settled, "detail")).toContain("已结账");

    const closed = { status: "CLOSED" as const, settings: { acceptingOrders: true } };
    expect(sessionOrderBlockReason(closed, "compact")).toBe("本次用餐已结束");
    expect(sessionOrderBlockReason(closed, "detail")).toBe("本次用餐已结束，请重新扫码");
  });

  it("其他人数输入：兼容 number/string、拒绝空白/小数/越界", () => {
    expect(parsePartySizeInput("15")).toBe(15);
    expect(parsePartySizeInput(15)).toBe(15);
    expect(parsePartySizeInput(" 21 ")).toBe(21);
    expect(parsePartySizeInput("")).toBeNull();
    expect(parsePartySizeInput(null)).toBeNull();
    expect(parsePartySizeInput("0")).toBeNull();
    expect(parsePartySizeInput("100")).toBeNull();
    expect(parsePartySizeInput("1.5")).toBeNull();
    expect(parsePartySizeInput(2.5)).toBeNull();
    expect(parsePartySizeInput("abc")).toBeNull();
    expect(parsePartySizeInput("1e2")).toBeNull();
    expect(isPartySizeInputInvalid("")).toBe(false);
    expect(isPartySizeInputInvalid("  ")).toBe(false);
    expect(isPartySizeInputInvalid(15)).toBe(false);
    expect(isPartySizeInputInvalid("15")).toBe(false);
    expect(isPartySizeInputInvalid("1.5")).toBe(true);
    expect(isPartySizeInputInvalid("abc")).toBe(true);
  });
});

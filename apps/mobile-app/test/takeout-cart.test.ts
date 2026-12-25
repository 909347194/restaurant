import { describe, expect, it } from "vitest";
import type { Category, GoodsSku, OptionGroup, StoreGoods } from "@restaurant/shared";

import {
  addLine,
  buildTakeoutOrderInput,
  cartSummary,
  changeQuantity,
  enabledGroups,
  enabledSkus,
  groupTakeoutMenu,
  hasCustomization,
  isTakeoutOrder,
  normalizeItemRemark,
  selectionError,
  setLineRemark,
  specText,
  takeoutLineKey,
  takeoutMenuables,
  takeoutUnitPrice,
  type TakeoutLine,
} from "@/src/modules/ordering/lib/takeout-cart";

function sku(overrides: Partial<GoodsSku> = {}): GoodsSku {
  return {
    id: "sku-1",
    goodsId: "g-1",
    code: "BIG",
    name: "大份",
    priceAdjust: 5,
    sortOrder: 1,
    status: "ENABLED",
    createdAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  };
}

function group(overrides: Partial<OptionGroup> = {}): OptionGroup {
  return {
    id: "grp-1",
    goodsId: "g-1",
    name: "辣度",
    selectMode: "SINGLE",
    required: true,
    sortOrder: 1,
    status: "ENABLED",
    createdAt: "2026-12-21T00:00:00.000Z",
    options: [
      {
        id: "opt-1",
        groupId: "grp-1",
        name: "微辣",
        priceAdjust: 0,
        sortOrder: 1,
        status: "ENABLED",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
      {
        id: "opt-2",
        groupId: "grp-1",
        name: "中辣",
        priceAdjust: 0,
        sortOrder: 2,
        status: "ENABLED",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
      {
        id: "opt-3",
        groupId: "grp-1",
        name: "停用辣",
        priceAdjust: 0,
        sortOrder: 3,
        status: "DISABLED",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

function storeGoods(overrides: Partial<StoreGoods> = {}): StoreGoods {
  return {
    id: "sg-1",
    storeId: "store-1",
    goodsId: "g-1",
    price: 28,
    status: "ON_SALE",
    priceOutOfRange: false,
    goods: {
      id: "g-1",
      code: "DISH",
      name: "招牌小炒",
      categoryId: "cat-1",
      description: null,
      imageUrl: null,
      pricingType: "FIXED",
      unit: "份",
      guidePrice: 28,
      minPrice: 20,
      maxPrice: 40,
      distributionScope: "ALL",
      status: "ENABLED",
      createdAt: "2026-12-21T00:00:00.000Z",
    },
    createdAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  };
}

function line(overrides: Partial<TakeoutLine> = {}): TakeoutLine {
  return {
    key: "sg-1||",
    storeGoodsId: "sg-1",
    goodsName: "招牌小炒",
    specText: "",
    unitPrice: 28,
    quantity: 1,
    ...overrides,
  };
}

describe("外带车组合键与合并", () => {
  it("同菜同规格同选项合并成一行，选项顺序无关", () => {
    expect(takeoutLineKey({ storeGoodsId: "a", skuId: "s", optionIds: ["y", "x"] })).toBe(
      takeoutLineKey({ storeGoodsId: "a", skuId: "s", optionIds: ["x", "y"] }),
    );
    expect(takeoutLineKey({ storeGoodsId: "a" })).not.toBe(
      takeoutLineKey({ storeGoodsId: "a", skuId: "s" }),
    );
    // 备注不同不能合并；空白/首尾空格归一后同样算同一条
    expect(takeoutLineKey({ storeGoodsId: "a", remark: "少辣" })).not.toBe(
      takeoutLineKey({ storeGoodsId: "a", remark: "少冰" }),
    );
    expect(takeoutLineKey({ storeGoodsId: "a", remark: " 少辣 " })).toBe(
      takeoutLineKey({ storeGoodsId: "a", remark: "少辣" }),
    );
    expect(takeoutLineKey({ storeGoodsId: "a", remark: "   " })).toBe(
      takeoutLineKey({ storeGoodsId: "a" }),
    );
  });

  it("normalizeItemRemark 去首尾空白并截断到 100 字", () => {
    expect(normalizeItemRemark("  少辣  ")).toBe("少辣");
    expect(normalizeItemRemark(null)).toBe("");
    expect(normalizeItemRemark("辣".repeat(120))).toHaveLength(100);
  });

  it("setLineRemark 改备注后重算 key，与已有同备注行合并；去备注恢复原行", () => {
    const base = line({ key: takeoutLineKey({ storeGoodsId: "sg-1" }), quantity: 1 });
    const withRemark = setLineRemark([base], base.key, " 少辣 ");
    expect(withRemark).toHaveLength(1);
    expect(withRemark[0]!.remark).toBe("少辣");
    expect(withRemark[0]!.key).toBe(takeoutLineKey({ storeGoodsId: "sg-1", remark: "少辣" }));

    // 另有一行同菜同备注（数量 2），把第一行备注改成一样 → 合并为数量 3
    const second = line({
      key: takeoutLineKey({ storeGoodsId: "sg-1", remark: "少辣" }),
      remark: "少辣",
      quantity: 2,
    });
    const merged = setLineRemark([base, second], base.key, "少辣");
    expect(merged).toHaveLength(1);
    expect(merged[0]!.quantity).toBe(3);

    // 改回空备注 → 回到无备注的 key
    const cleared = setLineRemark(withRemark, withRemark[0]!.key, "   ");
    expect(cleared[0]!.remark).toBeUndefined();
    expect(cleared[0]!.key).toBe(takeoutLineKey({ storeGoodsId: "sg-1" }));
  });

  it("addLine 合并同 key 数量，异 key 追加", () => {
    const merged = addLine([line({ quantity: 1 })], line({ quantity: 2 }));
    expect(merged).toHaveLength(1);
    expect(merged[0]!.quantity).toBe(3);

    const appended = addLine(merged, line({ key: "sg-2||", storeGoodsId: "sg-2", quantity: 1 }));
    expect(appended).toHaveLength(2);
  });

  it("changeQuantity 减到 0 即删除该行", () => {
    const lines = [line({ quantity: 1 }), line({ key: "sg-2||", storeGoodsId: "sg-2" })];
    const after = changeQuantity(lines, "sg-1||", -1);
    expect(after).toHaveLength(1);
    expect(after[0]!.storeGoodsId).toBe("sg-2");
    expect(changeQuantity(lines, "sg-1||", 1)[0]!.quantity).toBe(2);
  });

  it("cartSummary 汇总件数与金额，规避浮点误差", () => {
    const summary = cartSummary([
      line({ unitPrice: 0.1, quantity: 3 }),
      line({ key: "sg-2||", storeGoodsId: "sg-2", unitPrice: 12.35, quantity: 2 }),
    ]);
    expect(summary).toEqual({ count: 5, total: 25 });
  });
});

describe("外带单价与选项校验", () => {
  it("单价 = 门店售价 + 规格差价 + 所选选项差价", () => {
    const big = sku({ id: "sku-big", priceAdjust: 5 });
    const extra: OptionGroup = {
      ...group({ id: "grp-2", name: "加料", selectMode: "MULTIPLE", required: false }),
      options: [
        {
          id: "opt-egg",
          groupId: "grp-2",
          name: "加蛋",
          priceAdjust: 2,
          sortOrder: 1,
          status: "ENABLED",
          createdAt: "2026-12-21T00:00:00.000Z",
        },
      ],
    };
    const groups = enabledGroups([group(), extra]);
    expect(takeoutUnitPrice(28, big, groups, ["opt-1", "opt-egg"])).toBe(35);
    expect(takeoutUnitPrice(28, null, groups, [])).toBe(28);
  });

  it("只认 ENABLED 的规格/选项；停用项被过滤", () => {
    const skus = enabledSkus([
      sku({ id: "off", status: "DISABLED" }),
      sku({ id: "on", sortOrder: 2 }),
    ]);
    expect(skus.map((s) => s.id)).toEqual(["on"]);

    const groups = enabledGroups([group()]);
    expect(groups[0]!.options!.map((o) => o.id)).toEqual(["opt-1", "opt-2"]);
  });

  it("hasCustomization：有规格或有可用选项才算需要选", () => {
    expect(hasCustomization([], [])).toBe(false);
    expect(hasCustomization([sku()], [])).toBe(true);
    expect(hasCustomization([], enabledGroups([group()]))).toBe(true);
    expect(hasCustomization([], enabledGroups([group({ options: [] })]))).toBe(false);
  });

  it("selectionError：必选组必须选、单选组最多一项、可选组不选也行", () => {
    const required = enabledGroups([group()]);
    expect(selectionError(required, [])).toBe("请选择「辣度」");
    expect(selectionError(required, ["opt-1"])).toBeNull();
    expect(selectionError(required, ["opt-1", "opt-2"])).toBe("「辣度」只能选一项");

    const optional = enabledGroups([group({ required: false })]);
    expect(selectionError(optional, [])).toBeNull();
  });

  it("specText 拼出规格与选项摘要", () => {
    const groups = enabledGroups([group()]);
    expect(specText(sku(), groups, ["opt-1"])).toBe("大份 · 微辣");
    expect(specText(null, groups, [])).toBe("");
  });
});

describe("下单载荷与菜单过滤", () => {
  it("固定 TAKEOUT、不带 tableSessionId；备注为空不传", () => {
    const input = buildTakeoutOrderInput("store-1", [line({ quantity: 2 })]);
    expect(input).toEqual({
      storeId: "store-1",
      dineType: "TAKEOUT",
      items: [{ storeGoodsId: "sg-1", quantity: 2 }],
    });

    const withAll = buildTakeoutOrderInput(
      "store-1",
      [
        line({
          skuId: "sku-1",
          optionIds: ["opt-1"],
          quantity: 1,
        }),
      ],
      "  少辣  ",
    );
    expect(withAll).toEqual({
      storeId: "store-1",
      dineType: "TAKEOUT",
      items: [{ storeGoodsId: "sg-1", quantity: 1, skuId: "sku-1", optionIds: ["opt-1"] }],
      remark: "少辣",
    });

    // 单菜备注落到对应 item.remark；空白备注不传字段
    const perItem = buildTakeoutOrderInput("store-1", [
      line({ remark: "  不要香菜 " }),
      line({
        key: takeoutLineKey({ storeGoodsId: "sg-2", remark: "少冰" }),
        storeGoodsId: "sg-2",
        remark: "少冰",
      }),
      line({
        key: takeoutLineKey({ storeGoodsId: "sg-3" }),
        storeGoodsId: "sg-3",
        remark: "   ",
      }),
    ]);
    expect(perItem.items).toEqual([
      { storeGoodsId: "sg-1", quantity: 1, remark: "不要香菜" },
      { storeGoodsId: "sg-2", quantity: 1, remark: "少冰" },
      { storeGoodsId: "sg-3", quantity: 1 },
    ]);
  });

  it("待收款外带单按 dineType 过滤", () => {
    expect(isTakeoutOrder({ dineType: "TAKEOUT" })).toBe(true);
    expect(isTakeoutOrder({ dineType: "DINE_IN" })).toBe(false);
  });

  it("菜单只留在售固定价菜品：沽清、下架、称重都不做快单", () => {
    const soldOut = storeGoods({ id: "sg-out", status: "SOLD_OUT" });
    const offSale = storeGoods({ id: "sg-off", status: "OFF_SALE" });
    const weighted = storeGoods({
      id: "sg-weight",
      goods: { ...storeGoods().goods!, pricingType: "WEIGHTED" },
    });
    const ok = storeGoods({ id: "sg-ok" });
    expect(takeoutMenuables([soldOut, offSale, weighted, ok]).map((i) => i.id)).toEqual(["sg-ok"]);
  });
});

describe("外带菜单按分类树分组", () => {
  function category(overrides: Partial<Category> & Pick<Category, "id" | "name">): Category {
    return {
      code: overrides.id.toUpperCase(),
      parentId: null,
      sortOrder: 0,
      status: "ACTIVE",
      createdAt: "2026-12-22T00:00:00.000Z",
      ...overrides,
    };
  }

  it("按顶级祖先聚合（三级分类归到顶级），并按分类树顺序输出", () => {
    const categories: Category[] = [
      category({ id: "hot", name: "热菜", sortOrder: 1 }),
      category({ id: "hot-meat", name: "荤菜", parentId: "hot", sortOrder: 1 }),
      category({ id: "hot-beef", name: "牛肉", parentId: "hot-meat", sortOrder: 1 }),
      category({ id: "drink", name: "饮品", sortOrder: 2 }),
      category({ id: "empty", name: "空分类", sortOrder: 3 }),
    ];
    const beef = storeGoods({
      id: "sg-beef",
      goods: { ...storeGoods().goods!, categoryId: "hot-beef" },
    });
    const tea = storeGoods({
      id: "sg-tea",
      goods: { ...storeGoods().goods!, categoryId: "drink" },
    });
    const sections = groupTakeoutMenu([tea, beef], categories);
    expect(sections.map((s) => [s.id, s.title, s.items.map((i) => i.id)])).toEqual([
      ["hot", "热菜", ["sg-beef"]],
      ["drink", "饮品", ["sg-tea"]],
    ]);
  });

  it("categoryId 为空或不在树中归入末尾「未分类」，不丢菜也不造假分类", () => {
    const categories: Category[] = [category({ id: "hot", name: "热菜", sortOrder: 1 })];
    const noCat = storeGoods({
      id: "sg-none",
      goods: { ...storeGoods().goods!, categoryId: null },
    });
    const ghost = storeGoods({
      id: "sg-ghost",
      goods: { ...storeGoods().goods!, categoryId: "deleted-cat" },
    });
    const hot = storeGoods({
      id: "sg-hot",
      goods: { ...storeGoods().goods!, categoryId: "hot" },
    });
    const sections = groupTakeoutMenu([noCat, ghost, hot], categories);
    expect(sections.map((s) => [s.title, s.items.map((i) => i.id)])).toEqual([
      ["热菜", ["sg-hot"]],
      ["未分类", ["sg-none", "sg-ghost"]],
    ]);
  });

  it("分类树为空时全部归入「未分类」", () => {
    const sections = groupTakeoutMenu([storeGoods({ id: "sg-a" })], []);
    expect(sections).toEqual([{ id: "other", title: "未分类", items: [storeGoods({ id: "sg-a" })] }]);
  });
});

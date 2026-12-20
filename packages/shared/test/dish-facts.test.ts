/**
 * 菜品档案防幻觉测试：事实投影是 AI/顾客端唯一出口，必须守住四条底线。
 */
import { describe, expect, it } from "vitest";
import {
  DISH_ALLERGEN_UNKNOWN_TEXT,
  isDishFactsUsable,
  projectDishFacts,
  upsertDishProfileSchema,
  type DishProfile,
} from "../src/index.js";

function profile(overrides: Partial<DishProfile> = {}): DishProfile {
  const base = upsertDishProfileSchema.parse({});
  return {
    goodsId: "goods-1",
    ...base,
    maintainerId: null,
    reviewerId: null,
    reviewStatus: "PUBLISHED",
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("projectDishFacts 防幻觉底线", () => {
  it("草稿/待审/无档案一律不产出事实", () => {
    expect(projectDishFacts(null, "CONSUMER")).toBeNull();
    expect(projectDishFacts(undefined, "STAFF")).toBeNull();
    expect(projectDishFacts(profile({ reviewStatus: "DRAFT" }), "CONSUMER")).toBeNull();
    expect(projectDishFacts(profile({ reviewStatus: "PENDING" }), "CONSUMER")).toBeNull();
    expect(isDishFactsUsable(profile({ reviewStatus: "PENDING" }))).toBe(false);
    expect(isDishFactsUsable(profile())).toBe(true);
  });

  it("过敏原无条目时给未知占位，绝不出现'不含'", () => {
    const view = projectDishFacts(profile(), "CONSUMER")!;
    expect(view.allergens).toHaveLength(1);
    expect(view.allergens[0].state).toBe("UNKNOWN");
    expect(view.allergens[0].label).toBe(DISH_ALLERGEN_UNKNOWN_TEXT);
    expect(JSON.stringify(view)).not.toContain("不含");
  });

  it("未核验的过敏原条目也显示未知，不冒充已确认", () => {
    const view = projectDishFacts(
      profile({
        allergens: [{ name: "花生", state: "UNKNOWN", sourceKind: "UNKNOWN", sourceRef: null }],
      }),
      "CONSUMER",
    )!;
    expect(view.allergens[0].label).toBe(DISH_ALLERGEN_UNKNOWN_TEXT);
  });

  it("已发布的明确过敏原结论保留", () => {
    const view = projectDishFacts(
      profile({
        allergens: [{ name: "花生", state: "PRESENT", sourceKind: "SUPPLIER", sourceRef: "批次A" }],
      }),
      "CONSUMER",
    )!;
    expect(view.allergens[0].state).toBe("PRESENT");
    expect(view.allergens[0].label).toBe("含有");
  });

  it("内部配方只对 STAFF 可见，顾客端拿不到用量", () => {
    const p = profile({
      ingredients: [
        {
          name: "牛肉",
          standardQty: 200,
          unit: "g",
          optional: false,
          substitute: "鸡肉",
          sourceKind: "MANUAL",
          sourceRef: "配方v3",
        },
      ],
    });
    const consumer = projectDishFacts(p, "CONSUMER")!;
    expect(consumer.ingredients).toHaveLength(0);
    const staff = projectDishFacts(p, "STAFF")!;
    expect(staff.ingredients).toEqual([
      { name: "牛肉", standardQty: 200, unit: "g", optional: false, substitute: "鸡肉" },
    ]);
  });

  it("AI 草拟文案永不进入事实视图", () => {
    const p = profile({ aiDraftText: "这道菜绝对不含过敏原，非常安全！" });
    const view = projectDishFacts(p, "STAFF")!;
    expect(JSON.stringify(view)).not.toContain("绝对不含");
    expect(JSON.stringify(view)).not.toContain("非常安全");
    expect("aiDraftText" in view).toBe(false);
  });

  it("事实视图无价格/库存/营养数值字段，指向门店业务接口", () => {
    const view = projectDishFacts(profile(), "CONSUMER")!;
    expect(view.priceAndAvailabilitySource).toBe("STORE_BUSINESS_API");
    // 不存在携带实际数值的字段（标记字段 priceAndAvailabilitySource 只是指向业务接口的枚举，不含数值）
    const valueKeys = Object.keys(view).filter((k) => k !== "priceAndAvailabilitySource");
    for (const forbidden of ["price", "stock", "nutrition", "calorie", "quantity", "amount"]) {
      expect(valueKeys.some((k) => k.toLowerCase().includes(forbidden))).toBe(false);
    }
  });

  it("食安未知时明确标注待人工确认", () => {
    const view = projectDishFacts(profile({ foodSafetyStatus: "UNKNOWN" }), "CONSUMER")!;
    expect(view.foodSafetyLabel).toContain("未知");
    expect(view.foodSafetyLabel).toContain("人工确认");
  });
});

describe("upsertDishProfileSchema 约束", () => {
  it("过敏原结论不接受'绝对不含'枚举值", () => {
    expect(() =>
      upsertDishProfileSchema.parse({
        allergens: [{ name: "花生", state: "FREE", sourceKind: "MANUAL" }],
      }),
    ).toThrow();
  });

  it("来源类型不接受未知枚举", () => {
    expect(() => upsertDishProfileSchema.parse({ sourceKind: "AI_GUESS" })).toThrow();
  });
});

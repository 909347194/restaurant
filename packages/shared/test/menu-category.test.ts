import { describe, expect, it } from "vitest";
import {
  categoryPathNames,
  resolveTopCategoryId,
  topLevelCategories,
  type CategoryTreeNode,
} from "../src/logic/menu-category.js";

const tree: CategoryTreeNode[] = [
  { id: "hot", name: "热菜", parentId: null, sortOrder: 1 },
  { id: "sichuan", name: "川湘", parentId: "hot", sortOrder: 1 },
  { id: "spicy", name: "麻辣", parentId: "sichuan", sortOrder: 1 },
  { id: "staple", name: "主食", parentId: null, sortOrder: 2 },
];

describe("分类树统一工具", () => {
  it("求顶级祖先：多层、自身为顶级、空值、不存在、环 data 均安全", () => {
    expect(resolveTopCategoryId("spicy", tree)).toBe("hot");
    expect(resolveTopCategoryId("hot", tree)).toBe("hot");
    expect(resolveTopCategoryId(null, tree)).toBeNull();
    expect(resolveTopCategoryId("missing", tree)).toBeNull();
    const cyclic: CategoryTreeNode[] = [
      { id: "a", name: "A", parentId: "b", sortOrder: 1 },
      { id: "b", name: "B", parentId: "a", sortOrder: 2 },
    ];
    expect(() => resolveTopCategoryId("a", cyclic)).not.toThrow();
  });

  it("取顶级分类并保留输入顺序", () => {
    expect(topLevelCategories(tree).map((c) => c.id)).toEqual(["hot", "staple"]);
  });

  it("分类完整路径名称从顶级到自身", () => {
    expect(categoryPathNames("spicy", tree)).toEqual(["热菜", "川湘", "麻辣"]);
    expect(categoryPathNames("hot", tree)).toEqual(["热菜"]);
    expect(categoryPathNames("missing", tree)).toEqual([]);
  });
});

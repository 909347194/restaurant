/**
 * 分类树统一工具：三端（web-management / desktop-cashier / 顾客点餐端）共用同一套分类口径。
 * 分类唯一真相是 categories 邻接树 + goods.categoryId；旧文本分类列已移除。
 */

export interface CategoryTreeNode {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
}

/**
 * 沿 parentId 求顶级祖先 id。
 * - 防环、限制深度，避免异常数据导致死循环；
 * - categoryId 为空或不在树中返回 null（调用方归入「未分类 / 其他」）。
 */
export function resolveTopCategoryId(
  categoryId: string | null | undefined,
  categories: readonly CategoryTreeNode[],
): string | null {
  if (!categoryId) return null;
  const byId = new Map(categories.map((c) => [c.id, c]));
  let current = categoryId;
  for (let depth = 0; depth < 16; depth += 1) {
    const node = byId.get(current);
    if (!node) return null;
    const parentId = node.parentId;
    if (!parentId || parentId === current || !byId.has(parentId)) return current;
    current = parentId;
  }
  return current;
}

/** 取顶级分类（按传入顺序，通常是 sortOrder + createdAt 升序） */
export function topLevelCategories<T extends CategoryTreeNode>(categories: readonly T[]): T[] {
  const ids = new Set(categories.map((c) => c.id));
  return categories.filter((c) => !c.parentId || !ids.has(c.parentId));
}

/** 分类完整路径名称（从顶级到自身），供展示与面包屑 */
export function categoryPathNames(
  categoryId: string,
  categories: readonly CategoryTreeNode[],
): string[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const path: string[] = [];
  let current: string | null = categoryId;
  for (let depth = 0; depth < 16 && current; depth += 1) {
    const node = byId.get(current);
    if (!node) break;
    path.unshift(node.name);
    const parentId = node.parentId;
    current = parentId && parentId !== current && byId.has(parentId) ? parentId : null;
  }
  return path;
}

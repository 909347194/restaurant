/**
 * 点单购物车「会话级」持久化（sessionStorage）：
 * - 点单选菜过程中误刷新、渲染进程崩溃后被主进程重载，已选未落单的菜不丢；
 * - 按桌台会话（tableSessionId）分键，不同桌的购物车互不串；
 * - 只在当前窗口会话内有效（关窗即清），登出时统一清空——不能把上一位收银员/上一桌的购物车留给下一位。
 */
import type { CartLine } from "./cart";

const CART_STORAGE_PREFIX = "pos_cart:";

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** 结构校验：只接受字段完整的购物车行，损坏/旧版本数据直接丢弃而不是让页面崩 */
function isCartLine(value: unknown): value is CartLine {
  if (!value || typeof value !== "object") return false;
  const line = value as Record<string, unknown>;
  return (
    typeof line.key === "string" &&
    typeof line.storeGoodsId === "string" &&
    typeof line.goodsName === "string" &&
    typeof line.unit === "string" &&
    (line.pricingType === "FIXED" || line.pricingType === "WEIGHTED") &&
    typeof line.basePrice === "number" &&
    (line.skuId === null || typeof line.skuId === "string") &&
    (line.skuName === null || typeof line.skuName === "string") &&
    Array.isArray(line.optionIds) &&
    Array.isArray(line.optionNames) &&
    typeof line.priceAdjust === "number" &&
    typeof line.qty === "number" &&
    typeof line.weight === "number" &&
    typeof line.remark === "string"
  );
}

export function loadCart(sessionId: string): CartLine[] {
  if (!sessionId) return [];
  const raw = storage()?.getItem(CART_STORAGE_PREFIX + sessionId);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isCartLine) : [];
  } catch {
    return [];
  }
}

export function saveCart(sessionId: string, lines: CartLine[]): void {
  const store = storage();
  if (!store || !sessionId) return;
  try {
    if (lines.length === 0) store.removeItem(CART_STORAGE_PREFIX + sessionId);
    else store.setItem(CART_STORAGE_PREFIX + sessionId, JSON.stringify(lines));
  } catch {
    // 存储满或被禁用时降级为仅内存
  }
}

/** 清空本窗口全部桌台购物车（登出/会话失效时调用） */
export function clearAllCarts(): void {
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key?.startsWith(CART_STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    // ignore
  }
}
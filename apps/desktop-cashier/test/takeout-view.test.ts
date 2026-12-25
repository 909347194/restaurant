import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 阶段 2：收银台外带/快单（不挂桌会话的 TAKEOUT 单）。
 * 关键口径：
 * - 建单走与堂食同一条 POST /orders（dineType=TAKEOUT，不传 tableSessionId），幂等键用 takeout: 命名空间；
 * - 收款复用结账页 PayDialog（同一条收款链路：结账单/后厨单/KDS/库存扣减）；
 * - 总部只读账号沿用 oversightOnly 说明与拦截（超管不在收银台收款）；
 * - 已收款待取可整单标记/撤销已上（订单级 PATCH /orders/:id/served-items，仅 TAKEOUT 单可用）。
 */
function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${relativePath}`, import.meta.url)), "utf8");
}

describe("收银台外带/快单：路由与入口", () => {
  it("路由表注册 takeout 页且不设功能权限码（只读账号也能进入看外带单）", () => {
    const src = readSource("router/routes.ts");
    expect(src).toContain('path: "takeout"');
    expect(src).toContain('name: "takeout"');
    expect(src).toContain("modules/order/views/TakeoutView.vue");
    const block = src.slice(src.indexOf('path: "takeout"'), src.indexOf('path: "sessions/:id/order"'));
    expect(block).toContain('title: "外带"');
    expect(block).not.toContain("permissions:");
    expect(block).not.toContain("hidden");
  });

  it("侧边导航给外带配 ShoppingBag 图标", () => {
    const src = readSource("layouts/PosLayout.vue");
    expect(src).toContain("ShoppingBag");
    expect(src).toContain("takeout: ShoppingBag");
  });
});

describe("外带页：建单 / 收款 / 只读监管 / 上菜标记", () => {
  const src = readSource("modules/order/views/TakeoutView.vue");

  it("建单是 TAKEOUT 且不挂桌会话，幂等键走 takeout: 命名空间", () => {
    expect(src).toContain('dineType: "TAKEOUT" as const');
    const payload = src.slice(src.indexOf("const payload = {"), src.indexOf("const order = await orderApi.create"));
    expect(payload).not.toContain("tableSessionId");
    expect(src).toContain("takeout:${raw}");
    expect(src).toContain("toCreateOrderItems(cart.value)");
  });

  it("收款复用结账页同一收款弹窗（同一收款链路）", () => {
    expect(src).toContain('import PayDialog from "@/modules/checkout/components/PayDialog.vue"');
    expect(src).toContain('<PayDialog v-model:open="payOpen" :order="payTarget" @paid="onPaid" />');
  });

  it("总部只读账号：横幅说明 + 点菜/落单/收款/取消均给出原因", () => {
    expect(src).toContain("usePosAccess()");
    expect(src).toContain('v-if="oversightOnly"');
    expect(src).toContain("if (oversightOnly.value)");
    expect(src).toContain("POS_OVERSIGHT_HINT");
    expect(src).toContain("POS_CASHIER_DENIED_HINT");
    expect(src).toContain("POS_FLOOR_DENIED_HINT");
    expect(src).toContain(':title="canCashier ? \'\' : oversightOnly ? POS_OVERSIGHT_HINT : POS_CASHIER_DENIED_HINT"');
  });

  it("待收款单可整单取消（原因留痕）", () => {
    expect(src).toContain('orderApi.updateStatus(order.id, { status: "CANCELLED", reason })');
    expect(src).toContain("reason.length < 2");
    expect(src).toContain("ConfirmDialog");
  });

  it("已收款待取：展开明细并整单标记已上 / 撤销（订单级 served-items）", () => {
    expect(src).toContain("orderApi.setServedItems(order.id, { itemIds: ids, served })");
    expect(src).toContain("orderApi.detail(order.id)");
    expect(src).toContain("servingOrders");
    expect(src).toContain('o.status === "PAID" || o.status === "PREPARING"');
  });

  it("购物车独立持久化键 takeout（不与桌台会话 uuid 键冲突）", () => {
    expect(src).toContain('const CART_KEY = "takeout"');
    expect(src).toContain("loadCart(CART_KEY)");
    expect(src).toContain("saveCart(CART_KEY, lines)");
  });
});

describe("订单接口：补订单级上菜标记", () => {
  it("desktop order.api 暴露 setServedItems → PATCH /orders/:id/served-items", () => {
    const src = readSource("modules/order/api/order.api.ts");
    expect(src).toContain("SetServedItemsInput");
    expect(src).toContain("setServedItems: (orderId: string, input: SetServedItemsInput)");
    expect(src).toContain("http.patch<Order>(`/orders/${orderId}/served-items`, input)");
  });
});
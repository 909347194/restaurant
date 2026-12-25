import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 阶段 3：收银台订单检索与补打（含已清台桌的订单）。
 * 关键口径：
 * - 新增「订单」导航页：默认今日、可切近 7 天；时间范围按本机自然日换算成时刻传 createdFrom/createdTo，
 *   服务端分页过滤；可按类型 / 状态 / 单号桌号关键字筛；
 * - 详情看商品快照、金额、支付方式（实收/找零/收款人/时间）、售后记录；
 * - 补打走订单接口 POST /orders/:id/reprint-ticket（收银写权限），票面标注「补打」且不开钱箱；
 *   未收款单只给预结单（POST /orders/:id/precheck-print），已收款单可重打结账单，未取消单可重打后厨单；
 * - 总部只读账号沿用 oversightOnly：可检索可看，补打/预结单给原因拦截。
 */
function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${relativePath}`, import.meta.url)), "utf8");
}

describe("订单检索：路由与入口", () => {
  it("路由表注册 orders 页，标题「订单」，不设功能权限码（只读账号也能检索）", () => {
    const src = readSource("router/routes.ts");
    expect(src).toContain('path: "orders"');
    expect(src).toContain('name: "orders"');
    expect(src).toContain("modules/order/views/OrderHistoryView.vue");
    const block = src.slice(src.indexOf('path: "orders"'), src.indexOf('path: "sessions/:id/order"'));
    expect(block).toContain('title: "订单"');
    expect(block).not.toContain("permissions:");
    expect(block).not.toContain("hidden");
  });

  it("侧边导航给订单配 ReceiptText 图标", () => {
    const src = readSource("layouts/PosLayout.vue");
    expect(src).toContain("ReceiptText");
    expect(src).toContain("orders: ReceiptText");
  });
});

describe("订单页：检索 / 详情 / 补打", () => {
  const src = readSource("modules/order/views/OrderHistoryView.vue");

  it("默认今日、可切近 7 天，时间范围以 createdFrom/createdTo 交给服务端分页过滤", () => {
    expect(src).toContain('const range = ref<"today" | "week">("today")');
    expect(src).toContain("近 7 天");
    expect(src).toContain("createdFrom: rangeFrom.value.toISOString()");
    expect(src).toContain("createdTo: rangeTo.value.toISOString()");
    expect(src).toContain("pageSize: PAGE_SIZE");
  });

  it("可按类型（堂食/外带）、状态、关键字（单号/桌号）筛选并分页", () => {
    expect(src).toContain("dineType: dineType.value");
    expect(src).toContain("status: statusFilter.value");
    expect(src).toContain("keyword: keyword.value");
    expect(src).toContain("ORDER_STATUSES");
    expect(src).toContain("上一页");
    expect(src).toContain("下一页");
  });

  it("详情展示商品明细、金额、支付方式/实收找零/收款人、售后记录与净额", () => {
    expect(src).toContain("orderApi.detail(selectedId.value as string)");
    expect(src).toContain("PAYMENT_METHOD_LABELS[detail.paymentMethod]");
    expect(src).toContain("detail.receivedAmount");
    expect(src).toContain("detail.paidByName");
    expect(src).toContain("detailAdjustments");
    expect(src).toContain("orderNetAmount(detail)");
    expect(src).toContain("ORDER_ADJUSTMENT_TYPE_LABELS[adj.type]");
  });

  it("补打受收银写权限约束：只读账号给原因（横幅 + toast + 按钮 title），不静默置灰", () => {
    expect(src).toContain("usePosAccess()");
    expect(src).toContain('v-if="oversightOnly"');
    expect(src).toContain("if (oversightOnly.value)");
    expect(src).toContain("POS_OVERSIGHT_HINT");
    expect(src).toContain("POS_CASHIER_DENIED_HINT");
    expect(src).toContain(":disabled=\"!canCashier || reprintKind !== null\"");
    expect(src).toContain(":title=\"canCashier ? ");
  });

  it("补打走订单级 reprint-ticket，预结单沿用 precheckPrint；未收款只给预结单 + 后厨单，已收款才给结账单", () => {
    expect(src).toContain("orderApi.reprintTicket(order.id, { type: kind })");
    expect(src).toContain("orderApi.precheckPrint(order.id)");
    expect(src).toContain("v-if=\"detail.status === 'CREATED'\"");
    expect(src).toContain("v-if=\"canReprintReceipt(detail)\"");
    expect(src).toContain("v-if=\"canReprintKitchen(detail)\"");
    expect(src).toContain("Boolean(order.paidAt) && order.status !== \"CANCELLED\" && order.status !== \"CREATED\"");
    expect(src).toContain("return order.status !== \"CANCELLED\"");
  });
});

describe("订单接口：补打", () => {
  it("desktop order.api 暴露 reprintTicket → POST /orders/:id/reprint-ticket", () => {
    const src = readSource("modules/order/api/order.api.ts");
    expect(src).toContain("ReprintOrderTicketInput");
    expect(src).toContain("reprintTicket: (orderId: string, input: ReprintOrderTicketInput)");
    expect(src).toContain("http.post<{ taskNo: string }>(`/orders/${orderId}/reprint-ticket`, input)");
  });
});

describe("打印模板：补打标注", () => {
  it("结账单/后厨单模板按 isReprint 输出「（补打）」", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../electron/print-bridge/templates.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toContain('data.isReprint === true ? "结 账 单（补打）" : "结 账 单"');
    expect(src).toContain('data.isReprint === true ? "后 厨 单（补打）" : "后 厨 单"');
  });
});
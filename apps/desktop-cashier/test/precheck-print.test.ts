import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "../src", p), "utf8");

describe("收款页：未收款订单打印预结单", () => {
  const view = read("modules/checkout/views/CheckoutView.vue");
  const api = read("modules/order/api/order.api.ts");

  it("订单接口提供预结单入口，走 /orders/:id/precheck-print", () => {
    expect(api).toContain("precheckPrint: (orderId: string)");
    expect(api).toContain("`/orders/${orderId}/precheck-print`");
  });

  it("仅未收款订单显示按钮、受收银写权限约束、打印中防连点", () => {
    expect(view).toContain("打印预结单");
    expect(view).toContain("v-if=\"canAdjust\"");
    expect(view).toContain(":disabled=\"precheckPrintingId === order.id\"");
    expect(view).toContain("printPrecheck(order)");
    expect(view).toContain("预结单已发送到前台小票机");
    expect(view).toContain("不收款、不打开钱箱");
  });
});

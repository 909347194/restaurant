import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 收银台审查回归守卫（源码级断言，不依赖渲染环境）：
 * - 整单退款 / 免单走同一弹窗组件，点单页与收款页不再各写一份表单（点单页旧实现缺复核人字段，后端必拒）；
 * - 资金弹窗的提交锁、Enter 键与免单金额锁定只有一处口径；
 * - 桌图切店/区域消失后自动回「全部」，停用桌台不成单开台；
 * - 日结详情打开即有标题与加载态（首个请求 pending 时不渲染空白弹窗）。
 */
function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${relativePath}`, import.meta.url)), "utf8");
}

describe("收银台审查回归守卫", () => {
  const orderView = readSource("modules/order/views/OrderView.vue");
  const checkoutView = readSource("modules/checkout/views/CheckoutView.vue");
  const fundDialog = readSource("modules/order/components/FundAdjustDialog.vue");
  const itemOps = readSource("modules/order/order-item-ops.ts");
  const tableMap = readSource("modules/session/views/TableMapView.vue");
  const settlement = readSource("modules/settlement/views/ManagerSettlementView.vue");

  it("点单页与收款页共用 FundAdjustDialog，不再内联退款/免单表单", () => {
    for (const view of [orderView, checkoutView]) {
      expect(view).toContain("<FundAdjustDialog");
      expect(view).toContain('@confirm="confirmFund"');
      expect(view).not.toContain('v-model="refundReason"');
      expect(view).not.toContain('v-model.number="refundAmount"');
    }
  });

  it("资金弹窗必填复核人工号与资金 PIN，且免单金额锁定、提交中防连点", () => {
    expect(fundDialog).toContain("复核人工号");
    expect(fundDialog).toContain("复核人资金 PIN");
    expect(fundDialog).toContain(':disabled="props.submitting || props.compMode"');
    expect(fundDialog).toContain(':loading="props.submitting"');
    // 任一输入框回车都走同一个 submit()，避免免单模式下误触发退款提交
    expect(fundDialog).not.toContain("confirmRefund");
    expect(fundDialog).not.toContain("confirmComp");
    expect(fundDialog.match(/@keydown\.enter\.prevent="submit"/g)?.length).toBe(4);
  });

  it("confirmFund 统一按 compMode 决定 DISCOUNT/REFUND，且只有一个提交锁", () => {
    expect(itemOps).toContain('type: comp ? "DISCOUNT" : "REFUND"');
    expect(itemOps).toContain("refundSubmitting.value = true");
    expect(itemOps).not.toContain("reviewBusy");
    expect(itemOps).not.toContain("function confirmComp");
  });

  it("桌图切换门店/区域失效时自动回到「全部」，停用桌台不开台", () => {
    expect(tableMap).toContain("watch(storeId");
    expect(tableMap).toContain('zoneFilter.value = "全部"');
    expect(tableMap).toContain('card.table.status === "DISABLED"');
  });

  it("日结详情弹窗首开不再被 detailData 条件挡住加载态", () => {
    expect(settlement).not.toContain('v-if="detailData || detailError"');
    expect(settlement).toContain("detailPending");
  });

  describe("设置页打印机绑定关联云端设备", () => {
    const settings = readSource("modules/settings/views/SettingsView.vue");
    const printApi = readSource("modules/print/api/print.api.ts");

    it("云端设备列表按当前门店只读加载，无权限/失败静默降级手填", () => {
      expect(printApi).toContain("printers: (params");
      expect(printApi).toContain('"/print/printers"');
      expect(settings).toContain("PERMISSIONS.PRINT_MANAGE");
      expect(settings).toContain('cloudPrintersState.value = "unavailable"');
      expect(settings).toContain('list="cloud-printers-datalist"');
      expect(settings).toContain("云端设备列表未加载");
    });

    it("云端列表已加载时保存校验编码存在且启用", () => {
      expect(settings).toContain("不在本店云端打印设备列表中");
      expect(settings).toContain("尚未在管理后台配置云端打印设备");
      expect(settings).toContain("已停用，请到管理后台启用或改绑其他设备");
      expect(settings).toContain("onCodePicked(printer)");
    });
  });
});

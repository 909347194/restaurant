/**
 * 全局门店上下文：单元测试 + 静态回归断言。
 *
 * 设计口径（综合处理，不一刀切）：
 * - 门店运营类页面（订单/库存/采购/日结/打印/售后调整 + 门店菜品/桌台/交班）读同一个「当前门店」；
 * - 经营统计/审计类页面（销售报表/资金日报/成本分析/薪资核算/发薪名册/操作日志）默认全部门店汇总，
 *   不接上下文，页面内下拉只做临时下钻；
 * - 单店账号没有可选项，各页不展示门店选择器；顶栏只显示店名。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveVisibleStoreId } from "@/modules/store/store-context";
import { buildRouteMetaIndex } from "@/router/useCanVisit";
import { routes } from "@/router/routes";

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");
}

const OPERATIONAL_PAGES = [
  "modules/order/views/OrderView.vue",
  "modules/stock/views/InventoryView.vue",
  "modules/stock/views/PurchaseView.vue",
  "modules/settlement/views/SettlementsView.vue",
  "modules/print/views/PrintersView.vue",
  "modules/print/views/PrintTasksView.vue",
  "modules/finance/views/AdjustmentView.vue",
];

const REQUIRED_STORE_PAGES = [
  "modules/store/views/StoreMenuView.vue",
  "modules/store/views/TableManageView.vue",
  "modules/cash-shift/views/ShiftRecordsView.vue",
];

const STAT_PAGES = [
  "modules/report/views/ReportView.vue",
  "modules/report/views/FundsDailyView.vue",
  "modules/report/views/CostView.vue",
  "modules/finance/views/PayrollView.vue",
  "modules/finance/views/PayrollRosterView.vue",
  "modules/operation-log/views/OperationLogView.vue",
];

describe("resolveVisibleStoreId：记住/链接带入的门店越界回退全部门店", () => {
  const list = [{ id: "s1" }, { id: "s2" }];

  it("在范围内保留", () => {
    expect(resolveVisibleStoreId("s2", list)).toBe("s2");
  });
  it("不在范围内（换账号/门店划走）回退全部门店", () => {
    expect(resolveVisibleStoreId("s9", list)).toBe("");
    expect(resolveVisibleStoreId("s9", [])).toBe("");
  });
  it("原本就是全部门店", () => {
    expect(resolveVisibleStoreId("", list)).toBe("");
  });
});

describe("静态回归：顶栏切换器 + 运营页跟随 + 统计页独立", () => {
  it("顶栏有「当前门店」切换器：多店可选、单店只显示店名", () => {
    const layout = src("layouts/AdminLayout.vue");
    expect(layout).toMatch(/useStoreContext\(\)/);
    expect(layout).toContain("当前门店");
    expect(layout).toMatch(
      /<label[^>]*v-if="isCrossStore"[\s\S]*?<select[\s\S]*?v-model="storeId"/,
    );
    expect(layout).toMatch(/storeList\.length === 1/);
    // 单店型页面上顶栏不提供「全部门店」选项（避免选了又被迫弹回第一家）
    expect(layout).toMatch(/v-if="!route\.meta\.requireStore"[^>]*>全部门店</);
  });

  it("路由表：单店型页面标注 requireStore，运营/统计类页面不标", () => {
    const index = buildRouteMetaIndex(routes);
    for (const name of ["store-menu", "store-tables", "finance-shifts"]) {
      expect(index.get(name)?.requireStore, name).toBe(true);
    }
    for (const name of [
      "orders",
      "stock-inventories",
      "stock-purchases",
      "finance-settlements",
      "print-printers",
      "print-tasks",
      "finance-adjustments",
      "report-sales",
      "funds-daily",
      "report-cost",
      "finance-payroll",
      "finance-payroll-roster",
      "finance-operation-logs",
    ]) {
      expect(index.get(name)?.requireStore, name).not.toBe(true);
    }
  });

  it("运营类页面全部读全局上下文，不再各自持有本地门店筛选", () => {
    for (const f of OPERATIONAL_PAGES) {
      const text = src(f);
      expect(text, f).toMatch(/useStoreContext\(\)/);
      expect(text, f).toMatch(/storeId: storeId\.value \|\| undefined/);
      expect(text, f).not.toMatch(/const filterStoreId = ref/);
      expect(text, f).not.toMatch(/useQuery\(\{ queryKey: \['stores'\]/);
      expect(text, f).toMatch(/v-if="isCrossStore"/);
      expect(text, f).toMatch(/v-model="storeId"/);
      expect(text, f).toContain('aria-label="门店"');
    }
  });

  it("写弹窗/写动作的默认门店跟随当前门店，而不是无条件第一家", () => {
    expect(src("modules/stock/views/PurchaseView.vue")).toMatch(
      /createStoreId\.value = storeId\.value \|\| storeList\.value\[0\]\?\.id/,
    );
    expect(src("modules/settlement/views/SettlementsView.vue")).toMatch(
      /lockStoreId\.value = storeId\.value \|\| storeList\.value\[0\]\?\.id/,
    );
    expect(src("modules/print/views/PrintersView.vue")).toMatch(
      /storeId: storeId\.value \|\| storeList\.value\[0\]\?\.id/,
    );
  });

  it("单店型页面（门店菜品/桌台/交班）requireStore：上下文为全部门店时落到第一家并同步", () => {
    for (const f of REQUIRED_STORE_PAGES) {
      const text = src(f);
      expect(text, f).toMatch(/useStoreContext\(\{ requireStore: true \}\)/);
      expect(text, f).toMatch(/v-if="isCrossStore"/);
      expect(text, f).toMatch(/v-model="storeId"/);
    }
  });

  it("统计/审计类页面保持默认全部门店汇总，不接全局上下文；单店账号隐藏选择器", () => {
    for (const f of STAT_PAGES) {
      const text = src(f);
      expect(text, f).not.toContain("useStoreContext");
      expect(text, f).toMatch(/isCrossStore = computed\(\(\) => storeList\.value\.length > 1\)/);
      expect(text, f).toMatch(/v-if="isCrossStore"/);
    }
  });

  it("退出登录清掉记住的门店", () => {
    expect(src("modules/auth/stores/auth.store.ts")).toContain("resetStoreContext()");
  });
});

<script setup lang="ts">
/**
 * 财务工作台：跨店视角——今日营业额/净销售额、近 30 天趋势、真实食材成本与在职月薪合计。
 * 成本指标取自 API 聚合的库存业务事件（采购/销售/退菜流水），前端不自行拼成本；无数据显示占位。
 * 仅财务角色挂载（超管优先渲染 SuperAdminWorkbench），接口均为财务可读。
 */
import { computed } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { Card, CardContent, CardHeader, CardTitle } from "@restaurant/ui";
import EChart from "@/shared/charts/EChart.vue";
import { trendOption } from "@/shared/charts/options";
import { lastNDaysISO, todayISO } from "@/shared/utils/date";
import MetricCard from "../components/MetricCard.vue";
import HqInsights from "../components/HqInsights.vue";
import ShortcutGrid, { type Shortcut } from "../components/ShortcutGrid.vue";
import { useCanVisit } from "@/router/useCanVisit";
import { financeApi } from "@/modules/finance/api/finance.api";
import { reportApi } from "@/modules/report/api/report.api";

const today = todayISO();
const last30 = lastNDaysISO(30);

const { data: todayReport, isError: todayError } = useQuery({
  queryKey: ["dashboard-finance-today", today],
  queryFn: () => reportApi.sales({ startDate: today, endDate: today, granularity: "DAY" }),
});
const { data: payroll } = useQuery({
  queryKey: ["dashboard-payroll"],
  queryFn: () => financeApi.payroll(),
});
const { data: trendReport } = useQuery({
  queryKey: ["dashboard-finance-trend", last30, today],
  queryFn: () => reportApi.sales({ startDate: last30, endDate: today, granularity: "DAY" }),
});
const { data: costReport } = useQuery({
  queryKey: ["dashboard-finance-cost", last30, today],
  queryFn: () => reportApi.cost({ startDate: last30, endDate: today }),
});

const money = (n: number) => `¥${n.toFixed(2)}`;
const num = (n: number) => n.toLocaleString("zh-CN");
const trendOpt = computed(() => trendOption(trendReport.value?.trend ?? []));

const shortcuts: Shortcut[] = [
  { name: "report-sales", title: "销售报表", desc: "原始销售额与净销售额" },
  { name: "funds-daily", title: "资金日报", desc: "跨店按日净额与售后调整汇总" },
  { name: "finance-settlements", title: "日结单", desc: "按门店与日期的锁定/反结与当日汇总" },
  { name: "finance-adjustments", title: "售后调整", desc: "退款、退菜与折扣登记" },
  { name: "finance-payroll", title: "薪资核算", desc: "在职员工月薪汇总" },
  { name: "finance-payroll-roster", title: "发薪名册", desc: "在职员工联系方式与发薪信息（隐私）" },
  { name: "report-cost", title: "成本分析", desc: "真实食材成本、毛利与成本率" },
  { name: "orders", title: "订单管理", desc: "已收款订单查询与收款审计（店外只读）" },
];
/** 快捷入口按路由准入过滤（与守卫、菜单同一函数）：被收回/授予的页面同步增删 */
const canVisit = useCanVisit();
const visibleShortcuts = computed(() => shortcuts.filter((s) => canVisit(s.name)));
/** 指标卡下钻同样按准入过滤：无权限的目标不跳转（避免点进 403） */
const target = (name: string) => (canVisit(name) ? name : undefined);
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">财务工作台</h2>
      <p class="text-xs text-muted-foreground">跨店经营与人力成本快照 · 数据覆盖全部门店</p>
    </div>

    <p
      v-if="todayError"
      class="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-800"
    >
      今日经营数据加载失败，下方「今日营业额 / 今日净销售额 / 今日客单价」可能不是最新值，请稍后刷新重试。
    </p>

    <div class="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
      <MetricCard
        label="今日营业额"
        :value="money(todayReport?.summary.totalAmount ?? 0)"
        hint="原始销售额"
        :to="target('report-sales')"
      />
      <MetricCard
        label="今日净销售额"
        :value="money(todayReport?.summary.netAmount ?? 0)"
        :hint="`退折 ${money((todayReport?.summary.refundAmount ?? 0) + (todayReport?.summary.discountAmount ?? 0))}`"
        :to="target('finance-adjustments')"
      />
      <MetricCard
        label="今日客单价"
        :value="money(todayReport?.summary.averageOrderAmount ?? 0)"
        :to="target('report-sales')"
      />
      <MetricCard
        label="在职员工"
        :value="num(payroll?.totalEmployees ?? 0)"
        :to="target('finance-payroll')"
      />
      <MetricCard
        label="在职月薪合计"
        :value="money(payroll?.totalMonthlySalary ?? 0)"
        :to="target('finance-payroll')"
      />
    </div>

    <HqInsights :today-report="todayReport" :trend-report="trendReport" />

    <Card>
      <CardHeader class="pb-2">
        <div class="flex items-center justify-between">
          <CardTitle class="text-sm">近 30 天全店销售额趋势</CardTitle>
          <button
            class="text-xs text-primary hover:underline"
            @click="$router.push({ name: 'report-sales' })"
          >
            查看报表 →
          </button>
        </div>
      </CardHeader>
      <CardContent>
        <div v-if="trendReport?.trend.length"><EChart :option="trendOpt" :height="280" /></div>
        <div v-else class="py-20 text-center text-sm text-muted-foreground">暂无数据</div>
      </CardContent>
    </Card>

    <Card>
      <CardHeader class="pb-1">
        <div class="flex items-center justify-between">
          <CardTitle class="text-sm"
            >成本与毛利
            <span class="text-xs font-normal text-muted-foreground"
              >近 30 天 · 按北京自然日</span
            ></CardTitle
          >
          <button
            class="text-xs text-primary hover:underline"
            @click="$router.push({ name: 'report-cost' })"
          >
            查看成本分析 →
          </button>
        </div>
      </CardHeader>
      <CardContent>
        <div v-if="costReport" class="grid gap-2 sm:grid-cols-4">
          <div>
            <p class="text-xs text-muted-foreground">净销售额</p>
            <p class="text-lg font-semibold">{{ money(costReport.summary.netAmount) }}</p>
          </div>
          <div>
            <p class="text-xs text-muted-foreground">食材成本</p>
            <p class="text-lg font-semibold">{{ money(costReport.summary.goodsCost) }}</p>
          </div>
          <div>
            <p class="text-xs text-muted-foreground">毛利</p>
            <p class="text-lg font-semibold text-primary">
              {{ money(costReport.summary.grossProfit) }}
            </p>
          </div>
          <div>
            <p class="text-xs text-muted-foreground">成本率</p>
            <p class="text-lg font-semibold">{{ costReport.summary.costRate.toFixed(2) }}%</p>
          </div>
        </div>
        <p v-else class="text-xs text-muted-foreground">
          该时段暂无成本数据（需先有采购入库与销售流水）。
        </p>
      </CardContent>
    </Card>

    <div>
      <h3 class="mb-2 text-sm font-medium">常用入口</h3>
      <ShortcutGrid :items="visibleShortcuts" />
    </div>
  </section>
</template>

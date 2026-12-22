<script setup lang="ts">
/** 薪资核算：财务/超管只读，按门店汇总在职员工月薪；敏感字段（银行卡）不展示、不导出。 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { Card, CardContent, CardHeader, CardTitle } from '@restaurant/ui'
import { Button } from '@restaurant/ui'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@restaurant/ui'
import { exportExcel } from '@/shared/utils/export-excel'
import { todayISO } from '@/shared/utils/date'
import { storeApi } from '@/modules/store/api/store.api'
import { financeApi } from '../api/finance.api'

/** 经营统计口径：默认按数据范围「全部门店」汇总（不跟随顶栏「当前门店」的作业上下文），
 * 本页下拉只做临时下钻；单店账号无需选择，选择器隐藏。 */
const storeId = ref<string>('')
const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const isCrossStore = computed(() => storeList.value.length > 1)

const { data: report, isPending, isError, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['payroll-report', storeId.value]),
  queryFn: () => financeApi.payroll(storeId.value ? { storeId: storeId.value } : {}),
})
const data = computed(() => report.value ?? null)
const money = (n: number) => `¥${n.toFixed(2)}`
const num = (n: number) => n.toLocaleString('zh-CN')

async function onExport() {
  const d = data.value
  if (!d) return
  await exportExcel(`薪资核算_${todayISO()}.xlsx`, [
    {
      name: '门店汇总',
      headers: ['门店', '在职人数', '月薪合计'],
      rows: d.byStore.map((s) => ({ 门店: s.storeName, 在职人数: s.employeeCount, 月薪合计: s.monthlySalaryTotal })),
    },
    {
      name: '员工明细',
      headers: ['工号', '姓名', '门店', '月薪'],
      rows: d.employees.map((e) => ({ 工号: e.employeeNo, 姓名: e.name, 门店: e.storeName, 月薪: e.monthlySalary })),
    },
  ])
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">薪资核算</h2>
        <p class="text-xs text-muted-foreground">仅统计在职员工月薪；银行卡等敏感字段不在本页展示或导出。</p>
      </div>
      <div class="flex items-center gap-2">
        <Button variant="outline" size="sm" :disabled="isFetching" @click="refetch()">{{ isFetching ? '刷新中…' : '刷新' }}</Button>
        <Button size="sm" :disabled="!data" @click="onExport">导出 Excel</Button>
      </div>
    </div>

    <div v-if="isCrossStore" class="flex items-center gap-2 text-sm">
      <label class="text-muted-foreground">门店</label>
      <select v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店筛选">
        <option value="">全部门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
    </div>

    <div v-if="isPending" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground">加载中…</div>
    <div v-else-if="isError" class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive">加载失败</div>
    <template v-else-if="data">
      <div class="grid gap-3 md:grid-cols-2">
        <Card>
          <CardHeader class="pb-2"><CardTitle class="text-xs text-muted-foreground">在职员工</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ num(data.totalEmployees) }}</p></CardContent>
        </Card>
        <Card>
          <CardHeader class="pb-2"><CardTitle class="text-xs text-muted-foreground">月薪合计</CardTitle></CardHeader>
          <CardContent><p class="text-2xl font-semibold">{{ money(data.totalMonthlySalary) }}</p></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">门店汇总</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>门店</TableHead>
                <TableHead class="text-right">在职人数</TableHead>
                <TableHead class="text-right">月薪合计</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-if="data.byStore.length === 0">
                <TableCell colspan="3" class="text-center text-muted-foreground">暂无在职员工</TableCell>
              </TableRow>
              <TableRow v-for="s in data.byStore" :key="s.storeId">
                <TableCell>{{ s.storeName }}</TableCell>
                <TableCell class="text-right">{{ num(s.employeeCount) }}</TableCell>
                <TableCell class="text-right font-medium">{{ money(s.monthlySalaryTotal) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-2"><CardTitle class="text-sm">员工明细</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>工号</TableHead>
                <TableHead>姓名</TableHead>
                <TableHead>门店</TableHead>
                <TableHead class="text-right">月薪</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="e in data.employees" :key="e.employeeId">
                <TableCell class="font-mono text-xs">{{ e.employeeNo }}</TableCell>
                <TableCell>{{ e.name }}</TableCell>
                <TableCell>{{ e.storeName }}</TableCell>
                <TableCell class="text-right">{{ money(e.monthlySalary) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </template>
  </section>
</template>

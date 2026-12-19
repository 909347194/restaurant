<script setup lang="ts">
/**
 * 权限矩阵（只读）：把 shared 的 PAGE_ACCESS / PAGE_VISIBILITY / POS_ACCESS 三套静态矩阵
 * 以「能力 × 角色」勾选表的形式呈现，口径单一来源，本页不做任何权限变更。
 *
 * 为什么是只读：本系统角色直接绑定在员工上（employees.roles），权限由 shared 代码常量推导，
 * 不是运行时可配置数据；变更权限需改常量并过权限对齐测试，不能在此页点选生效。
 * 需要给员工分配角色请到「员工管理」。
 */
import { computed } from 'vue'
import {
  ALL_ROLE_CODES,
  PAGE_ACCESS,
  PAGE_VISIBILITY,
  POS_ACCESS,
  ROLE_LABELS,
  type RoleCode,
} from '@restaurant/shared'
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@restaurant/ui'

interface MatrixRow {
  key: string
  label: string
  note: string
  roles: readonly RoleCode[]
}

/** 展示用中文名与说明——只影响呈现，角色集合一律取自 shared 矩阵，杜绝口径漂移。 */
const accessLabels: Record<keyof typeof PAGE_ACCESS, { label: string; note: string }> = {
  employees: { label: '员工管理', note: '账户、角色与门店归属' },
  financePayroll: { label: '薪资核算', note: '在职员工月薪汇总' },
  reportSales: { label: '销售报表', note: '全店营收与商品排行' },
  orderAdjustments: { label: '售后调整', note: '退款、退菜与折扣登记' },
  fundsDaily: { label: '资金日报', note: '跨店按日净额与售后汇总' },
  reportCost: { label: '成本分析', note: '真实食材成本与毛利（店外只读）' },
  stockPurchases: { label: '采购入库·写', note: '建单与审核入库' },
  stockPurchasesRead: { label: '采购入库·读', note: '列表与详情，供成本审计追溯' },
  stockAdjust: { label: '库存盘点调整', note: '盘账差异调整' },
  printManagement: { label: '打印管理', note: '设备配置、异常确认与补打审批' },
  dailySettlement: { label: '日结·写', note: '日结锁定与反结（资金闸门）' },
  dailySettlementRead: { label: '日结·读', note: '日结单列表与详情' },
  diningTables: { label: '桌台档案配置', note: '店外配置桌台（读接口供店内开台，不设静态门槛）' },
}

const visibilityLabels: Record<keyof typeof PAGE_VISIBILITY, { label: string; note: string }> = {
  storeOrg: { label: '组织与门店', note: '组织树与门店档案' },
  storeCategories: { label: '商品分类', note: '总部配置' },
  storeGoods: { label: '品牌商品库', note: '商品、分类与分发范围' },
  storeMenu: { label: '门店菜品', note: '按数据范围看本店或全店' },
  orders: { label: '订单管理', note: '店外只读查询与收款审计' },
  reportCost: { label: '成本分析', note: '店外只读' },
  stockInventories: { label: '库存台账', note: '按数据范围看本店或全店' },
  diningTables: { label: '桌台管理', note: '店外配置桌台，店内收银台只读消费' },
  kds: { label: '后厨大屏', note: '后厨职能线接单大屏' },
  permissions: { label: '权限矩阵', note: '本页，只读展示' },
}

const posLabels: Record<keyof typeof POS_ACCESS, { label: string; note: string }> = {
  floor: { label: '开台点单', note: '开台/换桌/并台/点单' },
  cashier: { label: '收款结账', note: '收款/结账/清台/交班' },
  dashboard: { label: '经营概况', note: '店内经营数字' },
  shiftRead: { label: '交班记录', note: '收银线与财务只读' },
}

function toRows<T extends Record<string, readonly RoleCode[]>>(
  matrix: T,
  labels: Record<keyof T, { label: string; note: string }>,
): MatrixRow[] {
  return (Object.keys(matrix) as Array<keyof T>).map((key) => ({
    key: String(key),
    label: labels[key].label,
    note: labels[key].note,
    roles: matrix[key],
  }))
}

const accessRows = computed(() => toRows(PAGE_ACCESS, accessLabels))
const visibilityRows = computed(() => toRows(PAGE_VISIBILITY, visibilityLabels))
const posRows = computed(() => toRows(POS_ACCESS, posLabels))

const roleLabel = (code: RoleCode) => ROLE_LABELS[code]
const allows = (row: MatrixRow, role: RoleCode) => row.roles.includes(role)
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">权限矩阵</h2>
      <p class="text-xs text-muted-foreground">
        角色与页面/操作访问口径一览 · 数据直接取自共享权限矩阵，只读展示，不在本页变更。
      </p>
    </div>

    <Card class="border-dashed bg-muted/30">
      <CardContent class="py-3">
        <p class="text-xs text-muted-foreground">
          <span class="font-medium text-foreground">说明：</span>
          本系统角色绑定在员工账户上，权限由共享常量（单一事实源）推导，不是运行时可配置项。
          给员工分配角色请前往「员工管理」；如需调整某能力的准入角色，需修改共享权限矩阵并通过权限对齐测试。
          ✓ 表示允许，— 表示不允许；实际数据范围（本店/跨店）仍由服务端按门店归属二次校验。
        </p>
      </CardContent>
    </Card>

    <Card>
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">一、页面与接口访问（PAGE_ACCESS）</CardTitle>
        <CardDescription class="text-xs">带静态角色门槛、前后端一一对应的页面与接口</CardDescription>
      </CardHeader>
      <CardContent>
        <div class="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead class="min-w-40">能力</TableHead>
                <TableHead v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">{{ roleLabel(role) }}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="row in accessRows" :key="row.key">
                <TableCell>
                  <p class="font-medium">{{ row.label }}</p>
                  <p class="text-xs text-muted-foreground">{{ row.note }}</p>
                </TableCell>
                <TableCell v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">
                  <span v-if="allows(row, role)" class="text-sm font-semibold text-primary">✓</span>
                  <span v-else class="text-sm text-muted-foreground">—</span>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>

    <Card>
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">二、菜单可见性（PAGE_VISIBILITY）</CardTitle>
        <CardDescription class="text-xs">靠门店数据范围动态过滤、无静态接口角色门槛的页面</CardDescription>
      </CardHeader>
      <CardContent>
        <div class="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead class="min-w-40">页面</TableHead>
                <TableHead v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">{{ roleLabel(role) }}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="row in visibilityRows" :key="row.key">
                <TableCell>
                  <p class="font-medium">{{ row.label }}</p>
                  <p class="text-xs text-muted-foreground">{{ row.note }}</p>
                </TableCell>
                <TableCell v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">
                  <span v-if="allows(row, role)" class="text-sm font-semibold text-primary">✓</span>
                  <span v-else class="text-sm text-muted-foreground">—</span>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>

    <Card>
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">三、收银台操作（POS_ACCESS）</CardTitle>
        <CardDescription class="text-xs">
          店内 desktop 操作权限，按门店职能线划分，此处仅作跨端对照展示
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div class="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead class="min-w-40">操作</TableHead>
                <TableHead v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">{{ roleLabel(role) }}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="row in posRows" :key="row.key">
                <TableCell>
                  <p class="font-medium">{{ row.label }}</p>
                  <p class="text-xs text-muted-foreground">{{ row.note }}</p>
                </TableCell>
                <TableCell v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">
                  <span v-if="allows(row, role)" class="text-sm font-semibold text-primary">✓</span>
                  <span v-else class="text-sm text-muted-foreground">—</span>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>

    <p class="text-xs text-muted-foreground">
      共 {{ ALL_ROLE_CODES.length }} 个角色 · {{ accessRows.length + visibilityRows.length + posRows.length }} 项权限口径 ·
      来源：<Badge variant="outline">@restaurant/shared</Badge>
    </p>
  </section>
</template>

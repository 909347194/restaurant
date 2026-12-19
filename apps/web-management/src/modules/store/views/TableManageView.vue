<script setup lang="ts">
/**
 * 桌台管理（资源管理）：门店 → 区域 → 桌台档案（桌名 / 座位数 / 排序 / 启停用）。
 * 权限：可见 PAGE_VISIBILITY.diningTables（超管 + 门店管理层）；写门槛 PAGE_ACCESS.diningTables（超管 + 店长）。
 * 桌面收银台桌图与扫码点餐只读消费同一份档案，这里不维护占用态（占用由会话派生）。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import QrcodeVue from 'qrcode.vue'
import {
  DINING_TABLE_STATUS_LABELS,
  PAGE_ACCESS,
  type CreateDiningTableInput,
  type DiningTable,
  type TableQrCode,
  type UpdateDiningTableInput,
} from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { storeApi } from '@/modules/store/api/store.api'
import { tableQrApi } from '@/modules/store/api/table-qr.api'

const auth = useAuthStore()
const queryClient = useQueryClient()
const canManage = computed(() => auth.hasAnyRole(PAGE_ACCESS.diningTables))

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const storeId = ref('')
watch(
  storeList,
  (list) => {
    if (!storeId.value && list.length > 0) storeId.value = list[0]!.id
  },
  { immediate: true },
)

const tablesQuery = useQuery({
  queryKey: computed(() => ['dining-tables', storeId.value]),
  queryFn: () => storeApi.tables(storeId.value),
  enabled: computed(() => Boolean(storeId.value)),
})
const rows = computed<DiningTable[]>(() => tablesQuery.data.value ?? [])

/** 按区域分组展示（未分区归入「未分区」），组内保持后端排序号顺序 */
const groups = computed(() => {
  const map = new Map<string, DiningTable[]>()
  for (const table of rows.value) {
    const zone = table.zone?.trim() || '未分区'
    const list = map.get(zone) ?? []
    list.push(table)
    map.set(zone, list)
  }
  return Array.from(map.entries()).map(([zone, list]) => ({ zone, list }))
})

// ---------- 新增 / 编辑 ----------
const formOpen = ref(false)
const editingId = ref<string | null>(null)
const saving = ref(false)
const form = ref<CreateDiningTableInput>({
  name: '',
  zone: '',
  capacity: 4,
  status: 'ENABLED',
  sortOrder: 0,
})

function openCreate(): void {
  if (!storeId.value) {
    toast.error('请先选择门店')
    return
  }
  editingId.value = null
  form.value = { name: '', zone: '', capacity: 4, status: 'ENABLED', sortOrder: rows.value.length + 1 }
  formOpen.value = true
}

function openEdit(row: DiningTable): void {
  editingId.value = row.id
  form.value = {
    name: row.name,
    zone: row.zone ?? '',
    capacity: row.capacity,
    status: row.status,
    sortOrder: row.sortOrder,
  }
  formOpen.value = true
}

async function submit(): Promise<void> {
  const f = form.value
  if (!f.name.trim()) {
    toast.error('桌台名称必填')
    return
  }
  saving.value = true
  try {
    if (editingId.value) {
      const patch: UpdateDiningTableInput = {
        name: f.name.trim(),
        zone: f.zone?.trim() ? f.zone.trim() : null,
        capacity: f.capacity,
        status: f.status,
        sortOrder: f.sortOrder,
      }
      await storeApi.updateTable(editingId.value, patch)
      toast.success('桌台已更新')
    } else {
      await storeApi.createTable(storeId.value, {
        name: f.name.trim(),
        zone: f.zone?.trim() || undefined,
        capacity: f.capacity,
        status: f.status,
        sortOrder: f.sortOrder,
      })
      toast.success('桌台已创建')
    }
    formOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['dining-tables', storeId.value] })
  } catch {
    // 请求层已统一提示错误
  } finally {
    saving.value = false
  }
}

async function toggleStatus(row: DiningTable): Promise<void> {
  const next = row.status === 'ENABLED' ? 'DISABLED' : 'ENABLED'
  try {
    await storeApi.updateTable(row.id, { status: next })
    toast.success(next === 'ENABLED' ? '桌台已启用' : '桌台已停用（进行中的会话不受影响）')
    await queryClient.invalidateQueries({ queryKey: ['dining-tables', storeId.value] })
  } catch {
    // 请求层已统一提示
  }
}

// ---------- 桌码（扫码开台，D11） ----------
const qrOpen = ref(false)
const qrLoading = ref(false)
const qrData = ref<TableQrCode | null>(null)
async function openQr(row: DiningTable): Promise<void> {
  qrData.value = null
  qrOpen.value = true
  qrLoading.value = true
  try {
    qrData.value = await tableQrApi.issue(storeId.value, row.id)
  } catch {
    qrOpen.value = false
  } finally {
    qrLoading.value = false
  }
}
async function copyQrPath(): Promise<void> {
  if (!qrData.value) return
  const url = `${window.location.origin}${qrData.value.scanPath}`
  try {
    await navigator.clipboard.writeText(url)
    toast.success('桌码链接已复制')
  } catch {
    toast.error('复制失败，请手动选择复制')
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="text-lg font-semibold">桌台管理</h2>
        <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
          配置门店区域与桌台档案；收银台开台、桌图与扫码点餐都消费这份档案，占用态由桌台会话派生，不在此维护。
        </p>
      </div>
      <button
        v-if="canManage"
        class="h-9 shrink-0 rounded-md bg-primary px-4 text-sm text-primary-foreground"
        @click="openCreate"
      >
        新增桌台
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      <label class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">门店</span>
        <select v-model="storeId" class="h-9 rounded-md border bg-background px-2 text-sm">
          <option v-if="storeList.length === 0" value="" disabled>暂无可选门店</option>
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <span class="text-xs text-muted-foreground">共 {{ rows.length }} 张桌台</span>
      <span v-if="tablesQuery.isFetching.value" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <p v-if="!storeId" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      请先选择门店
    </p>
    <p v-else-if="tablesQuery.isPending.value" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      加载中…
    </p>
    <p v-else-if="rows.length === 0" class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
      本店暂无桌台档案，点「新增桌台」开始配置
    </p>

    <div v-for="group in groups" :key="group.zone" class="overflow-x-auto rounded-lg border bg-card">
      <div class="border-b bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground">
        {{ group.zone }}（{{ group.list.length }}）
      </div>
      <table class="w-full text-left text-sm">
        <thead class="border-b text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">桌名</th>
            <th class="px-3 py-2 font-medium">座位数</th>
            <th class="px-3 py-2 font-medium">排序</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in group.list" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-medium">{{ row.name }}</td>
            <td class="px-3 py-2">{{ row.capacity }} 人</td>
            <td class="px-3 py-2 tabular-nums text-muted-foreground">{{ row.sortOrder }}</td>
            <td class="px-3 py-2">
              <span
                class="inline-flex rounded border px-2 py-0.5 text-xs"
                :class="
                  row.status === 'ENABLED'
                    ? 'border-green-500/40 bg-green-500/10 text-green-700'
                    : 'border-muted text-muted-foreground'
                "
              >
                {{ DINING_TABLE_STATUS_LABELS[row.status] }}
              </span>
            </td>
            <td class="px-3 py-2">
              <div v-if="canManage" class="flex gap-1">
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openEdit(row)">编辑</button>
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openQr(row)">桌码</button>
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="toggleStatus(row)">
                  {{ row.status === 'ENABLED' ? '停用' : '启用' }}
                </button>
              </div>
              <span v-else class="text-xs text-muted-foreground">只读</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 桌码弹窗（扫码开台，D11） -->
    <div v-if="qrOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" @click.self="qrOpen = false">
      <div class="w-[520px] rounded-xl border bg-card p-6 shadow-lg">
        <h3 class="mb-1 text-base font-semibold">桌码{{ qrData ? ` · ${qrData.tableName}` : '' }}</h3>
        <p class="mb-4 text-xs text-muted-foreground">
          顾客扫码即可开台或进入本桌已有会话；桌码带签名，换桌/改桌号会验签失败。
        </p>
        <p v-if="qrLoading" class="py-8 text-center text-sm text-muted-foreground">生成中…</p>
        <template v-else-if="qrData">
          <div class="flex justify-center py-2">
            <QrcodeVue :value="qrData.qrContent" :size="200" level="M" render-as="svg" />
          </div>
          <div class="space-y-2 rounded-md border bg-muted/30 p-3 text-xs">
            <p><span class="text-muted-foreground">门店：</span><span class="font-mono">{{ qrData.storeId }}</span></p>
            <p><span class="text-muted-foreground">桌台：</span><span class="font-mono">{{ qrData.tableId }}</span></p>
            <p class="break-all"><span class="text-muted-foreground">扫码路径：</span><span class="font-mono">{{ qrData.scanPath }}</span></p>
            <p class="break-all"><span class="text-muted-foreground">签名：</span><span class="font-mono">{{ qrData.signature }}</span></p>
          </div>
          <p class="mt-3 text-[11px] text-muted-foreground">
            二维码由桌码服务生成后打印贴桌；密钥轮换或桌台变更后请重新发码，旧码自动失效。
          </p>
          <div class="mt-5 flex justify-end gap-2">
            <button class="h-9 rounded-md border px-4 text-sm" @click="copyQrPath">复制扫码链接</button>
            <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="qrOpen = false">关闭</button>
          </div>
        </template>
      </div>
    </div>

    <!-- 新增/编辑弹窗 -->
    <div v-if="formOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[440px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editingId ? '编辑桌台' : '新增桌台' }}</h3>
        <div class="grid grid-cols-2 gap-3">
          <label class="col-span-2 flex flex-col gap-1 text-sm">
            <span>桌台名称</span>
            <input v-model="form.name" class="h-9 rounded-md border px-3" placeholder="如 A01 / 包间1" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>区域</span>
            <input v-model="form.zone" class="h-9 rounded-md border px-3" placeholder="大厅 / 包间 / 露台" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>座位数</span>
            <input v-model.number="form.capacity" type="number" min="1" max="99" class="h-9 rounded-md border px-3" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>排序号</span>
            <input v-model.number="form.sortOrder" type="number" min="0" class="h-9 rounded-md border px-3" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>状态</span>
            <select v-model="form.status" class="h-9 rounded-md border bg-background px-2">
              <option value="ENABLED">{{ DINING_TABLE_STATUS_LABELS.ENABLED }}</option>
              <option value="DISABLED">{{ DINING_TABLE_STATUS_LABELS.DISABLED }}</option>
            </select>
          </label>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="formOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="saving">
            保存
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

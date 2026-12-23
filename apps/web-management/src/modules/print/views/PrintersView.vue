<script setup lang="ts">
/**
 * 打印设备配置（店外管理端）：门店 → 常开电脑(clientId) → 打印机。
 * 配置存 DB，门店桌面端连接后按 clientId 拉取；管理端不直连硬件。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  PAGE_ACCESS_PERMISSION,
  PRINT_PRINTER_KIND_LABELS,
  PRINT_SCOPE_NOTE,
  type CreatePrinterInput,
  type PrintPrinter,
  type UpdatePrinterInput,
} from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useStoreContext } from '@/modules/store/store-context'
import { printApi } from '../api/print.api'

const queryClient = useQueryClient()
const auth = useAuthStore()
const canManage = computed(() => auth.hasPermission(PAGE_ACCESS_PERMISSION.printManagement))

/** 当前门店（全局门店上下文）：顶栏切换后本页跟随；全部门店 = 数据范围内汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext()
function storeName(id: string): string {
  return storeList.value.find((s) => s.id === id)?.name ?? '—'
}

const page = ref(1)
watch(storeId, () => { page.value = 1 })
const params = computed(() => ({
  page: page.value,
  pageSize: 20,
  storeId: storeId.value || undefined,
}))
const { data, isPending, isError, error, isFetching, refetch } = useQuery({
  queryKey: computed(() => ['print-printers', params.value]),
  queryFn: () => printApi.printers(params.value),
})
const rows = computed<PrintPrinter[]>(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

// ---------- 单店出单路由覆盖（只读体检）：打印任务按类型确定性路由，缺一类设备这类单据就不出纸 ----------
const { data: storeAllData } = useQuery({
  queryKey: computed(() => ['print-printer-route-health', storeId.value]),
  queryFn: () => printApi.printers({ storeId: storeId.value, pageSize: 100 }),
  enabled: computed(() => Boolean(storeId.value)),
})
const routeHealth = computed(() => {
  if (!storeId.value || !storeAllData.value) return null
  const enabled = storeAllData.value.list.filter((p) => p.status === 'ENABLED')
  const front = enabled.filter((p) => p.kind === 'FRONT').length
  const kitchen = enabled.filter((p) => p.kind === 'KITCHEN').length
  return { front, kitchen }
})
const routeHealthWarnings = computed<string[]>(() => {
  const h = routeHealth.value
  if (!h) return []
  const out: string[] = []
  if (h.kitchen === 0) out.push('缺少启用的「后厨厨单」设备：后厨单不会出票（不影响下单收款）')
  if (h.front === 0) out.push('缺少启用的「前台小票机」设备：结账单 / 退款单 / 交班单不会出票')
  if (h.front > 1) out.push(`启用了 ${h.front} 台前台小票机：自动建单固定路由到最早创建的一台，其余作备机（主设备停用后自动接替）`)
  if (h.kitchen > 1) out.push(`启用了 ${h.kitchen} 台后厨厨单设备：未配置分厨路由时自动建单固定路由到最早创建的一台，其余作备机；按分类 / 单品分档口请到「分厨路由」配置`)
  return out
})

const kindOptions = Object.entries(PRINT_PRINTER_KIND_LABELS).map(([value, label]) => ({ value, label }))

// ---------- 新增 / 编辑 ----------
const formOpen = ref(false)
const editingId = ref<string | null>(null)
const saving = ref(false)
const form = ref<CreatePrinterInput>({
  storeId: '', code: '', name: '', kind: 'FRONT',
  host: '', port: undefined, profile: '', clientId: '',
})

function openCreate(): void {
  editingId.value = null
  form.value = {
    storeId: storeId.value || storeList.value[0]?.id || '',
    code: '', name: '', kind: 'FRONT',
    host: '', port: undefined, profile: '', clientId: '',
  }
  formOpen.value = true
}
function openEdit(row: PrintPrinter): void {
  editingId.value = row.id
  form.value = {
    storeId: row.storeId,
    code: row.code,
    name: row.name,
    kind: row.kind,
    host: row.host ?? '',
    port: row.port ?? undefined,
    profile: row.profile ?? '',
    clientId: row.clientId ?? '',
  }
  formOpen.value = true
}

async function submit(): Promise<void> {
  const f = form.value
  if (!f.storeId || !f.code.trim() || !f.name.trim()) {
    toast.error('门店、设备编码与名称必填')
    return
  }
  saving.value = true
  try {
    const payload: CreatePrinterInput = {
      storeId: f.storeId,
      code: f.code.trim(),
      name: f.name.trim(),
      kind: f.kind,
      host: f.host?.trim() || undefined,
      port: f.port || undefined,
      profile: f.profile?.trim() || undefined,
      clientId: f.clientId?.trim() || undefined,
    }
    if (editingId.value) {
      const { storeId: _drop, ...rest } = payload
      const update: UpdatePrinterInput = { id: editingId.value, ...rest }
      await printApi.updatePrinter(editingId.value, update)
      toast.success('设备已更新')
    } else {
      await printApi.createPrinter(payload)
      toast.success('设备已创建')
    }
    formOpen.value = false
    await queryClient.invalidateQueries({ queryKey: ['print-printers'] })
  } finally {
    saving.value = false
  }
}

async function toggleStatus(row: PrintPrinter): Promise<void> {
  const next = row.status === 'ENABLED' ? 'DISABLED' : 'ENABLED'
  try {
    await printApi.updatePrinter(row.id, { id: row.id, status: next })
    toast.success(next === 'ENABLED' ? '设备已启用' : '设备已停用')
    await queryClient.invalidateQueries({ queryKey: ['print-printers'] })
  } catch {
    // 请求层已统一提示
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div>
        <h2 class="text-lg font-semibold">打印设备</h2>
        <p class="mt-1 max-w-3xl text-xs text-muted-foreground">{{ PRINT_SCOPE_NOTE }}</p>
        <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
          云端设备负责逻辑路由（类型 + 编码）：后厨单 → 后厨厨单机，结账单 / 退款单 / 交班单 → 前台小票机；
          打印机 IP / 串口、纸宽等物理连接在收银台「设置 → 本机硬件」按编码绑定。抬头、页脚与份数见「打印模板」。
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <router-link
          :to="{ name: 'print-template' }"
          class="inline-flex h-9 items-center rounded-md border px-3 text-sm hover:bg-muted"
        >
          打印模板
        </router-link>
        <router-link
          :to="{ name: 'print-routing' }"
          class="inline-flex h-9 items-center rounded-md border px-3 text-sm hover:bg-muted"
        >
          分厨路由
        </router-link>
        <button v-if="canManage" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate">
          新增设备
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3">
      <label v-if="isCrossStore" class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">门店</span>
        <select v-model="storeId" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="门店">
          <option value="">全部门店</option>
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
    </div>

    <div
      v-if="routeHealth"
      class="rounded-lg border p-3 text-xs"
      :class="routeHealthWarnings.length ? 'border-amber-500/40 bg-amber-500/10 text-amber-800' : 'border-green-500/40 bg-green-500/10 text-green-800'"
    >
      <div v-if="!routeHealthWarnings.length" class="font-medium">
        出单路由正常：后厨单 → 后厨厨单机；结账单 / 退款单 / 交班单 → 前台小票机
      </div>
      <div v-else class="space-y-1">
        <div class="font-medium">出单路由提示（本店启用：前台小票机 {{ routeHealth.front }} 台 · 后厨厨单 {{ routeHealth.kitchen }} 台）</div>
        <div v-for="(msg, i) in routeHealthWarnings" :key="i">· {{ msg }}</div>
      </div>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">门店</th>
            <th class="px-3 py-2 font-medium">编码 / 名称</th>
            <th class="px-3 py-2 font-medium">类型</th>
            <th class="px-3 py-2 font-medium">连接</th>
            <th class="px-3 py-2 font-medium">客户端</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError">
            <td colspan="7" class="px-3 py-8 text-center text-destructive">
              读取失败：{{ error instanceof Error ? error.message : '请稍后重试' }}
              <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="7" class="px-3 py-8 text-center text-muted-foreground">暂无打印设备，点「新增设备」配置门店打印机</td>
          </tr>
          <tr v-for="row in rows" :key="row.id" class="border-b last:border-b-0">
            <td class="px-3 py-2">{{ row.storeName ?? storeName(row.storeId) }}</td>
            <td class="px-3 py-2">
              <span class="font-medium">{{ row.name }}</span>
              <span class="ml-2 font-mono text-xs text-muted-foreground">{{ row.code }}</span>
            </td>
            <td class="px-3 py-2">{{ PRINT_PRINTER_KIND_LABELS[row.kind] ?? row.kind }}</td>
            <td class="px-3 py-2 text-xs">
              <template v-if="row.host">{{ row.host }}<span v-if="row.port">:{{ row.port }}</span></template>
              <span v-else class="text-muted-foreground">—</span>
              <span v-if="row.profile" class="ml-1 text-muted-foreground">· {{ row.profile }}</span>
            </td>
            <td class="px-3 py-2 font-mono text-xs">{{ row.clientId ?? '—' }}</td>
            <td class="px-3 py-2">
              <span
                class="inline-flex rounded border px-2 py-0.5 text-xs"
                :class="row.status === 'ENABLED'
                  ? 'border-green-500/40 bg-green-500/10 text-green-700'
                  : 'border-muted text-muted-foreground'"
              >{{ row.status === 'ENABLED' ? '启用' : '停用' }}</span>
            </td>
            <td class="px-3 py-2">
              <div class="flex gap-1" v-if="canManage">
                <button class="rounded border px-2 py-1 text-xs" @click="openEdit(row)">编辑</button>
                <button class="rounded border px-2 py-1 text-xs" @click="toggleStatus(row)">
                  {{ row.status === 'ENABLED' ? '停用' : '启用' }}
                </button>
              </div>
              <span v-else class="text-xs text-muted-foreground">只读</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-between text-xs text-muted-foreground">
      <span>共 {{ total }} 条</span>
      <div class="flex gap-2">
        <button class="rounded border px-3 py-1" :disabled="page <= 1" @click="page -= 1">上一页</button>
        <button class="rounded border px-3 py-1" :disabled="page * 20 >= total" @click="page += 1">下一页</button>
      </div>
    </div>

    <!-- 新增/编辑弹窗 -->
    <div v-if="formOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[480px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editingId ? '编辑打印设备' : '新增打印设备' }}</h3>
        <div class="grid grid-cols-2 gap-3">
          <label class="flex flex-col gap-1 text-sm">
            <span>门店</span>
            <select v-model="form.storeId" class="h-9 rounded-md border bg-background px-2" :disabled="!!editingId">
              <option value="" disabled>请选择</option>
              <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>类型</span>
            <select v-model="form.kind" class="h-9 rounded-md border bg-background px-2">
              <option v-for="o in kindOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>设备编码</span>
            <input v-model="form.code" class="h-9 rounded-md border px-3" placeholder="如 FRONT-01" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>设备名称</span>
            <input v-model="form.name" class="h-9 rounded-md border px-3" placeholder="如 前台小票机" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>IP / 主机</span>
            <input v-model="form.host" class="h-9 rounded-md border px-3" placeholder="192.168.1.50" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>端口</span>
            <input v-model.number="form.port" type="number" class="h-9 rounded-md border px-3" placeholder="9100" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>机型 profile</span>
            <input v-model="form.profile" class="h-9 rounded-md border px-3" placeholder="epson-tm-t88" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            <span>常开电脑标识</span>
            <input v-model="form.clientId" class="h-9 rounded-md border px-3" placeholder="POS-01" />
          </label>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="formOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="saving">保存</button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * 门店工作台（店长工作台 / 厨师长工作台）· 独立窗口顶层壳。
 *
 * 不进 PosLayout、不读收银台 Pinia 会话：身份由主进程 auth:bootstrap 短期凭证注入，
 * 门店锁为设备身份门店；标题按身份切换（店长/经理 = 店长工作台；厨师长/副厨师长 = 厨师长工作台）；
 * 二级页签按权限码显隐（本店菜品 / 日结 / 打印 / 库存与采购），
 * 各页由本壳注入 storeId 与设备 client（managerHttp），不自己取会话。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { LogOut, Store } from 'lucide-vue-next'
import { desktop } from '@/shared/bridge'
import { WORKBENCH_TITLES } from '@ipc/manager-gate'
import { bootstrapManagerDevice, managerDevice, managerHttp, managerStoreApi } from '../api/manager.adapter'
import {
  MANAGER_TABS,
  canWriteAdjust,
  canWritePurchase,
  canWriteSettlement,
  visibleManagerTabs,
  type ManagerTabKey,
} from '../manager-tabs'
import ManagerDishView from './ManagerDishView.vue'
import ManagerPrintView from '@/modules/print/views/ManagerPrintView.vue'
import ManagerSettlementView from '@/modules/settlement/views/ManagerSettlementView.vue'
import ManagerStockView from '@/modules/stock/views/ManagerStockView.vue'

const ready = ref(false)
const error = ref('')
const activeTab = ref<ManagerTabKey | null>(null)

const storeId = computed(() => managerDevice.storeId)
const operator = computed(() => managerDevice.name || managerDevice.employeeNo)
/** 顶栏展示门店名而非 UUID；取不到时回退「本店」，不影响工作台可用 */
const { data: stores } = useQuery({
  queryKey: computed(() => ['manager-store-info', storeId.value]),
  queryFn: () => managerStoreApi.stores(),
  enabled: computed(() => ready.value && !!storeId.value),
  staleTime: 5 * 60_000,
})
const storeName = computed(() => stores.value?.find((s) => s.id === storeId.value)?.name ?? '')
const tabs = computed(() => visibleManagerTabs(managerDevice.permissions))
const settlementWritable = computed(() => canWriteSettlement(managerDevice.permissions))
const purchaseWritable = computed(() => canWritePurchase(managerDevice.permissions))
const adjustWritable = computed(() => canWriteAdjust(managerDevice.permissions))
const workbenchTitle = computed(
  () => WORKBENCH_TITLES[managerDevice.workbench === 'chef' ? 'chef' : 'manager'],
)
const activeLabel = computed(
  () => MANAGER_TABS.find((t) => t.key === activeTab.value)?.label ?? workbenchTitle.value,
)

function ensureActiveTab(): void {
  if (!activeTab.value || !tabs.value.some((t) => t.key === activeTab.value)) {
    activeTab.value = tabs.value[0]?.key ?? null
  }
}

watch(
  () => managerDevice.permissions.slice().join(','),
  () => {
    ensureActiveTab()
  },
  { immediate: true },
)

onMounted(async () => {
  try {
    const result = await bootstrapManagerDevice()
    if (!result.ok) {
      error.value = result.reason ?? '身份校验失败，请重新打开窗口'
      return
    }
    ensureActiveTab()
    ready.value = true
  } catch (err) {
    error.value = err instanceof Error ? err.message : '身份校验失败，请重新打开窗口'
  }
})
</script>

<template>
  <div class="flex h-screen flex-col overflow-hidden bg-muted/30">
    <header class="flex h-14 shrink-0 items-center justify-between border-b bg-card px-5">
      <div class="flex items-center gap-3">
        <span class="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Store class="size-4" />
        </span>
        <div>
          <h1 class="text-sm font-semibold">{{ workbenchTitle }} · {{ activeLabel }}</h1>
          <p class="text-xs text-muted-foreground">
            {{ ready ? `${operator} · ${storeName || '本店'}` : '正在校验门店身份…' }}
          </p>
        </div>
      </div>
      <button
        class="h-10 flex items-center gap-1.5 rounded-lg border px-3 text-sm hover:bg-muted"
        title="关闭本窗口（不影响收银台）"
        @click="desktop.window.closeManager()"
      >
        <LogOut class="size-3.5" />
        关闭窗口
      </button>
    </header>

    <nav
      v-if="ready && tabs.length > 0"
      class="flex shrink-0 items-center gap-1 border-b bg-card px-5"
      :aria-label="`${workbenchTitle}页签`"
    >
      <button
        v-for="tab in tabs"
        :key="tab.key"
        class="relative flex h-10 items-center px-4 text-sm font-medium transition-colors"
        :class="tab.key === activeTab ? 'text-primary' : 'text-muted-foreground hover:text-foreground'"
        :aria-current="tab.key === activeTab ? 'page' : undefined"
        @click="activeTab = tab.key"
      >
        {{ tab.label }}
        <span
          v-if="tab.key === activeTab"
          class="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary"
        />
      </button>
    </nav>

    <main class="min-h-0 flex-1 overflow-auto p-5">
      <div v-if="error" class="mx-auto mt-24 max-w-lg rounded-lg border border-amber-200 bg-amber-50 p-6 text-center">
        <p class="text-sm font-medium text-amber-900">无法打开门店工作台</p>
        <p class="mt-2 text-xs text-amber-800">{{ error }}</p>
        <p class="mt-3 text-xs text-amber-700">
          请先在收银台用门店账号登录（店长 / 经理 / 厨师长 / 副厨师长），并确认账号具备对应权限。
        </p>
      </div>
      <div v-else-if="!ready" class="py-24 text-center text-sm text-muted-foreground">正在校验门店身份…</div>
      <div v-else-if="activeTab === null" class="py-24 text-center text-sm text-muted-foreground">
        当前账号没有可用的工作台页签，请联系总部确认权限配置。
      </div>
      <ManagerDishView v-else-if="activeTab === 'dish'" :store-id="storeId" :api-client="managerHttp" />
      <ManagerPrintView v-else-if="activeTab === 'print'" :store-id="storeId" :api-client="managerHttp" />
      <ManagerSettlementView
        v-else-if="activeTab === 'settlement'"
        :store-id="storeId"
        :api-client="managerHttp"
        :can-write="settlementWritable"
      />
      <ManagerStockView
        v-else-if="activeTab === 'stock'"
        :store-id="storeId"
        :api-client="managerHttp"
        :can-write-purchase="purchaseWritable"
        :can-write-adjust="adjustWritable"
      />
    </main>
  </div>
</template>

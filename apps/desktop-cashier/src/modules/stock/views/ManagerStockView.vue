<script setup lang="ts">
/**
 * 店长工作台 · 库存（本店）：台账与流水、采购入库、盘点调整。
 *
 * 二级页签：台账 / 采购。台账登录即可读（后端按数据范围过滤）；
 * 采购建单/审核需 stock:purchase:write，盘点需 stock:adjust:write，由宿主按权限码传入。
 * 门店锁为宿主注入的 storeId，不接受用户改门店。
 */
import { computed, ref } from 'vue'
import ManagerInventoryView from './ManagerInventoryView.vue'
import ManagerPurchaseView from './ManagerPurchaseView.vue'
import type { HttpClient } from '@/api/http'

const props = withDefaults(
  defineProps<{
    storeId: string
    apiClient: HttpClient
    /** stock:purchase:write */
    canWritePurchase?: boolean
    /** stock:adjust:write */
    canWriteAdjust?: boolean
  }>(),
  { canWritePurchase: false, canWriteAdjust: false },
)

const sub = ref<'inventory' | 'purchase'>('inventory')
const canPurchase = computed(() => props.canWritePurchase)
const canAdjust = computed(() => props.canWriteAdjust)
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center gap-1 border-b">
      <button
        class="relative px-3 py-2 text-xs font-medium"
        :class="sub === 'inventory' ? 'text-primary' : 'text-muted-foreground hover:text-foreground'"
        @click="sub = 'inventory'"
      >
        库存台账
        <span v-if="sub === 'inventory'" class="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" />
      </button>
      <button
        class="relative px-3 py-2 text-xs font-medium"
        :class="sub === 'purchase' ? 'text-primary' : 'text-muted-foreground hover:text-foreground'"
        @click="sub = 'purchase'"
      >
        采购入库
        <span v-if="sub === 'purchase'" class="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" />
      </button>
    </div>

    <ManagerInventoryView
      v-if="sub === 'inventory'"
      :store-id="storeId"
      :api-client="apiClient"
      :can-adjust="canAdjust"
    />
    <ManagerPurchaseView
      v-else
      :store-id="storeId"
      :api-client="apiClient"
      :can-write="canPurchase"
    />
  </section>
</template>

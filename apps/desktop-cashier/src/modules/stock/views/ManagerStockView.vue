<script setup lang="ts">
/**
 * 门店工作台（店长工作台 / 厨师长工作台）· 库存与采购（本店）：台账、采购单、盘点单。
 *
 * 端分工（2026-12-21）：本页只负责「收集」——
 * - 采购：新建采购单（DRAFT，待管理端核对入库）；
 * - 盘点：库存台账行「盘点录入」提交盘点单（PENDING，待管理端核对）；
 * - 盘点单页签：查看本店已提交盘点单的状态 / 核对人 / 驳回原因（只读，核对在 web 管理端）。
 * 门店锁为宿主注入的 storeId，不接受用户改门店。
 */
import { computed, ref } from 'vue'
import ManagerCountView from './ManagerCountView.vue'
import ManagerInventoryView from './ManagerInventoryView.vue'
import ManagerPurchaseView from './ManagerPurchaseView.vue'
import type { HttpClient } from '@/api/http'

const props = withDefaults(
  defineProps<{
    storeId: string
    apiClient: HttpClient
    /** 采购建单开关：stock:purchase:write */
    canWritePurchase?: boolean
    /** 盘点录入开关：stock:adjust:write */
    canWriteAdjust?: boolean
  }>(),
  { canWritePurchase: false, canWriteAdjust: false },
)

const sub = ref<'inventory' | 'purchase' | 'counts'>('inventory')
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
        采购单
        <span v-if="sub === 'purchase'" class="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" />
      </button>
      <button
        class="relative px-3 py-2 text-xs font-medium"
        :class="sub === 'counts' ? 'text-primary' : 'text-muted-foreground hover:text-foreground'"
        @click="sub = 'counts'"
      >
        盘点单
        <span v-if="sub === 'counts'" class="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" />
      </button>
    </div>

    <ManagerInventoryView
      v-if="sub === 'inventory'"
      :store-id="storeId"
      :api-client="apiClient"
      :can-adjust="canAdjust"
    />
    <ManagerPurchaseView
      v-else-if="sub === 'purchase'"
      :store-id="storeId"
      :api-client="apiClient"
      :can-write="canPurchase"
    />
    <ManagerCountView v-else :store-id="storeId" :api-client="apiClient" />
  </section>
</template>

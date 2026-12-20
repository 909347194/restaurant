<script setup lang="ts">
/**
 * 店长工作台 · 独立窗口顶层壳。
 *
 * 不进 PosLayout、不读收银台 Pinia 会话：身份由主进程 auth:bootstrap 短期凭证注入，
 * 门店锁为设备身份门店；业务表格复用 ManagerDishView（由本壳注入 storeId 与设备 client）。
 */
import { computed, onMounted, ref } from 'vue'
import { LogOut, Store } from 'lucide-vue-next'
import { desktop } from '@/shared/bridge'
import {
  bootstrapManagerDevice,
  managerDevice,
  managerHttp,
} from '../api/manager.adapter'
import ManagerDishView from './ManagerDishView.vue'

const ready = ref(false)
const error = ref('')

const storeId = computed(() => managerDevice.storeId)
const operator = computed(() => managerDevice.name || managerDevice.employeeNo)

onMounted(async () => {
  try {
    const result = await bootstrapManagerDevice()
    if (!result.ok) {
      error.value = result.reason ?? '身份校验失败，请重新打开窗口'
      return
    }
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
          <h1 class="text-sm font-semibold">店长工作台 · 本店菜品经营</h1>
          <p class="text-xs text-muted-foreground">
            {{ ready ? `${operator} · 门店 ${storeId}` : '正在校验店长身份…' }}
          </p>
        </div>
      </div>
      <button
        class="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
        title="关闭本窗口（不影响收银台）"
        @click="desktop.window.closeManager()"
      >
        <LogOut class="size-3.5" />
        关闭窗口
      </button>
    </header>

    <main class="min-h-0 flex-1 overflow-auto p-5">
      <div v-if="error" class="mx-auto mt-24 max-w-lg rounded-lg border border-amber-200 bg-amber-50 p-6 text-center">
        <p class="text-sm font-medium text-amber-900">无法打开店长工作台</p>
        <p class="mt-2 text-xs text-amber-800">{{ error }}</p>
        <p class="mt-3 text-xs text-amber-700">请先在收银台用店长工号登录，并确认账号具备门店菜品维护权限。</p>
      </div>
      <div v-else-if="!ready" class="py-24 text-center text-sm text-muted-foreground">正在校验店长身份…</div>
      <ManagerDishView v-else :store-id="storeId" :api-client="managerHttp" />
    </main>
  </div>
</template>

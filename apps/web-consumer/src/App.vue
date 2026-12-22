<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import ToastHost from '@/shared/ui/ToastHost.vue'
import { useGuestStore } from '@/stores/guest'

// 刷新/重新打开首页时恢复最近一次有效桌会话（会话路由另有 beforeEach 校验）
useGuestStore().hydrateCurrent()

const route = useRoute()
/** 只在桌会话点单流程放开平板横屏/宽屏布局；首页、扫码、预览仍保持手机画幅居中 */
const sessionRoute = computed(() => route.path.startsWith('/s/'))
</script>

<template>
  <div
    class="paper-shell app-shell relative mx-auto min-h-[100dvh] w-full overflow-x-clip bg-[var(--c-bg)]"
    :class="{ 'app-shell--wide': sessionRoute }"
  >
    <RouterView v-slot="{ Component }">
      <Transition name="page" mode="out-in">
        <component :is="Component" />
      </Transition>
    </RouterView>
    <ToastHost />
  </div>
</template>

<style>
.page-enter-active,
.page-leave-active {
  transition: opacity 0.16s ease;
}
.page-enter-from,
.page-leave-to {
  opacity: 0;
}
</style>
<script setup lang="ts">
/**
 * 根组件：全局 16 小时会话到期检查（每 30 秒）+ 路由出口 + 全局 toast。
 */
import { onMounted, onUnmounted } from "vue";
import { useRouter } from "vue-router";
import { toast } from "vue-sonner";
import { useAuthStore } from "@/modules/auth/stores/auth.store";

const authStore = useAuthStore();
const router = useRouter();
let timer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  timer = setInterval(() => {
    if (authStore.user && authStore.isSessionExpired()) {
      void authStore.logout().finally(() => {
        toast.warning("登录已超过 16 小时，请重新登录");
        void router.replace({ name: "login" });
      });
    }
  }, 30_000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <Toaster position="top-right" rich-colors close-button />
  <router-view />
</template>

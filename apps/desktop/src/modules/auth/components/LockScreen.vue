<script setup lang="ts">
/**
 * 空闲锁屏（现金安全，§5.2）：空闲 10 分钟自动锁屏，工号 + 密码解锁后回到原页面；
 * 换班/换人可直接「切换工号」退出当前账号回登录页（不必先输密码再退出）。
 * 锁屏时收银台内容整体不渲染（v-if），避免金额与订单暴露在屏幕上。
 */
import { onMounted, ref } from "vue";
import { toast } from "vue-sonner";
import { ApiError } from "@/api/http";
import { useAuthStore } from "../stores/auth.store";

const emit = defineEmits<{ unlocked: []; "switch-account": [] }>();
const authStore = useAuthStore();
const password = ref("");
const errorMessage = ref("");
const submitting = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);

async function unlock() {
  if (!password.value || submitting.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await authStore.unlockWithPassword(password.value);
    password.value = "";
    toast.success("已解锁");
    emit("unlocked");
  } catch (err) {
    errorMessage.value = err instanceof ApiError ? err.message : "解锁失败，请重试";
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  inputRef.value?.focus();
});
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/95 backdrop-blur-sm">
    <form
      class="flex w-[400px] flex-col gap-4 rounded-2xl bg-card p-8 shadow-2xl"
      @submit.prevent="unlock"
    >
      <div class="space-y-1 text-center">
        <div class="text-lg font-semibold">收银台已锁定</div>
        <p class="text-sm text-muted-foreground">
          {{ authStore.user?.name }}（{{ authStore.user?.employeeNo }}）· 输入密码解锁
        </p>
      </div>
      <input
        ref="inputRef"
        v-model="password"
        type="password"
        autocomplete="current-password"
        placeholder="登录密码"
        class="h-12 rounded-lg border px-4 text-lg outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
      />
      <p v-if="errorMessage" class="text-sm text-destructive">{{ errorMessage }}</p>
      <button
        type="submit"
        :disabled="submitting || !password"
        class="h-12 rounded-lg bg-primary text-lg font-medium text-primary-foreground disabled:opacity-60"
      >
        {{ submitting ? "验证中…" : "解锁" }}
      </button>
      <button
        type="button"
        class="h-10 rounded-lg border border-slate-600 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-60"
        :disabled="submitting"
        @click="emit('switch-account')"
      >
        切换工号（退出当前账号）
      </button>
    </form>
  </div>
</template>

<script setup lang="ts">
/**
 * 收银台登录：工号 + 密码（共享设备，大按钮、触屏友好）。
 * 校验直接复用 shared 的 loginSchema；登录成功后回跳 redirect 或首页。
 */
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useForm } from "vee-validate";
import { toTypedSchema } from "@vee-validate/zod";
import { loginSchema, type LoginInput } from "@restaurant/shared";
import { ApiError } from "@/api/http";
import { useAuthStore } from "../stores/auth.store";

const { handleSubmit, defineField, errors, isSubmitting } = useForm<LoginInput>({
  validationSchema: toTypedSchema(loginSchema),
  initialValues: { employeeNo: "", password: "" },
});

const [employeeNo, employeeNoAttrs] = defineField("employeeNo");
const [password, passwordAttrs] = defineField("password");

const authStore = useAuthStore();
const router = useRouter();
const route = useRoute();
const errorMessage = ref("");

const onSubmit = handleSubmit(async (values) => {
  errorMessage.value = "";
  try {
    await authStore.login(values);
    const redirect = typeof route.query.redirect === "string" ? route.query.redirect : "";
    await router.replace(redirect || { name: "home" });
  } catch (err) {
    errorMessage.value = err instanceof ApiError ? err.message : "登录失败，请稍后重试";
  }
});
</script>

<template>
  <div class="flex h-full items-center justify-center bg-muted/40">
    <form
      class="flex w-[420px] flex-col gap-5 rounded-2xl border bg-card p-10 shadow-sm"
      @submit.prevent="onSubmit"
    >
      <div class="space-y-1 text-center">
        <h1 class="text-2xl font-semibold">餐饮收银台</h1>
        <p class="text-sm text-muted-foreground">工号登录 · 共享设备 16 小时自动重新登录</p>
      </div>

      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">工号</span>
        <input
          v-model="employeeNo"
          v-bind="employeeNoAttrs"
          type="text"
          inputmode="numeric"
          maxlength="11"
          autocomplete="username"
          placeholder="11 位工号"
          class="h-12 rounded-lg border px-4 text-lg outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
        />
        <span v-if="errors.employeeNo" class="text-xs text-destructive">{{ errors.employeeNo }}</span>
      </label>

      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium">密码</span>
        <input
          v-model="password"
          v-bind="passwordAttrs"
          type="password"
          autocomplete="current-password"
          placeholder="请输入密码"
          class="h-12 rounded-lg border px-4 text-lg outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
        />
        <span v-if="errors.password" class="text-xs text-destructive">{{ errors.password }}</span>
      </label>

      <p v-if="errorMessage" class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
        {{ errorMessage }}
      </p>

      <button
        type="submit"
        :disabled="isSubmitting"
        class="h-12 rounded-lg bg-primary text-lg font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
      >
        {{ isSubmitting ? "登录中…" : "登录" }}
      </button>

      <p class="text-center text-xs text-muted-foreground">
        门店打印桥在后台常驻运行，登录后自动连接云端并接收打印任务
      </p>
    </form>
  </div>
</template>

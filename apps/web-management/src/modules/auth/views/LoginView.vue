<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import { loginSchema, type LoginInput } from '@restaurant/shared'
import { ApiError } from '@/api/http'
import { useAuthStore } from '../stores/auth.store'

// 表单校验直接复用前后端共享的 loginSchema，不另写一份规则
const { handleSubmit, defineField, errors, isSubmitting } = useForm<LoginInput>({
  validationSchema: toTypedSchema(loginSchema),
  initialValues: { employeeNo: '', password: '' },
})

const [employeeNo, employeeNoAttrs] = defineField('employeeNo')
const [password, passwordAttrs] = defineField('password')

const authStore = useAuthStore()
const router = useRouter()
const route = useRoute()
const errorMessage = ref('')

const onSubmit = handleSubmit(async (values) => {
  errorMessage.value = ''
  try {
    await authStore.login(values)
    // 登录后回原目标页
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/'
    await router.replace(redirect)
  } catch (err) {
    // 失败时 data 为空、message 承载可读错误；请求层已统一提示，这里只保留表单内提示
    errorMessage.value = err instanceof ApiError ? err.message : '登录失败，请稍后重试'
  }
})
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-muted/40">
    <form
      class="flex w-90 flex-col gap-4 rounded-xl border bg-card p-8 shadow-sm"
      @submit.prevent="onSubmit"
    >
      <h1 class="text-xl font-semibold">管理后台登录</h1>

      <label class="flex flex-col gap-1 text-sm">
        <span>工号</span>
        <input
          v-model="employeeNo"
          v-bind="employeeNoAttrs"
          type="text"
          inputmode="numeric"
          maxlength="11"
          autocomplete="username"
          placeholder="11 位工号"
          class="h-9 rounded-md border px-3 text-sm"
        />
        <span v-if="errors.employeeNo" class="text-xs text-destructive">{{ errors.employeeNo }}</span>
      </label>

      <label class="flex flex-col gap-1 text-sm">
        <span>密码</span>
        <input
          v-model="password"
          v-bind="passwordAttrs"
          type="password"
          autocomplete="current-password"
          class="h-9 rounded-md border px-3 text-sm"
        />
        <span v-if="errors.password" class="text-xs text-destructive">{{ errors.password }}</span>
      </label>

      <p v-if="errorMessage" class="text-xs text-destructive">{{ errorMessage }}</p>

      <button
        type="submit"
        :disabled="isSubmitting"
        class="h-9 rounded-md bg-primary text-sm text-primary-foreground disabled:opacity-60"
      >
        {{ isSubmitting ? '登录中…' : '登录' }}
      </button>
    </form>
  </div>
</template>

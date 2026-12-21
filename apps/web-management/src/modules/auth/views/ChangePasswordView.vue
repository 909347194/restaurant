<script setup lang="ts">
/**
 * 修改密码：首次登录 / 被重置密码后强制进入（守卫拦截，不可跳过）。
 * 校验复用 shared 的 changePasswordSchema；成功后解除 mustChangePassword 并回跳原目标页（无则回首页）。
 */
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import { z } from 'zod'
import { changePasswordSchema, type ChangePasswordInput } from '@restaurant/shared'
import { ApiError } from '@/api/http'
import { useAuthStore } from '../stores/auth.store'

const formSchema = computed(() =>
  toTypedSchema(
    changePasswordSchema
      .extend({ confirmPassword: z.string() })
      .refine((v) => v.confirmPassword === v.newPassword, {
        path: ['confirmPassword'],
        message: '两次输入的新密码不一致',
      }),
  ),
)

const { handleSubmit, defineField, errors, isSubmitting } = useForm<ChangePasswordInput & { confirmPassword: string }>({
  validationSchema: formSchema,
  initialValues: { oldPassword: '', newPassword: '', confirmPassword: '' },
})

const [oldPassword, oldAttrs] = defineField('oldPassword')
const [newPassword, newAttrs] = defineField('newPassword')
const [confirmPassword, confirmAttrs] = defineField('confirmPassword')

const authStore = useAuthStore()
const router = useRouter()
const route = useRoute()
const errorMessage = ref('')

/** 登录后被守卫拦到改密页时带过来的原目标页（仅接受站内绝对路径，防止开放重定向） */
function resolveRedirect(): string | null {
  const raw = route.query.redirect
  if (typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/change-password')) {
    return raw
  }
  return null
}

/** 非强制改密（从顶栏「修改密码」主动进入）允许不修改直接返回；强制改密（首次登录/被重置）不提供返回 */
function onCancel(): void {
  void router.replace(resolveRedirect() ?? { name: 'dashboard' })
}

const onSubmit = handleSubmit(async (values) => {
  errorMessage.value = ''
  try {
    await authStore.changePassword({ oldPassword: values.oldPassword, newPassword: values.newPassword })
    await router.replace(resolveRedirect() ?? { name: 'dashboard' })
  } catch (err) {
    errorMessage.value = err instanceof ApiError ? err.message : '修改失败，请稍后重试'
  }
})
</script>

<template>
  <!-- 独立布局页（不套 AdminLayout）：强制改密期间不预取后台接口、不展示侧边菜单 -->
  <div class="flex min-h-screen items-center justify-center bg-muted/40 p-4">
  <section class="w-full max-w-md space-y-4">
    <div>
      <h2 class="text-lg font-semibold">修改密码</h2>
      <p v-if="authStore.user?.mustChangePassword" class="text-xs text-muted-foreground">
        首次登录或密码被重置后，需先修改密码才能继续使用系统。
      </p>
    </div>

    <form class="flex flex-col gap-4 rounded-xl border bg-card p-6 shadow-sm" @submit.prevent="onSubmit">
      <label class="flex flex-col gap-1 text-sm">
        <span>原密码</span>
        <input v-model="oldPassword" v-bind="oldAttrs" type="password" autocomplete="current-password" class="h-9 rounded-md border px-3" />
        <span v-if="errors.oldPassword" class="text-xs text-destructive">{{ errors.oldPassword }}</span>
      </label>

      <label class="flex flex-col gap-1 text-sm">
        <span>新密码</span>
        <input v-model="newPassword" v-bind="newAttrs" type="password" autocomplete="new-password" class="h-9 rounded-md border px-3" placeholder="至少 8 位，含字母和数字" />
        <span v-if="errors.newPassword" class="text-xs text-destructive">{{ errors.newPassword }}</span>
      </label>

      <label class="flex flex-col gap-1 text-sm">
        <span>确认新密码</span>
        <input v-model="confirmPassword" v-bind="confirmAttrs" type="password" autocomplete="new-password" class="h-9 rounded-md border px-3" />
        <span v-if="errors.confirmPassword" class="text-xs text-destructive">{{ errors.confirmPassword }}</span>
      </label>

      <p v-if="errorMessage" class="text-xs text-destructive">{{ errorMessage }}</p>

      <button
        type="submit"
        :disabled="isSubmitting"
        class="h-9 rounded-md bg-primary text-sm text-primary-foreground disabled:opacity-60"
      >
        {{ isSubmitting ? '提交中…' : '确认修改' }}
      </button>
      <button
        v-if="!authStore.user?.mustChangePassword"
        type="button"
        class="h-9 rounded-md border text-sm hover:bg-muted"
        @click="onCancel"
      >
        取消并返回
      </button>
    </form>
  </section>
  </div>
</template>

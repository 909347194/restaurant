<script setup lang="ts">
/** 重置员工密码弹窗：复用 shared 的 resetPasswordSchema；重置后清会话并强制改密。 */
import { computed, ref, watch } from "vue";
import { useQueryClient, useMutation } from "@tanstack/vue-query";
import { useForm } from "vee-validate";
import { toTypedSchema } from "@vee-validate/zod";
import { z } from "zod";
import { resetPasswordSchema, type EmployeeListItem } from "@restaurant/shared";
import { employeeApi } from "../api/employee.api";

const props = defineProps<{ open: boolean; employee: EmployeeListItem | null }>();
const emit = defineEmits<{ close: [] }>();

const queryClient = useQueryClient();
const submitError = ref("");

const formSchema = computed(() =>
  toTypedSchema(
    resetPasswordSchema
      .extend({ confirmPassword: z.string() })
      .refine((v) => v.confirmPassword === v.newPassword, {
        path: ["confirmPassword"],
        message: "两次输入的密码不一致",
      }),
  ),
);

const { handleSubmit, defineField, errors, resetForm, setValues } = useForm<{
  newPassword: string;
  confirmPassword: string;
}>({ validationSchema: formSchema });

const [newPassword] = defineField("newPassword");
const [confirmPassword] = defineField("confirmPassword");

watch(
  () => props.open,
  (open) => {
    if (open) {
      setValues({ newPassword: "", confirmPassword: "" });
      submitError.value = "";
    }
  },
);

const resetMutation = useMutation({
  mutationFn: (password: string) => {
    if (!props.employee) throw new Error("未选择员工");
    return employeeApi.resetPassword(props.employee.id, password);
  },
  onSuccess: async () => {
    await queryClient.invalidateQueries({ queryKey: ["employees"] });
  },
});

const onSubmit = handleSubmit(async (values) => {
  submitError.value = "";
  try {
    await resetMutation.mutateAsync(values.newPassword);
    emit("close");
  } catch (err) {
    submitError.value = err instanceof Error ? err.message : "重置密码失败";
  }
});

function onCancel() {
  resetForm();
  emit("close");
}
</script>

<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <form class="w-[400px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="onSubmit">
      <h2 class="mb-2 text-lg font-semibold">重置密码</h2>
      <p class="mb-4 text-xs text-muted-foreground">
        {{ employee?.name }}（{{ employee?.employeeNo }}）·
        重置后该员工现有会话立即失效，需用新密码登录并强制改密。
      </p>

      <div class="flex flex-col gap-3 text-sm">
        <label class="flex flex-col gap-1">
          <span>新密码 *</span>
          <input
            v-model="newPassword"
            type="text"
            class="h-9 rounded-md border px-3"
            placeholder="至少 8 位，含字母和数字"
          />
          <span v-if="errors.newPassword" class="text-xs text-destructive">{{
            errors.newPassword
          }}</span>
        </label>
        <label class="flex flex-col gap-1">
          <span>确认新密码 *</span>
          <input v-model="confirmPassword" type="text" class="h-9 rounded-md border px-3" />
          <span v-if="errors.confirmPassword" class="text-xs text-destructive">{{
            errors.confirmPassword
          }}</span>
        </label>
      </div>

      <p v-if="submitError" class="mt-3 text-xs text-destructive">{{ submitError }}</p>

      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="onCancel">
          取消
        </button>
        <button
          type="submit"
          :disabled="resetMutation.isPending.value"
          class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-60"
        >
          {{ resetMutation.isPending.value ? "提交中…" : "确认重置" }}
        </button>
      </div>
    </form>
  </div>
</template>

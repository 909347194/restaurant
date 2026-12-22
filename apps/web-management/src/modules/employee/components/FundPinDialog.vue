<script setup lang="ts">
/** 设置/重置员工资金复核 PIN：超管代设，4-6 位数字，与登录密码隔离。 */
import { ref, watch } from "vue";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { fundPinSchema, type EmployeeListItem } from "@restaurant/shared";
import { employeeApi } from "../api/employee.api";

const props = defineProps<{ open: boolean; employee: EmployeeListItem | null }>();
const emit = defineEmits<{ close: [] }>();

const queryClient = useQueryClient();
const pin = ref("");
const confirmPin = ref("");
const submitError = ref("");

watch(
  () => props.open,
  (open) => {
    if (open) {
      pin.value = "";
      confirmPin.value = "";
      submitError.value = "";
    }
  },
);

const pinMutation = useMutation({
  mutationFn: (value: string) => {
    if (!props.employee) throw new Error("未选择员工");
    return employeeApi.setFundPin(props.employee.id, value);
  },
  onSuccess: async () => {
    await queryClient.invalidateQueries({ queryKey: ["employees"] });
  },
});

async function onSubmit() {
  submitError.value = "";
  const parsed = fundPinSchema.safeParse(pin.value);
  if (!parsed.success) {
    submitError.value = "PIN 须为 4-6 位数字";
    return;
  }
  if (pin.value !== confirmPin.value) {
    submitError.value = "两次输入的 PIN 不一致";
    return;
  }
  try {
    await pinMutation.mutateAsync(parsed.data);
    emit("close");
  } catch (err) {
    submitError.value = err instanceof Error ? err.message : "设置复核 PIN 失败";
  }
}
</script>

<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <form class="w-[400px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="onSubmit">
      <h2 class="mb-2 text-lg font-semibold">设置资金复核 PIN</h2>
      <p class="mb-4 text-xs text-muted-foreground">
        {{ employee?.name }}（{{ employee?.employeeNo }}）· 该 PIN 用于 POS
        端退款/免单的二次确认；与登录密码独立，仅超管可重置。
      </p>

      <div class="flex flex-col gap-3 text-sm">
        <label class="flex flex-col gap-1">
          <span>资金 PIN（4-6 位数字）*</span>
          <input
            v-model="pin"
            type="password"
            inputmode="numeric"
            maxlength="6"
            class="h-9 rounded-md border px-3"
            placeholder="如 4321"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span>确认 PIN *</span>
          <input
            v-model="confirmPin"
            type="password"
            inputmode="numeric"
            maxlength="6"
            class="h-9 rounded-md border px-3"
          />
        </label>
      </div>

      <p v-if="submitError" class="mt-3 text-xs text-destructive">{{ submitError }}</p>

      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="emit('close')">
          取消
        </button>
        <button
          type="submit"
          :disabled="pinMutation.isPending.value"
          class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-60"
        >
          {{ pinMutation.isPending.value ? "提交中…" : "确认设置" }}
        </button>
      </div>
    </form>
  </div>
</template>

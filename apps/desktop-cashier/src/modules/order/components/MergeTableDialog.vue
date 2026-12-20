<script setup lang="ts">
/** 并台：目标 OPEN 会话吸收本会话全部订单，本会话置 CLOSED（§4） */
import { ref, watch } from "vue";
import { toast } from "vue-sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@restaurant/ui";
import type { TableSession } from "@restaurant/shared";
import { formatMoney } from "@/shared/utils/money";
import { tableSessionApi } from "@/modules/session/api/session.api";

const props = defineProps<{
  open: boolean;
  session: TableSession | null;
  /** 可吸收本会话的其他 OPEN 会话 */
  candidates: TableSession[];
}>();

const emit = defineEmits<{ "update:open": [value: boolean]; merged: [] }>();

const targetId = ref("");
const submitting = ref(false);

watch(
  () => props.open,
  (open) => {
    if (open) targetId.value = "";
  },
);

async function submit() {
  if (!props.session || !targetId.value || submitting.value) return;
  submitting.value = true;
  try {
    await tableSessionApi.merge(props.session.id, { targetSessionId: targetId.value });
    toast.success("并台成功，订单已转移到目标桌");
    emit("merged");
    emit("update:open", false);
  } catch {
    // 请求层统一提示
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="sm:max-w-[480px]">
      <DialogHeader>
        <DialogTitle>并台</DialogTitle>
        <DialogDescription>
          将 {{ props.session?.tableName }} 的全部订单并入目标桌，本桌会话关闭
        </DialogDescription>
      </DialogHeader>

      <div class="space-y-2 py-2">
        <p v-if="props.candidates.length === 0" class="py-6 text-center text-sm text-muted-foreground">
          暂无其他用餐中的桌台可并入
        </p>
        <button
          v-for="candidate in props.candidates"
          :key="candidate.id"
          type="button"
          class="flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left text-sm"
          :class="targetId === candidate.id ? 'border-primary bg-primary/10' : 'hover:bg-muted'"
          @click="targetId = candidate.id"
        >
          <div>
            <div class="font-medium">{{ candidate.tableName }}</div>
            <div class="text-xs text-muted-foreground">
              {{ candidate.partySize }} 人 · {{ candidate.orderCount }} 单
            </div>
          </div>
          <span class="font-semibold tabular-nums">{{ formatMoney(candidate.totalAmount) }}</span>
        </button>
      </div>

      <DialogFooter>
        <button type="button" class="h-10 rounded-lg border px-4 text-sm" @click="emit('update:open', false)">
          取消
        </button>
        <button
          type="button"
          :disabled="!targetId || submitting"
          class="h-10 rounded-lg bg-primary px-6 text-sm font-medium text-primary-foreground disabled:opacity-50"
          @click="submit"
        >
          {{ submitting ? "并台中…" : "确认并台" }}
        </button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

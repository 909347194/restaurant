<script setup lang="ts">
/**
 * 开台弹窗（D11）：人数 1–12 点选 + 12 人以上手输；不手输默认人数，点一下即可开台。
 * 提交成功后由父组件刷新桌图并进入点单页。
 */
import { computed, ref, watch } from "vue";
import { toast } from "vue-sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@restaurant/ui";
import {
  TABLE_SESSION_PARTY_SIZE_MAX,
  TABLE_SESSION_QUICK_PARTY_SIZES,
  type DiningTable,
  type TableSession,
} from "@restaurant/shared";
import { tableSessionApi } from "../api/session.api";

const props = defineProps<{
  open: boolean;
  table: DiningTable | null;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  created: [session: TableSession];
}>();

const partySize = ref<number>(2);
const customMode = ref(false);
const customSize = ref<number>(13);
const remark = ref("");
const submitting = ref(false);

watch(
  () => props.open,
  (open) => {
    if (open) {
      partySize.value = Math.min(2, props.table?.capacity ?? 2) || 2;
      customMode.value = false;
      customSize.value = 13;
      remark.value = "";
    }
  },
);

const effectivePartySize = computed(() =>
  customMode.value ? customSize.value : partySize.value,
);

const canSubmit = computed(
  () =>
    Boolean(props.table) &&
    Number.isInteger(effectivePartySize.value) &&
    effectivePartySize.value >= 1 &&
    effectivePartySize.value <= TABLE_SESSION_PARTY_SIZE_MAX &&
    !submitting.value,
);

function selectQuick(size: number) {
  customMode.value = false;
  partySize.value = size;
}

function enableCustom() {
  customMode.value = true;
  customSize.value = Math.max(13, partySize.value);
}

async function submit() {
  if (!props.table || !canSubmit.value) return;
  submitting.value = true;
  try {
    const session = await tableSessionApi.create({
      tableId: props.table.id,
      partySize: effectivePartySize.value,
      ...(remark.value.trim() ? { remark: remark.value.trim() } : {}),
    });
    toast.success(`${props.table.name} 已开台 · ${effectivePartySize.value} 人`);
    emit("created", session);
    emit("update:open", false);
  } catch {
    // 错误提示已由请求层统一 toast（如同桌 409 已有会话）
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="sm:max-w-[520px]">
      <DialogHeader>
        <DialogTitle>开台 · {{ props.table?.name ?? "" }}</DialogTitle>
        <DialogDescription>
          {{ props.table?.zone ?? "未分区" }} · 建议 {{ props.table?.capacity ?? "-" }} 人
        </DialogDescription>
      </DialogHeader>

      <div class="space-y-4 py-2">
        <div>
          <div class="mb-2 text-sm font-medium">就餐人数</div>
          <div class="grid grid-cols-6 gap-2">
            <button
              v-for="size in TABLE_SESSION_QUICK_PARTY_SIZES"
              :key="size"
              type="button"
              class="h-12 rounded-lg border text-base font-semibold transition-colors"
              :class="
                !customMode && partySize === size
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'bg-background hover:bg-muted'
              "
              @click="selectQuick(size)"
            >
              {{ size }}
            </button>
          </div>
          <div class="mt-2 flex items-center gap-2">
            <button
              type="button"
              class="h-10 rounded-lg border px-3 text-sm"
              :class="customMode ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-muted'"
              @click="enableCustom"
            >
              12 人以上
            </button>
            <input
              v-if="customMode"
              v-model.number="customSize"
              type="number"
              min="13"
              :max="TABLE_SESSION_PARTY_SIZE_MAX"
              class="h-10 w-28 rounded-lg border px-3 text-base outline-none focus-visible:border-ring"
            />
            <span v-if="customMode" class="text-sm text-muted-foreground">人</span>
          </div>
        </div>

        <label class="block">
          <span class="mb-1 block text-sm font-medium">备注（可选）</span>
          <input
            v-model="remark"
            type="text"
            maxlength="200"
            placeholder="如：靠窗、生日、儿童椅"
            class="h-10 w-full rounded-lg border px-3 text-sm outline-none focus-visible:border-ring"
          />
        </label>
      </div>

      <DialogFooter>
        <button
          type="button"
          class="h-10 rounded-lg border px-4 text-sm hover:bg-muted"
          @click="emit('update:open', false)"
        >
          取消
        </button>
        <button
          type="button"
          :disabled="!canSubmit"
          class="h-10 rounded-lg bg-primary px-6 text-sm font-medium text-primary-foreground disabled:opacity-50"
          @click="submit"
        >
          {{ submitting ? "开台中…" : `开台（${effectivePartySize} 人）` }}
        </button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

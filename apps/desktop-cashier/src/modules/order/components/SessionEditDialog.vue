<script setup lang="ts">
/** 换桌 / 改人数 / 改备注（PATCH /table-sessions/:id） */
import { computed, ref, watch } from "vue";
import { toast } from "vue-sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@restaurant/ui";
import {
  TABLE_SESSION_PARTY_SIZE_MAX,
  TABLE_SESSION_QUICK_PARTY_SIZES,
  type DiningTable,
  type TableSession,
} from "@restaurant/shared";
import { tableSessionApi } from "@/modules/session/api/session.api";

const props = defineProps<{
  open: boolean;
  session: TableSession | null;
  /** 可换入的空闲桌台（已排除被占用的桌） */
  tables: DiningTable[];
}>();

const emit = defineEmits<{ "update:open": [value: boolean]; saved: [] }>();

const tableId = ref("");
const partySize = ref(1);
const remark = ref("");
const submitting = ref(false);

watch(
  () => props.open,
  (open) => {
    if (!open || !props.session) return;
    tableId.value = props.session.tableId;
    partySize.value = props.session.partySize;
    remark.value = props.session.remark ?? "";
  },
);

const changed = computed(() => {
  if (!props.session) return false;
  return (
    tableId.value !== props.session.tableId ||
    partySize.value !== props.session.partySize ||
    remark.value.trim() !== (props.session.remark ?? "")
  );
});

async function submit() {
  if (!props.session || !changed.value || submitting.value) return;
  if (partySize.value < 1 || partySize.value > TABLE_SESSION_PARTY_SIZE_MAX) {
    toast.error("就餐人数不合法");
    return;
  }
  submitting.value = true;
  try {
    await tableSessionApi.update(props.session.id, {
      ...(tableId.value !== props.session.tableId ? { tableId: tableId.value } : {}),
      ...(partySize.value !== props.session.partySize ? { partySize: partySize.value } : {}),
      ...(remark.value.trim() !== (props.session.remark ?? "") ? { remark: remark.value.trim() } : {}),
    });
    toast.success("会话已更新");
    emit("saved");
    emit("update:open", false);
  } catch {
    // 请求层统一提示（目标桌被占 409 等）
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="sm:max-w-[520px]">
      <DialogHeader>
        <DialogTitle>换桌 / 改人数</DialogTitle>
        <DialogDescription>当前桌台：{{ props.session?.tableName }}</DialogDescription>
      </DialogHeader>

      <div class="space-y-4 py-2">
        <div>
          <div class="mb-2 text-sm font-medium">换到空闲桌台</div>
          <div class="grid max-h-44 grid-cols-4 gap-2 overflow-y-auto">
            <button
              v-for="table in props.tables"
              :key="table.id"
              type="button"
              class="h-11 rounded-lg border text-sm"
              :class="tableId === table.id ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'"
              @click="tableId = table.id"
            >
              {{ table.name }}
            </button>
          </div>
          <p v-if="props.tables.length === 0" class="text-xs text-muted-foreground">暂无其他空闲桌台</p>
        </div>

        <div>
          <div class="mb-2 text-sm font-medium">就餐人数</div>
          <div class="grid grid-cols-6 gap-2">
            <button
              v-for="size in TABLE_SESSION_QUICK_PARTY_SIZES"
              :key="size"
              type="button"
              class="h-10 rounded-lg border text-sm font-medium"
              :class="partySize === size ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'"
              @click="partySize = size"
            >
              {{ size }}
            </button>
          </div>
          <input
            v-model.number="partySize"
            type="number"
            min="1"
            :max="TABLE_SESSION_PARTY_SIZE_MAX"
            class="mt-2 h-10 w-28 rounded-lg border px-3 text-sm"
          />
        </div>

        <label class="block">
          <span class="mb-1 block text-sm font-medium">备注</span>
          <input
            v-model="remark"
            type="text"
            maxlength="200"
            class="h-10 w-full rounded-lg border px-3 text-sm"
          />
        </label>
      </div>

      <DialogFooter>
        <button type="button" class="h-10 rounded-lg border px-4 text-sm" @click="emit('update:open', false)">
          取消
        </button>
        <button
          type="button"
          :disabled="!changed || submitting"
          class="h-10 rounded-lg bg-primary px-6 text-sm font-medium text-primary-foreground disabled:opacity-50"
          @click="submit"
        >
          {{ submitting ? "保存中…" : "保存" }}
        </button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

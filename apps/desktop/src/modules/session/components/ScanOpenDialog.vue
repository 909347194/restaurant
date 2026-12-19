<script setup lang="ts">
/**
 * 扫码开台弹窗（D11 P3）：两步流程。
 * 1. 扫码输入：扫码枪/摄像头把桌码内容敲入自动聚焦的输入框（回车确认），
 *    也可手动粘贴 /scan?storeId=&tableId=&sig= ；解析失败提示重新扫码。
 * 2. 人数档位：1–12 点选不手输（D11），12 人以上切换手输；
 *    确认后调验签开台接口，created=false 表示同桌已有会话直接进入。
 * 提交成功后由父组件刷新桌图并进入点单页。
 */
import { computed, nextTick, ref, watch } from "vue";
import { toast } from "vue-sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@restaurant/ui";
import {
  TABLE_SESSION_PARTY_SIZE_MAX,
  TABLE_SESSION_QUICK_PARTY_SIZES,
  parseTableQrScanPath,
  type TableSession,
} from "@restaurant/shared";
import { tableSessionApi } from "../api/session.api";

const props = defineProps<{
  open: boolean;
  /** 当前门店：扫码内容里的 storeId 须与本店一致，避免扫到别家桌码 */
  storeId: string;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  /** created=false 也 emit（直接进入既有会话），父组件统一跳点单页 */
  done: [session: TableSession, created: boolean];
}>();

const scanInput = ref<HTMLInputElement | null>(null);
const scanText = ref("");
const scanned = ref<{ storeId: string; tableId: string; signature: string } | null>(null);
const scannedLabel = ref("");
const partySize = ref(2);
const customMode = ref(false);
const customSize = ref(13);
const submitting = ref(false);

watch(
  () => props.open,
  (open) => {
    if (open) {
      scanText.value = "";
      scanned.value = null;
      scannedLabel.value = "";
      partySize.value = 2;
      customMode.value = false;
      customSize.value = 13;
      submitting.value = false;
      void nextTick(() => scanInput.value?.focus());
    }
  },
);

const effectivePartySize = computed(() => (customMode.value ? customSize.value : partySize.value));
const canSubmit = computed(
  () =>
    scanned.value !== null &&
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

/** 解析扫码内容（回车触发）：校验门店一致，避免扫到别家桌码 */
function onScanConfirm() {
  const parsed = parseTableQrScanPath(scanText.value);
  if (!parsed) {
    toast.warning("桌码无效，请重新扫码");
    scanText.value = "";
    void nextTick(() => scanInput.value?.focus());
    return;
  }
  if (parsed.storeId !== props.storeId) {
    toast.warning("该桌码不属于当前门店，请确认已选对门店");
    scanText.value = "";
    void nextTick(() => scanInput.value?.focus());
    return;
  }
  scanned.value = parsed;
  scannedLabel.value = `已识别桌码（${parsed.tableId.slice(0, 8)}…）`;
}

async function submit() {
  const target = scanned.value;
  if (!target || !canSubmit.value) return;
  submitting.value = true;
  try {
    const result = await tableSessionApi.openByQr({
      storeId: target.storeId,
      tableId: target.tableId,
      signature: target.signature,
      partySize: effectivePartySize.value,
    });
    if (result.created) {
      toast.success(`扫码开台成功 · ${effectivePartySize.value} 人`);
    } else {
      toast.info("该桌已有进行中的会话，已直接进入");
    }
    emit("done", result.session, result.created);
    emit("update:open", false);
  } catch {
    // 错误提示已由请求层统一 toast（403 桌码无效 / 409 待清台 / 停用桌等）
  } finally {
    submitting.value = false;
  }
}

function backToScan() {
  scanned.value = null;
  scannedLabel.value = "";
  scanText.value = "";
  void nextTick(() => scanInput.value?.focus());
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="sm:max-w-[520px]">
      <DialogHeader>
        <DialogTitle>扫码开台</DialogTitle>
        <DialogDescription>
          {{ scanned ? "选择就餐人数后开台" : "用扫码枪扫桌台二维码，或手动粘贴桌码内容" }}
        </DialogDescription>
      </DialogHeader>

      <!-- 第一步：扫码 -->
      <div v-if="!scanned" class="space-y-3 py-2">
        <input
          ref="scanInput"
          v-model="scanText"
          type="text"
          placeholder="/scan?storeId=…&tableId=…&sig=…"
          class="h-12 w-full rounded-lg border px-3 font-mono text-sm outline-none focus-visible:border-ring"
          @keydown.enter.prevent="onScanConfirm"
        />
        <button
          type="button"
          class="h-10 w-full rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
          @click="onScanConfirm"
        >
          识别桌码
        </button>
        <p class="text-xs text-muted-foreground">扫到别家的桌码会被拒识；识别成功后再选人数。</p>
      </div>

      <!-- 第二步：人数档位 -->
      <div v-else class="space-y-4 py-2">
        <div class="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2 text-sm">
          <span>{{ scannedLabel }}</span>
          <button type="button" class="text-xs text-muted-foreground underline" @click="backToScan">
            重新扫码
          </button>
        </div>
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
          v-if="scanned"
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

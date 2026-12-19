<script setup lang="ts">
/**
 * 商品配置弹窗：规格（单选）、选项组（单选/多选，必选校验）、称重输入。
 * 只负责收集选择，金额仍由后端计算；底部实时预览单价供收银员核对。
 */
import { computed, ref, watch } from "vue";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@restaurant/ui";
import type { GoodsSku, OptionGroup, StoreGoods } from "@restaurant/shared";
import { formatMoney, roundMoney } from "@/shared/utils/money";

const props = defineProps<{
  open: boolean;
  storeGoods: StoreGoods | null;
  skus: GoodsSku[];
  optionGroups: OptionGroup[];
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [payload: { skuId: string | null; optionIds: string[]; weight: number }];
}>();

const skuId = ref<string | null>(null);
const selectedOptions = ref<Record<string, string[]>>({});
const weight = ref<number>(0);
const errorMessage = ref("");

const pricingType = computed(() => props.storeGoods?.goods?.pricingType ?? "FIXED");
const enabledSkus = computed(() => props.skus.filter((s) => s.status === "ENABLED"));
const enabledGroups = computed(() =>
  props.optionGroups
    .filter((g) => g.status === "ENABLED")
    .map((g) => ({
      ...g,
      options: (g.options ?? []).filter((o) => o.status === "ENABLED"),
    }))
    .filter((g) => g.options.length > 0),
);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    errorMessage.value = "";
    weight.value = 0;
    skuId.value = enabledSkus.value[0]?.id ?? null;
    const initial: Record<string, string[]> = {};
    for (const group of enabledGroups.value) {
      initial[group.id] = [];
      if (group.required && group.selectMode === "SINGLE" && group.options[0]) {
        initial[group.id] = [group.options[0].id];
      }
    }
    selectedOptions.value = initial;
  },
);

function toggleOption(group: OptionGroup, optionId: string) {
  const current = selectedOptions.value[group.id] ?? [];
  if (group.selectMode === "SINGLE") {
    selectedOptions.value = { ...selectedOptions.value, [group.id]: [optionId] };
    return;
  }
  const next = current.includes(optionId)
    ? current.filter((id) => id !== optionId)
    : [...current, optionId];
  selectedOptions.value = { ...selectedOptions.value, [group.id]: next };
}

const priceAdjust = computed(() => {
  const sku = enabledSkus.value.find((s) => s.id === skuId.value);
  let adjust = sku?.priceAdjust ?? 0;
  for (const group of enabledGroups.value) {
    const chosen = selectedOptions.value[group.id] ?? [];
    for (const option of group.options) {
      if (chosen.includes(option.id)) adjust += option.priceAdjust;
    }
  }
  return roundMoney(adjust);
});

const unitPrice = computed(() => roundMoney((props.storeGoods?.price ?? 0) + priceAdjust.value));

function confirm() {
  errorMessage.value = "";
  if (enabledSkus.value.length > 0 && !skuId.value) {
    errorMessage.value = "请选择规格";
    return;
  }
  const optionIds: string[] = [];
  for (const group of enabledGroups.value) {
    const chosen = selectedOptions.value[group.id] ?? [];
    if (group.required && chosen.length === 0) {
      errorMessage.value = `请选择「${group.name}」`;
      return;
    }
    optionIds.push(...chosen);
  }
  if (pricingType.value === "WEIGHTED" && (!Number.isFinite(weight.value) || weight.value <= 0)) {
    errorMessage.value = "请输入大于 0 的重量";
    return;
  }
  emit("confirm", {
    skuId: skuId.value,
    optionIds,
    weight: pricingType.value === "WEIGHTED" ? weight.value : 0,
  });
  emit("update:open", false);
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-[560px]">
      <DialogHeader>
        <DialogTitle>{{ props.storeGoods?.goods?.name ?? "选择商品" }}</DialogTitle>
        <DialogDescription>
          基础价 {{ formatMoney(props.storeGoods?.price ?? 0) }} / {{ props.storeGoods?.goods?.unit ?? "份" }}
        </DialogDescription>
      </DialogHeader>

      <div class="space-y-4 py-1">
        <div v-if="enabledSkus.length > 0">
          <div class="mb-2 text-sm font-medium">规格</div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="sku in enabledSkus"
              :key="sku.id"
              type="button"
              class="rounded-lg border px-4 py-2 text-sm"
              :class="skuId === sku.id ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'"
              @click="skuId = sku.id"
            >
              {{ sku.name }}
              <span v-if="sku.priceAdjust !== 0" class="ml-1 text-xs opacity-80">
                {{ sku.priceAdjust > 0 ? "+" : "" }}{{ sku.priceAdjust }}
              </span>
            </button>
          </div>
        </div>

        <div v-for="group in enabledGroups" :key="group.id">
          <div class="mb-2 flex items-center gap-2 text-sm font-medium">
            <span>{{ group.name }}</span>
            <span class="text-xs font-normal text-muted-foreground">
              {{ group.required ? "必选" : "可选" }} · {{ group.selectMode === "SINGLE" ? "单选" : "多选" }}
            </span>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="option in group.options"
              :key="option.id"
              type="button"
              class="rounded-lg border px-3 py-2 text-sm"
              :class="
                (selectedOptions[group.id] ?? []).includes(option.id)
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'hover:bg-muted'
              "
              @click="toggleOption(group, option.id)"
            >
              {{ option.name }}
              <span v-if="option.priceAdjust !== 0" class="ml-1 text-xs opacity-70">
                {{ option.priceAdjust > 0 ? "+" : "" }}{{ option.priceAdjust }}
              </span>
            </button>
          </div>
        </div>

        <div v-if="pricingType === 'WEIGHTED'">
          <div class="mb-2 text-sm font-medium">重量（{{ props.storeGoods?.goods?.unit ?? "斤" }}）</div>
          <input
            v-model.number="weight"
            type="number"
            min="0"
            step="0.01"
            placeholder="输入实际重量"
            class="h-11 w-full rounded-lg border px-3 text-lg outline-none focus-visible:border-ring"
          />
        </div>

        <p v-if="errorMessage" class="text-sm text-destructive">{{ errorMessage }}</p>
      </div>

      <DialogFooter class="flex items-center justify-between gap-2 sm:justify-between">
        <div class="text-sm">
          单价 <span class="text-lg font-semibold tabular-nums">{{ formatMoney(unitPrice) }}</span>
        </div>
        <div class="flex gap-2">
          <button type="button" class="h-10 rounded-lg border px-4 text-sm" @click="emit('update:open', false)">
            取消
          </button>
          <button
            type="button"
            class="h-10 rounded-lg bg-primary px-6 text-sm font-medium text-primary-foreground"
            @click="confirm"
          >
            加入点单
          </button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

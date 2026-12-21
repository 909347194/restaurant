import { useEffect, useState } from "react";

import { Image, Input, Text, View } from "@tarojs/components";

import {
  defaultOptionIds,
  formatMoney,
  lineAmount,
  missingRequiredOptionGroup,
  previewUnitPrice,
  reconcileOptionSelection,
  toggleOptionId,
} from "@restaurant/consumer-core";
import {
  CONSUMER_CART_MAX_QUANTITY,
  CONSUMER_CART_REMARK_MAX_LENGTH,
} from "@restaurant/shared/constants";
import type {
  ConsumerMenuItem,
} from "@restaurant/shared";

import { Button, QuantityStepper, Sheet } from "@restaurant/ui-react";

export interface OptionSheetAddPayload {
  skuId?: string;
  optionIds: string[];
  quantity: number;
  remark: string;
}

interface OptionSheetProps {
  open: boolean;
  item: ConsumerMenuItem | null;
  submitting: boolean;
  onClose: () => void;
  onAdd: (payload: OptionSheetAddPayload) => void;
}

/** 规格/口味弹层：初始选择、必选校验、单价/小计预览全部复用 consumer-core 的纯函数 */
export function OptionSheet({ open, item, submitting, onClose, onAdd }: OptionSheetProps) {
  const [skuId, setSkuId] = useState<string | null>(null);
  const [selectedOptions, setSelectedOptions] = useState<string[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [remark, setRemark] = useState("");

  const itemKey = item?.storeGoodsId ?? null;

  // 仅当弹层新打开或切换菜品时重置选择；菜单轮询刷新同一菜品不应清空用户选择
  useEffect(() => {
    if (!open || !item) return;
    setQuantity(1);
    setRemark("");
    setSkuId(item.skus[0]?.id ?? null);
    setSelectedOptions(defaultOptionIds(item));
  }, [open, itemKey]);

  // 同一菜品被菜单刷新（规格/选项下架、新增必选组）：校准失效选择，保留用户仍有效的选择
  useEffect(() => {
    if (!open || !item) return;
    setSkuId((current) => {
      const next = reconcileOptionSelection(item, current, []).skuId;
      return next === current ? current : next;
    });
    setSelectedOptions((current) => {
      const next = reconcileOptionSelection(item, null, current).optionIds;
      return next.length === current.length && next.every((id, index) => id === current[index])
        ? current
        : next;
    });
  }, [open, item]);

  const unitPrice = item ? previewUnitPrice(item, skuId, selectedOptions) : 0;
  const subtotal = lineAmount(unitPrice, quantity);
  const missingRequired = item ? missingRequiredOptionGroup(item, selectedOptions) !== null : false;
  const unavailable = !!item && !item.orderable;

  function handleToggleOption(groupId: string, optionId: string): void {
    if (!item) return;
    setSelectedOptions((current) => toggleOptionId(item, current, groupId, optionId));
  }

  function handleSubmit(): void {
    if (!item || submitting || missingRequired || !item.orderable) return;
    onAdd({
      skuId: skuId ?? undefined,
      optionIds: [...selectedOptions],
      quantity,
      remark: remark.trim(),
    });
  }

  return (
    <Sheet open={open && !!item} onClose={onClose}>
      {item ? (
        <View className="px-5 pb-6 pt-4">
          <View className="flex items-start gap-3.5">
            <View className="h-20 w-20 shrink-0 overflow-hidden rounded-2xl bg-[var(--c-primary-weak)]">
              {item.imageUrl ? (
                <Image src={item.imageUrl} mode="aspectFill" className="h-full w-full" />
              ) : (
                <View className="flex h-full w-full items-center justify-center text-[56rpx] font-bold text-[var(--c-primary)]">
                  <Text>{item.name.slice(0, 1)}</Text>
                </View>
              )}
            </View>
            <View className="min-w-0 flex-1 pt-1">
              <Text className="block text-[38rpx] font-bold leading-snug">{item.name}</Text>
              {item.description ? (
                <Text className="mt-1 block text-[24rpx] leading-relaxed text-[var(--c-muted)]">
                  {item.description}
                </Text>
              ) : null}
              <View className="mt-2 flex items-baseline gap-1">
                <Text className="text-[32rpx] font-bold text-[var(--c-primary)]">
                  {formatMoney(unitPrice)}
                </Text>
                <Text className="text-[24rpx] text-[var(--c-muted)]">/ {item.unit}</Text>
              </View>
            </View>
          </View>

          <View className="mt-5 flex flex-col gap-5">
            {/* 规格：多于一个时才显示；仅一个规格默认选中 */}
            {item.skus.length > 1 ? (
              <View>
                <View className="mb-2.5 flex items-center gap-1.5">
                  <Text className="text-[28rpx] font-semibold">规格</Text>
                  <Text className="rounded bg-[var(--c-primary-weak)] px-1.5 py-0.5 text-[24rpx] text-[var(--c-primary)]">
                    必选
                  </Text>
                </View>
                <View className="flex flex-wrap gap-2">
                  {item.skus.map((sku) => {
                    const active = skuId === sku.id;
                    return (
                      <View
                        key={sku.id}
                        className={`c-press rounded-xl px-4 py-2 ${
                          active
                            ? "bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                            : "bg-[var(--c-surface-2)] text-[var(--c-text)]"
                        }`}
                        onClick={() => setSkuId(sku.id)}
                      >
                        <Text className="text-[26rpx] font-medium">
                          {sku.name}
                          {sku.priceAdjust !== 0
                            ? ` ${sku.priceAdjust > 0 ? "+" : ""}${sku.priceAdjust}`
                            : ""}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* 选项组 */}
            {item.optionGroups.map((group) => (
              <View key={group.id}>
                <View className="mb-2.5 flex items-center gap-1.5">
                  <Text className="text-[28rpx] font-semibold">{group.name}</Text>
                  <Text
                    className={`rounded px-1.5 py-0.5 text-[24rpx] ${
                      group.required
                        ? "bg-[var(--c-primary-weak)] text-[var(--c-primary)]"
                        : "bg-[var(--c-surface-2)] text-[var(--c-muted)]"
                    }`}
                  >
                    {group.required ? "必选" : "选填"} ·{" "}
                    {group.selectMode === "SINGLE" ? "单选" : "多选"}
                  </Text>
                </View>
                <View className="flex flex-wrap gap-2">
                  {group.options.map((option) => {
                    const active = selectedOptions.includes(option.id);
                    return (
                      <View
                        key={option.id}
                        className={`c-press rounded-xl px-4 py-2 ${
                          active
                            ? "bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                            : "bg-[var(--c-surface-2)] text-[var(--c-text)]"
                        }`}
                        onClick={() => handleToggleOption(group.id, option.id)}
                      >
                        <Text className="text-[26rpx] font-medium">
                          {option.name}
                          {option.priceAdjust !== 0
                            ? ` ${option.priceAdjust > 0 ? "+" : ""}${option.priceAdjust}`
                            : ""}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            ))}

            {/* 口味备注 */}
            <View>
              <View className="mb-2 flex items-center justify-between">
                <Text className="text-[28rpx] font-semibold">口味备注</Text>
                <Text className="text-[24rpx] text-[var(--c-muted)]">
                  {remark.length}/{CONSUMER_CART_REMARK_MAX_LENGTH}
                </Text>
              </View>
              <Input
                value={remark}
                maxlength={CONSUMER_CART_REMARK_MAX_LENGTH}
                onInput={(event) => setRemark(event.detail.value.slice(0, CONSUMER_CART_REMARK_MAX_LENGTH))}
                placeholder="如：少辣、不要香菜（选填）"
                placeholderClass="c-input-placeholder"
                className="w-full rounded-xl bg-[var(--c-surface-2)] px-3.5 py-2.5 text-[32rpx]"
              />
            </View>

            <View className="flex items-center justify-between pt-1">
              <View>
                <Text className="block text-[24rpx] text-[var(--c-muted)]">数量</Text>
                <Text className="mt-0.5 block text-[36rpx] font-bold text-[var(--c-primary)]">
                  {formatMoney(subtotal)}
                </Text>
              </View>
              <QuantityStepper
                value={quantity}
                min={1}
                max={CONSUMER_CART_MAX_QUANTITY}
                disabled={submitting || unavailable}
                onChange={setQuantity}
              />
            </View>
          </View>

          <Button
            className="mt-6 h-auto w-full py-3.5 text-[30rpx] shadow-lg"
            disabled={submitting || missingRequired || unavailable}
            onClick={handleSubmit}
          >
            {unavailable
              ? item.orderableReason || "该菜品暂不可点"
              : missingRequired
                ? "请选择必选项"
                : submitting
                  ? "加入中…"
                  : `加入购物车 · ${formatMoney(subtotal)}`}
          </Button>
          {unavailable ? (
            <Text className="mt-2 block text-center text-[24rpx] text-amber-700">
              {item.soldOut
                ? "该菜品刚刚售罄，请刷新菜单后选择其他菜品"
                : "该菜品暂不可自助下单，请联系服务员"}
            </Text>
          ) : null}
        </View>
      ) : null}
    </Sheet>
  );
}
import { useEffect, useState } from "react";

import { Image, Input, Text, View } from "@tarojs/components";

import {
  defaultOptionIds,
  formatMoney,
  formatPricePerUnit,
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

import { QuantityStepper, Sheet } from "@restaurant/ui-react";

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
  const weighted = item?.pricingType === "WEIGHTED";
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
      quantity: weighted ? 1 : quantity,
      remark: remark.trim(),
    });
  }

  return (
    <Sheet open={open && !!item} onClose={onClose}>
      {item ? (
        <View className="px-5 pb-6 pt-4">
          <View className="flex items-start gap-4">
            <View className="h-[168rpx] w-[168rpx] shrink-0 overflow-hidden rounded-[24rpx] border border-[var(--c-border)]">
              {item.imageUrl ? (
                <Image src={item.imageUrl} mode="aspectFill" className="h-full w-full" />
              ) : (
                <View className="c-dish-placeholder h-full w-full">
                  <Text className="c-dish-seal text-[52rpx]">{item.name.slice(0, 1)}</Text>
                </View>
              )}
            </View>
            <View className="min-w-0 flex-1 pt-0.5">
              <Text className="c-serif block text-[40rpx] leading-snug">{item.name}</Text>
              {item.description ? (
                <Text className="mt-1.5 block text-[24rpx] leading-[1.7] text-[var(--c-muted)]">
                  {item.description}
                </Text>
              ) : null}
              {item.portionNote ? (
                <Text className="mt-1 block text-[22rpx] leading-[1.6] text-[var(--c-accent)]">
                  出品口径：{item.portionNote}
                </Text>
              ) : null}
              <View className="mt-2.5">
                <Text className="c-serif text-[34rpx] font-semibold text-[var(--c-primary)]">
                  {formatPricePerUnit(unitPrice, item.unit)}
                </Text>
              </View>
              {weighted ? (
                <Text className="mt-1 block text-[22rpx] leading-relaxed text-[var(--c-accent)]">
                  称重菜下单后由服务员称重并录入金额，购物车先不显示金额
                </Text>
              ) : null}
            </View>
          </View>

          <View className="c-hairline my-4" />

          <View className="flex flex-col gap-5">
            {/* 规格：多于一个时才显示；仅一个规格默认选中 */}
            {item.skus.length > 1 ? (
              <View>
                <View className="mb-2.5 flex items-center gap-2">
                  <Text className="text-[26rpx] font-semibold tracking-[0.06em]">规格</Text>
                  <View className="rounded-[10rpx] border border-[rgba(165,123,69,0.45)] px-2 py-0.5">
                    <Text className="text-[20rpx] tracking-[0.08em] text-[var(--c-accent)]">必选</Text>
                  </View>
                </View>
                <View className="flex flex-wrap gap-2">
                  {item.skus.map((sku) => {
                    const active = skuId === sku.id;
                    return (
                      <View
                        key={sku.id}
                        className={`c-press rounded-[20rpx] border px-4 py-2.5 ${
                          active
                            ? "border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                            : "border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]"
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
                <View className="mb-2.5 flex items-center gap-2">
                  <Text className="text-[26rpx] font-semibold tracking-[0.06em]">{group.name}</Text>
                  <View
                    className={`rounded-[10rpx] border px-2 py-0.5 ${
                      group.required
                        ? "border-[rgba(165,123,69,0.45)] text-[var(--c-accent)]"
                        : "border-[var(--c-border)] text-[var(--c-muted)]"
                    }`}
                  >
                    <Text className="text-[20rpx] tracking-[0.06em]">
                      {group.required ? "必选" : "选填"} ·{" "}
                      {group.selectMode === "SINGLE" ? "单选" : "多选"}
                    </Text>
                  </View>
                </View>
                <View className="flex flex-wrap gap-2">
                  {group.options.map((option) => {
                    const active = selectedOptions.includes(option.id);
                    return (
                      <View
                        key={option.id}
                        className={`c-press rounded-[20rpx] border px-4 py-2.5 ${
                          active
                            ? "border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                            : "border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]"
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
                <Text className="text-[26rpx] font-semibold tracking-[0.06em]">口味备注</Text>
                <Text className="text-[22rpx] text-[var(--c-muted)]">
                  {remark.length}/{CONSUMER_CART_REMARK_MAX_LENGTH}
                </Text>
              </View>
              <Input
                value={remark}
                maxlength={CONSUMER_CART_REMARK_MAX_LENGTH}
                onInput={(event) => setRemark(event.detail.value.slice(0, CONSUMER_CART_REMARK_MAX_LENGTH))}
                placeholder="如：少辣、不要香菜（选填）"
                placeholderClass="c-input-placeholder"
                className="c-field w-full px-3.5 py-2.5 text-[32rpx]"
              />
            </View>

            <View className="flex items-center justify-between border-t border-[var(--c-border)] pt-4">
              <View>
                <Text className="block text-[22rpx] tracking-[0.08em] text-[var(--c-muted)]">
                  {weighted ? "称重计价" : "数量"}
                </Text>
                {weighted ? (
                  <Text className="mt-1 block text-[24rpx] text-[var(--c-muted)]">金额待服务员称重录入</Text>
                ) : (
                  <Text className="c-serif mt-1 block text-[38rpx] font-semibold text-[var(--c-primary)]">
                    {formatMoney(subtotal)}
                  </Text>
                )}
              </View>
              {weighted ? (
                <View className="rounded-full border border-[var(--c-border)] px-3 py-1.5">
                  <Text className="text-[22rpx] text-[var(--c-muted)]">1 份 · 待称重</Text>
                </View>
              ) : (
                <QuantityStepper
                  value={quantity}
                  min={1}
                  max={CONSUMER_CART_MAX_QUANTITY}
                  disabled={submitting || unavailable}
                  onChange={setQuantity}
                />
              )}
            </View>
          </View>

          <View
            className={`c-press c-btn-primary mt-6 ${submitting || missingRequired || unavailable ? "opacity-45" : ""}`}
            onClick={handleSubmit}
          >
            <Text>
              {unavailable
                ? item.orderableReason || "该菜品暂不可点"
                : missingRequired
                  ? "请选择必选项"
                  : submitting
                    ? "加入中…"
                    : weighted
                      ? "加入购物车（待称重）"
                      : `加入购物车 · ${formatMoney(subtotal)}`}
            </Text>
          </View>
          {unavailable ? (
            <Text className="mt-2 block text-center text-[24rpx] text-[#7c2b20]">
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

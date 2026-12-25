import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import type { GoodsSku, OptionGroup, StoreGoods } from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { formatMoney } from "@/src/shared/format/money";
import {
  normalizeItemRemark,
  selectionError,
  specText,
  TAKEOUT_ITEM_REMARK_MAX,
  takeoutLineKey,
  takeoutUnitPrice,
  type TakeoutLine,
} from "../lib/takeout-cart";

export interface TakeoutOptionSheetProps {
  /** 要选规格/选项的门店菜品 */
  item: StoreGoods;
  /** 已过滤为 ENABLED 的规格与选项组（调用方负责过滤） */
  skus: GoodsSku[];
  groups: OptionGroup[];
  onClose: () => void;
  onConfirm: (line: TakeoutLine) => void;
}

/**
 * 外带快单的「选规格 / 选口味」浮层（极简版）。
 *
 * 只做服务员代点外带真正会碰到的事：选一个规格（单选）、勾几组口味（单选/多选、必选校验）。
 * 校验与算价都用 lib/takeout-cart.ts 的纯函数，和后端 createOrderInTx 同口径；
 * 最终金额仍以服务端快照为准。
 */
export function TakeoutOptionSheet({
  item,
  skus,
  groups,
  onClose,
  onConfirm,
}: TakeoutOptionSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const goodsName = item.goods?.name ?? "菜品";
  const [skuId, setSkuId] = useState<string>(() => skus[0]?.id ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const [remark, setRemark] = useState("");
  const [error, setError] = useState<string | null>(null);

  const selectedSku = useMemo(() => skus.find((sku) => sku.id === skuId) ?? null, [skus, skuId]);
  const unitPrice = useMemo(
    () => takeoutUnitPrice(item.price, selectedSku, groups, picked),
    [item.price, selectedSku, groups, picked],
  );

  const toggleOption = (group: OptionGroup, optionId: string) => {
    setError(null);
    setPicked((prev) => {
      const isPicked = prev.includes(optionId);
      if (group.selectMode === "SINGLE") {
        // 单选组：再点已选项 = 取消（必选组取消后由提交校验拦），点别的 = 替换本组
        const others = prev.filter(
          (id) => id === optionId || !(group.options ?? []).some((option) => option.id === id),
        );
        return isPicked ? others.filter((id) => id !== optionId) : [...others, optionId];
      }
      return isPicked ? prev.filter((id) => id !== optionId) : [...prev, optionId];
    });
  };

  const confirm = () => {
    const invalid = selectionError(groups, picked);
    if (invalid) {
      setError(invalid);
      return;
    }
    const optionIds = [...picked].sort();
    const itemRemark = normalizeItemRemark(remark);
    onConfirm({
      key: takeoutLineKey({
        storeGoodsId: item.id,
        skuId: selectedSku?.id,
        optionIds,
        remark: itemRemark,
      }),
      storeGoodsId: item.id,
      goodsName,
      specText: specText(selectedSku, groups, optionIds),
      unitPrice,
      quantity: 1,
      ...(itemRemark ? { remark: itemRemark } : {}),
      ...(selectedSku ? { skuId: selectedSku.id } : {}),
      ...(optionIds.length > 0 ? { optionIds } : {}),
    });
  };

  return (
    <View className="absolute inset-0 z-30 justify-end">
      <Pressable
        className="absolute inset-0 bg-black/40"
        accessibilityLabel="关闭选规格"
        onPress={onClose}
      />

      <View
        className="bg-card rounded-t-3xl px-5 pt-5"
        style={[
          { paddingBottom: Math.max(insets.bottom, 12) + 10, maxHeight: "86%" },
          sheetFrameStyle(isWide, insets.bottom),
        ]}
      >
        <View className="flex-row items-start justify-between">
          <View className="flex-1 pr-3">
            <Text className="text-foreground text-[17px] font-bold">{goodsName}</Text>
            <Text className="text-muted-foreground mt-0.5 text-[12px]">
              基础价 {formatMoney(item.price)} · 选好规格口味加入外带车
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭选规格"
            onPress={onClose}
            className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={X} size={18} className="text-foreground" />
          </Pressable>
        </View>

        <ScrollView
          className="mt-3"
          contentContainerStyle={{ paddingBottom: 6 }}
          showsVerticalScrollIndicator={false}
        >
          {skus.length > 0 ? (
            <View>
              <Text className="text-foreground text-[13px] font-semibold">规格（必选）</Text>
              <View className="mt-2 flex-row flex-wrap gap-2">
                {skus.map((sku) => {
                  const active = sku.id === skuId;
                  return (
                    <Pressable
                      key={sku.id}
                      accessibilityRole="button"
                      accessibilityLabel={sku.name}
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        setSkuId(sku.id);
                        setError(null);
                      }}
                      className={`h-9 items-center justify-center rounded-full px-3.5 active:opacity-85 ${
                        active ? "bg-primary" : "bg-muted"
                      }`}
                    >
                      <Text
                        className={`text-[13px] font-semibold ${
                          active ? "text-primary-foreground" : "text-foreground"
                        }`}
                      >
                        {sku.name}
                        {sku.priceAdjust !== 0
                          ? ` ${sku.priceAdjust > 0 ? "+" : ""}${formatMoney(sku.priceAdjust)}`
                          : ""}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {groups.map((group) => (
            <View key={group.id} className="mt-4">
              <Text className="text-foreground text-[13px] font-semibold">
                {group.name}
                {group.required
                  ? "（必选）"
                  : group.selectMode === "MULTIPLE"
                    ? "（可多选）"
                    : "（可选）"}
              </Text>
              <View className="mt-2 flex-row flex-wrap gap-2">
                {(group.options ?? []).map((option) => {
                  const active = picked.includes(option.id);
                  return (
                    <Pressable
                      key={option.id}
                      accessibilityRole="button"
                      accessibilityLabel={option.name}
                      accessibilityState={{ selected: active }}
                      onPress={() => toggleOption(group, option.id)}
                      className={`h-9 items-center justify-center rounded-full px-3.5 active:opacity-85 ${
                        active ? "bg-primary" : "bg-muted"
                      }`}
                    >
                      <Text
                        className={`text-[13px] font-semibold ${
                          active ? "text-primary-foreground" : "text-foreground"
                        }`}
                      >
                        {option.name}
                        {option.priceAdjust !== 0
                          ? ` ${option.priceAdjust > 0 ? "+" : ""}${formatMoney(option.priceAdjust)}`
                          : ""}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))}

          <View className="mt-4">
            <Text className="text-foreground text-[13px] font-semibold">这道菜的备注（选填）</Text>
            <Input
              className="mt-2"
              value={remark}
              onChangeText={(text) => setRemark(text.slice(0, TAKEOUT_ITEM_REMARK_MAX))}
              placeholder="例如：不要香菜、少冰"
              accessibilityLabel="这道菜的备注"
              maxLength={TAKEOUT_ITEM_REMARK_MAX}
            />
          </View>
        </ScrollView>

        {error ? <InlineError message={error} /> : null}

        <Button className="mt-4" onPress={confirm}>
          <Text>加入外带车 · {formatMoney(unitPrice)}</Text>
        </Button>
      </View>
    </View>
  );
}

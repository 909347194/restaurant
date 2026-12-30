import { Image, Text, View } from "@tarojs/components";

import { formatPricePerUnit, menuItemFromPrice } from "@restaurant/consumer-core";
import { Button } from "@restaurant/ui-react";
import type { ConsumerMenuItem } from "@restaurant/shared";

interface MenuItemCardProps {
  item: ConsumerMenuItem;
  variant: "row" | "tile";
  adding?: boolean;
  disabled?: boolean;
  onAdd: () => void;
}

function describeItem(item: ConsumerMenuItem): string {
  const parts: string[] = [];
  if (item.pricingType === "WEIGHTED") parts.push("称重计价");
  if (item.portionNote) parts.push(item.portionNote);
  if (item.skus.length > 1) parts.push(`${item.skus.length} 种规格`);
  if (item.optionGroups.length > 0) parts.push(item.optionGroups.some((g) => g.required) ? "需选口味" : "可选口味");
  return parts.join(" · ");
}

/** 菜品卡片：row=快捷点单横向图文卡；tile=聚餐模板大图卡（与 H5 两模板对齐） */
export function MenuItemCard({
  item,
  variant,
  adding = false,
  disabled = false,
  onAdd,
}: MenuItemCardProps) {
  const describe = describeItem(item);
  const fromPrice = formatPricePerUnit(menuItemFromPrice(item), item.unit);
  const showAddButton = item.orderable;

  const addButton = showAddButton ? (
    <Button
      size="icon"
      className="h-9 w-9 shrink-0 rounded-full bg-[var(--c-primary)] p-0 text-[34rpx] font-medium leading-none text-[var(--c-on-primary)] shadow-none"
      loading={adding}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation?.();
        onAdd();
      }}
    >
      +
    </Button>
  ) : (
    <View className="shrink-0 rounded-[12rpx] border border-[var(--c-border)] px-2.5 py-1">
      <Text className="text-[22rpx] font-medium text-[var(--c-muted)]">
        {item.soldOut ? "已售罄" : item.orderableReason || "暂不可点"}
      </Text>
    </View>
  );

  if (variant === "tile") {
    return (
      <View
        className={`c-card c-press overflow-hidden ${item.orderable ? "" : "opacity-70"}`}
        onClick={onAdd}
      >
        <View className="relative h-[300rpx] w-full overflow-hidden">
          {item.imageUrl ? (
            <Image
              src={item.imageUrl}
              mode="aspectFill"
              lazyLoad
              className="h-full w-full"
            />
          ) : (
            <View className="c-dish-placeholder h-full w-full">
              <Text className="c-dish-seal text-[68rpx]">{item.name.slice(0, 1)}</Text>
            </View>
          )}
          {item.soldOut ? (
            <View className="c-sold-out-veil">
              <Text className="c-serif text-[26rpx] tracking-[0.14em]">已售罄</Text>
              <Text className="mt-1 text-[16rpx] tracking-[0.22em] opacity-70">SOLD OUT</Text>
            </View>
          ) : null}
        </View>
        <View className="p-3.5 pb-3.5 pt-3">
          <Text className="c-serif block truncate text-[31rpx] leading-snug">
            {item.name}
          </Text>
          {item.description ? (
            <Text
              className="mt-1.5 text-[23rpx] leading-[1.7] text-[var(--c-muted)]"
              style={{
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {item.description}
            </Text>
          ) : null}
          <View className="mt-3 flex items-end justify-between gap-2 border-t border-[var(--c-border)] pt-2.5">
            <View className="min-w-0">
              <View className="flex items-baseline gap-1">
                <Text className="c-serif text-[33rpx] font-semibold text-[var(--c-primary)]">
                  {fromPrice}
                </Text>
                {item.skus.length > 1 ? (
                  <Text className="text-[21rpx] text-[var(--c-muted)]">起</Text>
                ) : null}
              </View>
              {describe ? (
                <Text className="mt-1.5 block truncate text-[21rpx] tracking-[0.03em] text-[var(--c-muted)]">
                  {describe}
                </Text>
              ) : null}
            </View>
            {addButton}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View
      className={`c-card c-press flex gap-3.5 p-3.5 ${item.orderable ? "" : "opacity-70"}`}
      onClick={onAdd}
    >
      <View className="relative h-[184rpx] w-[184rpx] shrink-0 overflow-hidden rounded-[24rpx]">
        {item.imageUrl ? (
          <Image src={item.imageUrl} mode="aspectFill" lazyLoad className="h-full w-full" />
        ) : (
          <View className="c-dish-placeholder h-full w-full">
            <Text className="c-dish-seal text-[56rpx]">{item.name.slice(0, 1)}</Text>
          </View>
        )}
        {item.soldOut ? (
          <View className="c-sold-out-veil">
            <Text className="c-serif text-[24rpx] tracking-[0.1em]">已售罄</Text>
          </View>
        ) : null}
      </View>

      <View className="flex min-w-0 flex-1 flex-col">
        <Text className="c-serif block truncate text-[32rpx] leading-snug">
          {item.name}
        </Text>
        {item.description ? (
          <Text
            className="mt-1.5 text-[23rpx] leading-[1.7] text-[var(--c-muted)]"
            style={{
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {item.description}
          </Text>
        ) : null}
        <View className="mt-auto flex items-end justify-between gap-2 pt-2.5">
          <View className="min-w-0">
            <View className="flex items-baseline gap-1">
              <Text className="c-serif text-[34rpx] font-semibold text-[var(--c-primary)]">
                {fromPrice}
              </Text>
              {item.skus.length > 1 ? (
                <Text className="text-[21rpx] text-[var(--c-muted)]">起</Text>
              ) : null}
            </View>
            {describe ? (
              <Text className="mt-1.5 block truncate text-[21rpx] tracking-[0.03em] text-[var(--c-muted)]">
                {describe}
              </Text>
            ) : null}
          </View>
          {addButton}
        </View>
      </View>
    </View>
  );
}
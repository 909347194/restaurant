import { Image, Text, View } from "@tarojs/components";

import { formatMoney, menuItemFromPrice } from "@restaurant/consumer-core";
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
  if (item.skus.length > 1) parts.push(`${item.skus.length} 种规格`);
  if (item.optionGroups.length > 0) parts.push("可选口味");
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
  const fromPrice = formatMoney(menuItemFromPrice(item));
  const showAddButton = item.orderable;

  const addButton = showAddButton ? (
    <View
      className={`c-press flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md ${
        adding || disabled ? "opacity-60" : ""
      }`}
      onClick={(event) => {
        event.stopPropagation?.();
        if (adding || disabled) return;
        onAdd();
      }}
    >
      {adding ? (
        <View className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
      ) : (
        <Text className="text-[20px] leading-none">+</Text>
      )}
    </View>
  ) : (
    <View className="shrink-0 rounded-full bg-[var(--c-surface-2)] px-2.5 py-1">
      <Text className="text-[10.5px] font-medium text-[var(--c-muted)]">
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
        <View className="relative h-[124px] w-full overflow-hidden bg-[var(--c-primary-weak)]">
          {item.imageUrl ? (
            <Image
              src={item.imageUrl}
              mode="aspectFill"
              lazyLoad
              className="h-full w-full"
            />
          ) : (
            <View className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--c-primary-weak)] to-[var(--c-surface-2)] text-[40px] font-bold text-[var(--c-primary)] opacity-70">
              <Text>{item.name.slice(0, 1)}</Text>
            </View>
          )}
          {item.soldOut ? (
            <View className="absolute inset-0 flex items-center justify-center bg-black/45">
              <Text className="text-[13px] font-semibold text-white">已售罄</Text>
            </View>
          ) : null}
        </View>
        <View className="flex items-end justify-between gap-2 p-3">
          <View className="min-w-0 flex-1">
            <Text className="block truncate text-[14.5px] font-semibold leading-snug">
              {item.name}
            </Text>
            {item.description ? (
              <Text className="mt-1 block truncate text-[11.5px] text-[var(--c-muted)]">
                {item.description}
              </Text>
            ) : null}
            <View className="mt-1.5 flex items-baseline gap-1">
              <Text className="text-[15px] font-bold text-[var(--c-primary)]">{fromPrice}</Text>
              {item.skus.length > 1 ? (
                <Text className="text-[10.5px] text-[var(--c-muted)]">起</Text>
              ) : null}
            </View>
            {describe ? (
              <Text className="mt-0.5 block truncate text-[10px] text-[var(--c-muted)]">
                {describe}
              </Text>
            ) : null}
          </View>
          {addButton}
        </View>
      </View>
    );
  }

  return (
    <View
      className={`c-card c-press flex gap-3 p-3 ${item.orderable ? "" : "opacity-70"}`}
      onClick={onAdd}
    >
      <View className="relative h-[88px] w-[88px] shrink-0 overflow-hidden rounded-2xl bg-[var(--c-primary-weak)]">
        {item.imageUrl ? (
          <Image src={item.imageUrl} mode="aspectFill" lazyLoad className="h-full w-full" />
        ) : (
          <View className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--c-primary-weak)] to-[var(--c-surface-2)] text-[30px] font-bold text-[var(--c-primary)] opacity-70">
            <Text>{item.name.slice(0, 1)}</Text>
          </View>
        )}
        {item.soldOut ? (
          <View className="absolute inset-0 flex items-center justify-center bg-black/45">
            <Text className="text-[12px] font-semibold text-white">已售罄</Text>
          </View>
        ) : null}
      </View>

      <View className="flex min-w-0 flex-1 flex-col">
        <Text className="block truncate text-[15px] font-semibold leading-snug">
          {item.name}
        </Text>
        {item.description ? (
          <Text
            className="mt-1 text-[12px] leading-relaxed text-[var(--c-muted)]"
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
        <View className="mt-auto flex items-end justify-between gap-2 pt-2">
          <View className="min-w-0">
            <View className="flex items-baseline gap-1">
              <Text className="text-[16px] font-bold text-[var(--c-primary)]">{fromPrice}</Text>
              {item.skus.length > 1 ? (
                <Text className="text-[11px] text-[var(--c-muted)]">起</Text>
              ) : null}
            </View>
            {describe ? (
              <Text className="mt-0.5 block truncate text-[10.5px] text-[var(--c-muted)]">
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
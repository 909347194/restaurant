import { Pressable, useWindowDimensions, View } from "react-native";
import { router } from "expo-router";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { featureState } from "@/src/core/features/availability";
import { gridTileWidth } from "@/src/core/ui/responsive";
import type { WorkbenchEntry } from "../entries";

/**
 * 工作台入口卡片（新视觉：白卡片 + 大圆角 + 浅绿图标底）。
 *
 * 未接入的能力在卡片上就标出来（右上角"待接入"胶囊），避免用户点进去才发现"这里还没有"——
 * 门店同事每天用几十次，多余的一次点击就是效率损失。
 */
export function EntryTile({ entry }: { entry: WorkbenchEntry }) {
  const state = featureState(entry.feature);
  const pending = state.app === "pending";
  // 横屏 / 宽屏自动多列（竖屏 2 列 → 宽屏 3~4 列），宽度按视口实算，避免百分比 + gap 换行溢出
  const { width: windowWidth } = useWindowDimensions();
  const { width: tileWidth } = gridTileWidth(windowWidth);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}${pending ? "（待接入）" : ""}`}
      onPress={() => router.push(entry.href)}
      style={{ width: tileWidth }}
      className="border-border/70 bg-card active:bg-accent/70 rounded-3xl border p-4"
    >
      <View className="flex-row items-start justify-between">
        <View className="bg-primary/10 h-11 w-11 items-center justify-center rounded-2xl">
          <Icon as={entry.icon} size={20} className="text-primary" />
        </View>
        {pending ? (
          <View className="bg-muted mt-0.5 rounded-full px-2 py-0.5">
            <Text className="text-muted-foreground text-[10px] font-medium">待接入</Text>
          </View>
        ) : null}
      </View>

      <Text className="text-foreground mt-3 text-[15px] font-semibold tracking-tight">
        {entry.title}
      </Text>
      <Text className="text-muted-foreground mt-1 text-[12px] leading-4" numberOfLines={2}>
        {entry.description}
      </Text>
    </Pressable>
  );
}

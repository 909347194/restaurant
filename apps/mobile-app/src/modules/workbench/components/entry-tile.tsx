import { Pressable, View } from "react-native";
import { router } from "expo-router";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { featureState } from "@/src/core/features/availability";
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

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}${pending ? "（待接入）" : ""}`}
      onPress={() => router.push(entry.href)}
      className="border-border/70 bg-card active:bg-accent/70 w-[48.5%] rounded-3xl border p-4"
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

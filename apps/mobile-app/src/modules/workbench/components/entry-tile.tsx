import { Pressable, View } from "react-native";
import { router } from "expo-router";

import { Badge } from "@/components/ui/badge";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { featureState } from "@/src/core/features/availability";
import type { WorkbenchEntry } from "../entries";

/**
 * 工作台入口卡片。
 * 未接入的能力在卡片上就标出来（角标），避免用户点进去才发现"这里还没有"——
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
      className="border-border bg-card active:bg-accent w-[48.5%] rounded-2xl border p-4"
    >
      <View className="flex-row items-start justify-between">
        <View className="bg-primary/10 h-10 w-10 items-center justify-center rounded-xl">
          <Icon as={entry.icon} size={20} className="text-primary" />
        </View>
        {pending ? (
          <Badge variant="outline" className="px-2 py-0">
            <Text className="text-[10px]">待接入</Text>
          </Badge>
        ) : null}
      </View>

      <Text className="mt-3 text-base font-semibold">{entry.title}</Text>
      <Text variant="muted" className="mt-1 text-xs leading-4" numberOfLines={2}>
        {entry.description}
      </Text>
    </Pressable>
  );
}

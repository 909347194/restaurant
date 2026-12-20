import { Construction } from "lucide-react-native";
import { View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import type { FeatureState } from "../features/availability";

const BACKEND_LABEL: Record<FeatureState["backend"], string> = {
  ready: "接口就绪",
  partial: "接口部分就绪",
  missing: "接口待落地",
};

/**
 * 「待接入」占位（新视觉：白卡片 + 浅米图标底，状态用柔和胶囊表达）。
 *
 * 硬规矩：没有真实数据就明确显示"还没接"，绝不用假数据撑页面。
 * 占位里同时写清「后端缺什么」，让下一个接手的人不必再翻一遍文档。
 */
export function PendingFeature({
  title,
  state,
  className,
}: {
  title: string;
  state: FeatureState;
  className?: string;
}) {
  const backendReady = state.backend === "ready";

  return (
    <View className={cn("mt-5", className)}>
      <View className="border-border/70 bg-card rounded-3xl border p-5">
        <View className="flex-row items-center gap-3">
          <View className="bg-accent h-11 w-11 items-center justify-center rounded-2xl">
            <Icon as={Construction} size={20} className="text-primary" />
          </View>
          <View className="flex-1">
            <Text className="text-foreground text-[16px] font-semibold">{title}尚未接入</Text>
            <Text className="text-muted-foreground mt-0.5 text-[12px]">
              {backendReady ? "后端接口已就绪，App 端界面待实现" : "等待后端接口落地"}
            </Text>
          </View>
        </View>

        <View className="mt-4 flex-row flex-wrap gap-2">
          <View className={cn("rounded-full px-2.5 py-1", backendReady ? "bg-primary/10" : "bg-muted")}>
            <Text
              className={cn(
                "text-[11px] font-medium",
                backendReady ? "text-primary" : "text-muted-foreground",
              )}
            >
              {BACKEND_LABEL[state.backend]}
            </Text>
          </View>
          <View className="bg-muted rounded-full px-2.5 py-1">
            <Text className="text-muted-foreground text-[11px] font-medium">App 端待实现</Text>
          </View>
        </View>

        <Text className="text-muted-foreground mt-4 text-[13px] leading-6">{state.note}</Text>
      </View>
    </View>
  );
}

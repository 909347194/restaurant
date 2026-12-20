import { Construction } from "lucide-react-native";
import { View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { FeatureState } from "../features/availability";

const BACKEND_LABEL: Record<FeatureState["backend"], string> = {
  ready: "接口就绪",
  partial: "接口部分就绪",
  missing: "接口待落地",
};

/**
 * 「待接入」占位。
 *
 * 这是本项目的一条硬规矩：没有真实数据就明确显示"还没接"，绝不用假数据撑页面。
 * 门店会据此排班、结账、核算工资——一个看起来正常的假数字，比一个空页面危险得多。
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
    <View className={cn("mt-6", className)}>
      <View className="border-border bg-card rounded-2xl border p-5">
        <View className="flex-row items-center gap-2">
          <View className="bg-muted h-10 w-10 items-center justify-center rounded-full">
            <Icon as={Construction} size={20} className="text-muted-foreground" />
          </View>
          <View className="flex-1">
            <Text variant="large">{title}尚未接入</Text>
            <Text variant="muted" className="mt-0.5">
              {backendReady ? "后端接口已就绪，App 端界面待实现" : "等待后端接口落地"}
            </Text>
          </View>
        </View>

        <View className="mt-4 flex-row flex-wrap gap-2">
          <Badge variant={backendReady ? "secondary" : "outline"}>
            <Text>{BACKEND_LABEL[state.backend]}</Text>
          </Badge>
          <Badge variant="outline">
            <Text>App 端待实现</Text>
          </Badge>
        </View>

        <Text variant="muted" className="mt-4 leading-6">
          {state.note}
        </Text>
      </View>
    </View>
  );
}

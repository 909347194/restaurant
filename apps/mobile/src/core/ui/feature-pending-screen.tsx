import { View } from "react-native";

import { Text } from "@/components/ui/text";
import { Screen, ScreenScroll } from "./screen";
import { ScreenHeader } from "./screen-header";
import { PendingFeature } from "./pending-feature";
import { featureState, type FeatureKey } from "../features/availability";

/**
 * 「待接入」整页。
 *
 * 12 个二级页里有 7 个后端接口还没落地，如果每个页面各写一遍占位文案，
 * 必然会漂移成「这个说下周、那个说已排期」。统一由可用性登记表驱动，
 * 页面只声明自己是哪个能力，文案与缺口说明都来自同一处。
 */
export function FeaturePendingScreen({
  feature,
  title,
  description,
}: {
  feature: FeatureKey;
  title: string;
  description?: string;
}) {
  const state = featureState(feature);

  return (
    <Screen>
      <ScreenHeader title={title} description={description} />
      <ScreenScroll>
        <PendingFeature title={state.label} state={state} className="mt-2" />
        <View className="mt-6 rounded-2xl border border-dashed border-border p-4">
          <Text variant="muted" className="text-xs leading-5">
            本页保留入口与骨架，接口落地后直接替换内容区，不改路由、不改权限判定。
          </Text>
        </View>
      </ScreenScroll>
    </Screen>
  );
}

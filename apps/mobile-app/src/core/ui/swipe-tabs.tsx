import { type ReactNode, useMemo } from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS, useSharedValue } from "react-native-reanimated";

import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/** 横向滑动换列的唯一口径：阈值与左边缘保留区（26pt 与 EdgeSwipeBack 触发区一致） */
const SWIPE_DISTANCE = 48;
const SWIPE_EDGE = 26;

export interface SwipeTabItem<T extends string> {
  key: T;
  label: string;
  badge?: string | null;
  /** 角标的无障碍朗读文案（如「3 条顾客未读」）；不传则只读数字 */
  badgeAccessibilityLabel?: string;
  accessibilityLabel?: string;
}

/**
 * 顶部一级导航：透明底、等宽居中文字、选中「主题色文字 + 底部短横线」。
 * 门店页（现场/顾客/后厨）与考勤页（打卡/工资）共用同一套样式与触控尺寸，避免各页各画一版。
 */
export function SwipeTabBar<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: readonly SwipeTabItem<T>[];
  active: T;
  onChange: (key: T) => void;
}) {
  return (
    <View className="flex-row" accessibilityRole="tablist">
      {tabs.map((item) => {
        const selected = active === item.key;
        return (
          <Pressable
            key={item.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={item.accessibilityLabel ?? item.label}
            onPress={() => onChange(item.key)}
            className="relative flex-1 items-center justify-center py-3 active:opacity-75"
          >
            <View className="flex-row items-center gap-1.5">
              <Text
                className={cn(
                  "text-[15px]",
                  selected ? "text-primary font-semibold" : "text-muted-foreground font-medium",
                )}
              >
                {item.label}
              </Text>
              {item.badge ? (
                <View
                  accessibilityLabel={
                    item.badgeAccessibilityLabel ?? `${item.label} ${item.badge} 条未读`
                  }
                  className="bg-destructive h-[18px] min-w-[18px] items-center justify-center rounded-full px-1"
                >
                  <Text className="text-[10px] font-bold leading-4 text-white">{item.badge}</Text>
                </View>
              ) : null}
            </View>
            {selected ? (
              <View className="bg-primary absolute bottom-0 h-[2.5px] w-7 rounded-full" />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * 内容区横向滑动切列（向左滑 = 下一列 +1，向右滑 = 上一列 -1）。
 *
 * - 手动激活：横向位移超过 14pt 且明显大于纵向（1.5 倍）才抢手势；纵向滚动仍由页面 ScrollView 处理；
 * - 左边缘 26pt 内向右滑交给侧滑返回，不在这里切列；
 * - 只用 pan 终点位移判定，不做跟手位移动画（各列内容高度/状态独立，与门店页口径一致）。
 */
export function TabSwipeArea({
  onStep,
  children,
  className,
}: {
  onStep: (direction: 1 | -1) => void;
  children: ReactNode;
  className?: string;
}) {
  const swipeStartX = useSharedValue(0);
  const swipeStartY = useSharedValue(0);
  const swipeTracking = useSharedValue(false);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .manualActivation(true)
        .onTouchesDown((event) => {
          "worklet";
          const touch = event.changedTouches[0];
          if (!touch) {
            swipeTracking.value = false;
            return;
          }
          swipeStartX.value = touch.x;
          swipeStartY.value = touch.y;
          swipeTracking.value = true;
        })
        .onTouchesMove((event, manager) => {
          "worklet";
          if (!swipeTracking.value) return;
          const touch = event.changedTouches[0];
          if (!touch) return;
          const dx = touch.x - swipeStartX.value;
          const dy = touch.y - swipeStartY.value;
          // 左边缘向右滑交给 EdgeSwipeBack / iOS 原生侧滑返回，不在这里切列
          if (swipeStartX.value <= SWIPE_EDGE && dx > 0) {
            swipeTracking.value = false;
            manager.fail();
            return;
          }
          const absX = Math.abs(dx);
          const absY = Math.abs(dy);
          if (absX > 14 && absX > absY * 1.5) {
            swipeTracking.value = false;
            manager.activate();
          } else if (absY > 12 && absY >= absX) {
            // 纵向滚动优先：让页面自己的 ScrollView / FlatList 处理
            swipeTracking.value = false;
            manager.fail();
          }
        })
        .onEnd((event) => {
          "worklet";
          if (event.translationX <= -SWIPE_DISTANCE) runOnJS(onStep)(1);
          else if (event.translationX >= SWIPE_DISTANCE) runOnJS(onStep)(-1);
        })
        .onFinalize(() => {
          "worklet";
          swipeTracking.value = false;
        }),
    [onStep, swipeStartX, swipeStartY, swipeTracking],
  );

  return (
    <GestureDetector gesture={gesture}>
      <View className={cn("flex-1", className)} collapsable={false}>
        {children}
      </View>
    </GestureDetector>
  );
}
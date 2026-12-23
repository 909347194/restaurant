import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { Dimensions, Platform, StyleSheet, View, type ViewProps } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { router, useSegments } from "expo-router";

import { AnimatedView } from "@/src/core/ui/animated-view";

/** 左侧边缘触发区宽度（pt）：与微信一致，只认从左边缘起手的横向滑动 */
const EDGE_WIDTH = 26;
/** 判定为「返回」的位移 / 速度阈值：滑动超过屏宽 30% 或甩动速度够快即返回 */
const DISTANCE_RATIO = 0.3;
const FLING_VELOCITY = 700;

/**
 * 微信式边缘侧滑返回。
 *
 * 平台分工：
 * - iOS：由原生栈（react-native-screens）提供带上一页视差的边缘侧滑手势，这里不包手势，避免双重拦截；
 * - Android：原生栈没有跨机型的边缘侧滑（只有系统返回手势/返回键），这里用「左边缘起手的全屏 Pan」补齐：
 *   手指跟随位移、松手超过阈值或快速甩动即返回上一级，不够则弹回；只在 `router.canGoBack()` 时启用。
 *
 * 为什么用手动激活（manualActivation）：手势观察器包在整个内容外层，普通点击、列表纵向滚动、横向轮播
 * 都会照常交给子视图——只有「起点在左边缘 26pt 内 + 明确向右」才激活，其余情况直接 fail。
 */
export function EdgeSwipeBack({ children }: { children: ReactNode }) {
  const platformEnabled = Platform.OS === "android";
  // 订阅路由变化：push / pop 后重新判断能否返回（segments 变化即代表路由栈变了）
  const segments = useSegments();
  const segmentsKey = segments.join("/");
  const canGoBack = useMemo(
    () => platformEnabled && router.canGoBack(),
    [platformEnabled, segmentsKey],
  );

  const width = useSharedValue(Dimensions.get("window").width);
  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const tracking = useSharedValue(false);

  useEffect(() => {
    width.value = Dimensions.get("window").width;
  }, [segments, width]);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
  }, []);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(canGoBack)
        .manualActivation(true)
        .onTouchesDown((event, _manager) => {
          "worklet";
          const touch = event.changedTouches[0];
          if (!touch) {
            tracking.value = false;
            return;
          }
          startX.value = touch.x;
          startY.value = touch.y;
          tracking.value = touch.x <= EDGE_WIDTH;
        })
        .onTouchesMove((event, manager) => {
          "worklet";
          if (!tracking.value) return;
          const touch = event.changedTouches[0];
          if (!touch) return;
          const dx = touch.x - startX.value;
          const dy = Math.abs(touch.y - startY.value);
          // 横向意图明确（右滑且横向位移大于纵向）→ 激活；纵向滚动 / 左滑 → 放手给子视图
          if (dx > 8 && dx > dy) {
            tracking.value = false;
            manager.activate();
          } else if (dy > 12 || dx < -12) {
            tracking.value = false;
            manager.fail();
          }
        })
        .onUpdate((event) => {
          "worklet";
          translateX.value = Math.max(0, event.translationX);
        })
        .onEnd((event) => {
          "worklet";
          const shouldBack =
            event.translationX > width.value * DISTANCE_RATIO ||
            (event.velocityX > FLING_VELOCITY && event.translationX > 40);
          if (shouldBack) {
            runOnJS(goBack)();
            translateX.value = withTiming(0, { duration: 160 });
          } else {
            translateX.value = withSpring(0, { damping: 24, stiffness: 260 });
          }
        })
        .onFinalize(() => {
          "worklet";
          tracking.value = false;
        }),
    [canGoBack, goBack, startX, startY, tracking, translateX, width],
  );

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  if (!platformEnabled) return <>{children}</>;

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.root} collapsable={false}>
        <AnimatedView style={[styles.root, animatedStyle] as ViewProps["style"]} collapsable={false}>
          {children}
        </AnimatedView>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});

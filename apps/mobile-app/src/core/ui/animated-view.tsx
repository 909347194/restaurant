import type { ComponentType } from "react";
import type { ViewProps } from "react-native";
import Animated from "react-native-reanimated";

/**
 * 类型收窄的 Animated.View：react-native-reanimated 4.7 在 React 19 类型下丢了 children 属性的
 * 组件重载推导；运行时就是同一个 Animated.View，这里按 ViewProps 形状暴露（含 NativeWind 的 className）。
 * 动效样式（useAnimatedStyle 返回值）在调用处按 ViewProps["style"] 断言传入。
 */
export const AnimatedView = Animated.View as unknown as ComponentType<
  ViewProps & { className?: string }
>;

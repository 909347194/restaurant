import type { ComponentProps, ReactElement, ReactNode } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { cn } from "@/lib/utils";
import { ScreenKeyboardAvoidingView } from "./keyboard-avoiding-view";

/**
 * 页面骨架：所有业务页面的最外层都用它，保证安全区、底色、滚动行为一致。
 *
 * 为什么自己写而不用导航自带 header：原生 header 吃的是十六进制色值，
 * 无法跟随 NativeWind 的语义色与暗色切换；统一 `headerShown: false` 后，
 * 标题栏由 ScreenHeader 渲染，颜色/字号/返回样式只有一处。
 */
export interface ScreenProps {
  children: ReactNode;
  className?: string;
  /** 安全区边：Tab 页面底部由 TabBar 负责，避免双重留白 */
  edges?: ("top" | "bottom" | "left" | "right")[];
}

export function Screen({ children, className, edges = ["top", "left", "right"] }: ScreenProps) {
  return (
    <SafeAreaView edges={edges} className={cn("bg-background flex-1", className)}>
      <View className="flex-1">{children}</View>
    </SafeAreaView>
  );
}

export interface ScreenScrollProps {
  children: ReactNode;
  className?: string;
  /** 底部附加留白：给悬浮按钮/TabBar 让位 */
  bottomInset?: number;
  refreshControl?: ReactElement<ComponentProps<typeof RefreshControl>>;
}

export function ScreenScroll({ children, className, bottomInset = 24, refreshControl }: ScreenScrollProps) {
  return (
    <Screen className={className}>
      {/* Android 全面屏（edge-to-edge）下系统不再因软键盘压缩窗口，统一用 KAV padding 让滚动区缩小、可滚到输入项 */}
      <ScreenKeyboardAvoidingView className="flex-1">
        <ScrollView
          className="flex-1"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: bottomInset }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
        >
          {children}
        </ScrollView>
      </ScreenKeyboardAvoidingView>
    </Screen>
  );
}

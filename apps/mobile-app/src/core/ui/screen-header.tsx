import { router } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

export interface ScreenHeaderProps {
  title: string;
  description?: string;
  /** 是否显示返回：Tab 首屏不显示，二级页显示 */
  showBack?: boolean;
  right?: ReactNode;
  className?: string;
}

/**
 * 统一标题栏（二级页）。
 *
 * 参考微信二级页：左侧圆形返回键（白底细边，触感区域 40pt），标题 22px 粗体压在米白底上，
 * 副标题降一级用小字灰；右侧留给动作按钮。返回键用 router.back()，但先判断能不能回：
 * 从推送/深链直接进入二级页时栈里只有这一页，back() 会静默无反应，此时退回首页。
 */
export function ScreenHeader({ title, description, showBack = true, right, className }: ScreenHeaderProps) {
  return (
    <View className={cn("flex-row items-start gap-3 px-4 pb-4 pt-3", className)}>
      {showBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回"
          hitSlop={12}
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace("/");
          }}
          className="border-border bg-card active:bg-accent mt-0.5 h-10 w-10 items-center justify-center rounded-full border"
        >
          <Icon as={ChevronLeft} size={20} className="text-foreground" />
        </Pressable>
      ) : null}

      <View className="flex-1 pt-0.5">
        <Text className="text-foreground text-[22px] font-bold leading-7 tracking-tight">{title}</Text>
        {description ? (
          <Text className="text-muted-foreground mt-1 text-[13px] leading-5">{description}</Text>
        ) : null}
      </View>

      {right ? <View className="pt-1">{right}</View> : null}
    </View>
  );
}

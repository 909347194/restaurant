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
 * 统一标题栏。返回键用 router.back()，但先判断能不能回：
 * 从推送/深链直接进入二级页时栈里只有这一页，back() 会静默无反应，
 * 此时退回首页，避免用户点了返回"卡住"。
 */
export function ScreenHeader({ title, description, showBack = true, right, className }: ScreenHeaderProps) {
  return (
    <View className={cn("flex-row items-start gap-3 px-4 pb-3 pt-2", className)}>
      {showBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回"
          hitSlop={12}
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace("/");
          }}
          className="active:bg-accent mt-0.5 h-9 w-9 items-center justify-center rounded-full"
        >
          <Icon as={ChevronLeft} size={20} className="text-foreground" />
        </Pressable>
      ) : null}

      <View className="flex-1">
        <Text variant="h3" className="text-[22px] leading-7">
          {title}
        </Text>
        {description ? (
          <Text variant="muted" className="mt-1">
            {description}
          </Text>
        ) : null}
      </View>

      {right ? <View className="pt-1">{right}</View> : null}
    </View>
  );
}

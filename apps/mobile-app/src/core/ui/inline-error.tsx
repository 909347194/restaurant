import { TriangleAlert } from "lucide-react-native";
import { View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";

/**
 * 行内错误提示（替代 toast）。
 *
 * 门店场景里手机常常单手操作、屏幕又小，toast 会被键盘/手势遮住且转瞬即逝；
 * 关键错误（登录失败、改密不合规、收款被拒）一律贴在被操作对象旁边，不自动消失。
 */
export function InlineError({ message, className }: { message: string | null; className?: string }) {
  if (!message) return null;
  return (
    <View
      className={cn("border-destructive/30 bg-destructive/10 mt-3 flex-row gap-2 rounded-lg border p-3", className)}
      accessibilityRole="alert"
    >
      <Icon as={TriangleAlert} size={16} className="text-destructive mt-0.5" />
      <Text className="text-destructive flex-1 text-sm leading-5">{message}</Text>
    </View>
  );
}

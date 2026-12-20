import { ActivityIndicator, View } from "react-native";
import { UtensilsCrossed, WifiOff } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";

/**
 * 会话门（路由守卫）用的两个中间态视图。
 *
 * 放在 core 而不是各自页面里，是因为它们决定"App 打开第一眼看到什么"：
 * - booting：只显示品牌与转圈，绝不提前闪一下登录页（冷启动闪屏是最容易被吐槽的体验问题）；
 * - unavailable：网络故障时给"重试"，而不是把用户踢回登录页——
 *   门店网络时好时坏，误踢一次就要重新记工号密码，代价远大于多点一下重试。
 */
export function BootView() {
  return (
    <View className="bg-primary flex-1 items-center justify-center gap-5">
      <View className="bg-primary-foreground/15 h-16 w-16 items-center justify-center rounded-2xl">
        <Icon as={UtensilsCrossed} size={30} className="text-primary-foreground" />
      </View>
      <ActivityIndicator color="#FFFFFF" />
      <Text className="text-primary-foreground/70 text-[13px]">正在确认登录状态…</Text>
    </View>
  );
}

export function UnavailableView({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <View className="bg-background flex-1 items-center justify-center gap-4 px-8">
      <View className="bg-muted h-16 w-16 items-center justify-center rounded-2xl">
        <Icon as={WifiOff} size={28} className="text-muted-foreground" />
      </View>
      <Text variant="large">暂时连不上服务器</Text>
      <Text variant="muted" className="text-center text-sm leading-5">
        {message ?? "请检查门店网络后重试。登录状态已保留，不会因此退出。"}
      </Text>
      <Button onPress={onRetry} className="mt-2">
        <Text>重试</Text>
      </Button>
    </View>
  );
}

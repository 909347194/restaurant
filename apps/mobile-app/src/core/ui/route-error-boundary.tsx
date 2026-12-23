import { RotateCw } from "lucide-react-native";
import { View } from "react-native";
import { router } from "expo-router";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";

/**
 * 路由级错误兜底（Expo Router 的 `ErrorBoundary` 导出）。
 *
 * 为什么必须有：此前任一页面在渲染期抛错（脏数据、第三方组件异常、内存不足）就是整屏白，
 * 店员只能杀进程重进，门店现场「看起来 App 挂了」。这里保证任何一屏出错都能留在 App 内。
 *
 * 设计取值（克制）：
 * - 只用一句话说明「发生了什么 + 可以怎么办」，不显示 stack、错误码等内部信息；
 * - 主操作「重新加载」= 重渲染该路由（Expo Router 提供的 retry），不动登录态与本地草稿；
 * - 次操作「回到首页」用于同一屏反复失败时的退路，避免用户被卡死在一屏。
 */
export function RouteErrorBoundary({ retry }: { error: Error; retry: () => Promise<void> }) {
  return (
    <View className="bg-background flex-1 items-center justify-center px-8">
      <View className="bg-muted mb-5 h-14 w-14 items-center justify-center rounded-full">
        <Icon as={RotateCw} size={24} className="text-muted-foreground" />
      </View>
      <Text className="text-center text-[17px] font-semibold">页面加载出了点问题</Text>
      <Text variant="muted" className="mt-2 text-center leading-5">
        重新加载即可继续，输入内容和登录状态都还在。
      </Text>
      <Button className="mt-6 w-[240px]" onPress={() => void retry()}>
        <Text>重新加载</Text>
      </Button>
      <Button variant="ghost" className="mt-1 w-[240px]" onPress={() => router.replace("/")}>
        <Text>回到首页</Text>
      </Button>
    </View>
  );
}

import { router } from "expo-router";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { Screen } from "@/src/core/ui/screen";

export default function NotFoundScreen() {
  return (
    <Screen edges={["top", "bottom", "left", "right"]}>
      <View className="flex-1 items-center justify-center gap-3 px-8">
        <Text variant="h3">页面不存在</Text>
        <Text variant="muted" className="text-center">
          链接可能来自旧版本，或该功能已下线。
        </Text>
        <Button className="mt-2" onPress={() => router.replace("/")}>
          <Text>回到工作台</Text>
        </Button>
      </View>
    </Screen>
  );
}

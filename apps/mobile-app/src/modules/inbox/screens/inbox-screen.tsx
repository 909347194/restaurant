import { View } from "react-native";
import { Bell, MessageSquare } from "lucide-react-native";

import { Text } from "@/components/ui/text";
import { ListGroup, ListRow } from "@/src/core/ui/list-group";
import { Screen, ScreenScroll } from "@/src/core/ui/screen";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { featureState } from "@/src/core/features/availability";

/**
 * 消息 Tab（结构参考微信「微信」Tab：会话列表 + 未读红点；无消息时给引导而不是空白）。
 *
 * 门店群与系统通知都还没有后端表，因此这里不造假会话——列两行"待接入"入口，
 * 点击进入对应占位页说明缺口。与会话列表同样的行结构，接口就绪后直接换成真实数据。
 */
export function InboxScreen() {
  const chat = featureState("storeChat");
  const announcement = featureState("announcement");

  return (
    <Screen>
      <ScreenScroll bottomInset={96}>
        <View className="mt-2 flex-row items-center gap-2">
          <Text variant="h3" className="flex-1 text-[22px] leading-7">
            消息
          </Text>
        </View>

        <ListGroup title="会话">
          <ListRow icon={MessageSquare} title="门店群" value="待接入" />
          <ListRow icon={Bell} title="系统通知" value="待接入" last />
        </ListGroup>

        <View className="mt-6">
          <PendingFeature title="门店群与通知" state={chat} className="mt-0" />
        </View>

        <Text variant="muted" className="mt-4 text-xs leading-5">
          {announcement.note}
        </Text>
      </ScreenScroll>
    </Screen>
  );
}

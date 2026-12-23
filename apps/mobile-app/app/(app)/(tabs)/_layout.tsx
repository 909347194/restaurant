import { Tabs } from "expo-router";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import {
  BarChart3,
  ClipboardCheck,
  Megaphone,
  MessageCircle,
  Plus,
  Store,
  UserRound,
} from "lucide-react-native";
import type { LucideIcon } from "lucide-react-native";
import { Platform, Pressable, StyleSheet, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { TAB_COLORS } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useSessionStore } from "@/src/core/auth/session.store";
import { TAB_SPECS, visibleTabs, type TabIconKey } from "@/src/core/navigation/tabs";
import { isTabBarHidden, useTabBarVisibility } from "@/src/core/navigation/tab-bar-visibility";
import { useKeyboardVisible } from "@/src/core/ui/use-keyboard-visible";
import { unreadBadgeText } from "@/src/modules/chat/lib/format";
import { useChatUnread } from "@/src/modules/chat/hooks";
import { useGuestChatUnread } from "@/src/modules/guest-chat/hooks/use-guest-chat";
import { guestChatThreadUnreadBadge } from "@/src/modules/guest-chat/lib/format";

/**
 * 底部 Tab —— 由 `core/navigation/tabs.ts` 的规格表驱动，按角色域渲染两种视角：
 *
 * 门店员工 / 店长（5 格：首页 / 门店 / 点单（中央凸起）/ 考勤 / 我），布局节奏参考抖音：
 * - 首页 = 门店对讲频道：上班第一件事是"店里现在什么情况"，打开 App 直接能说话；
 * - 门店 = 现场大盘：空桌 / 在吃 / 待清 / 未收，一眼看清（巡场用，不是第二套收银台）；
 * - 点单 = 顾客点单页（与顾客扫桌码同一套 H5）：店里最高频的重复动作，放中央最好按；
 *   凸起的圆按钮承担抖音"＋"的视觉重心，但它是一个**真实目的地**，不是弹窗；
 * - 考勤 = 打卡 / 工资两列：员工问的是同一件事"我的班和钱"；
 * - 我 = 身份、门店、账号安全、退出。
 *
 * 总部职能域（5 格普通排布：首页群聊列表 / 门店列表 / 数据 / 公告 / 我）：
 * 没有点单、没有考勤；数据 Tab 按 report:sales:read 决定是否出现（不写死角色）。
 * 不可见的 Tab 在导航器里 `href: null` 隐藏，实际渲染以 visibleTabs(user) 为准。
 *
 * 视觉：白底悬浮胶囊（64pt 高、圆角 32）+ 品牌绿选中态；中央按钮是唯一"重"元素，
 * 其余图标文字保持低存在感，视线落在内容上（微信/iOS 的克制感）。
 */
const TAB_ICONS: Record<TabIconKey, LucideIcon> = {
  chat: MessageCircle,
  store: Store,
  ordering: Plus,
  attendance: ClipboardCheck,
  data: BarChart3,
  announcements: Megaphone,
  me: UserRound,
};

function FloatingTabBar({ state, emitter, navigateToTab, insets }: BottomTabBarProps) {
  // expo-router 58（SDK 58）的 BottomTabBarProps 去掉了 navigation，改为 emitter + navigateToTab(routeKey)；
  // inset 也由导航器直接下发，不再需要自己调 useSafeAreaInsets
  const scheme = useColorScheme();
  const palette = TAB_COLORS[scheme];
  const user = useSessionStore((s) => s.user);
  // 首页 = 对讲/群聊：离开它期间别人发的消息，以未读数角标提示（停在群聊页时即时标已读）
  const chatUnread = useChatUnread();
  // 门店 = 门店页「顾客」列的总未读（总部 / 未绑定门店账号恒为 0，不显示）
  const guestUnread = useGuestChatUnread();
  const guestBadge = guestChatThreadUnreadBadge(guestUnread);
  // 子流程（点单选桌 / 外带快单 / 扫码 / 顾客点单）与贴底弹层要把底栏让出来，否则动作行被浮层压住
  const tabBarHidden = useTabBarVisibility(isTabBarHidden);
  // 键盘弹出时底栏让位：不随窗口 resize 被顶到输入栏上方，也不盖住键盘
  const keyboardVisible = useKeyboardVisible();
  const activeRoute = state.routes[state.index]?.name;

  if (tabBarHidden || keyboardVisible) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 10) }]}
    >
      <View
        className="flex-row items-end"
        style={[
          styles.bar,
          {
            backgroundColor: palette.background,
            borderColor: palette.border,
            shadowColor: palette.shadow,
          },
          Platform.OS === "web"
            ? ({
                boxShadow:
                  scheme === "dark"
                    ? "0 12px 32px rgba(0,0,0,0.5)"
                    : "0 12px 32px rgba(0,0,0,0.12)",
              } as object)
            : null,
        ]}
      >
        {visibleTabs(user).map((spec) => {
          const route = state.routes.find((item) => item.name === spec.route);
          if (!route) return null;
          const focused = activeRoute === spec.route;
          const label = spec.title;
          const color = focused ? palette.active : palette.inactive;
          const badgeText =
            spec.route === "index"
              ? unreadBadgeText(chatUnread)
              : spec.route === "store"
                ? guestBadge
                : null;
          const badgeLabel =
            spec.route === "store" ? `${badgeText} 条顾客未读` : `${badgeText} 条未读消息`;
          const IconComponent = TAB_ICONS[spec.icon];

          const onPress = () => {
            const event = emitter.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigateToTab(route.key);
            }
          };

          // 中央「点单」（仅门店视角）：凸出栏外的实心圆，选中时换一圈亮边（抖音的视觉重心）
          if (spec.placement === "center") {
            return (
              <Pressable
                key={route.key}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: focused }}
                onPress={onPress}
                className="h-14 w-[76px] items-center justify-center"
              >
                <View
                  style={[
                    styles.raisedShadow,
                    { shadowColor: palette.shadow },
                    focused ? { borderColor: palette.active } : { borderColor: palette.background },
                  ]}
                  className="bg-primary -mt-6 h-[54px] w-[54px] items-center justify-center rounded-full border-2"
                >
                  <Icon
                    as={IconComponent}
                    size={28}
                    strokeWidth={2.6}
                    className="text-primary-foreground"
                  />
                </View>
                <Text
                  className={cn(
                    "mt-0.5 text-[10px]",
                    focused ? "text-primary font-semibold" : "text-muted-foreground font-medium",
                  )}
                >
                  {label}
                </Text>
              </Pressable>
            );
          }

          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: focused }}
              onPress={onPress}
              className="h-14 flex-1 items-center justify-center gap-0.5"
            >
              <View className="relative">
                <Icon as={IconComponent} size={21} color={color} />
                {badgeText ? (
                  <View
                    accessibilityLabel={badgeLabel}
                    className="bg-destructive absolute -right-2.5 -top-1 min-w-[16px] items-center justify-center rounded-full px-1 py-[1px]"
                  >
                    <Text className="text-[9px] font-bold text-white">{badgeText}</Text>
                  </View>
                ) : null}
              </View>
              <Text
                className={cn(
                  "text-[10px]",
                  focused ? "text-primary font-semibold" : "text-muted-foreground font-medium",
                )}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 12,
  },
  bar: {
    height: 64,
    borderRadius: 32,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 4,
    // 横屏 / 平板：胶囊不横跨整屏，居中限宽（与底部弹层的 560 口径同源）
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
    ...Platform.select({
      ios: { shadowOpacity: 0.14, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
      android: { elevation: 10 },
    }),
  },
  raisedShadow: {
    ...Platform.select({
      ios: { shadowOpacity: 0.22, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } },
      android: { elevation: 12 },
    }),
  },
});

export default function TabsLayout() {
  const scheme = useColorScheme();
  const palette = TAB_COLORS[scheme];
  const user = useSessionStore((s) => s.user);

  return (
    <Tabs
      tabBar={(props) => <FloatingTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: palette.scene },
      }}
    >
      {TAB_SPECS.map((spec) => (
        <Tabs.Screen
          key={spec.route}
          name={spec.route}
          options={{
            title: spec.title,
            // 当前账号不可见的 Tab：不出现在底栏（也不可用 Tab 跳转），页面自身另有守卫兜底深链
            href: spec.visible(user) ? undefined : null,
            tabBarIcon: ({ color, size }) => (
              <Icon as={TAB_ICONS[spec.icon]} size={size} color={color} />
            ),
          }}
        />
      ))}
    </Tabs>
  );
}

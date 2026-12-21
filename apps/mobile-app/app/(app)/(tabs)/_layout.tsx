import { Tabs } from "expo-router";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { ClipboardCheck, MessageCircle, Plus, Store, UserRound } from "lucide-react-native";
import { Platform, Pressable, StyleSheet, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { TAB_COLORS } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { unreadBadgeText } from "@/src/modules/chat/lib/format";
import { useChatUnread } from "@/src/modules/chat/hooks";

/**
 * 底部 Tab（5 格：首页 / 门店 / 点单（中央凸起）/ 考勤 / 我），布局节奏参考抖音。
 *
 * 5 格的取舍：
 * - 首页 = 门店对讲频道：上班第一件事是"店里现在什么情况"，打开 App 直接能说话；
 * - 门店 = 现场大盘：空桌 / 在吃 / 待清 / 未收，一眼看清（巡场用，不是第二套收银台）；
 * - 点单 = 顾客点单页（与顾客扫桌码同一套 H5）：店里最高频的重复动作，放中央最好按；
 *   凸起的圆按钮承担抖音"＋"的视觉重心，但它是一个**真实目的地**，不是弹窗；
 * - 考勤 = 打卡 / 工资两列：员工问的是同一件事"我的班和钱"；
 * - 我 = 身份、门店、账号安全、退出。
 *
 * 视觉：白底悬浮胶囊（64pt 高、圆角 32）+ 品牌绿选中态；中央按钮是唯一"重"元素，
 * 其余图标文字保持低存在感，视线落在内容上（微信/iOS 的克制感）。
 */
function FloatingTabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  // expo-router 58（SDK 58）的 BottomTabBarProps 去掉了 navigation，改为 emitter + navigateToTab(routeKey)；
  // inset 也由导航器直接下发，不再需要自己调 useSafeAreaInsets
  const scheme = useColorScheme();
  const palette = TAB_COLORS[scheme];
  // 首页 = 门店对讲频道：离开它期间别人发的消息，以未读数角标提示（停在首页时群聊页会即时标已读）
  const chatUnread = useChatUnread();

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
        {state.routes.map((route, index) => {
          const options = descriptors[route.key]?.options;
          const focused = state.index === index;
          const label = options?.title ?? route.name;
          const color = focused ? palette.active : palette.inactive;

          const badgeText = route.name === "index" ? unreadBadgeText(chatUnread) : null;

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

          // 中央「点单」：凸出栏外的实心圆，选中时换一圈亮边（抖音的视觉重心）
          if (route.name === "ordering") {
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
                  <Icon as={Plus} size={28} strokeWidth={2.6} className="text-primary-foreground" />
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
                {options?.tabBarIcon?.({ focused, color, size: 21 })}
                {badgeText ? (
                  <View
                    accessibilityLabel={`${badgeText} 条未读门店群消息`}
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

  return (
    <Tabs
      tabBar={(props) => <FloatingTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: palette.scene },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "首页",
          tabBarIcon: ({ color, size }) => <Icon as={MessageCircle} size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="store"
        options={{
          title: "门店",
          tabBarIcon: ({ color, size }) => <Icon as={Store} size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="ordering"
        options={{
          title: "点单",
          tabBarIcon: ({ color, size }) => <Icon as={Plus} size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="attendance"
        options={{
          title: "考勤",
          tabBarIcon: ({ color, size }) => <Icon as={ClipboardCheck} size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="me"
        options={{
          title: "我",
          tabBarIcon: ({ color, size }) => <Icon as={UserRound} size={size} color={color} />,
        }}
      />
    </Tabs>
  );
}

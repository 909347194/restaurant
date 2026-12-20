import { Tabs } from "expo-router";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { ClipboardCheck, MessageCircle, ScanLine, Store, UserRound } from "lucide-react-native";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { TAB_COLORS } from "@/lib/theme";
import { cn } from "@/lib/utils";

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
 * 视觉：白底悬浮胶囊（64pt 高、圆角 32）+ 茶墨绿选中态；中央按钮是唯一"重"元素，
 * 其余图标文字保持低存在感，视线落在内容上（微信/星巴克的克制感）。
 */
function FloatingTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const scheme = useColorScheme();
  const palette = TAB_COLORS[scheme];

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
                    : "0 12px 32px rgba(11,46,36,0.16)",
              } as object)
            : null,
        ]}
      >
        {state.routes.map((route, index) => {
          const options = descriptors[route.key]?.options;
          const focused = state.index === index;
          const label = options?.title ?? route.name;
          const color = focused ? palette.active : palette.inactive;

          const onPress = () => {
            const event = navigation.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigation.navigate(route.name, route.params);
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
                    focused
                      ? { borderColor: palette.active }
                      : { borderColor: "rgba(255,255,255,0.75)" },
                  ]}
                  className="bg-primary -mt-6 h-[54px] w-[54px] items-center justify-center rounded-full border-2"
                >
                  <Icon as={ScanLine} size={24} className="text-primary-foreground" />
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
              {options?.tabBarIcon?.({ focused, color, size: 21 })}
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
          tabBarIcon: ({ color, size }) => <Icon as={ScanLine} size={size} color={color} />,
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

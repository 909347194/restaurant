import { Tabs } from "expo-router";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { LayoutGrid, MessageCircle, UserRound } from "lucide-react-native";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { TAB_COLORS } from "@/lib/theme";
import { cn } from "@/lib/utils";

/**
 * 底部 Tab（信息架构参考微信：Tab 只放"高频且全局"的入口，其余收进二级页）。
 *
 * 三个 Tab 的选择理由：
 * - 工作台：员工打开 App 的唯一目的（签到、看排班、干活），一切入口的起点；
 * - 消息：门店群/公告/代客点单提醒，需要常驻红点（对标微信的"微信"Tab）；
 * - 我的：个人信息、工资、设置（对标微信/京东的"我"）。
 *
 * 视觉（2026-12-20 改版）：悬浮胶囊 Tab 栏——白底、大圆角、轻阴影浮在米白页面之上，
 * 选中项是茶墨绿实心胶囊（图标 + 文字并排，类星巴克的选中强调）；
 * 未选中只有图标和灰字，保持克制不抢内容（参考微信底栏的低存在感）。
 * 仍不把「扫码」做成中间大按钮（抖音式）：扫码是店员偶发动作，不该占用底栏最贵的位置。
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
        className="flex-row items-center rounded-full px-2"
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
                  scheme === "dark" ? "0 12px 32px rgba(0,0,0,0.5)" : "0 12px 32px rgba(11,46,36,0.16)",
              } as object)
            : null,
        ]}
      >
        {state.routes.map((route, index) => {
          const options = descriptors[route.key]?.options;
          const focused = state.index === index;
          const label = options?.title ?? route.name;
          const color = focused ? palette.activeForeground : palette.inactive;
          const icon = options?.tabBarIcon?.({ focused, color, size: 20 });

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

          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: focused }}
              onPress={onPress}
              className={cn(
                "h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-full",
                focused ? "bg-primary" : "active:bg-accent/60",
              )}
            >
              {icon}
              <Text
                className={cn(
                  "text-[12px]",
                  focused ? "text-primary-foreground font-semibold" : "text-muted-foreground font-medium",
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
    paddingHorizontal: 14,
  },
  bar: {
    height: 64,
    borderRadius: 32,
    borderWidth: StyleSheet.hairlineWidth,
    ...Platform.select({
      ios: { shadowOpacity: 0.14, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
      android: { elevation: 10 },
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
          title: "工作台",
          tabBarIcon: ({ color, size }) => <Icon as={LayoutGrid} size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="inbox"
        options={{
          title: "消息",
          tabBarIcon: ({ color, size }) => <Icon as={MessageCircle} size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="me"
        options={{
          title: "我的",
          tabBarIcon: ({ color, size }) => <Icon as={UserRound} size={size} color={color} />,
        }}
      />
    </Tabs>
  );
}

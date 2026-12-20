import { Tabs } from "expo-router";
import { LayoutGrid, MessageCircle, UserRound } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/ui/icon";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { TAB_COLORS } from "@/lib/theme";

/**
 * 底部 Tab（信息架构参考微信：Tab 只放"高频且全局"的入口，其余收进二级页）。
 *
 * 三个 Tab 的选择理由：
 * - 工作台：员工打开 App 的唯一目的（签到、看排班、干活），一切入口的起点；
 * - 消息：门店群/公告/代客点单提醒，需要常驻红点（对标微信的"微信"Tab）；
 * - 我的：个人信息、工资、设置（对标微信/京东的"我"）。
 *
 * 刻意不把「桌台/代客点单」做成 Tab：它只对有前厅权限的人有意义，
 * 当成全局 Tab 会让后厨/财务每天看到一个点不进去的按钮。这类入口放工作台宫格，
 * 与京东把"分类/秒杀"收敛进首页宫格是同一个思路。
 *
 * 不把「扫码」做成中间大按钮（抖音式）也是同一个原因：扫码是店员偶发动作，
 * 高频动作是签到与看排班，不该让装饰性按钮占用最贵的位置。
 */
export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const scheme = useColorScheme();
  const palette = TAB_COLORS[scheme];

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.active,
        tabBarInactiveTintColor: palette.inactive,
        tabBarLabelStyle: { fontSize: 11, fontWeight: "500" },
        tabBarStyle: {
          backgroundColor: palette.background,
          borderTopColor: palette.border,
          borderTopWidth: 0.5,
          height: 52 + insets.bottom,
          paddingTop: 6,
          paddingBottom: insets.bottom > 0 ? insets.bottom : 8,
          elevation: 0,
        },
        tabBarHideOnKeyboard: true,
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
          // 未读数接后端后由 inbox 的 query 驱动，形如 tabBarBadge: unread > 0 ? unread : undefined
          tabBarBadge: undefined,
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

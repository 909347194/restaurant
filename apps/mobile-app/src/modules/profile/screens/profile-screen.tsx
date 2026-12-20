import Constants from "expo-constants";
import { router } from "expo-router";
import { Alert, ScrollView, View } from "react-native";
import { useState } from "react";
import {
  CalendarDays,
  ChevronRight,
  LayoutGrid,
  Info,
  KeyRound,
  LogOut,
  ShieldCheck,
  UserRound,
  Wallet,
} from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Separator } from "@/components/ui/separator";
import { Text } from "@/components/ui/text";
import { InfoRow } from "@/src/core/ui/info-row";
import { ListGroup, ListRow } from "@/src/core/ui/list-group";
import { Screen } from "@/src/core/ui/screen";
import { signOut } from "@/src/core/auth/session.actions";
import { useSessionStore } from "@/src/core/auth/session.store";
import { isHeadquarters, roleLabels } from "@/src/core/permissions/access";
import { useStoreName } from "../api";

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "在职",
  DISABLED: "已停用",
  CANCELLED: "已注销",
};

/**
 * 「我的」（结构参考微信「我」，视觉参考霸王茶姬/星巴克会员页）：
 * 顶部深绿头图区写大标题与在职状态 → 白色身份卡上叠（头像 + 姓名 + 角色 + 工号/手机/门店）
 * → 米白底上的分组列表 → 底部退出。
 *
 * 只展示身份信息，不展示薪资/工资卡等敏感档案——那些要「员工管理」权限，
 * App 端调员工管理接口等于把全店档案暴露给任何登录员工。
 * 退出走二次确认：门店共用设备误触退出，会让下一班人无法立刻开工。
 */
export function ProfileScreen() {
  const user = useSessionStore((state) => state.user);
  const storeName = useStoreName(user?.storeId ?? null);
  const [signingOut, setSigningOut] = useState(false);

  function confirmSignOut(): void {
    Alert.alert("退出登录", "退出后需要重新输入工号与密码。确定退出？", [
      { text: "取消", style: "cancel" },
      {
        text: "退出",
        style: "destructive",
        onPress: () => {
          setSigningOut(true);
          void signOut().finally(() => setSigningOut(false));
        },
      },
    ]);
  }

  return (
    <Screen>
      <ScrollView
        className="bg-background flex-1"
        contentContainerStyle={{ paddingBottom: 112 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="bg-primary px-5 pb-16 pt-3">
          <View className="flex-row items-center justify-between">
            <Text className="text-primary-foreground text-[28px] font-bold leading-9 tracking-tight">
              我的
            </Text>
            <View className="bg-primary-foreground/15 rounded-full px-3 py-1">
              <Text className="text-primary-foreground text-[11px] font-medium">
                {STATUS_LABELS[user?.status ?? ""] ?? user?.status ?? "—"}
              </Text>
            </View>
          </View>
        </View>

        <View className="-mt-10 px-4">
          <View className="border-border/70 bg-card rounded-3xl border p-5">
            <View className="flex-row items-center gap-3.5">
              <View className="bg-primary/10 h-14 w-14 items-center justify-center rounded-full">
                <Icon as={UserRound} size={26} className="text-primary" />
              </View>
              <View className="flex-1">
                <Text className="text-foreground text-[20px] font-bold tracking-tight">
                  {user?.name ?? "—"}
                </Text>
                <Text className="text-muted-foreground mt-0.5 text-[13px]">
                  {roleLabels(user).join(" · ") || "—"}
                </Text>
              </View>
              <Icon as={ChevronRight} size={18} className="text-muted-foreground" />
            </View>

            <Separator className="bg-border/70 my-4" />

            <InfoRow label="工号" value={user?.employeeNo} />
            <InfoRow label="手机号" value={user?.phone} />
            <InfoRow label="所属门店" value={storeName} />
            {isHeadquarters(user) ? (
              <InfoRow
                label="数据范围"
                value={
                  user && user.scopeStoreIds.length > 0
                    ? `指定 ${user.scopeStoreIds.length} 家门店`
                    : "全部门店（只读）"
                }
              />
            ) : null}
          </View>

          <ListGroup title="我的工作">
            <ListRow icon={LayoutGrid} title="工作台" onPress={() => router.push("/workbench")} />
            <ListRow
              icon={CalendarDays}
              title="我的排班"
              onPress={() => router.push("/schedule")}
            />
            <ListRow icon={Wallet} title="工资" onPress={() => router.push("/payroll")} last />
          </ListGroup>

          <ListGroup title="账号与安全">
            <ListRow
              icon={KeyRound}
              title="修改密码"
              onPress={() => router.push("/change-password")}
            />
            <ListRow icon={ShieldCheck} title="登录设备" value="当前设备" last />
          </ListGroup>

          <ListGroup title="关于">
            <ListRow
              icon={Info}
              title="版本"
              value={Constants.expoConfig?.version ?? "1.0.0"}
              last
            />
          </ListGroup>

          <View className="mt-5">
            <ListGroup>
              <ListRow
                icon={LogOut}
                title={signingOut ? "退出中…" : "退出登录"}
                destructive
                last
                onPress={signingOut ? undefined : confirmSignOut}
              />
            </ListGroup>
          </View>

          <Text className="text-muted-foreground mt-6 text-center text-[11px] leading-5">
            所有数据以门店服务端为准。遇到账目或权限问题请联系店长。
          </Text>
        </View>
      </ScrollView>
    </Screen>
  );
}

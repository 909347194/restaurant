import Constants from "expo-constants";
import { router } from "expo-router";
import { Alert, ScrollView, View } from "react-native";
import { useState } from "react";
import {
  CalendarDays,
  ChevronRight,
  ContactRound,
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
 * 身份卡只展示 GET /auth/me 的身份字段（姓名/角色/状态/工号/手机/门店）。
 * 完整本人档案（联系方式、证件、紧急联系人、薪酬与发卡）在「我的档案」只读页（/my-profile），
 * 走本人视角 GET /employees/me（零参数只看自己，默认打码敏感项）；绝不调员工管理接口看他人。
 * 退出走二次确认：门店共用设备误触退出，会让下一班人无法立刻开工。
 */
export function ProfileScreen() {
  const user = useSessionStore((state) => state.user);
  const storeName = useStoreName(user?.storeId ?? null);
  const headquarters = isHeadquarters(user);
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
        {/* 「我」这个页面名底栏已有，不再放一个大标题占位，进来直接是个人卡片 */}
        <View className="px-4 pt-3">
          <View className="border-border/70 bg-card rounded-3xl border p-5">
            <View className="flex-row items-center gap-3.5">
              <View className="bg-primary/10 h-14 w-14 items-center justify-center rounded-full">
                <Icon as={UserRound} size={26} className="text-primary" />
              </View>
              <View className="flex-1">
                <View className="flex-row items-center gap-2">
                  <Text className="text-foreground text-[20px] font-bold tracking-tight">
                    {user?.name ?? "—"}
                  </Text>
                  <View className="bg-secondary rounded-full px-2 py-0.5">
                    <Text className="text-primary text-[11px] font-medium">
                      {STATUS_LABELS[user?.status ?? ""] ?? user?.status ?? "—"}
                    </Text>
                  </View>
                </View>
                <Text className="text-muted-foreground mt-0.5 text-[13px]">
                  {roleLabels(user).join(" · ") || "—"}
                </Text>
              </View>
              <Icon as={ChevronRight} size={18} className="text-muted-foreground" />
            </View>

            <Separator className="bg-border/70 my-4" />

            <InfoRow label="工号" value={user?.employeeNo} />
            <InfoRow label="手机号" value={user?.phone} />
            {/* 总部账号不绑定单店（storeName 会是「总部/未绑定门店」），改为只显示数据范围 */}
            {headquarters ? (
              <InfoRow
                label="数据范围"
                value={
                  user && user.scopeStoreIds.length > 0
                    ? `指定 ${user.scopeStoreIds.length} 家门店`
                    : "全部门店（只读）"
                }
              />
            ) : (
              <InfoRow label="所属门店" value={storeName} />
            )}
          </View>

          <ListGroup title="我的工作">
            <ListRow
              icon={LayoutGrid}
              title="工作台"
              onPress={() => router.push("/workbench")}
              last={headquarters}
            />
            {/* 我的排班 / 工资是门店视角页面（StoreStaffOnly 守卫），总部账号点了会被弹回首页，不给死入口 */}
            {headquarters ? null : (
              <>
                <ListRow
                  icon={CalendarDays}
                  title="我的排班"
                  onPress={() => router.push("/schedule")}
                />
                <ListRow icon={Wallet} title="工资" onPress={() => router.push("/payroll")} last />
              </>
            )}
          </ListGroup>

          <ListGroup title="个人信息">
            <ListRow
              icon={ContactRound}
              title="我的档案"
              onPress={() => router.push("/my-profile")}
              last
            />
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
            {headquarters
              ? "数据范围由系统按账号授权。需要调整可见门店请联系系统管理员。"
              : "所有数据以门店服务端为准。遇到账目或权限问题请联系店长。"}
          </Text>
        </View>
      </ScrollView>
    </Screen>
  );
}

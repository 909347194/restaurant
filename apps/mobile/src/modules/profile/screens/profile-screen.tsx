import Constants from "expo-constants";
import { router } from "expo-router";
import { Alert, View } from "react-native";
import { useState } from "react";
import {
  CalendarDays,
  ChevronRight,
  Info,
  KeyRound,
  LogOut,
  MessageSquare,
  ShieldCheck,
  UserRound,
  Wallet,
} from "lucide-react-native";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { Separator } from "@/components/ui/separator";
import { Text } from "@/components/ui/text";
import { InfoRow } from "@/src/core/ui/info-row";
import { ListGroup, ListRow } from "@/src/core/ui/list-group";
import { Screen, ScreenScroll } from "@/src/core/ui/screen";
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
 * 「我的」（结构参考微信「我」：顶部身份卡 + 分组列表 + 底部退出）。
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
      <ScreenScroll bottomInset={96}>
        <View className="mt-2 flex-row items-center gap-2">
          <Text variant="h3" className="flex-1 text-[22px] leading-7">
            我的
          </Text>
          <Badge variant={user?.status === "ACTIVE" ? "secondary" : "outline"}>
            <Text>{STATUS_LABELS[user?.status ?? ""] ?? user?.status ?? "—"}</Text>
          </Badge>
        </View>

        <Card className="mt-3 rounded-2xl">
          <CardContent className="p-4">
            <View className="flex-row items-center gap-3">
              <View className="bg-primary/10 h-14 w-14 items-center justify-center rounded-full">
                <Icon as={UserRound} size={26} className="text-primary" />
              </View>
              <View className="flex-1">
                <Text variant="large">{user?.name ?? "—"}</Text>
                <Text variant="muted" className="mt-1">
                  {roleLabels(user).join(" · ") || "—"}
                </Text>
              </View>
              <Icon as={ChevronRight} size={18} className="text-muted-foreground" />
            </View>

            <Separator className="my-3" />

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
          </CardContent>
        </Card>

        <ListGroup title="我的工作">
          <ListRow icon={CalendarDays} title="我的排班" onPress={() => router.push("/schedule")} />
          <ListRow icon={Wallet} title="工资" onPress={() => router.push("/payroll")} />
          <ListRow icon={MessageSquare} title="门店群" onPress={() => router.push("/chat")} last />
        </ListGroup>

        <ListGroup title="账号与安全">
          <ListRow icon={KeyRound} title="修改密码" onPress={() => router.push("/change-password")} />
          <ListRow icon={ShieldCheck} title="登录设备" value="当前设备" last />
        </ListGroup>

        <ListGroup title="关于">
          <ListRow icon={Info} title="版本" value={Constants.expoConfig?.version ?? "1.0.0"} last />
        </ListGroup>

        <View className="mt-4">
          <ListRow
            icon={LogOut}
            title={signingOut ? "退出中…" : "退出登录"}
            destructive
            last
            onPress={signingOut ? undefined : confirmSignOut}
          />
        </View>

        <Text variant="muted" className="mt-6 text-center text-xs leading-5">
          所有数据以门店服务端为准。遇到账目或权限问题请联系店长。
        </Text>
      </ScreenScroll>
    </Screen>
  );
}

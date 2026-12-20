import { Image, Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import { useGuestStore } from "@/shared/stores/guest";
import { isMemberSessionValid, useMemberStore } from "@/shared/stores/member";
import { toast } from "@/shared/lib/toast";
import { PageRoot } from "@/shared/ui/page-root";

import { useMemberAuth } from "@/modules/member/use-member-auth";
import { useSessionQueries } from "@/modules/session/use-session-queries";

export default function ProfilePage() {
  const queryClient = useQueryClient();
  const memberSession = useMemberStore((state) => state.session);
  const validMember = isMemberSessionValid(memberSession) ? memberSession : null;
  const { busy, login, logout } = useMemberAuth();
  const currentSessionId = useGuestStore((state) => state.currentSessionId);
  const currentCredential = useGuestStore((state) =>
    state.currentSessionId ? state.credentials[state.currentSessionId] : undefined,
  );
  const sessionId = currentSessionId ?? "";
  const { session } = useSessionQueries(sessionId);

  useDidShow(() => {
    useGuestStore.getState().hydrateCurrent();
    useMemberStore.getState().hydrate();
  });

  function handleLogin(): void {
    void login();
  }

  function handleLogout(): void {
    void Taro.showModal({
      title: "退出登录",
      content: "退出后将无法查看历史订单；当前桌会话与共享购物车仍可继续使用。",
      confirmText: "退出",
      success: (res) => {
        if (!res.confirm) return;
        void logout();
      },
    });
  }

  function handleHistory(): void {
    if (!validMember) {
      toast("微信登录后可查看历史订单");
      return;
    }
    void Taro.navigateTo({ url: "/modules/history/index" });
  }

  function handleClearGuest(): void {
    void Taro.showModal({
      title: "清除本地数据",
      content: "将清除本机保存的游客桌会话凭证与缓存，不会影响已提交到门店的订单。",
      confirmText: "清除",
      success: (res) => {
        if (!res.confirm) return;
        useGuestStore.getState().clear();
        queryClient.clear();
        toast("已清除本地游客数据");
      },
    });
  }

  const hasCurrentSession = Boolean(currentSessionId && currentCredential);

  return (
    <PageRoot theme={session?.store ?? "CLASSIC"} className="pb-10">
      {/* 身份卡片：默认头像 + 微信用户占位，游客/微信登录不阻断点单 */}
      <View className="px-4 pt-5">
        <View className="c-card flex items-center gap-4 p-5">
          {validMember?.avatarUrl ? (
            <Image
              src={validMember.avatarUrl}
              mode="aspectFill"
              className="h-16 w-16 shrink-0 rounded-full bg-[var(--c-surface-2)]"
            />
          ) : (
            <View className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[24px] font-bold text-[var(--c-primary)]">
              <Text>微</Text>
            </View>
          )}
          <View className="min-w-0 flex-1">
            <Text className="block truncate text-[19px] font-bold">
              {validMember?.nickname || "微信用户"}
            </Text>
            <Text className="mt-1 block text-[12px] text-[var(--c-muted)]">
              {validMember ? "已登录 · 可查看跨桌历史订单" : "游客模式 · 无需登录即可扫码点单"}
            </Text>
          </View>
          {validMember ? (
            <View
              className="c-press shrink-0 rounded-full bg-[var(--c-surface-2)] px-3.5 py-2"
              onClick={handleLogout}
            >
              <Text className="text-[12px] font-medium text-[var(--c-muted)]">
                {busy === "logout" ? "退出中…" : "退出登录"}
              </Text>
            </View>
          ) : (
            <View
              className="c-press shrink-0 rounded-full bg-[var(--c-primary)] px-4 py-2"
              onClick={handleLogin}
            >
              <Text className="text-[12.5px] font-semibold text-[var(--c-on-primary)]">
                {busy === "login" ? "登录中…" : "微信登录"}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* 当前桌会话 */}
      <View className="mt-4 px-4">
        <Text className="mb-2 block px-1 text-[14px] font-bold">当前桌台</Text>
        {hasCurrentSession ? (
          <View className="c-card p-4">
            <View className="flex items-center justify-between gap-3">
              <View className="min-w-0 flex-1">
                <Text className="block truncate text-[15px] font-semibold">
                  {session ? session.store.name : "已连接本桌会话"}
                </Text>
                <Text className="mt-1 block text-[12px] text-[var(--c-muted)]">
                  {session
                    ? `${session.tableName}${session.zone ? ` · ${session.zone}` : ""} · ${session.partySize} 人`
                    : "可继续点单或查看本桌订单"}
                </Text>
              </View>
              <View
                className="c-press shrink-0 rounded-full bg-[var(--c-primary-weak)] px-3 py-1.5"
                onClick={() =>
                  void Taro.navigateTo({
                    url: `/modules/menu/index?sessionId=${currentSessionId}`,
                  })
                }
              >
                <Text className="text-[12px] font-semibold text-[var(--c-primary)]">
                  进入菜单
                </Text>
              </View>
            </View>
            <View className="mt-3 flex gap-2.5">
              <View
                className="c-press flex flex-1 items-center justify-center rounded-full bg-[var(--c-surface-2)] py-2.5"
                onClick={() =>
                  void Taro.navigateTo({
                    url: `/modules/cart/index?sessionId=${currentSessionId}`,
                  })
                }
              >
                <Text className="text-[13px] font-medium">购物车</Text>
              </View>
              <View
                className="c-press flex flex-1 items-center justify-center rounded-full bg-[var(--c-surface-2)] py-2.5"
                onClick={() =>
                  void Taro.navigateTo({
                    url: `/modules/orders/index?sessionId=${currentSessionId}`,
                  })
                }
              >
                <Text className="text-[13px] font-medium">本桌订单</Text>
              </View>
            </View>
          </View>
        ) : (
          <View className="c-card flex items-center justify-between gap-3 p-4">
            <View className="min-w-0 flex-1">
              <Text className="block text-[14px] font-semibold">尚未连接桌台</Text>
              <Text className="mt-1 block text-[12px] text-[var(--c-muted)]">
                到店后扫描桌上二维码即可开始点单
              </Text>
            </View>
            <View
              className="c-press shrink-0 rounded-full bg-[var(--c-primary)] px-4 py-2"
              onClick={() => void Taro.navigateTo({ url: "/modules/scan/index" })}
            >
              <Text className="text-[12.5px] font-semibold text-[var(--c-on-primary)]">去扫码</Text>
            </View>
          </View>
        )}
      </View>

      {/* 功能列表 */}
      <View className="mt-4 px-4">
        <View className="c-card overflow-hidden">
          <View
            className="c-press flex items-center justify-between px-4 py-3.5"
            onClick={handleHistory}
          >
            <View className="flex items-center gap-2.5">
              <View className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--c-primary-weak)] text-[13px] font-bold text-[var(--c-primary)]">
                <Text>单</Text>
              </View>
              <View>
                <Text className="block text-[14px] font-medium">我的订单</Text>
                <Text className="mt-0.5 block text-[11px] text-[var(--c-muted)]">
                  {validMember ? "查看跨桌历史订单" : "微信登录后可查看"}
                </Text>
              </View>
            </View>
            <Text className="text-[15px] text-[var(--c-muted)]">›</Text>
          </View>

          <View className="mx-4 h-px bg-[var(--c-border)]" />

          <View
            className="c-press flex items-center justify-between px-4 py-3.5"
            onClick={() => void Taro.navigateTo({ url: "/modules/scan/index" })}
          >
            <View className="flex items-center gap-2.5">
              <View className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--c-primary-weak)] text-[14px] font-bold text-[var(--c-primary)]">
                <Text>⌗</Text>
              </View>
              <View>
                <Text className="block text-[14px] font-medium">扫码点单</Text>
                <Text className="mt-0.5 block text-[11px] text-[var(--c-muted)]">
                  扫描桌台二维码开始点餐
                </Text>
              </View>
            </View>
            <Text className="text-[15px] text-[var(--c-muted)]">›</Text>
          </View>

          <View className="mx-4 h-px bg-[var(--c-border)]" />

          <View
            className="c-press flex items-center justify-between px-4 py-3.5"
            onClick={handleClearGuest}
          >
            <View className="flex items-center gap-2.5">
              <View className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--c-surface-2)] text-[13px] font-bold text-[var(--c-muted)]">
                <Text>清</Text>
              </View>
              <View>
                <Text className="block text-[14px] font-medium">清除本地游客数据</Text>
                <Text className="mt-0.5 block text-[11px] text-[var(--c-muted)]">
                  清除本机保存的桌台凭证与缓存
                </Text>
              </View>
            </View>
            <Text className="text-[15px] text-[var(--c-muted)]">›</Text>
          </View>
        </View>
      </View>

      <Text className="mt-6 block px-6 text-center text-[11px] leading-relaxed text-[var(--c-muted)]">
        本小程序仅提供扫码点单与订单查看，不提供会员折扣、积分或储值功能；如需帮助请联系门店服务员。
      </Text>
    </PageRoot>
  );
}
import { Image, Text, View } from "@tarojs/components";
import Taro, { useDidShow } from "@tarojs/taro";
import { useQueryClient } from "@tanstack/react-query";

import { isCredentialExpired } from "@restaurant/consumer-core";
import { GlyphIcon } from "@/shared/ui/glyph-icon";
import defaultAvatar from "@/assets/avatar-default.png";

import { PLATFORM_TEXT } from "@/shared/config/env";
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
      toast(PLATFORM_TEXT.historyNeedLogin);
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

  const hasCurrentSession = Boolean(
    currentSessionId &&
      currentCredential &&
      !isCredentialExpired(currentCredential.expiresAt),
  );

  return (
    <PageRoot theme={session?.store ?? "CLASSIC"} className="pb-10">
      <View className="px-4 pt-5">
        <Text className="c-eyebrow block">Account</Text>
        <Text className="c-serif mt-1.5 block text-[52rpx] leading-tight">我的</Text>
      </View>

      {/* 身份卡片：默认头像 + 平台用户占位，游客/平台登录不阻断点单 */}
      <View className="px-4 pt-4">
        <View className="c-card flex items-center gap-4 p-5">
          <View className="h-[132rpx] w-[132rpx] shrink-0 overflow-hidden rounded-full border-2 border-[rgba(165,123,69,0.4)] bg-[var(--c-primary-weak)] p-1">
            {validMember?.avatarUrl ? (
              <Image
                src={validMember.avatarUrl}
                mode="aspectFill"
                className="h-full w-full rounded-full"
              />
            ) : (
              <Image
                src={defaultAvatar}
                mode="aspectFill"
                className="h-full w-full rounded-full"
              />
            )}
          </View>
          <View className="min-w-0 flex-1">
            <Text className="c-serif block truncate text-[38rpx] leading-snug">
              {validMember?.nickname || PLATFORM_TEXT.defaultUserName}
            </Text>
            <Text className="mt-2 block text-[22rpx] leading-relaxed tracking-[0.02em] text-[var(--c-muted)]">
              {validMember ? "已登录 · 可查看跨桌历史订单" : "游客模式 · 无需登录即可扫码点单"}
            </Text>
          </View>
          {validMember ? (
            <View
              className={`c-press c-hit shrink-0 rounded-full border border-[var(--c-border)] px-3.5 py-2 ${
                busy === "logout" ? "opacity-45" : ""
              }`}
              onClick={handleLogout}
            >
              <Text className="text-[22rpx] font-medium text-[var(--c-muted)]">
                {busy === "logout" ? "退出中…" : "退出登录"}
              </Text>
            </View>
          ) : (
            <View
              className={`c-press c-hit shrink-0 rounded-full bg-[var(--c-primary)] px-4 py-2 ${
                busy === "login" ? "opacity-45" : ""
              }`}
              onClick={handleLogin}
            >
              <Text className="text-[24rpx] font-medium text-[var(--c-on-primary)]">
                {busy === "login" ? "登录中…" : PLATFORM_TEXT.loginAction}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* 当前桌会话 */}
      <View className="mt-6 px-4">
        <View className="mb-3 flex items-center gap-2.5">
          <Text className="c-serif text-[30rpx] font-semibold tracking-[0.04em]">当前桌台</Text>
          <View className="c-menu-section-rule" />
        </View>
        {hasCurrentSession ? (
          <View className="c-card p-4">
            <View className="flex items-center justify-between gap-3">
              <View className="min-w-0 flex-1">
                <Text className="c-serif block truncate text-[32rpx] leading-snug">
                  {session ? session.store.name : "已连接本桌会话"}
                </Text>
                <Text className="mt-1.5 block text-[23rpx] tracking-[0.02em] text-[var(--c-muted)]">
                  {session
                    ? `${session.tableName}${session.zone ? ` · ${session.zone}` : ""} · ${session.partySize} 人`
                    : "可继续点单或查看本桌订单"}
                </Text>
              </View>
              <View
                className="c-press c-hit shrink-0 rounded-full border border-[var(--c-primary)] px-3.5 py-1.5"
                onClick={() =>
                  void Taro.navigateTo({
                    url: `/modules/menu/index?sessionId=${currentSessionId}`,
                  })
                }
              >
                <Text className="text-[23rpx] font-medium text-[var(--c-primary)]">进入菜单</Text>
              </View>
            </View>
            <View className="mt-3.5 grid grid-cols-2 gap-2.5 border-t border-[var(--c-border)] pt-3.5">
              <View
                className="c-press flex items-center justify-center rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface)] py-2.5"
                onClick={() =>
                  void Taro.navigateTo({
                    url: `/modules/cart/index?sessionId=${currentSessionId}`,
                  })
                }
              >
                <Text className="text-[25rpx] font-medium text-[var(--c-text)]">购物车</Text>
              </View>
              <View
                className="c-press flex items-center justify-center rounded-[20rpx] border border-[var(--c-border)] bg-[var(--c-surface)] py-2.5"
                onClick={() =>
                  void Taro.navigateTo({
                    url: `/modules/orders/index?sessionId=${currentSessionId}`,
                  })
                }
              >
                <Text className="text-[25rpx] font-medium text-[var(--c-text)]">本桌订单</Text>
              </View>
            </View>
          </View>
        ) : (
          <View className="c-card flex items-center justify-between gap-3 p-4">
            <View className="min-w-0 flex-1">
              <Text className="c-serif block text-[30rpx]">尚未连接桌台</Text>
              <Text className="mt-1.5 block text-[23rpx] leading-relaxed text-[var(--c-muted)]">
                到店后扫描桌上二维码即可开始点单
              </Text>
            </View>
            <View
              className="c-press c-hit shrink-0 rounded-full bg-[var(--c-primary)] px-4 py-2"
              onClick={() => void Taro.navigateTo({ url: "/modules/scan/index" })}
            >
              <Text className="text-[24rpx] font-medium text-[var(--c-on-primary)]">去扫码</Text>
            </View>
          </View>
        )}
      </View>

      {/* 功能列表 */}
      <View className="mt-6 px-4">
        <View className="mb-3 flex items-center gap-2.5">
          <Text className="c-serif text-[30rpx] font-semibold tracking-[0.04em]">常用功能</Text>
          <View className="c-menu-section-rule" />
        </View>
        <View className="c-card overflow-hidden">
          <View
            className="c-press flex items-center justify-between px-4 py-4"
            onClick={handleHistory}
          >
            <View className="flex items-center gap-3">
              <View className="flex h-9 w-9 items-center justify-center rounded-[18rpx] border border-[var(--c-border)] bg-[var(--c-surface-2)]">
                <Text className="c-serif text-[28rpx] text-[var(--c-primary)]">单</Text>
              </View>
              <View>
                <Text className="block text-[27rpx] font-medium">我的订单</Text>
                <Text className="mt-1 block text-[22rpx] text-[var(--c-muted)]">
                  {validMember ? "查看跨桌历史订单" : PLATFORM_TEXT.profileHistoryHint}
                </Text>
              </View>
            </View>
            <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
          </View>

          <View className="mx-4 h-px bg-[var(--c-border)]" />

          <View
            className="c-press flex items-center justify-between px-4 py-4"
            onClick={() => void Taro.navigateTo({ url: "/modules/scan/index" })}
          >
            <View className="flex items-center gap-3">
              <View className="flex h-9 w-9 items-center justify-center rounded-[18rpx] border border-[var(--c-border)] bg-[var(--c-surface-2)] text-[var(--c-primary)]">
                <GlyphIcon name="scan" className="text-[28rpx]" />
              </View>
              <View>
                <Text className="block text-[27rpx] font-medium">扫码点单</Text>
                <Text className="mt-1 block text-[22rpx] text-[var(--c-muted)]">
                  扫描桌台二维码开始点餐
                </Text>
              </View>
            </View>
            <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
          </View>

          <View className="mx-4 h-px bg-[var(--c-border)]" />

          <View
            className="c-press flex items-center justify-between px-4 py-4"
            onClick={handleClearGuest}
          >
            <View className="flex items-center gap-3">
              <View className="flex h-9 w-9 items-center justify-center rounded-[18rpx] border border-[var(--c-border)] bg-[var(--c-bg)]">
                <Text className="c-serif text-[28rpx] text-[var(--c-muted)]">清</Text>
              </View>
              <View>
                <Text className="block text-[27rpx] font-medium">清除本地游客数据</Text>
                <Text className="mt-1 block text-[22rpx] text-[var(--c-muted)]">
                  清除本机保存的桌台凭证与缓存
                </Text>
              </View>
            </View>
            <GlyphIcon name="chevron-right" className="text-[26rpx] text-[var(--c-muted)]" />
          </View>
        </View>
      </View>

      <View className="mx-6 mt-7 border-t border-[var(--c-border)] pt-4">
        <Text className="block text-center text-[22rpx] leading-[1.8] tracking-[0.02em] text-[var(--c-muted)]">
          本小程序仅提供扫码点单与订单查看，不提供会员折扣、积分或储值功能；如需帮助请联系门店服务员。
        </Text>
      </View>
    </PageRoot>
  );
}

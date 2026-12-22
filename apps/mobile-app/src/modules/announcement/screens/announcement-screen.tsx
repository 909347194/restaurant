import { useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellOff, Megaphone, Plus } from "lucide-react-native";
import { router } from "expo-router";
import type { Announcement } from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canPublishAnnouncement } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { ScreenScroll } from "@/src/core/ui/screen";
import { appRefreshControl } from "@/src/core/ui/refresh-control";
import { useRefreshOnFocus } from "@/src/core/query/use-refresh-on-focus";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { readableError } from "@/src/modules/pos/lib/format";
import { cn } from "@/lib/utils";
import { announcementApi, announcementKeys } from "../api";
import { AnnouncementDetailSheet } from "../components/announcement-detail-sheet";
import {
  ANNOUNCEMENT_TAG,
  canRevokeAnnouncement,
  formatMoment,
  formatWindow,
  scopeText,
  signatureText,
} from "../lib/view";

/**
 * 公告列表（总部「公告」Tab / 门店员工与店长「工作台 · 公告」入口共用）。
 *
 * 两种读法（同一份页面，按 announcement:publish 权限切换数据源）：
 * - 只读（普通员工）：GET /announcements —— 本人可见的未撤回公告（展示中 / 未开始 / 已过期）；
 * - 可管理（店长 + 总部职能域）：GET /announcements/manage —— 含已撤回（带撤回人与撤回时刻），
 *   右上角出现「发布」，生效中 / 未开始的公告卡片上出现「撤回」。
 *
 * 发布与撤回的权限边界在服务端（announcement:publish + 数据范围），这里的显示只做体验。
 * 点任意一条打开详情并记为已读。
 */
export function AnnouncementScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const user = useSessionStore((state) => state.user);
  const queryClient = useQueryClient();
  const canManage = canPublishAnnouncement(user);
  const [opened, setOpened] = useState<Announcement[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: canManage
      ? announcementKeys.manage(user?.id ?? null)
      : announcementKeys.list(user?.id ?? null),
    queryFn: () => (canManage ? announcementApi.manage() : announcementApi.list()),
    enabled: Boolean(user),
    staleTime: 30_000,
  });

  useRefreshOnFocus(query.refetch, Boolean(user));

  const revokeMutation = useMutation({
    mutationFn: (id: string) => announcementApi.revoke(id),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: announcementKeys.all });
    },
    onError: (error) => {
      setActionError(readableError(error, "撤回失败，请稍后重试"));
    },
  });

  const confirmRevoke = (item: Announcement) => {
    Alert.alert("撤回公告", `撤回「${item.title}」？撤回后员工端立即消失，撤回记录会保留可追溯。`, [
      { text: "取消", style: "cancel" },
      {
        text: "撤回",
        style: "destructive",
        onPress: () => revokeMutation.mutate(item.id),
      },
    ]);
  };

  const items = query.data?.items ?? [];
  const activeCount = items.filter((item) => item.status === "ACTIVE").length;
  const unreadCount = items.filter((item) => !item.read && item.status === "ACTIVE").length;
  const revokingId = revokeMutation.isPending ? revokeMutation.variables : null;

  const publishButton = canManage ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="发布公告"
      onPress={() => router.push("/announcement-publish")}
      className="bg-primary flex-row items-center gap-1 rounded-full px-3.5 py-2 active:opacity-85"
    >
      <Icon as={Plus} size={15} className="text-primary-foreground" />
      <Text className="text-primary-foreground text-[13px] font-semibold">发布</Text>
    </Pressable>
  ) : undefined;

  return (
    <ScreenScroll
      className="bg-background"
      bottomInset={embedded ? 112 : 24}
      refreshControl={appRefreshControl(query.isRefetching, () => void query.refetch())}
    >
      <ScreenHeader
        title="公告"
        showBack={!embedded}
        right={publishButton}
        description={
          items.length > 0
            ? `${activeCount} 条展示中${unreadCount > 0 ? ` · ${unreadCount} 条未读` : ""}${canManage ? " · 可发布/撤回" : ""}`
            : canManage
              ? "点右上角「发布」发第一条公告 · 署名与撤回留痕"
              : "店长与总部发布 · 到期自动消失"
        }
      />

      {actionError ? <InlineError message={actionError} className="mb-3" /> : null}

      {query.isPending ? (
        <LoadingState label="正在读取公告…" />
      ) : query.isError ? (
        <View className="px-4">
          <InlineError message={readableError(query.error, "公告加载失败")} />
          <Pressable
            accessibilityRole="button"
            onPress={() => void query.refetch()}
            className="bg-primary mt-4 items-center rounded-full py-2.5 active:opacity-85"
          >
            <Text className="text-primary-foreground text-[14px] font-semibold">重新加载</Text>
          </Pressable>
        </View>
      ) : items.length === 0 ? (
        <View className="items-center px-6 py-14">
          <View className="bg-muted h-14 w-14 items-center justify-center rounded-2xl">
            <Icon as={BellOff} size={24} className="text-muted-foreground" />
          </View>
          <Text className="text-foreground mt-3 text-[14px] font-semibold">暂时没有公告</Text>
          <Text className="text-muted-foreground mt-1 text-center text-[12px] leading-5">
            {canManage
              ? "点右上角「发布」，发给全部门店或指定门店；生效期间会显示在门店群聊顶部"
              : "店长或总部发布后，生效期间会显示在门店群聊顶部"}
          </Text>
        </View>
      ) : (
        <View className="gap-3 px-4 pb-8">
          {items.map((item) => {
            const tag = ANNOUNCEMENT_TAG[item.status] ?? ANNOUNCEMENT_TAG.EXPIRED!;
            const dim = item.status !== "ACTIVE";
            const revocable = canManage && canRevokeAnnouncement(item);
            return (
              <View
                key={item.id}
                className={cn("border-border/70 bg-card rounded-2xl border", dim && "opacity-75")}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`公告 ${item.title}`}
                  onPress={() => setOpened([item])}
                  className="active:opacity-85 p-4"
                >
                  <View className="flex-row items-center gap-2">
                    {!item.read && item.status === "ACTIVE" ? (
                      <View className="bg-destructive h-2 w-2 rounded-full" />
                    ) : (
                      <Icon as={Megaphone} size={14} className="text-primary" />
                    )}
                    <Text
                      className="text-foreground flex-1 text-[15px] font-bold leading-6"
                      numberOfLines={1}
                    >
                      {item.title}
                    </Text>
                    <View className={cn("rounded-full px-2 py-0.5", tag.className)}>
                      <Text className="text-[10px] font-semibold">{tag.label}</Text>
                    </View>
                  </View>
                  <Text
                    className="text-muted-foreground mt-1.5 text-[12.5px] leading-5"
                    numberOfLines={2}
                  >
                    {item.body}
                  </Text>
                  <Text className="text-muted-foreground mt-2 text-[11px]">
                    {signatureText(item)} · 发布于 {formatMoment(item.createdAt)}
                  </Text>
                  <Text className="text-muted-foreground mt-1 text-[11px]">
                    范围：{scopeText(item)} · {formatWindow(item.startAt, item.endAt)}
                  </Text>
                  {item.status === "REVOKED" && item.revokedAt ? (
                    <Text className="text-muted-foreground mt-1 text-[11px]">
                      已撤回{item.revokedByName ? `（${item.revokedByName}）` : ""} ·{" "}
                      {formatMoment(item.revokedAt)}
                    </Text>
                  ) : null}
                </Pressable>

                {revocable ? (
                  <View className="border-border/60 flex-row items-center justify-end border-t px-4 py-2">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`撤回公告 ${item.title}`}
                      disabled={revokeMutation.isPending}
                      onPress={() => confirmRevoke(item)}
                      className="rounded-full px-3 py-1 active:opacity-70"
                    >
                      <Text className="text-destructive text-[12px] font-semibold">
                        {revokingId === item.id ? "撤回中…" : "撤回"}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      )}

      <AnnouncementDetailSheet items={opened} onClose={() => setOpened([])} />
    </ScreenScroll>
  );
}

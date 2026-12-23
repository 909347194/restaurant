import { useMemo, useState } from "react";
import { Alert, Pressable, TextInput, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Check, ChevronDown, Lock, MapPin } from "lucide-react-native";
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_SCOPE_LABELS,
  ANNOUNCEMENT_TITLE_MAX,
  type AnnouncementScopeType,
  type CreateAnnouncementInput,
} from "@restaurant/shared";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { canPublishAnnouncement, isHeadquarters } from "@/src/core/permissions/access";
import { InlineError } from "@/src/core/ui/inline-error";
import { ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { readableError } from "@/src/modules/pos/lib/format";
import { useMyStores, useStoreName } from "@/src/modules/profile/api";
import { cn } from "@/lib/utils";
import { announcementApi, announcementKeys } from "../api";
import {
  PUBLISH_DURATION_OPTIONS,
  formatWindow,
  resolvePublishWindow,
  type PublishDurationKey,
} from "../lib/view";

/**
 * 发布公告（App 端；店长 + 总部职能域）。
 *
 * 范围规则（与后端 announcement:publish 种子 + 数据范围同源）：
 * - 总部职能域：默认「全部门店」，也可切「指定门店」多选（来自 GET /store/stores 的可见门店）；
 * - 店长 / 门店账号：范围锁本店（scopeType=STORES, storeIds=[自己门店]），不可跨店；
 * - 权限仍由服务端判定（越权 403），这里的限制只是少走弯路。
 *
 * 时间：App 端发布 = 立即生效 + 有效时长（2 小时 ~ 7 天，≤ 后端 31 天上限），
 * 起止时间与发布时刻由服务端记录；需要精确定时起止的公告在 Web 管理端发布。
 * 署名（姓名 + 身份快照）由服务端按当前登录身份写入，端上不传也不可伪造。
 */
export function AnnouncementPublishScreen() {
  const user = useSessionStore((state) => state.user);
  const queryClient = useQueryClient();
  const allowed = canPublishAnnouncement(user);
  const hq = isHeadquarters(user);
  const ownStoreId = user?.storeId ?? null;
  const ownStoreName = useStoreName(hq ? null : ownStoreId);
  const storesQuery = useMyStores();
  const stores = storesQuery.data ?? [];

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [scopeType, setScopeType] = useState<AnnouncementScopeType>(hq ? "ALL" : "STORES");
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>([]);
  const [durationKey, setDurationKey] = useState<PublishDurationKey>("1d");
  const [formError, setFormError] = useState<string | null>(null);

  const previewWindow = useMemo(() => resolvePublishWindow(durationKey), [durationKey]);

  const publishMutation = useMutation({
    mutationFn: (input: CreateAnnouncementInput) => announcementApi.publish(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: announcementKeys.all });
      if (router.canGoBack()) router.back();
      else router.replace("/announcements");
    },
    onError: (error) => {
      setFormError(readableError(error, "发布失败，请稍后重试"));
    },
  });

  if (!allowed) {
    return (
      <ScreenScroll>
        <ScreenHeader title="发布公告" description="店长与总部职能人员可发布" />
        <View className="border-border/70 bg-card items-center rounded-3xl border px-5 py-10">
          <View className="bg-muted h-14 w-14 items-center justify-center rounded-full">
            <Icon as={Lock} size={22} className="text-muted-foreground" />
          </View>
          <Text className="text-foreground mt-3 text-[15px] font-semibold">没有发布权限</Text>
          <Text className="text-muted-foreground mt-1 text-center text-[12px] leading-4">
            公告发布只对店长与总部职能人员开放（announcement:publish）；需要发布请找店长或总部开通
          </Text>
        </View>
      </ScreenScroll>
    );
  }

  if (!hq && !ownStoreId) {
    return (
      <ScreenScroll>
        <ScreenHeader title="发布公告" description="门店账号发布范围锁定本店" />
        <InlineError message="当前账号未绑定门店，无法发布门店公告；请联系管理员。" />
      </ScreenScroll>
    );
  }

  const toggleStore = (storeId: string) => {
    setSelectedStoreIds((prev) =>
      prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId],
    );
    if (formError) setFormError(null);
  };

  const submit = () => {
    const trimmedTitle = title.trim();
    const trimmedBody = body.trim();
    if (!trimmedTitle) {
      setFormError("请填写公告标题");
      return;
    }
    if (!trimmedBody) {
      setFormError("请填写公告内容");
      return;
    }
    let targetScope: AnnouncementScopeType = scopeType;
    let storeIds: string[] | undefined;
    if (hq) {
      if (scopeType === "STORES") {
        if (selectedStoreIds.length === 0) {
          setFormError("请选择至少一个门店");
          return;
        }
        storeIds = selectedStoreIds;
      }
    } else {
      // 店长 / 门店账号：服务端同样只允许本店（scope.storeIds）
      targetScope = "STORES";
      storeIds = [ownStoreId as string];
    }
    const { startAt, endAt } = resolvePublishWindow(durationKey, new Date());
    setFormError(null);
    publishMutation.mutate({
      title: trimmedTitle,
      body: trimmedBody,
      scopeType: targetScope,
      storeIds,
      startAt,
      endAt,
    });
  };

  const confirmSubmit = () => {
    const scopeLabel = hq
      ? scopeType === "ALL"
        ? "全部门店"
        : `指定 ${selectedStoreIds.length} 家门店`
      : `本店（${ownStoreName}）`;
    Alert.alert(
      "确认发布",
      `将向「${scopeLabel}」发布公告「${title.trim() || "未命名"}」，发布后立即生效并署名。`,
      [
        { text: "再看看", style: "cancel" },
        { text: "发布", onPress: submit },
      ],
    );
  };

  const fieldLabel = (text: string) => (
    <Text className="text-foreground mb-1.5 text-[13px] font-semibold">{text}</Text>
  );

  return (
    <ScreenScroll bottomInset={40}>
      <ScreenHeader title="发布公告" description="立即生效 + 有效时长 · 发布后署名留痕，可撤回" />

      {formError ? <InlineError message={formError} className="mb-3" /> : null}

      <View className="gap-4 pb-6">
        <View>
          {fieldLabel("标题")}
          <TextInput
            accessibilityLabel="公告标题"
            maxFontSizeMultiplier={1.3}
            value={title}
            onChangeText={(text) => {
              setTitle(text);
              if (formError) setFormError(null);
            }}
            placeholder="如：今日 18:00 消防演练"
            placeholderTextColor="#9AA3AF"
            maxLength={ANNOUNCEMENT_TITLE_MAX}
            className="border-border bg-card text-foreground rounded-2xl border px-4 py-3 text-[15px]"
          />
          <Text className="text-muted-foreground mt-1 text-right text-[11px]">
            {title.length}/{ANNOUNCEMENT_TITLE_MAX}
          </Text>
        </View>

        <View>
          {fieldLabel("内容")}
          <TextInput
            accessibilityLabel="公告内容"
            maxFontSizeMultiplier={1.3}
            value={body}
            onChangeText={(text) => {
              setBody(text);
              if (formError) setFormError(null);
            }}
            placeholder="写清楚时间、地点、要做的事…"
            placeholderTextColor="#9AA3AF"
            maxLength={ANNOUNCEMENT_BODY_MAX}
            multiline
            textAlignVertical="top"
            className="border-border bg-card text-foreground min-h-[120px] rounded-2xl border px-4 py-3 text-[15px] leading-6"
          />
          <Text className="text-muted-foreground mt-1 text-right text-[11px]">
            {body.length}/{ANNOUNCEMENT_BODY_MAX}
          </Text>
        </View>

        <View>
          {fieldLabel("发布范围")}
          {hq ? (
            <>
              <View className="bg-muted flex-row rounded-full p-1">
                {(["ALL", "STORES"] as const).map((option) => {
                  const active = scopeType === option;
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        setScopeType(option);
                        if (formError) setFormError(null);
                      }}
                      className={cn(
                        "flex-1 items-center rounded-full py-2",
                        active ? "bg-primary" : "bg-transparent",
                      )}
                    >
                      <Text
                        className={cn(
                          "text-[13px] font-semibold",
                          active ? "text-primary-foreground" : "text-muted-foreground",
                        )}
                      >
                        {ANNOUNCEMENT_SCOPE_LABELS[option]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {scopeType === "STORES" ? (
                <View className="border-border/70 bg-card mt-2.5 overflow-hidden rounded-2xl border">
                  <View className="border-border/60 flex-row items-center justify-between border-b px-4 py-2.5">
                    <Text className="text-muted-foreground text-[12px]">
                      选择门店（已选 {selectedStoreIds.length} 家）
                    </Text>
                    <Icon as={ChevronDown} size={14} className="text-muted-foreground" />
                  </View>
                  {storesQuery.isLoading ? (
                    <Text className="text-muted-foreground px-4 py-4 text-[12px]">
                      正在加载门店…
                    </Text>
                  ) : stores.length === 0 ? (
                    <Text className="text-muted-foreground px-4 py-4 text-[12px]">
                      暂无可选门店（当前账号数据范围内没有门店）
                    </Text>
                  ) : (
                    stores.map((store, index) => {
                      const checked = selectedStoreIds.includes(store.id);
                      return (
                        <Pressable
                          key={store.id}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked }}
                          accessibilityLabel={`选中${store.name}`}
                          onPress={() => toggleStore(store.id)}
                          className={cn(
                            "flex-row items-center gap-3 px-4 py-3 active:opacity-80",
                            index > 0 && "border-border/60 border-t",
                          )}
                        >
                          <View
                            className={cn(
                              "h-5 w-5 items-center justify-center rounded-md border",
                              checked ? "bg-primary border-primary" : "border-border bg-background",
                            )}
                          >
                            {checked ? (
                              <Icon as={Check} size={13} className="text-primary-foreground" />
                            ) : null}
                          </View>
                          <View className="flex-1">
                            <Text
                              className="text-foreground text-[14px] font-medium"
                              numberOfLines={1}
                            >
                              {store.name}
                            </Text>
                            {store.address ? (
                              <View className="mt-0.5 flex-row items-center gap-1">
                                <Icon as={MapPin} size={11} className="text-muted-foreground" />
                                <Text
                                  className="text-muted-foreground flex-1 text-[11px]"
                                  numberOfLines={1}
                                >
                                  {store.address}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        </Pressable>
                      );
                    })
                  )}
                </View>
              ) : null}
            </>
          ) : (
            <View className="border-border/70 bg-card flex-row items-center gap-2 rounded-2xl border px-4 py-3">
              <Icon as={MapPin} size={15} className="text-primary" />
              <Text className="text-foreground text-[14px]">本店（{ownStoreName}）</Text>
              <Text className="text-muted-foreground ml-auto text-[11px]">店长范围锁定本店</Text>
            </View>
          )}
        </View>

        <View>
          {fieldLabel("有效期（发布后立即生效）")}
          <View className="flex-row flex-wrap gap-2">
            {PUBLISH_DURATION_OPTIONS.map((option) => {
              const active = option.key === durationKey;
              return (
                <Pressable
                  key={option.key}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setDurationKey(option.key)}
                  className={cn("rounded-full px-3.5 py-2", active ? "bg-primary" : "bg-muted")}
                >
                  <Text
                    className={cn(
                      "text-[12px] font-semibold",
                      active ? "text-primary-foreground" : "text-muted-foreground",
                    )}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text className="text-muted-foreground mt-2 text-[11px] leading-4">
            预计生效：{formatWindow(previewWindow.startAt, previewWindow.endAt)}
            ，到期自动消失；精细的定时起止请在 Web 管理端设置。
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="发布公告"
          disabled={publishMutation.isPending}
          onPress={confirmSubmit}
          className={cn(
            "mt-1 items-center rounded-full py-3.5 active:opacity-85",
            publishMutation.isPending ? "bg-muted" : "bg-primary",
          )}
        >
          <Text
            className={cn(
              "text-[15px] font-semibold",
              publishMutation.isPending ? "text-muted-foreground" : "text-primary-foreground",
            )}
          >
            {publishMutation.isPending ? "发布中…" : "发布公告"}
          </Text>
        </Pressable>
      </View>
    </ScreenScroll>
  );
}

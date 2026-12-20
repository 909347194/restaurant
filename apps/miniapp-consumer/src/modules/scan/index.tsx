import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import { Input, Text, View } from "@tarojs/components";
import Taro, { useRouter } from "@tarojs/taro";
import { ConsumerApiError, qrResolveErrorCopy, readableOn, themeColor } from "@restaurant/consumer-core";
import {
  TABLE_SESSION_PARTY_SIZE_MAX,
  type ConsumerQrResolveResult,
  type ConsumerStorePublic,
  type ConsumerTablePublic,
} from "@restaurant/shared";

import { scanAdapter } from "@/platform/scan";
import { themeAdapter } from "@/platform/theme";

import { consumerApi } from "@/shared/api";
import { decodeOnce } from "@/shared/lib/format";
import { parseQrContent, type TableQrParams } from "@/shared/lib/scan";
import { toast } from "@/shared/lib/toast";
import { CLIENT_PLATFORM } from "@/shared/config/env";
import { useGuestStore } from "@/shared/stores/guest";
import { isMemberSessionValid, useMemberStore } from "@/shared/stores/member";
import { useStoreTheme } from "@/shared/theme/use-store-theme";

type Stage = "idle" | "resolving" | "party" | "error";

const QUICK_PARTY_SIZES = [1, 2, 3, 4, 5, 6, 8, 10, 12];

export default function ScanPage() {
  const { params } = useRouter();
  const expired = params.expired === "1";

  const initialQrParams: TableQrParams | null = (() => {
    if (params.q) {
      return parseQrContent(decodeOnce(params.q) ?? params.q);
    }
    if (params.storeId && params.tableId && params.sig) {
      return {
        storeId: params.storeId,
        tableId: params.tableId,
        signature: params.sig,
      };
    }
    return null;
  })();

  const [qrParams, setQrParams] = useState<TableQrParams | null>(initialQrParams);
  const [stage, setStage] = useState<Stage>(initialQrParams ? "resolving" : "idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [errorCode, setErrorCode] = useState<number | null>(null);
  const [previewStore, setPreviewStore] = useState<ConsumerStorePublic | null>(null);
  const [previewTable, setPreviewTable] = useState<ConsumerTablePublic | null>(null);
  const [partySize, setPartySize] = useState(2);
  const [customParty, setCustomParty] = useState("");
  const [useCustomParty, setUseCustomParty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const lastPartySizeRef = useRef<number | undefined>();
  const startedRef = useRef(false);

  const { themeClass, themeStyle } = useStoreTheme(previewStore ?? "CLASSIC");

  const customPartyNumber = (() => {
    const value = Number(customParty);
    if (!Number.isInteger(value) || value < 1 || value > TABLE_SESSION_PARTY_SIZE_MAX) {
      return null;
    }
    return value;
  })();
  const effectivePartySize = useCustomParty ? customPartyNumber : partySize;

  const applyStoreTheme = useCallback((store: ConsumerStorePublic) => {
    const primary = store.accentColor ?? themeColor(store.themePreset);
    const readable = readableOn(primary);
    themeAdapter.apply({
      navigationBarBackgroundColor: primary,
      navigationBarTextStyle: readable === "#ffffff" ? "white" : "black",
      backgroundColor: "#f7f4f0",
    });
  }, []);

  const resolve = useCallback(
    async (target: TableQrParams, party?: number) => {
      setQrParams(target);
      setSubmitting(true);
      setErrorMessage("");
      setErrorCode(null);
      if (party !== undefined) lastPartySizeRef.current = party;
      setStage((current) => (current === "party" ? current : "resolving"));
      try {
        const member = useMemberStore.getState().session;
        const memberToken = isMemberSessionValid(member) ? member.token : undefined;
        const result: ConsumerQrResolveResult = await consumerApi.resolveQr(
          {
            ...target,
            ...(party ? { partySize: party } : {}),
            clientPlatform: CLIENT_PLATFORM,
          },
          { memberToken },
        );
        if (result.needPartySize) {
          setPreviewStore(result.store);
          setPreviewTable(result.table);
          applyStoreTheme(result.store);
          setStage("party");
        } else {
          applyStoreTheme(result.session.store);
          useGuestStore.getState().save({
            sessionId: result.session.id,
            sessionToken: result.guestToken,
            expiresAt: result.expiresAt,
          });
          void Taro.redirectTo({ url: `/modules/menu/index?sessionId=${result.session.id}` });
        }
      } catch (error) {
        const apiError = error instanceof ConsumerApiError ? error : null;
        setErrorMessage(apiError?.message ?? "进入桌台失败，请重试");
        setErrorCode(apiError?.code ?? null);
        setStage("error");
      } finally {
        setSubmitting(false);
      }
    },
    [applyStoreTheme],
  );

  // 带参数进入（公众号菜单/普通链接二维码/扫一扫直接打开）自动解析一次
  useEffect(() => {
    if (!initialQrParams || startedRef.current) return;
    startedRef.current = true;
    void resolve(initialQrParams);
  }, [initialQrParams, resolve]);

  async function handleScan(): Promise<void> {
    try {
      const raw = await scanAdapter.scanQrCode();
      const parsed = parseQrContent(raw);
      if (!parsed) {
        toast("请扫描门店桌台二维码");
        return;
      }
      startedRef.current = true;
      await resolve(parsed, lastPartySizeRef.current);
    } catch {
      toast("已取消扫码");
    }
  }

  function confirmParty(): void {
    if (!qrParams || effectivePartySize === null || submitting) return;
    void resolve(qrParams, effectivePartySize);
  }

  function goHome(): void {
    themeAdapter.apply({
      navigationBarBackgroundColor: "#ffffff",
      navigationBarTextStyle: "black",
      backgroundColor: "#f7f4f0",
    });
    void Taro.switchTab({ url: "/modules/home/index" });
  }

  const errorTone = qrResolveErrorCopy(errorCode);

  const showGuide = !qrParams && stage === "idle";

  return (
    <View
      className={`${themeClass} flex min-h-screen flex-col bg-[var(--c-bg)] px-5 pb-10 text-[var(--c-text)]`}
      style={themeStyle as CSSProperties}
    >
      {/* 顶部返回条 */}
      <View className="flex h-12 items-center justify-between pt-1">
        <View
          className="c-press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
          onClick={goHome}
        >
          <Text className="text-[17px]">‹</Text>
        </View>
        <Text className="text-[15px] font-semibold">扫码点单</Text>
        <View className="h-9 w-9" />
      </View>

      {showGuide ? (
        <View className="flex flex-1 flex-col items-center justify-center text-center">
          <View className="flex h-28 w-28 items-center justify-center rounded-[32px] bg-[var(--c-primary-weak)] text-[44px] text-[var(--c-primary)]">
            <Text>⌗</Text>
          </View>
          <Text className="mt-6 text-[21px] font-bold">
            {expired ? "页面已过期" : "请扫描桌台二维码"}
          </Text>
          <Text className="mt-2 max-w-[270px] text-[13.5px] leading-relaxed text-[var(--c-muted)]">
            {expired
              ? "本次用餐凭证已失效，请重新扫描桌上二维码进入点单。"
              : "使用手机相机或微信扫一扫，扫描桌台上的专属二维码即可开始点单。"}
          </Text>
          <View
            className="c-press mt-7 w-full max-w-[280px] rounded-full bg-[var(--c-primary)] py-3.5 shadow-lg"
            onClick={() => void handleScan()}
          >
            <Text className="text-[15px] font-semibold text-[var(--c-on-primary)]">
              扫桌台二维码
            </Text>
          </View>
          <View
            className="c-press mt-3 w-full max-w-[280px] rounded-full bg-[var(--c-surface)] py-3 shadow-sm"
            onClick={goHome}
          >
            <Text className="text-[14px] font-medium">返回选择门店</Text>
          </View>
          <Text className="mt-4 text-[12px] text-[var(--c-muted)]">遇到问题请联系门店服务员</Text>
        </View>
      ) : stage === "resolving" || stage === "idle" ? (
        <View className="flex flex-1 flex-col items-center justify-center text-center">
          <View className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--c-primary)] text-[30px] text-[var(--c-on-primary)] shadow-lg">
            <Text>⌗</Text>
          </View>
          <Text className="mt-6 text-[17px] font-semibold">正在识别桌台…</Text>
          <Text className="mt-1.5 text-[13px] text-[var(--c-muted)]">马上为您打开本桌菜单</Text>
        </View>
      ) : stage === "party" ? (
        <View className="flex flex-1 flex-col pt-4">
          <View className="c-card p-5">
            <View className="flex items-center gap-3">
              <View className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--c-primary)] text-[20px] font-bold text-[var(--c-on-primary)]">
                <Text>{previewStore?.name.slice(0, 1) ?? "店"}</Text>
              </View>
              <View className="min-w-0">
                <Text className="block truncate text-[17px] font-bold">{previewStore?.name}</Text>
                <Text className="mt-0.5 block text-[12.5px] text-[var(--c-muted)]">
                  {previewTable?.name ? `${previewTable.name} 桌` : "桌台"}
                  {previewTable?.zone ? ` · ${previewTable.zone}` : ""}
                  {previewTable?.capacity ? ` · 建议 ${previewTable.capacity} 人桌` : ""}
                </Text>
              </View>
            </View>
          </View>

          <Text className="mt-7 block text-[20px] font-bold">请选择就餐人数</Text>
          <Text className="mt-1.5 block text-[13px] text-[var(--c-muted)]">
            方便后厨与服务员为您准备餐具
          </Text>

          <View className="mt-5 grid grid-cols-4 gap-2.5">
            {QUICK_PARTY_SIZES.map((size) => (
              <View
                key={size}
                className={`c-press flex h-14 items-center justify-center rounded-2xl text-[16px] font-semibold ${
                  !useCustomParty && partySize === size
                    ? "bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md"
                    : "bg-[var(--c-surface)] shadow-sm"
                }`}
                onClick={() => {
                  setUseCustomParty(false);
                  setPartySize(size);
                }}
              >
                <Text>{size}人</Text>
              </View>
            ))}
            <View
              className={`c-press col-span-4 flex h-12 items-center justify-center rounded-2xl text-[14px] font-medium ${
                useCustomParty
                  ? "bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                  : "bg-[var(--c-surface)] shadow-sm"
              }`}
              onClick={() => setUseCustomParty(true)}
            >
              <Text>{useCustomParty ? "其他人数" : "12 人以上 / 其他人数"}</Text>
            </View>
          </View>

          {useCustomParty ? (
            <View className="mt-3 flex items-center gap-3 rounded-2xl bg-[var(--c-surface)] p-3 shadow-sm">
              <Input
                type="number"
                value={customParty}
                onInput={(event) => setCustomParty(event.detail.value)}
                placeholder="输入人数"
                className="w-full rounded-xl bg-[var(--c-surface-2)] px-4 py-2.5 text-[16px]"
              />
              <Text className="shrink-0 pr-1 text-[13px] text-[var(--c-muted)]">
                人（最多 {TABLE_SESSION_PARTY_SIZE_MAX} 人）
              </Text>
            </View>
          ) : null}

          <View className="mt-auto pt-8 pb-4">
            <View
              className={`c-press flex w-full items-center justify-center rounded-full bg-[var(--c-primary)] py-3.5 shadow-lg ${
                submitting || effectivePartySize === null ? "opacity-40" : ""
              }`}
              onClick={confirmParty}
            >
              <Text className="text-[15px] font-semibold text-[var(--c-on-primary)]">
                {submitting ? "正在进入…" : "开始点单"}
              </Text>
            </View>
          </View>
        </View>
      ) : (
        <View className="flex flex-1 flex-col items-center justify-center text-center">
          <View className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[30px] text-[var(--c-primary)]">
            <Text>!</Text>
          </View>
          <Text className="mt-5 text-[20px] font-bold">{errorTone.title}</Text>
          <Text className="mt-2 max-w-[280px] text-[13.5px] leading-relaxed text-[var(--c-muted)]">
            {errorMessage || errorTone.hint}
          </Text>
          {errorMessage && errorMessage !== errorTone.hint ? (
            <Text className="mt-1 text-[12px] text-[var(--c-muted)] opacity-80">
              {errorTone.hint}
            </Text>
          ) : null}
          <View className="mt-8 flex w-full max-w-[280px] flex-col gap-2.5">
            <View
              className="c-press flex w-full items-center justify-center rounded-full bg-[var(--c-primary)] py-3.5 shadow-lg"
              onClick={() => {
                if (qrParams) void resolve(qrParams, lastPartySizeRef.current);
                else void handleScan();
              }}
            >
              <Text className="text-[15px] font-semibold text-[var(--c-on-primary)]">
                {submitting ? "正在重试…" : "重试"}
              </Text>
            </View>
            <View
              className="c-press flex w-full items-center justify-center rounded-full bg-[var(--c-surface)] py-3 shadow-sm"
              onClick={() => void handleScan()}
            >
              <Text className="text-[14px] font-medium">重新扫码</Text>
            </View>
            <View
              className="c-press flex w-full items-center justify-center rounded-full bg-[var(--c-surface)] py-3 shadow-sm"
              onClick={goHome}
            >
              <Text className="text-[14px] font-medium">返回首页</Text>
            </View>
          </View>
        </View>
      )}
    </View>
  );
}
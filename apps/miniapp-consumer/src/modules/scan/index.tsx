import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import { Text, View } from "@tarojs/components";
import Taro, { useRouter } from "@tarojs/taro";
import { ConsumerApiError, qrResolveErrorCopy } from "@restaurant/consumer-core";
import {
  CONSUMER_DEFAULT_PARTY_SIZE,
  TABLE_SESSION_PARTY_SIZE_MAX,
} from "@restaurant/shared/constants";
import type {
  ConsumerQrResolveResult,
  ConsumerStorePublic,
  ConsumerTablePublic,
} from "@restaurant/shared";

import { Input } from "@restaurant/ui-react";

import { GlyphIcon } from "@/shared/ui/glyph-icon";
import { isScanCancelError, scanAdapter } from "@/platform/scan";
import { themeAdapter } from "@/platform/theme";

import { consumerApi, track } from "@/shared/api";
import { decodeOnce } from "@/shared/lib/format";
import { parseQrContent, type TableQrParams } from "@/shared/lib/scan";
import { toast } from "@/shared/lib/toast";
import { CLIENT_PLATFORM, PLATFORM_TEXT } from "@/shared/config/env";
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
  /** 同步在途标记：防止自动解析/重新扫码/确认人数并发触发多次开台请求 */
  const resolvingRef = useRef(false);

  const { themeClass, themeStyle } = useStoreTheme(previewStore ?? "CLASSIC");

  const customPartyNumber = (() => {
    const value = Number(customParty);
    if (!Number.isInteger(value) || value < 1 || value > TABLE_SESSION_PARTY_SIZE_MAX) {
      return null;
    }
    return value;
  })();
  const effectivePartySize = useCustomParty ? customPartyNumber : partySize;
  const customPartyInvalid =
    useCustomParty && customParty.trim() !== "" && customPartyNumber === null;

  const applyStoreTheme = useCallback((_store: ConsumerStorePublic) => {
    themeAdapter.apply({
      navigationBarBackgroundColor: "#f4efe6",
      navigationBarTextStyle: "black",
      backgroundColor: "#f4efe6",
    });
  }, []);

  const resolve = useCallback(
    async (target: TableQrParams, party?: number) => {
      if (resolvingRef.current) return;
      resolvingRef.current = true;
      setQrParams(target);
      setSubmitting(true);
      setErrorMessage("");
      setErrorCode(null);
      const size = party ?? lastPartySizeRef.current ?? CONSUMER_DEFAULT_PARTY_SIZE;
      lastPartySizeRef.current = size;
      setStage((current) => (current === "party" ? current : "resolving"));
      try {
        const member = useMemberStore.getState().session;
        const memberToken = isMemberSessionValid(member) ? member.token : undefined;
        const result: ConsumerQrResolveResult = await consumerApi.resolveQr(
          {
            ...target,
            partySize: size,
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
          track(
            "scan_resolve_success",
            { created: result.created, partySize: size },
            result.guestToken,
          );
          applyStoreTheme(result.session.store);
          useGuestStore.getState().save({
            sessionId: result.session.id,
            sessionToken: result.guestToken,
            guestId: result.guestId,
            expiresAt: result.expiresAt,
          });
          void Taro.redirectTo({ url: `/modules/menu/index?sessionId=${result.session.id}` });
        }
      } catch (error) {
        const apiError = error instanceof ConsumerApiError ? error : null;
        setErrorMessage(apiError?.message ?? "进入桌台失败，请重试");
        setErrorCode(apiError?.code ?? null);
        track("scan_resolve_fail", { code: apiError?.code ?? 0, status: apiError?.status ?? 0 });
        setStage("error");
      } finally {
        resolvingRef.current = false;
        setSubmitting(false);
      }
    },
    [applyStoreTheme],
  );

  // 带参数进入自动按默认人数开台，避免人数弹窗挡在菜单前；进入菜单后可随时修改人数
  useEffect(() => {
    if (!initialQrParams || startedRef.current) return;
    startedRef.current = true;
    void resolve(initialQrParams, CONSUMER_DEFAULT_PARTY_SIZE);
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
      await resolve(parsed, lastPartySizeRef.current ?? CONSUMER_DEFAULT_PARTY_SIZE);
    } catch (error) {
      toast(isScanCancelError(error) ? "已取消扫码" : "扫码失败，请重试");
    }
  }

  function confirmParty(): void {
    if (!qrParams || effectivePartySize === null || submitting) return;
    void resolve(qrParams, effectivePartySize);
  }

  function goHome(): void {
    themeAdapter.apply({
      navigationBarBackgroundColor: "#f4efe6",
      navigationBarTextStyle: "black",
      backgroundColor: "#f4efe6",
    });
    void Taro.switchTab({ url: "/modules/home/index" });
  }

  const errorTone = qrResolveErrorCopy(errorCode);

  const showGuide = !qrParams && stage === "idle";

  return (
    <View
      className={`${themeClass} c-page flex min-h-screen flex-col pb-10 text-[var(--c-text)]`}
      style={themeStyle as CSSProperties}
    >
      {/* 顶部返回条 */}
      <View className="flex h-12 items-center justify-between px-4 pt-1">
        <View className="c-icon-btn c-press c-hit h-9 w-9" onClick={goHome}>
          <GlyphIcon name="chevron-left" className="text-[30rpx]" />
        </View>
        <Text className="c-serif text-[32rpx] tracking-[0.06em]">扫码点单</Text>
        <View className="h-9 w-9" />
      </View>

      {showGuide ? (
        <View className="flex flex-1 flex-col items-center justify-center px-5 text-center">
          <View className="c-dish-placeholder h-[200rpx] w-[200rpx] rounded-full">
            <GlyphIcon name="scan" className="relative z-10 text-[72rpx] text-[var(--c-primary)]" />
          </View>
          <Text className="c-serif mt-7 text-[42rpx] leading-snug">
            {expired ? "页面已过期" : "请扫描桌台二维码"}
          </Text>
          <View className="my-4 h-px w-12 bg-[rgba(165,123,69,0.5)]" />
          <Text className="max-w-[540rpx] text-[26rpx] leading-[1.85] text-[var(--c-muted)]">
            {expired
              ? "本次用餐凭证已失效，请重新扫描桌上二维码进入点单。"
              : PLATFORM_TEXT.scanHint}
          </Text>
          <View
            className="c-press c-btn-primary mt-8 max-w-[560rpx]"
            onClick={() => void handleScan()}
          >
            <GlyphIcon name="scan" className="text-[32rpx]" />
            <Text>扫桌台二维码</Text>
          </View>
          <View
            className="c-press c-btn-secondary mt-3 max-w-[560rpx]"
            onClick={goHome}
          >
            <Text>返回选择门店</Text>
          </View>
          <Text className="mt-5 text-[23rpx] tracking-[0.03em] text-[var(--c-muted)]">
            遇到问题请联系门店服务员
          </Text>
        </View>
      ) : stage === "resolving" || stage === "idle" ? (
        <View className="flex flex-1 flex-col items-center justify-center px-5 text-center">
          <View className="c-dish-placeholder h-[168rpx] w-[168rpx] rounded-full">
            <GlyphIcon name="scan" className="relative z-10 text-[60rpx] text-[var(--c-primary)]" />
          </View>
          <Text className="c-serif mt-6 text-[36rpx]">正在识别桌台…</Text>
          <Text className="mt-2 text-[25rpx] tracking-[0.03em] text-[var(--c-muted)]">
            马上为您打开本桌菜单
          </Text>
        </View>
      ) : stage === "party" ? (
        <View className="flex flex-1 flex-col px-5 pt-4">
          <View className="c-card p-5">
            <View className="flex items-center gap-3.5">
              <View className="flex h-[104rpx] w-[104rpx] shrink-0 items-center justify-center rounded-[28rpx] border border-[rgba(165,123,69,0.45)] bg-[var(--c-primary)]">
                <Text className="c-serif text-[48rpx] text-[var(--c-on-primary)]">
                  {previewStore?.name.slice(0, 1) ?? "店"}
                </Text>
              </View>
              <View className="min-w-0 flex-1">
                <Text className="c-eyebrow block">Welcome</Text>
                <Text className="c-serif mt-1.5 block truncate text-[36rpx] leading-snug">
                  {previewStore?.name}
                </Text>
                <Text className="mt-1.5 block text-[24rpx] leading-relaxed text-[var(--c-muted)]">
                  {previewTable?.name ? `${previewTable.name} 桌` : "桌台"}
                  {previewTable?.zone ? ` · ${previewTable.zone}` : ""}
                  {previewTable?.capacity ? ` · 建议 ${previewTable.capacity} 人桌` : ""}
                </Text>
              </View>
            </View>
          </View>

          <Text className="c-serif mt-7 block text-[40rpx] leading-snug">请选择就餐人数</Text>
          <Text className="mt-2 block text-[25rpx] leading-relaxed text-[var(--c-muted)]">
            方便后厨与服务员为您准备餐具，之后也可随时修改
          </Text>

          <View className="mt-5 grid grid-cols-4 gap-2.5">
            {QUICK_PARTY_SIZES.map((size) => {
              const selected = !useCustomParty && partySize === size;
              return (
                <View
                  key={size}
                  className={`c-press c-serif flex h-[100rpx] items-center justify-center rounded-[24rpx] border text-[32rpx] font-semibold ${
                    selected
                      ? "border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                      : "border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]"
                  }`}
                  onClick={() => {
                    setUseCustomParty(false);
                    setPartySize(size);
                  }}
                >
                  <Text>{size}人</Text>
                </View>
              );
            })}
            <View
              className={`c-press col-span-4 flex h-[92rpx] items-center justify-center rounded-[24rpx] border text-[27rpx] font-medium ${
                useCustomParty
                  ? "border-[var(--c-primary)] bg-[var(--c-primary)] text-[var(--c-on-primary)]"
                  : "border-[var(--c-border)] bg-[var(--c-surface)] text-[var(--c-text)]"
              }`}
              onClick={() => setUseCustomParty(true)}
            >
              <Text>{useCustomParty ? "其他人数" : "12 人以上 / 其他人数"}</Text>
            </View>
          </View>

          {useCustomParty ? (
            <View className="mt-3.5">
              <View className="flex items-center gap-3">
                <Input
                  type="number"
                  value={customParty}
                  onInput={(event) => setCustomParty(event.detail.value)}
                  placeholder="输入人数"
                  placeholderClass="c-input-placeholder"
                  className={`c-field h-auto min-w-0 flex-1 px-4 py-2.5 text-[32rpx] ${
                    customPartyInvalid ? "border-[#b54737]" : ""
                  }`}
                />
                <Text className="shrink-0 pr-1 text-[24rpx] text-[var(--c-muted)]">
                  人（最多 {TABLE_SESSION_PARTY_SIZE_MAX} 人）
                </Text>
              </View>
              <Text
                className={`mt-2 block text-[23rpx] ${
                  customPartyInvalid ? "text-[#8a3328]" : "text-[var(--c-muted)]"
                }`}
              >
                请输入 1–{TABLE_SESSION_PARTY_SIZE_MAX} 的整数
                {customPartyInvalid ? "（不能为空、超出范围或非整数）" : ""}
              </Text>
            </View>
          ) : null}

          <View className="c-safe-bottom mt-auto pt-8">
            <View
              className={`c-press c-btn-primary ${submitting || effectivePartySize === null ? "opacity-45" : ""}`}
              onClick={confirmParty}
            >
              <Text>{submitting ? "正在进入…" : "开始点单"}</Text>
            </View>
          </View>
        </View>
      ) : (
        <View className="flex flex-1 flex-col items-center justify-center px-5 text-center">
          <View className="c-dish-placeholder h-[168rpx] w-[168rpx] rounded-full">
            <Text className="c-dish-seal relative z-10 text-[64rpx]">!</Text>
          </View>
          <Text className="c-serif mt-6 text-[40rpx] leading-snug">{errorTone.title}</Text>
          <View className="my-4 h-px w-12 bg-[rgba(165,123,69,0.5)]" />
          <Text className="max-w-[560rpx] text-[26rpx] leading-[1.85] text-[var(--c-muted)]">
            {errorMessage || errorTone.hint}
          </Text>
          {errorMessage && errorMessage !== errorTone.hint ? (
            <Text className="mt-2 max-w-[560rpx] text-[23rpx] leading-relaxed text-[var(--c-muted)] opacity-80">
              {errorTone.hint}
            </Text>
          ) : null}
          <View className="mt-8 flex w-full max-w-[560rpx] flex-col gap-2.5">
            <View
              className={`c-press c-btn-primary ${submitting ? "opacity-45" : ""}`}
              onClick={() => {
                if (qrParams) void resolve(qrParams, lastPartySizeRef.current ?? CONSUMER_DEFAULT_PARTY_SIZE);
                else void handleScan();
              }}
            >
              <Text>{submitting ? "正在重试…" : "重试"}</Text>
            </View>
            <View className="c-press c-btn-secondary" onClick={() => void handleScan()}>
              <Text>重新扫码</Text>
            </View>
            <View
              className="c-press flex justify-center py-2"
              onClick={goHome}
            >
              <Text className="text-[25rpx] text-[var(--c-muted)]">返回首页</Text>
            </View>
          </View>
        </View>
      )}
    </View>
  );
}

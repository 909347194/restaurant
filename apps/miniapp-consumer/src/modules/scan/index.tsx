import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import { Text, View } from "@tarojs/components";
import Taro, { useRouter } from "@tarojs/taro";
import { ConsumerApiError, qrResolveErrorCopy, readableOn, themeColor } from "@restaurant/consumer-core";
import {
  CONSUMER_DEFAULT_PARTY_SIZE,
  TABLE_SESSION_PARTY_SIZE_MAX,
} from "@restaurant/shared/constants";
import type {
  ConsumerQrResolveResult,
  ConsumerStorePublic,
  ConsumerTablePublic,
} from "@restaurant/shared";

import { Button, Input } from "@restaurant/ui-react";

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
        <Button
          variant="secondary"
          size="icon"
          className="h-9 w-9 bg-[var(--c-surface)] text-[34rpx] shadow-sm"
          onClick={goHome}
        >
          <GlyphIcon name="chevron-left" />
        </Button>
        <Text className="text-[30rpx] font-semibold">扫码点单</Text>
        <View className="h-9 w-9" />
      </View>

      {showGuide ? (
        <View className="flex flex-1 flex-col items-center justify-center text-center">
          <View className="flex h-28 w-28 items-center justify-center rounded-[64rpx] bg-[var(--c-primary-weak)] text-[88rpx] text-[var(--c-primary)]">
            <GlyphIcon name="scan" />
          </View>
          <Text className="mt-6 text-[42rpx] font-bold">
            {expired ? "页面已过期" : "请扫描桌台二维码"}
          </Text>
          <Text className="mt-2 max-w-[540rpx] text-[28rpx] leading-relaxed text-[var(--c-muted)]">
            {expired
              ? "本次用餐凭证已失效，请重新扫描桌上二维码进入点单。"
              : PLATFORM_TEXT.scanHint}
          </Text>
          <Button
            className="mt-7 h-auto w-full max-w-[560rpx] py-3.5 text-[30rpx] shadow-lg"
            onClick={() => void handleScan()}
          >
            扫桌台二维码
          </Button>
          <Button
            variant="outline"
            className="mt-3 h-auto w-full max-w-[560rpx] border-0 bg-[var(--c-surface)] py-3 text-[28rpx] font-medium shadow-sm"
            onClick={goHome}
          >
            返回选择门店
          </Button>
          <Text className="mt-4 text-[24rpx] text-[var(--c-muted)]">遇到问题请联系门店服务员</Text>
        </View>
      ) : stage === "resolving" || stage === "idle" ? (
        <View className="flex flex-1 flex-col items-center justify-center text-center">
          <View className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--c-primary)] text-[60rpx] text-[var(--c-on-primary)] shadow-lg">
            <GlyphIcon name="scan" />
          </View>
          <Text className="mt-6 text-[34rpx] font-semibold">正在识别桌台…</Text>
          <Text className="mt-1.5 text-[26rpx] text-[var(--c-muted)]">马上为您打开本桌菜单</Text>
        </View>
      ) : stage === "party" ? (
        <View className="flex flex-1 flex-col pt-4">
          <View className="c-card p-5">
            <View className="flex items-center gap-3">
              <View className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--c-primary)] text-[40rpx] font-bold text-[var(--c-on-primary)]">
                <Text>{previewStore?.name.slice(0, 1) ?? "店"}</Text>
              </View>
              <View className="min-w-0">
                <Text className="block truncate text-[34rpx] font-bold">{previewStore?.name}</Text>
                <Text className="mt-0.5 block text-[26rpx] text-[var(--c-muted)]">
                  {previewTable?.name ? `${previewTable.name} 桌` : "桌台"}
                  {previewTable?.zone ? ` · ${previewTable.zone}` : ""}
                  {previewTable?.capacity ? ` · 建议 ${previewTable.capacity} 人桌` : ""}
                </Text>
              </View>
            </View>
          </View>

          <Text className="mt-7 block text-[40rpx] font-bold">请选择就餐人数</Text>
          <Text className="mt-1.5 block text-[26rpx] text-[var(--c-muted)]">
            方便后厨与服务员为您准备餐具
          </Text>

          <View className="mt-5 grid grid-cols-4 gap-2.5">
            {QUICK_PARTY_SIZES.map((size) => {
              const selected = !useCustomParty && partySize === size;
              return (
                <Button
                  key={size}
                  variant={selected ? "default" : "outline"}
                  className={`h-14 rounded-2xl px-0 text-[32rpx] font-semibold ${
                    selected ? "shadow-md" : "border-0 bg-[var(--c-surface)] shadow-sm"
                  }`}
                  onClick={() => {
                    setUseCustomParty(false);
                    setPartySize(size);
                  }}
                >
                  {size}人
                </Button>
              );
            })}
            <Button
              variant={useCustomParty ? "default" : "outline"}
              className={`col-span-4 h-12 rounded-2xl text-[28rpx] font-medium ${
                useCustomParty ? "" : "border-0 bg-[var(--c-surface)] shadow-sm"
              }`}
              onClick={() => setUseCustomParty(true)}
            >
              {useCustomParty ? "其他人数" : "12 人以上 / 其他人数"}
            </Button>
          </View>

          {useCustomParty ? (
            <View className="mt-3 rounded-2xl bg-[var(--c-surface)] p-3 shadow-sm">
              <View className="flex items-center gap-3">
                <Input
                  type="number"
                  value={customParty}
                  onInput={(event) => setCustomParty(event.detail.value)}
                  placeholder="输入人数"
                  placeholderClass="c-input-placeholder"
                  className={`h-auto min-w-0 flex-1 rounded-xl border-0 bg-[var(--c-surface-2)] px-4 py-2.5 text-[32rpx] ${
                    customPartyInvalid ? "ring-2 ring-red-300" : ""
                  }`}
                />
                <Text className="shrink-0 pr-1 text-[26rpx] text-[var(--c-muted)]">
                  人（最多 {TABLE_SESSION_PARTY_SIZE_MAX} 人）
                </Text>
              </View>
              <Text
                className={`mt-1.5 block text-[24rpx] ${
                  customPartyInvalid ? "text-red-600" : "text-[var(--c-muted)]"
                }`}
              >
                请输入 1–{TABLE_SESSION_PARTY_SIZE_MAX} 的整数
                {customPartyInvalid ? "（不能为空、超出范围或非整数）" : ""}
              </Text>
            </View>
          ) : null}

          <View className="mt-auto pt-8 c-safe-bottom">
            <Button
              className="h-auto w-full py-3.5 text-[30rpx] shadow-lg"
              disabled={submitting || effectivePartySize === null}
              onClick={confirmParty}
            >
              {submitting ? "正在进入…" : "开始点单"}
            </Button>
          </View>
        </View>
      ) : (
        <View className="flex flex-1 flex-col items-center justify-center text-center">
          <View className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[60rpx] text-[var(--c-primary)]">
            <Text>!</Text>
          </View>
          <Text className="mt-5 text-[40rpx] font-bold">{errorTone.title}</Text>
          <Text className="mt-2 max-w-[560rpx] text-[28rpx] leading-relaxed text-[var(--c-muted)]">
            {errorMessage || errorTone.hint}
          </Text>
          {errorMessage && errorMessage !== errorTone.hint ? (
            <Text className="mt-1 text-[24rpx] text-[var(--c-muted)] opacity-80">
              {errorTone.hint}
            </Text>
          ) : null}
          <View className="mt-8 flex w-full max-w-[560rpx] flex-col gap-2.5">
            <Button
              className="h-auto w-full py-3.5 text-[30rpx] shadow-lg"
              disabled={submitting}
              onClick={() => {
                if (qrParams) void resolve(qrParams, lastPartySizeRef.current ?? CONSUMER_DEFAULT_PARTY_SIZE);
                else void handleScan();
              }}
            >
              {submitting ? "正在重试…" : "重试"}
            </Button>
            <Button
              variant="outline"
              className="h-auto w-full border-0 bg-[var(--c-surface)] py-3 text-[28rpx] font-medium shadow-sm"
              onClick={() => void handleScan()}
            >
              重新扫码
            </Button>
            <Button
              variant="outline"
              className="h-auto w-full border-0 bg-[var(--c-surface)] py-3 text-[28rpx] font-medium shadow-sm"
              onClick={goHome}
            >
              返回首页
            </Button>
          </View>
        </View>
      )}
    </View>
  );
}
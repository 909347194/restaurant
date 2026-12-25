import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { WebView } from "react-native-webview";
import type { KdsEmbedTicket } from "@restaurant/shared";
import { RefreshCw, TriangleAlert } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { env, logger } from "@/src/core/config/env";
import { readableError } from "@/src/modules/pos/lib/format";
import { buildKdsEntryUrl, isAllowedKdsEntryUrl, kdsApi } from "../api";

/** 看板首屏加载时限（防 WebView 隧道半开/被阻塞时一直转圈） */
const KDS_LOAD_TIMEOUT_MS = 25_000;
/** 入口页报错/会话失效时自动重新换票重试次数（仍失败再落原生错误页，避免死循环） */
const KDS_AUTO_RETRY_LIMIT = 1;
/** 横向滑动换列阈值（px）；与 App 内其它列保持同一手感 */
const KDS_SWIPE_DISTANCE = 48;
/** 左边缘交给系统/原生侧滑返回（26px 与 EdgeSwipeBack 触发区一致），不从边缘起手抢列切换 */
const KDS_SWIPE_EDGE = 26;

/**
 * WebView 内横向滑动桥：KDS 页面自带横向滚动桌台队列，不能由宿主一律拦截。
 * 在页面里只监听「不在横向滚动容器内」的单指横滑，向右滑 / 向左滑分别通知 App 上一列 / 下一列；
 * 这样后厨列也能滑动换列，同时保留顶部桌台横滑与菜品纵向滚动。
 */
const KDS_TAB_SWIPE_SCRIPT = `(function () {
  if (window.__restaurantKdsSwipeBridge) return;
  window.__restaurantKdsSwipeBridge = true;
  var startX = 0;
  var startY = 0;
  var tracking = false;
  function inHorizontalScroller(target) {
    var node = target;
    if (node && node.nodeType !== 1) node = node.parentElement;
    while (node && node.nodeType === 1) {
      var style = window.getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 4) {
        return true;
      }
      node = node.parentElement;
    }
    return false;
  }
  window.addEventListener("touchstart", function (event) {
    if (event.touches.length !== 1) {
      tracking = false;
      return;
    }
    var touch = event.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    tracking = !inHorizontalScroller(event.target);
  }, { passive: true });
  window.addEventListener("touchend", function (event) {
    if (!tracking) return;
    tracking = false;
    var touch = event.changedTouches[0];
    if (!touch) return;
    var dx = touch.clientX - startX;
    var dy = touch.clientY - startY;
    if (startX <= ${KDS_SWIPE_EDGE} && dx > 0) return;
    if (Math.abs(dx) < ${KDS_SWIPE_DISTANCE} || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: "kds-embed-swipe",
        direction: dx < 0 ? "next" : "prev",
      }));
    } catch {}
  }, { passive: true });
  window.addEventListener("touchcancel", function () { tracking = false; }, { passive: true });
})();`;

/**
 * 门店「后厨」列：App 内嵌 Web 后厨看板（免登录只读看板）。
 *
 * 边界与安全：
 * 1. 换票：只用员工登录态向 `/kds/embed-ticket` 申请一次性 ticket（120 秒），员工令牌不进 WebView；
 * 2. WebView 只允许管理端 `/kds/entry`（同源 + 路径白名单），站内后台页与外部链接一律拦下；
 * 3. 看板由 Web 端渲染（与后厨大屏同一套视觉与交互，竖屏响应式），实时更新由内嵌只读令牌的 Socket 负责；
 * 4. 内部没有任何写操作，上菜仍在「现场」桌台详情完成；
 * 5. 失败/超时重试时重新申请一张新票并重建 WebView，不复用可能已被兑换的旧票；
 * 6. 不启用 WebView 侧滑返回历史（看板无站内跳转），避免和 App 页面侧滑返回手势冲突。
 *
 * 体验优化：
 * - 该组件在门店页内保持挂载（由 StoreHubScreen 预热/隐藏），切列不重建 WebView、不重新换票；
 * - 入口页把只读会话缓存在 sessionStorage，WebView 重载/刷新后无需重新凭证；
 * - 入口页报错（如会话过期/网络抖动）自动换新票重试一次；从其他列切回后厨时若后台预热失败也会重试。
 */
export function StoreKdsScreen({
  storeId,
  active = true,
  onSwipe,
}: {
  storeId: string | null;
  /** 是否为当前展示列；仅用于从后台预热状态切回后厨时自动重试错误 */
  active?: boolean;
  /** 看板内横向滑动：向左为下一列，向右为上一列（由门店页统一切换列） */
  onSwipe?: (direction: "prev" | "next") => void;
}) {
  const committedRef = useRef(false);
  const autoRetryCountRef = useRef(0);
  const renderRecoveryRef = useRef(0);
  const prevActiveRef = useRef(active);
  const onSwipeRef = useRef(onSwipe);
  const [attempt, setAttempt] = useState(0);
  const [entry, setEntry] = useState<KdsEmbedTicket | null>(null);
  const [preparing, setPreparing] = useState(true);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  /** 卸载旧 WebView 并递增 attempt，重新换票（旧票可能已被兑换/过期，不能原样重放） */
  const restartEntry = useCallback((resetAutoRetry: boolean) => {
    if (resetAutoRetry) autoRetryCountRef.current = 0;
    committedRef.current = false;
    setEntry(null);
    setPreparing(true);
    setEntryError(null);
    setLoading(true);
    setLoadError(null);
    setAttempt((value) => value + 1);
  }, []);

  const retry = useCallback(() => restartEntry(true), [restartEntry]);

  /**
   * Android WebView 渲染进程被系统回收 / 崩溃后会留下整块黑屏；
   * 自动重建 WebView 并换一张新票，只自动恢复一次，仍失败则落原生错误页。
   */
  const recoverFromRendererCrash = useCallback(() => {
    if (renderRecoveryRef.current >= 1) {
      setLoading(false);
      setLoadError("后厨看板渲染进程异常退出，请重试。");
      return;
    }
    renderRecoveryRef.current += 1;
    logger.warn("后厨看板 WebView 渲染进程退出，重新加载");
    restartEntry(true);
  }, [restartEntry]);

  // 换票：挂载/切门店/重试时重新申请一次性票
  useEffect(() => {
    if (!storeId) {
      setEntry(null);
      setPreparing(false);
      setEntryError("未绑定门店，暂时无法查看后厨看板。");
      return undefined;
    }
    let alive = true;
    committedRef.current = false;
    setEntry(null);
    setPreparing(true);
    setEntryError(null);
    setLoading(true);
    setLoadError(null);

    void kdsApi
      .embedTicket(storeId)
      .then((ticket) => {
        if (!alive) return;
        setEntry(ticket);
        setPreparing(false);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        logger.warn("后厨看板换票失败", error);
        setEntryError(readableError(error, "后厨看板入口获取失败，请稍后重试。"));
        setPreparing(false);
      });

    return () => {
      alive = false;
    };
  }, [storeId, attempt]);

  // 切门店时重置自动重试计数
  useEffect(() => {
    autoRetryCountRef.current = 0;
    renderRecoveryRef.current = 0;
  }, [storeId]);

  // 看板内横向滑动回调保持最新引用，避免 WebView 常驻时拿到旧闭包
  useEffect(() => {
    onSwipeRef.current = onSwipe;
  }, [onSwipe]);

  // 切到后厨列：若后台预热阶段拿到的是错误页，自动重新换票再试一次
  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;
    if (!active || wasActive) return;
    if (entryError || loadError) {
      logger.debug("切到后厨列，自动重试后台预热的错误", entryError ?? loadError);
      restartEntry(true);
    }
  }, [active, entryError, loadError, restartEntry]);

  // 加载看门狗：拿到入口地址后若长时间未完成加载，落回原生错误页
  useEffect(() => {
    if (!entry || !loading || loadError) return undefined;
    const timer = setTimeout(() => {
      setLoading(false);
      setLoadError("后厨看板加载超时，请检查网络后重试。");
    }, KDS_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [entry, loading, loadError, attempt]);

  const entryUrl = useMemo(
    () => (entry ? buildKdsEntryUrl(env.managementAppUrl, entry.entryPath) : null),
    [entry],
  );

  if (!storeId) {
    return (
      <View className="flex-1 items-center justify-center bg-[#09090b] px-6">
        <Text className="text-center text-sm text-zinc-500">未绑定门店，暂时无法查看后厨看板</Text>
      </View>
    );
  }

  const errorMessage = entryError ?? loadError;
  /**
   * 换票与 WebView 首屏加载期间都显示原生加载态（深色底 + 提示），避免冷启动时只看到一块黑屏；
   * 就绪以入口页的 kds-embed-ready 为准，失败/超时由错误遮罩接管。
   */
  const showPreparing = !errorMessage && (preparing || loading);

  return (
    <View className="flex-1 bg-[#09090b]">
      {entryUrl ? (
        <WebView<Record<never, never>>
          key={`kds-${storeId}-${attempt}`}
          source={{ uri: entryUrl }}
          style={{ flex: 1, backgroundColor: "#09090b" }}
          // 导航白名单由 onShouldStartLoadWithRequest 精确校验；originWhitelist 用通配避免部分 WebView 对带端口精确串不匹配
          originWhitelist={["*"]}
          onShouldStartLoadWithRequest={(request) => {
            if (isAllowedKdsEntryUrl(request.url, env.managementAppUrl)) return true;
            logger.warn("后厨看板拦截非入口跳转", request.url);
            return false;
          }}
          onLoadStart={(event) => {
            // 入口页兑换成功后会 history.replaceState 清掉 ticket；若触发同文档导航不重新进入 loading
            if (committedRef.current) return;
            logger.debug("后厨看板开始加载", event.nativeEvent.url);
            setLoading(true);
            setLoadError(null);
          }}
          onLoadEnd={() => {
            // 仅记录日志：部分 WebView 在 SPA 路由 replaceState 后不回调 onLoadEnd，
            // 是否就绪以入口页主动 postMessage 的 kds-embed-ready / kds-embed-error 为准
            logger.debug("后厨看板 WebView onLoadEnd");
          }}
          onMessage={(event) => {
            try {
              const payload = JSON.parse(event.nativeEvent.data) as {
                type?: string;
                message?: string;
                direction?: string;
              };
              if (payload.type === "kds-embed-swipe") {
                if (payload.direction === "prev" || payload.direction === "next") {
                  onSwipeRef.current?.(payload.direction);
                }
                return;
              }
              if (payload.type === "kds-embed-ready") {
                committedRef.current = true;
                autoRetryCountRef.current = 0;
                renderRecoveryRef.current = 0;
                setLoading(false);
                setLoadError(null);
                logger.debug("后厨看板加载完成");
              } else if (payload.type === "kds-embed-error") {
                const message = payload.message?.trim() || "后厨入口已失效，请返回门店重新进入后厨。";
                // 入口页报错（会话过期/已被消费/偶发网络）：自动换一张新票重试一次，仍失败才落错误页
                if (autoRetryCountRef.current < KDS_AUTO_RETRY_LIMIT) {
                  autoRetryCountRef.current += 1;
                  logger.warn("后厨看板入口页报错，自动重新换票重试", message);
                  restartEntry(false);
                  return;
                }
                committedRef.current = true;
                setLoading(false);
                setLoadError(message);
                logger.warn("后厨看板入口页报错", payload.message);
              }
            } catch {
              // 忽略非本协议消息
            }
          }}
          onError={(event) => {
            logger.warn("后厨看板加载失败", event.nativeEvent.url, event.nativeEvent.description);
            setLoading(false);
            setLoadError("后厨看板加载失败，请检查网络后重试。");
          }}
          onHttpError={(event) => {
            logger.warn("后厨看板 HTTP 错误", event.nativeEvent.statusCode, event.nativeEvent.url);
            setLoading(false);
            setLoadError(`后厨看板加载失败（HTTP ${event.nativeEvent.statusCode}），请稍后重试。`);
          }}
          onRenderProcessGone={recoverFromRendererCrash}
          onContentProcessDidTerminate={recoverFromRendererCrash}
          javaScriptEnabled
          injectedJavaScript={KDS_TAB_SWIPE_SCRIPT}
          cacheEnabled
          setSupportMultipleWindows={false}
          allowsBackForwardNavigationGestures={false}
          pullToRefreshEnabled={false}
        />
      ) : null}

      {showPreparing ? (
        <View className="absolute inset-0 items-center justify-center gap-3 bg-[#09090b]">
          <ActivityIndicator color="#f59e0b" />
          <Text className="text-sm text-zinc-500">正在打开后厨看板…</Text>
        </View>
      ) : null}

      {errorMessage ? (
        <View className="absolute inset-0 items-center justify-center gap-3 bg-[#09090b] px-6">
          <View className="h-12 w-12 items-center justify-center rounded-full bg-red-500/10">
            <Icon as={TriangleAlert} size={22} className="text-red-400" />
          </View>
          <Text className="text-center font-semibold text-zinc-100">后厨看板打不开</Text>
          <Text className="text-center text-sm leading-5 text-zinc-500">{errorMessage}</Text>
          <View className="mt-2 flex-row gap-2">
            <Button size="sm" onPress={retry}>
              <Icon as={RefreshCw} size={15} className="text-primary-foreground" />
              <Text>重试</Text>
            </Button>
          </View>
          <Text className="text-center text-xs text-zinc-600">
            切回「现场」仍可继续上菜，或稍后重试
          </Text>
        </View>
      ) : null}
    </View>
  );
}

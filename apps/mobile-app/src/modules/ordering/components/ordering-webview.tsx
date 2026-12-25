import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { ActivityIndicator, Linking, View } from "react-native";
import { WebView } from "react-native-webview";
import { RefreshCw, RotateCcw, TriangleAlert } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { env, logger } from "@/src/core/config/env";
import {
  isAllowedOrderingUrl,
  isOutsideSessionPath,
  orderingBootstrapHeaders,
  orderingOrigin,
} from "../lib/scan-payload";

/**
 * pinggy 免费隧道警告页的兜底自动放行（正常情况下用不到，见 scan-payload.ts 的打点说明）。
 *
 * 万一放行 Cookie 没拿到（打点响应异常 / Cookie 过期），页面会落到 pinggy 的英文警告页——
 * 那页自带全局 `access()`：发一次带 `X-Pinggy-No-Screen-Cookie` 的 XHR 存下 Cookie 再刷新。
 * 这里在加载完成后识别到该页就替用户点一次「Enter site」并刷新（60 秒内只尝试一次，防止死循环）。
 */
const PINGGY_AUTO_ENTER_JS = `(function(){try{var t=(document.body&&document.body.innerText)||"";if(typeof window.access==="function"&&/trust this website/i.test(t)){var k="__orderingAutoEnterAt";var last=Number(sessionStorage.getItem(k)||0);if(Date.now()-last>60000){sessionStorage.setItem(k,String(Date.now()));try{window.access();}catch(e){}setTimeout(function(){location.reload();},600);}}}catch(e){}return true;})();true;`;

/**
 * pinggy 免费档的放行 Cookie 只有 10 分钟（Max-Age=600）：过期后 WebView 里页面的接口 XHR
 * 会被 pinggy 换成警告页 HTML（表现为点着点着「网络异常」）。在页面里每 4 分钟静默打点一次
 * 续上 Cookie；只有隧道域名才注入，正式域名 / 本机不受影响。
 */
const PINGGY_KEEPALIVE_JS = `(function(){try{if(window.__orderingKeepAlive)return true;window.__orderingKeepAlive=true;setInterval(function(){try{fetch(location.origin+"/",{headers:{"X-Pinggy-No-Screen-Cookie":"true"},credentials:"include",cache:"no-store"}).catch(function(){});}catch(e){}},240000);}catch(e){}return true;})();true;`;

/** pinggy 放行打点头只和点单页域名有关，App 生命周期内不变：模块级算一次（避免每次渲染换对象） */
const BOOTSTRAP_HEADERS = orderingBootstrapHeaders(env.consumerAppUrl);
/** WebView 白名单：只放行点单页同源 */
const ORDERING_ORIGIN = orderingOrigin(env.consumerAppUrl);
/** 注入脚本：兜底自动过警告页；隧道域名再加放行 Cookie 续期 */
const INJECTED_JS = PINGGY_AUTO_ENTER_JS + (BOOTSTRAP_HEADERS ? PINGGY_KEEPALIVE_JS : "");

/**
 * 两段加载的时限（防「一直转圈」）：
 * - prime 只是取放行 Cookie 的打点，正常应毫秒级返回空体；若隧道挂起 / 响应迟迟不结束，
 *   不能一直等——超时直接进入 page 阶段（页面自带的自动放行脚本会兜底过警告页）；
 * - page 是真实点单页：超过时限既没有 onLoadEnd 也没有 onError/onHttpError（常见于被阻塞的导航、
 *   隧道半开连接），落回原生错误页，给用户「重试 / 返回」明确出口。
 */
const PRIME_FALLBACK_MS = 3_500;
const PAGE_LOAD_TIMEOUT_MS = 25_000;

/** 换票重试结果：由父级（App）重新向服务端换一张票；失败时带可展示原因 */
export type RenewEntryResult = { ok: true } | { ok: false; message: string };

export interface OrderingWebViewHandle {
  /** WebView 还有历史可退时后退一步并返回 true（供原生返回键 / 顶栏返回先消费）；否则 false */
  goBack: () => boolean;
}

export interface OrderingWebViewProps {
  /** 已通过 resolveOrderingUrl / buildStaffEntryUrl 校验并规范化的点单页地址 */
  url: string;
  /**
   * 入口是一次性换票地址（`/entry?ticket=…`，120 秒、只能兑换一次）时由父级提供：
   * 重试加载且 WebView 仍停在这个入口地址上 → 重新换一张票，避免重放已兑换的旧票。
   */
  onRenewEntry?: () => Promise<RenewEntryResult>;
  /** 错误页上的次要动作：代客点单是「返回选桌」，顾客扫码视角是「重新扫码」 */
  secondaryLabel: string;
  onSecondary: () => void;
  /**
   * 代客点单专用：H5 跳出本桌会话（落到 /scan、/ 等顾客扫码入口）时由 App 接管退出 WebView。
   * 顾客扫码视角不传——那本来就要从 /scan 开始。
   */
  onLeaveSession?: () => void;
  ref?: Ref<OrderingWebViewHandle>;
}

/**
 * 顾客点单 WebView 容器。
 *
 * 设计取舍（见 docs/design/2026-12-20-移动APP工程结构与信息架构设计.md §9）：
 * 顾客点单界面只在 web-consumer 实现一次，App 只是它的壳。因此这里**不写任何点单业务**，
 * 只负责边界：
 * 1. 同源白名单：只放行点单页域名；站外链接交给系统浏览器，非 http(s) 一律拦下；
 * 2. 加载/失败态：首屏遮罩 + 原生错误页（重试 / 次要动作），不把白屏甩给店员；
 * 3. 返回栈由外层统一管：硬件返回 / 顶栏返回先 `goBack()` 退 WebView 历史，退无可退再交给页面；
 * 4. 令牌隔离：游客令牌由 H5 存在 WebView 自己的 localStorage，与员工 SecureStore 物理隔离；
 * 5. 一次性换票入口的失效恢复：重试时若还停在 `/entry?ticket=…`，向父级要一张新票（新 URL，
 *    父级用 key 重建本组件），而不是把已兑换 / 已过期的旧票再请求一遍；
 * 6. 会话边界：H5 自己跳出 /s/... 与 /entry（清台/凭证过期被踢回 /scan、点了首页入口）时
 *    回调 `onLeaveSession`，由父级退出 WebView 回选桌页——WebView 里没有相机，扫码首页是死路。
 */
export function OrderingWebView({
  ref,
  url,
  onRenewEntry,
  secondaryLabel,
  onSecondary,
  onLeaveSession,
}: OrderingWebViewProps) {
  const webViewRef = useRef<WebView>(null);
  // 是否还有 WebView 历史可退：react-native-webview 不在 ref 上暴露 canGoBack，
  // 只能在导航状态回调里记录，再供外层返回键读取
  const canGoBackRef = useRef(false);
  // WebView 当前实际停留的地址（H5 内部路由变化会更新，如 /entry → /s/{id}/menu）
  const liveUrlRef = useRef(url);
  /** 本次加载是否已经失败（onError / onHttpError 置位，onLoadStart 复位） */
  const failedRef = useRef(false);
  /**
   * 当前 WebView 文档是否已经完成过一次正式加载。
   * iOS WKWebView 对 H5 同文档路由切换（history.pushState / replaceState）会触发 onLoadStart，
   * 但不会再触发 onLoadEnd；若继续按整页加载处理，loading 会一直为 true，25s 看门狗就会误报超时。
   */
  const committedRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /** 当前要加载的地址：首次进入 = url；重试时若已进到 H5 内部页面则改成那个实际地址 */
  const [sourceUri, setSourceUri] = useState(url);
  const [renewing, setRenewing] = useState(false);
  /** 已经回调过 onLeaveSession：H5 连续多次路由变化也只退出一次 */
  const leftRef = useRef(false);
  /** 入口页换票失败是否已经自动换新票重试过：每张票只自动重试一次，避免死循环 */
  const autoRenewRef = useRef(false);
  /**
   * 两段式加载：
   * - prime：带 `X-Pinggy-No-Screen-Cookie: true` 请求一次（pinggy 回 200 空体 + Set-Cookie），
   *   把放行 Cookie 存进 WebView 的 CookieJar（这一跳不会到达 H5，不消耗换票）；
   * - page：去掉请求头重新加载真实点单页，文档 / JS / CSS / 接口全凭 Cookie 放行。
   */
  const [phase, setPhase] = useState<"prime" | "page">(() =>
    BOOTSTRAP_HEADERS ? "prime" : "page",
  );

  /**
   * 加载看门狗：loading 期间按阶段计时。
   * - prime 超时 → 直接切 page（不把用户卡在打点上）；
   * - page 超时 → 停 loading 并给出可重试的错误页。
   * 任一 onLoadEnd / onError / onHttpError 把 loading 置 false 后计时器自动清掉。
   */
  useEffect(() => {
    if (!loading || loadError) return undefined;
    const timer = setTimeout(() => {
      if (phase === "prime") {
        logger.debug("点单页放行打点超时，直接进入正式加载");
        setPhase("page");
        return;
      }
      logger.warn("点单页加载超时", liveUrlRef.current);
      setLoading(false);
      setLoadError("点单页加载超时，请检查网络后重试。");
    }, phase === "prime" ? PRIME_FALLBACK_MS : PAGE_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
    // sourceUri 只用于超时日志，不参与计时重建
  }, [loading, loadError, phase, reloadKey]);

  useImperativeHandle(
    ref,
    () => ({
      goBack: () => {
        if (!canGoBackRef.current) return false;
        webViewRef.current?.goBack();
        return true;
      },
    }),
    [],
  );

  const renewEntry = useCallback(async () => {
    if (!onRenewEntry || renewing) return;
    setRenewing(true);
    try {
      const result = await onRenewEntry();
      // 成功时父级会更新 url 并重建本组件，这里不需要再动状态
      if (!result.ok) setLoadError(result.message);
    } catch {
      setLoadError("换票失败，请稍后重试。");
    } finally {
      setRenewing(false);
    }
  }, [onRenewEntry, renewing]);

  const retry = useCallback(async () => {
    if (renewing) return;
    setLoadError(null);
    // 还停在一次性换票入口页：旧票可能已兑换或已过期，再加载同一地址只会拿到「换票已失效」
    if (onRenewEntry && liveUrlRef.current === url) {
      await renewEntry();
      return;
    }
    // 已离开入口页（H5 已在 /s/{id}/menu 等稳定地址）：重载当前实际地址即可；
    // pinggy 放行 Cookie 只有 10 分钟，从打点阶段重来一次
    committedRef.current = false;
    setLoading(true);
    failedRef.current = false;
    setSourceUri(liveUrlRef.current);
    setPhase(BOOTSTRAP_HEADERS ? "prime" : "page");
    setReloadKey((key) => key + 1);
  }, [onRenewEntry, renewing, renewEntry, url]);

  // 每换一张新票（url 变化/重建）重置自动重试标记
  useEffect(() => {
    autoRenewRef.current = false;
  }, [url]);

  // source 只在「首次挂载 / 打点↔正式切换 / 重试重建」时变：稳定引用避免父级重渲染引发 WebView 重载
  const source = useMemo(
    () => ({
      uri: sourceUri,
      ...(phase === "prime" && BOOTSTRAP_HEADERS ? { headers: BOOTSTRAP_HEADERS } : {}),
    }),
    [phase, sourceUri],
  );

  return (
    <View className="flex-1">
      {/* react-native-webview@14 的 index.d.ts 把类声明为 WebView<P = undefined> extends Component<WebViewProps & P>，
          默认泛型 undefined 会让 WebViewProps & undefined 塌成 never；显式传空对象类型恢复真实 props 类型 */}
      <WebView<Record<never, never>>
        key={`${reloadKey}-${phase}`}
        ref={webViewRef}
        source={source}
        style={{ flex: 1 }}
        originWhitelist={ORDERING_ORIGIN ? [ORDERING_ORIGIN] : []}
        onShouldStartLoadWithRequest={(request) => {
          if (isAllowedOrderingUrl(request.url, env.consumerAppUrl)) return true;
          // 站外 http(s) 链接用系统浏览器打开；tel:/weixin:/自定义 scheme 等一律拦下
          if (/^https?:\/\//i.test(request.url)) void Linking.openURL(request.url);
          return false;
        }}
        onNavigationStateChange={(state) => {
          canGoBackRef.current = state.canGoBack;
          const nextUrl = state.url;
          if (!nextUrl || nextUrl === "about:blank") return;
          liveUrlRef.current = nextUrl;
          // 兜底收尾 H5 同文档路由切换：iOS 只回调 onLoadStart 不回调 onLoadEnd。
          // 仅在正式页面且导航状态已经结束（loading=false）时收尾，不影响首次加载与重试。
          if (phase === "page" && !state.loading && !failedRef.current) {
            committedRef.current = true;
            setLoading(false);
            setLoadError(null);
          }
          // 代客点单：H5 把人甩回顾客扫码入口（会话结束 / 凭证失效）→ App 接管，回选桌页
          if (
            onLeaveSession &&
            !leftRef.current &&
            isOutsideSessionPath(nextUrl, env.consumerAppUrl)
          ) {
            leftRef.current = true;
            onLeaveSession();
          }
        }}
        injectedJavaScript={INJECTED_JS}
        onLoadStart={(event) => {
          logger.debug("点单页开始加载", phase, event.nativeEvent.url);
          // 同文档 SPA 路由切换：文档早已加载完成，不再进入整页 loading，否则等不到 onLoadEnd 会误超时
          if (phase === "page" && committedRef.current) {
            liveUrlRef.current = event.nativeEvent.url;
            return;
          }
          setLoading(true);
          setLoadError(null);
          failedRef.current = false;
        }}
        onError={(event) => {
          logger.warn("点单页加载失败", phase, event.nativeEvent.url, event.nativeEvent.description);
          failedRef.current = true;
          setLoading(false);
          setLoadError("点单页加载失败，请检查网络后重试。");
        }}
        onHttpError={(event) => {
          logger.warn("点单页 HTTP 错误", phase, event.nativeEvent.statusCode, event.nativeEvent.url);
          failedRef.current = true;
          setLoading(false);
          setLoadError(`点单页加载失败（HTTP ${event.nativeEvent.statusCode}），请稍后重试。`);
        }}
        onLoadEnd={() => {
          logger.debug("点单页加载结束", phase, failedRef.current ? "failed" : "ok");
          if (phase === "prime" && !failedRef.current) {
            // 打点响应是 200 空体 + Set-Cookie：立刻换页重载真实点单页（继续显示「正在打开点单页…」）
            setPhase("page");
            return;
          }
          if (!failedRef.current) committedRef.current = true;
          setLoading(false);
        }}
        onMessage={(event) => {
          // H5 入口页换票失败（旧票过期/被消费/偶发网络）：代客点单自动换一张新票重试一次；
          // 新票会由父级更新 url 并重建 WebView；仍失败则保留 H5 错误页让用户手动处理
          try {
            const payload = JSON.parse(event.nativeEvent.data) as {
              type?: string;
              message?: string;
            };
            if (
              payload.type === "ordering-entry-error" &&
              onRenewEntry &&
              !autoRenewRef.current
            ) {
              autoRenewRef.current = true;
              logger.warn("点单入口页换票失败，自动重新换票重试", payload.message);
              void renewEntry();
            }
          } catch {
            // 忽略非本协议消息
          }
        }}
        javaScriptEnabled
        domStorageEnabled
        cacheEnabled
        setSupportMultipleWindows={false}
        allowsBackForwardNavigationGestures
      />

      {loading && !loadError ? (
        <View className="bg-background/90 absolute inset-0 items-center justify-center gap-3">
          <ActivityIndicator />
          <Text variant="muted">正在打开点单页…</Text>
        </View>
      ) : null}

      {loadError ? (
        <View className="bg-background absolute inset-0 items-center justify-center gap-3 px-6">
          <View className="bg-destructive/10 h-12 w-12 items-center justify-center rounded-full">
            <Icon as={TriangleAlert} size={22} className="text-destructive" />
          </View>
          <Text className="text-center font-semibold">点单页打不开</Text>
          <Text variant="muted" className="text-center text-sm leading-5">
            {loadError}
          </Text>
          <View className="mt-2 flex-row gap-2">
            <Button onPress={() => void retry()} disabled={renewing}>
              <Icon as={RefreshCw} size={16} className="text-primary-foreground" />
              <Text>{renewing ? "正在重试…" : "重试"}</Text>
            </Button>
            <Button variant="outline" onPress={onSecondary}>
              <Icon as={RotateCcw} size={16} className="text-foreground" />
              <Text>{secondaryLabel}</Text>
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}

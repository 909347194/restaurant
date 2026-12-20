import { logger } from "./config/env";
import { setSessionExpiredHandler } from "./http/client";
import { bindQueryFocusToAppState } from "./query/client";
import { bootstrapSession, handleSessionExpired } from "./auth/session.actions";

/**
 * 应用启动编排（根布局只调这一个函数）。
 *
 * 这里解决三个"必须只做一次"的事，且顺序有意义：
 * 1. 绑定 AppState → Query focus（在任何请求之前，否则第一批请求的缓存策略不生效）；
 * 2. 注册会话失效回调（在 bootstrap 之前，否则 bootstrap 里的 401 没人接）；
 * 3. 确认登录态。
 *
 * 用 started 幂等：Fast Refresh 会重复执行根布局，重复 bootstrap 会把正在进行的登录打断。
 */
let started = false;

export async function initializeApp(): Promise<void> {
  if (started) return;
  started = true;

  bindQueryFocusToAppState();

  setSessionExpiredHandler((reason) => {
    logger.warn("会话失效", reason);
    void handleSessionExpired(reason);
  });

  await bootstrapSession();
}

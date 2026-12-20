/**
 * 登录身份（Pinia）：
 * - access token 仅内存（session），刷新/重启后由 ensureSession() 静默续期拿回；
 * - 共享收银设备强制 16 小时会话上限：超时后必须重新登录（工号 + 密码），不自动续命；
 *   桌面端的「登录起点时间」由主进程随会话落盘（auth-session.json）：重启/新开窗口都读同一个起点，
 *   不能靠重启把 16 小时时钟清零；解锁（unlockWithPassword）不刷新起点。
 */
import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type {
  AuthUser,
  ChangePasswordInput,
  LoginInput,
  PermissionCode,
  RoleCode,
} from "@restaurant/shared";
import { refreshSession } from "@/api/http";
import { queryClient } from "@/api/query-client";
import { session } from "@/api/session";
import { clearAllCarts } from "@/modules/order/cart-storage";
import { desktop, isDesktop } from "@/shared/bridge";
import { usePosStore } from "@/stores/pos.store";
import { authApi } from "../api/auth.api";

/** 共享收银设备会话上限：16 小时（§5.2） */
export const POS_SESSION_MAX_AGE_MS = 16 * 60 * 60 * 1000;
const LOGIN_AT_KEY = "pos_login_at";

/** 浏览器调试环境（无主进程）的登录起点：仅当前窗口会话有效 */
function readLoginAtFromSession(): number {
  try {
    const raw = sessionStorage.getItem(LOGIN_AT_KEY);
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : Date.now();
  } catch {
    return Date.now();
  }
}

function writeLoginAtToSession(value: number): void {
  try {
    sessionStorage.setItem(LOGIN_AT_KEY, String(value));
  } catch {
    // 存储不可用时仅保留内存计时
  }
}

function clearLoginAtFromSession(): void {
  try {
    sessionStorage.removeItem(LOGIN_AT_KEY);
  } catch {
    // ignore
  }
}

export const useAuthStore = defineStore("auth", () => {
  const user = ref<AuthUser | null>(null);
  /**
   * 登录起点时间戳（毫秒）。桌面端以主进程落盘值为准（ensureSession 时同步进来），
   * 浏览器调试环境退回 sessionStorage；null 表示尚未从主进程同步。
   */
  const loginAt = ref<number | null>(isDesktop ? null : readLoginAtFromSession());
  const isAuthenticated = computed(() => session.isAuthenticated.value);

  /** 同步主进程落盘的登录起点（桌面端恢复会话前调用：重启/重载/多窗口拿到的是同一个起点） */
  async function syncLoginAtFromMain(): Promise<void> {
    if (!isDesktop) return;
    try {
      const stored = await desktop.auth.getLoginAt();
      if (stored !== null) {
        loginAt.value = stored;
        return;
      }
      // 旧版本升级遗留的会话没有 loginAt：以本次启动为起点补记一次，此后重启不再重置
      const now = Date.now();
      await desktop.auth.markLogin();
      loginAt.value = now;
    } catch {
      // 主进程读取失败：保留内存值
    }
  }

  async function login(payload: LoginInput): Promise<void> {
    const result = await authApi.login(payload);
    // 新会话从干净缓存开始：不允许看到上一个账号遗留的门店/菜品/订单数据
    queryClient.clear();
    session.setAccessToken(result.accessToken);
    user.value = result.user;
    loginAt.value = Date.now();
    if (isDesktop) {
      // 桌面端：refresh token 交给主进程加密保管（打印桥依赖它持续续期），并把登录起点一并落盘
      try {
        await desktop.auth.capture();
      } catch {
        // 捕获失败不影响本次登录；主进程也会从响应头自动捕获
      }
      try {
        await desktop.auth.markLogin();
      } catch {
        // 落盘失败不阻断登录（内存计时仍有效）
      }
    } else {
      writeLoginAtToSession(loginAt.value);
    }
  }

  /**
   * 会话恢复（幂等）：同步登录起点 → 16h 判定 → 内存无 token 静默续期 → 拉 /auth/me。
   * 若共享设备 16 小时已到，则吊销会话并清理，强制重新登录。
   */
  async function ensureSession(): Promise<AuthUser | null> {
    await syncLoginAtFromMain();
    if (isSessionExpired()) {
      // 到期即真正登出：服务端吊销 refresh token、主进程清会话与 loginAt、本地清缓存
      try {
        if (isDesktop) await desktop.auth.logout();
        else await authApi.logout();
      } catch {
        // 吊销失败也继续本地清理
      }
      session.clear();
      user.value = null;
      loginAt.value = null;
      clearLoginAtFromSession();
      queryClient.clear();
      clearAllCarts();
      throw new Error("登录已超过 16 小时，请重新登录");
    }
    if (!session.isAuthenticated.value) {
      await refreshSession();
    }
    if (!user.value) {
      user.value = await authApi.me();
    }
    return user.value;
  }

  /** 16 小时会话是否已到期（桌面端须先经 syncLoginAtFromMain 同步起点） */
  function isSessionExpired(now: number = Date.now()): boolean {
    if (loginAt.value === null) return false;
    return now - loginAt.value >= POS_SESSION_MAX_AGE_MS;
  }

  /** 角色判定：有任一匹配角色即通过（纯门店职能线可见性，如 HOME 分流） */
  function hasAnyRole(roles?: readonly RoleCode[]): boolean {
    if (!roles || roles.length === 0) return true;
    const owned = user.value?.roles ?? [];
    return roles.some((r) => owned.includes(r));
  }

  /**
   * 功能权限判定：查服务端下发的有效权限集（与后端 requirePermission 同源）。
   * 配置改权限后，用户登录/会话恢复拿到的 permissions 即为最新值，
   * 菜单与按钮显隐与接口准入一致，杜绝「菜单看得见、接口 403」。
   * 传数组时任一命中即通过（对应后端 requirePermission(...codes) 的 OR 语义）。
   */
  function hasPermission(permissions?: PermissionCode | readonly PermissionCode[]): boolean {
    if (!permissions) return true;
    const codes = typeof permissions === "string" ? [permissions] : permissions;
    if (codes.length === 0) return true;
    const owned = user.value?.permissions ?? [];
    return codes.some((p) => owned.includes(p));
  }

  /**
   * 用最新权限集刷新当前身份（权限配置变更后由轮询/推送触发）。
   * 只更新 permissions，不动 token / loginAt / 门店选择——不打断正在收银的会话。
   */
  async function refreshPermissions(): Promise<boolean> {
    try {
      const fresh = await authApi.me();
      if (!user.value) return false;
      const before = (user.value.permissions ?? []).slice().sort().join(",");
      const after = (fresh.permissions ?? []).slice().sort().join(",");
      user.value = { ...user.value, permissions: fresh.permissions };
      return before !== after;
    } catch {
      // 刷新失败保留旧权限集：fail-safe，不因网络抖动把收银员踢成无权限
      return false;
    }
  }

  /**
   * 退出登录：
   * - 桌面端由主进程带 Cookie 调服务端 /auth/logout 吊销 refresh token（渲染层跨站请求带不上 Cookie，
   *   直接调 authApi.logout() 服务端收不到令牌、等于没吊销），再由主进程清本地会话；
   * - 无论服务端/主进程是否成功，渲染层兜底清空全部「登录人私有」状态：
   *   内存令牌、身份、登录起点、门店记忆、购物车、TanStack Query 缓存（含上一个账号的门店/菜品/订单）。
   */
  async function logout(): Promise<void> {
    try {
      if (isDesktop) await desktop.auth.logout();
      else await authApi.logout();
    } catch {
      // 断网等情况也必须走完本地清理
    } finally {
      session.clear();
      user.value = null;
      loginAt.value = null;
      clearLoginAtFromSession();
      clearAllCarts();
      try {
        usePosStore().setStoreId("");
      } catch {
        // pinia 未激活等极端场景忽略
      }
      queryClient.clear();
      if (isDesktop) {
        try {
          await desktop.auth.clear();
        } catch {
          // 兜底再清一次主进程会话（幂等）
        }
      }
    }
  }

  async function changePassword(input: ChangePasswordInput): Promise<void> {
    await authApi.changePassword(input);
    if (user.value) user.value = { ...user.value, mustChangePassword: false };
  }

  /**
   * 锁屏解锁：重新用当前工号 + 密码向服务端换新令牌（验证密码 + 恢复会话）。
   * 注意：不重置 loginAt——16 小时上限按当班登录起点绝对计算，解锁只是恢复当前会话，
   * 否则反复锁屏解锁即可绕过强制重登（App.vue 的定时检查将永远不触发）。
   * 主进程收到新的 refresh token 后会自动吊销被替换的旧 token（不留孤儿会话家族）。
   */
  async function unlockWithPassword(password: string): Promise<void> {
    const employeeNo = user.value?.employeeNo;
    if (!employeeNo) throw new Error("当前无登录身份，请重新登录");
    const result = await authApi.login({ employeeNo, password });
    session.setAccessToken(result.accessToken);
    user.value = result.user;
    // 桌面端：把新令牌交给主进程加密保管（打印桥依赖它持续续期）；捕获失败不阻断解锁
    if (isDesktop) {
      try {
        await desktop.auth.capture();
      } catch {
        // 主进程也会从响应头自动捕获，这里失败可降级
      }
    }
    // 不写 loginAt：解锁不续命，到期仍按首次登录时间强制重登
  }

  return {
    user,
    loginAt,
    isAuthenticated,
    login,
    ensureSession,
    isSessionExpired,
    hasAnyRole,
    hasPermission,
    refreshPermissions,
    logout,
    changePassword,
    unlockWithPassword,
  };
});
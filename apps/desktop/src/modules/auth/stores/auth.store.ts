/**
 * 登录身份（Pinia）：
 * - access token 仅内存（session），刷新/重启后由 ensureSession() 静默续期拿回；
 * - 共享收银设备强制 16 小时会话上限：超时后必须重新登录（工号 + 密码），不自动续命。
 */
import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type { AuthUser, ChangePasswordInput, LoginInput, RoleCode } from "@restaurant/shared";
import { refreshSession } from "@/api/http";
import { session } from "@/api/session";
import { desktop, isDesktop } from "@/shared/bridge";
import { authApi } from "../api/auth.api";

/** 共享收银设备会话上限：16 小时（§5.2） */
export const POS_SESSION_MAX_AGE_MS = 16 * 60 * 60 * 1000;
const LOGIN_AT_KEY = "pos_login_at";

function readLoginAt(): number {
  try {
    const raw = sessionStorage.getItem(LOGIN_AT_KEY);
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : Date.now();
  } catch {
    return Date.now();
  }
}

function writeLoginAt(value: number): void {
  try {
    sessionStorage.setItem(LOGIN_AT_KEY, String(value));
  } catch {
    // 存储不可用时仅保留内存计时
  }
}

export const useAuthStore = defineStore("auth", () => {
  const user = ref<AuthUser | null>(null);
  const loginAt = ref<number>(readLoginAt());
  const isAuthenticated = computed(() => session.isAuthenticated.value);

  async function login(payload: LoginInput): Promise<void> {
    const result = await authApi.login(payload);
    session.setAccessToken(result.accessToken);
    user.value = result.user;
    loginAt.value = Date.now();
    writeLoginAt(loginAt.value);
    // 桌面端：把 refresh token 交给主进程加密保管（打印桥依赖它持续续期）
    if (isDesktop) {
      try {
        await desktop.auth.capture();
      } catch {
        // 捕获失败不影响本次登录；主进程也会从响应头自动捕获
      }
    }
  }

  /**
   * 会话恢复（幂等）：内存无 token → Cookie 静默续期 → 拉 /auth/me。
   * 若共享设备 16 小时已到，则拒绝恢复并清理，强制重新登录。
   */
  async function ensureSession(): Promise<AuthUser | null> {
    if (isSessionExpired()) {
      session.clear();
      user.value = null;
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

  /** 16 小时会话是否已到期 */
  function isSessionExpired(now: number = Date.now()): boolean {
    return now - loginAt.value >= POS_SESSION_MAX_AGE_MS;
  }

  /** 权限判定：有任一匹配角色即通过（角色权限取并集） */
  function hasAnyRole(roles?: readonly RoleCode[]): boolean {
    if (!roles || roles.length === 0) return true;
    const owned = user.value?.roles ?? [];
    return roles.some((r) => owned.includes(r));
  }

  async function logout(): Promise<void> {
    try {
      await authApi.logout();
    } finally {
      session.clear();
      user.value = null;
      // 桌面端：清理主进程保管的会话，打印桥随之停止（下次登录自动恢复）
      if (isDesktop) {
        try {
          await desktop.auth.clear();
        } catch {
          // 清理失败不阻断退出
        }
      }
    }
  }

  async function changePassword(input: ChangePasswordInput): Promise<void> {
    await authApi.changePassword(input);
    if (user.value) user.value = { ...user.value, mustChangePassword: false };
  }

  /** 锁屏解锁：重新用当前工号 + 密码向服务端换新令牌（验证密码且续期） */
  async function unlockWithPassword(password: string): Promise<void> {
    const employeeNo = user.value?.employeeNo;
    if (!employeeNo) throw new Error("当前无登录身份，请重新登录");
    const result = await authApi.login({ employeeNo, password });
    session.setAccessToken(result.accessToken);
    user.value = result.user;
    if (isDesktop) {
      try {
        await desktop.auth.capture();
      } catch {
        // 捕获失败不阻断解锁
      }
    }
    loginAt.value = Date.now();
    writeLoginAt(loginAt.value);
    // 桌面端：把 refresh token 交给主进程加密保管（打印桥依赖它持续续期）
    if (isDesktop) {
      try {
        await desktop.auth.capture();
      } catch {
        // 捕获失败不影响本次登录；主进程也会从响应头自动捕获
      }
    }
  }

  return {
    user,
    loginAt,
    isAuthenticated,
    login,
    ensureSession,
    isSessionExpired,
    hasAnyRole,
    logout,
    changePassword,
    unlockWithPassword,
  };
});

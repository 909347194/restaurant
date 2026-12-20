import { computed, readonly, ref } from "vue";

/**
 * 会话令牌（仅内存，不落任何持久化存储）：
 * - access token：只放内存，窗口刷新即丢；由启动时 `/auth/refresh` 静默续期拿回；
 * - refresh token：HttpOnly Cookie，JS 不可读、不存储、不拼接。
 */
const accessToken = ref<string | null>(null);

export const session = {
  accessToken: readonly(accessToken),
  isAuthenticated: computed(() => accessToken.value !== null),
  setAccessToken(token: string): void {
    accessToken.value = token;
  },
  clear(): void {
    accessToken.value = null;
  },
};

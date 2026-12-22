import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

/**
 * access token 的唯一存放处。
 *
 * 约定（与后端令牌策略一致）：
 * - access token 短期有效，落 Keychain / Keystore（expo-secure-store），绝不进 AsyncStorage；
 * - refresh token 只在 HttpOnly Cookie 里，客户端永远拿不到、也不落地（原生 CookieJar 自动携带）；
 * - 进程内保留一份 memory 副本，让 axios 拦截器能同步取值——异步读取会让每个请求多一次 IO。
 *
 * SecureStore 单值上限 2KB：JWT 一旦超限（加了自定义 claim）就会写入失败，
 * 这里主动校验并报错，避免"登录成功但重启即掉线"这种极难排查的问题。
 */
const ACCESS_TOKEN_KEY = "restaurant.mobile.accessToken";
const MAX_TOKEN_BYTES = 2048;

const isNative = Platform.OS === "ios" || Platform.OS === "android";

let memoryToken: string | null = null;
let loaded = false;

/** 同步读取（拦截器用）：未加载时为 null，不会触发 IO */
export function peekAccessToken(): string | null {
  return memoryToken;
}

export async function loadAccessToken(): Promise<string | null> {
  if (loaded) return memoryToken;
  loaded = true;
  if (!isNative) return memoryToken;
  memoryToken = await SecureStore.getItemAsync(ACCESS_TOKEN_KEY);
  return memoryToken;
}

export async function saveAccessToken(token: string): Promise<void> {
  // JWT 是 base64url（纯 ASCII），字符数即字节数，不必引入 Buffer/TextEncoder
  if (token.length > MAX_TOKEN_BYTES) {
    throw new Error(`access token 超过 SecureStore 单值上限（${MAX_TOKEN_BYTES}B），请精简 JWT claim`);
  }
  memoryToken = token;
  loaded = true;
  if (isNative) {
    await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, token, {
      // 仅本机可用：备份恢复到新设备后令牌自动失效，避免换机等于"登录态被复制"
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  }
}

export async function clearAccessToken(): Promise<void> {
  memoryToken = null;
  loaded = true;
  if (isNative) {
    await SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY);
  }
}

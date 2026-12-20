import type { StorageAdapter } from "@restaurant/consumer-core";

/**
 * 非 weapp 端的兜底存储实现（内存 Map）。
 * 真正的小程序端使用同目录的 storage.weapp.ts（Taro 按目标端后缀自动选择）；
 * 后续接入支付宝/抖音时各自补 `storage.alipay.ts` / `storage.tt.ts` 即可，业务层无感。
 */
const memory = new Map<string, string>();

export const storageAdapter: StorageAdapter = {
  getItem(key) {
    return memory.get(key) ?? null;
  },
  setItem(key, value) {
    memory.set(key, value);
  },
  removeItem(key) {
    memory.delete(key);
  },
};
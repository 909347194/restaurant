import Taro from "@tarojs/taro";

import type { StorageAdapter } from "@restaurant/consumer-core";

/**
 * 跨端小程序持久化：Taro 同步存储 API（微信/支付宝/抖音统一），只存小字符串，不做大对象缓存。
 * 存储写满/隐私模式时静默降级，不阻断下单主流程。
 */
export const storageAdapter: StorageAdapter = {
  getItem(key) {
    try {
      const value: unknown = Taro.getStorageSync(key);
      return typeof value === "string" && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      Taro.setStorageSync(key, value);
    } catch {
      // ignore
    }
  },
  removeItem(key) {
    try {
      Taro.removeStorageSync(key);
    } catch {
      // ignore
    }
  },
};

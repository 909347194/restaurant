import type { StorageAdapter } from "@restaurant/consumer-core";

/**
 * 顾客会话的键值存储。
 *
 * 刻意用**内存**而不是 SecureStore/AsyncStorage：游客令牌只对"这一顿饭"有效，
 * 关掉 App 就该失效。持久化反而有害——第二天打开 App 还挂昨天那张已结账的桌，
 * 顾客会看到"已结束"的错误页。需要续用请重新扫码（桌码是入口，也是凭证来源）。
 */
export function createMemoryStorageAdapter(): StorageAdapter {
  const store = new Map<string, string>();
  return {
    getItem(key) {
      return store.get(key) ?? null;
    },
    setItem(key, value) {
      store.set(key, value);
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

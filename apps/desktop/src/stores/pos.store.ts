/**
 * 收银台本机状态（Pinia）：当前门店选择。
 * 零配置原则（D1）：登录后优先取账号所属门店，多店账号才需要切换；选择结果本机记忆。
 */
import { ref } from "vue";
import { defineStore } from "pinia";

const STORE_KEY = "pos_store_id";

export const usePosStore = defineStore("pos", () => {
  const storeId = ref<string>(readStoredStoreId());

  function setStoreId(id: string): void {
    storeId.value = id;
    try {
      if (id) localStorage.setItem(STORE_KEY, id);
      else localStorage.removeItem(STORE_KEY);
    } catch {
      // 本地存储不可用时仅内存生效
    }
  }

  /** 登录身份就绪后调用：优先账号绑定门店，其次保留本机上次选择，最后取门店列表第一家 */
  function ensureStoreId(candidates: string[], preferred: string | null): void {
    if (storeId.value && candidates.includes(storeId.value)) return;
    if (preferred && candidates.includes(preferred)) {
      setStoreId(preferred);
      return;
    }
    const first = candidates[0];
    if (first) setStoreId(first);
    else setStoreId("");
  }

  return { storeId, setStoreId, ensureStoreId };
});

function readStoredStoreId(): string {
  try {
    return localStorage.getItem(STORE_KEY) ?? "";
  } catch {
    return "";
  }
}

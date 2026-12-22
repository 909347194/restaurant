/**
 * 全局门店上下文（「当前门店」）：让管理者「进一次店」，而不是在每个页面各选一次。
 *
 * 但不是所有页面都该被一个门店绑死，按页面性质综合处理：
 * - 门店运营类页面（订单、库存、采购、日结、交班、打印、售后调整、门店菜品、桌台）
 *   以「一家店」为作业对象，统一读这里的 storeId；
 * - 经营统计类页面（销售报表、资金日报、成本分析、薪资核算、发薪名册、操作日志）
 *   本来就是全部门店的汇总/对比口径，不接本上下文，保持各自默认「全部门店（数据范围内）」，页面内下拉只做临时下钻；
 * - 总部主数据页面（组织与门店、商品分类、品牌商品库、门店风格与品牌、员工、权限）没有门店维度，不涉及。
 *
 * storeId 语义：
 * - '' = 全部门店（数据范围内汇总）；
 * - 具体门店 id = 当前作业门店；
 * - 单店型页面（门店菜品/桌台/交班，必须落到具体一家）传 `{ requireStore: true }`：
 *   上下文是「全部门店」时自动落到范围内第一家，并把上下文一并切过去（顶栏同步显示，避免「标题写全部门店、数据却是某一家」）。
 *
 * 持久化与直达：
 * - 选择写入 localStorage，跨页面、刷新后保留；
 * - 同步到 URL 的 `?storeId=`（不动其他查询参数），复制链接给同事可直达同一家店；
 * - 读取时按账号可见门店（GET /store/stores，后端 resolveStoreScope 返回）校验，越界/换账号自动回退「全部门店」。
 */
import { computed, ref, watch, type ComputedRef, type WritableComputedRef } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import type { Store } from "@restaurant/shared";
import { storeApi } from "./api/store.api";

const STORAGE_KEY = "restaurant:web-management:selected-store";

function readStoredStoreId(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    // 隐身模式等禁用存储 / 非浏览器环境：退化为当前会话内存态
    return "";
  }
}

function writeStoredStoreId(id: string): void {
  try {
    if (id) window.localStorage.setItem(STORAGE_KEY, id);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 写不进去不影响当前会话使用
  }
}

/** 模块级单例：顶栏切换器与所有运营页读写的是同一个值 */
const activeStoreId = ref<string>(readStoredStoreId());

/** 退出登录时调用：清掉上一个账号记住的门店（与 queryClient.clear() 同一兜底清理） */
export function resetStoreContext(): void {
  activeStoreId.value = "";
  writeStoredStoreId("");
}

/** 记住/链接带入的门店是否仍在当前账号可见范围内；不在则回退「全部门店」（''） */
export function resolveVisibleStoreId(
  candidate: string,
  storeList: readonly { id: string }[],
): string {
  if (!candidate) return "";
  return storeList.some((s) => s.id === candidate) ? candidate : "";
}

export interface StoreContext {
  /** 当前账号数据范围内的门店（GET /store/stores，后端已按 resolveStoreScope 收口） */
  storeList: ComputedRef<Store[]>;
  /** 是否多店视角（范围 > 1 家）：决定是否展示门店选择器；单店用户没有可选项，不展示 */
  isCrossStore: ComputedRef<boolean>;
  /** 当前门店：'' = 全部门店（范围内汇总）；具体 id = 某店。读写同一个全局状态 */
  storeId: WritableComputedRef<string>;
}

export function useStoreContext(options: { requireStore?: boolean } = {}): StoreContext {
  const route = useRoute();
  const router = useRouter();
  const { data: stores } = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
  const storeList = computed<Store[]>(() => stores.value ?? []);
  const isCrossStore = computed(() => storeList.value.length > 1);

  // 1) 分享链接/刷新：URL 带 ?storeId= 时采用；不带则沿用记住的门店（站内切菜单不会丢）
  watch(
    () => route.query.storeId,
    (value) => {
      if (typeof value === "string" && value && value !== activeStoreId.value) {
        activeStoreId.value = value;
        writeStoredStoreId(value);
      }
    },
    { immediate: true },
  );

  // 2) 范围校验：只在门店列表已返回后做，避免首屏把记住的门店误清；越界回退「全部门店」，不拿越界 id 去打接口吃 403
  watch(
    () => stores.value,
    (list) => {
      if (!list) return;
      const visible = resolveVisibleStoreId(activeStoreId.value, list);
      if (visible !== activeStoreId.value) {
        activeStoreId.value = visible;
        writeStoredStoreId(visible);
      }
    },
    { immediate: true },
  );

  // 3) 单店型页面：必须落到具体一家店；上下文是「全部门店」时自动落到范围内第一家并同步上下文
  if (options.requireStore) {
    watch(
      [storeList, activeStoreId],
      ([list, id]) => {
        if (!id && list.length > 0) {
          activeStoreId.value = list[0]!.id;
          writeStoredStoreId(list[0]!.id);
        }
      },
      { immediate: true },
    );
  }

  function setStoreId(id: string): void {
    activeStoreId.value = id;
    writeStoredStoreId(id);
    // 同步 URL，便于复制链接直达同一家店；保留当前路由的其他查询参数
    const current = typeof route.query.storeId === "string" ? route.query.storeId : "";
    if ((id || "") !== current) {
      void router.replace({ query: { ...route.query, storeId: id || undefined } });
    }
  }

  const storeId = computed<string>({
    get: () => activeStoreId.value,
    set: (id) => setStoreId(id),
  });

  return { storeList, isCrossStore, storeId };
}

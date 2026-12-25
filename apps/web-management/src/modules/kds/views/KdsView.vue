<script setup lang="ts">
/**
 * 后厨大屏 KDS（web-management 管理形态）：配置 + 兜底查看，只读。
 *
 * 定位：KDS 是"顾客订单与后厨的桥梁"，以订单展示为核心。日常生产形态是
 * desktop-cashier 拉起的第二屏；本页是管理端的查看入口——店长临时看进度、
 * 或没第二屏时在浏览器兜底查看，因此**不提供接单/出餐按钮**（操作权在门店现场）。
 *
 * 展示逻辑来自 @restaurant/kds 共享组件；各端只注入差异：
 * - 管理端：登录态（http 拦截器注入 token）+ 门店下拉/URL 参数（数据范围内跨店）；
 * - App 内嵌（embedSession）：一次性换票换出的只读 KDS 令牌 + 锁定门店（无管理端登录态）；
 * - 桌面第二屏：主进程签发的设备身份 + 锁定本店。
 *
 * 管理端支持链接直达：`/kds?storeId=<uuid>`，超管可看任意门店，门店员工仅本店（后端数据范围兜底）。
 */
import { computed, onUnmounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import type { KdsEmbedSession } from "@restaurant/shared";
import { KdsBoard, connectKdsRealtime, createKdsApi } from "@restaurant/kds";
import { storeApi } from "@/modules/store/api/store.api";
import { kdsHttpAdapter, createWebKdsRealtimeAdapter } from "../api/kds.adapter";
import { KdsEmbedAuthError, createKdsEmbedHttpAdapter, createKdsEmbedRealtimeAdapter } from "../api/kds-embed";

const props = defineProps<{
  /** App 内嵌看板会话：有值时走专用只读令牌，不触碰管理端登录态/门店列表 */
  embedSession?: KdsEmbedSession;
}>();
const emit = defineEmits<{
  /** 内嵌只读会话已失效（401/403）：通知入口页让 App 重新换票 */
  (e: "embed-invalid"): void;
}>();

const route = useRoute();
const queryClient = useQueryClient();
const isEmbed = computed(() => !!props.embedSession);
const api = computed(() =>
  props.embedSession
    ? createKdsApi(createKdsEmbedHttpAdapter(props.embedSession.token))
    : createKdsApi(kdsHttpAdapter),
);

// 内嵌模式不拉管理端门店列表（没有登录态）；锁定票据绑定门店
const { data: stores } = useQuery({
  queryKey: ["stores"],
  queryFn: () => storeApi.stores(),
  enabled: !isEmbed.value,
});
const storeList = computed(() =>
  props.embedSession
    ? [{ id: props.embedSession.storeId, name: props.embedSession.storeName }]
    : (stores.value ?? []),
);

// URL 参数优先：带 storeId 直达指定门店（须在数据范围内，否则接口 403 由请求层提示）
const urlStoreId = typeof route.query.storeId === "string" ? route.query.storeId : "";
const storeId = ref<string>(props.embedSession?.storeId ?? urlStoreId);

watch(
  [storeList, () => props.embedSession?.storeId],
  ([list, embedStoreId]) => {
    if (embedStoreId) {
      storeId.value = embedStoreId;
      return;
    }
    // 无 URL 参数时自动选第一家；带参数但不在可见列表也保留，交给接口做 403 判定
    if (!storeId.value && list.length > 0) storeId.value = list[0]!.id;
  },
  { immediate: true },
);

const currentStore = computed(() => storeList.value.find((s) => s.id === storeId.value));

const connected = ref(false);
const refreshTickets = () => {
  void queryClient.invalidateQueries({ queryKey: ["kds-tickets"] });
};

let realtime: ReturnType<ReturnType<typeof createWebKdsRealtimeAdapter>["connect"]> | null = null;

const { data: tickets, isPending, isError, error } = useQuery({
  queryKey: computed(() => ["kds-tickets", storeId.value]),
  queryFn: () => (storeId.value ? api.value.tickets({ storeId: storeId.value }) : Promise.resolve([])),
  // 断线兜底：仅在未连接时每 30 秒拉一次；实时连上后关闭轮询
  refetchInterval: () => (connected.value ? false : 30_000),
  enabled: computed(() => !!storeId.value),
});

const { data: kdsConfig } = useQuery({
  queryKey: computed(() => ["kds-config", storeId.value]),
  queryFn: () => (storeId.value ? api.value.config({ storeId: storeId.value }) : Promise.resolve(undefined)),
  enabled: computed(() => !!storeId.value),
  refetchInterval: () => (connected.value ? false : 60_000),
});

const errorMessage = computed(() => {
  if (!isError.value) return "";
  if (props.embedSession) {
    return error.value instanceof Error ? error.value.message : "后厨看板加载失败，请返回门店重新进入";
  }
  return "加载失败（可能无权查看该门店）";
});

watch(
  [isError, error],
  ([bad, err]) => {
    if (bad && props.embedSession && err instanceof KdsEmbedAuthError) emit("embed-invalid");
  },
  { immediate: true },
);

watch(
  [storeId, () => props.embedSession?.token ?? ""],
  ([id]) => {
    realtime?.disconnect();
    realtime = null;
    connected.value = false;
    if (!id) return;
    const adapter = props.embedSession
      ? createKdsEmbedRealtimeAdapter(props.embedSession.token)
      : createWebKdsRealtimeAdapter();
    realtime = connectKdsRealtime(adapter, id, {
      onTicketEvent: (_event, payload) => {
        // 共享层已按 storeId 过滤；内嵌只读看板不弹 toast，管理端保留新单提示
        if (!props.embedSession && payload.status === "PAID") toast.info(`新单 · ${payload.orderNo}`);
        refreshTickets();
      },
      onConfigEvent: () => {
        void queryClient.invalidateQueries({ queryKey: ["kds-config", id] });
      },
      onStatus: (status) => {
        connected.value = status === "connected";
      },
    });
  },
  { immediate: true },
);

onUnmounted(() => realtime?.disconnect());
</script>

<template>
  <div class="kds-screen flex h-screen flex-col overflow-hidden bg-zinc-950" style="height: 100dvh">

    <p v-if="!storeId" class="py-24 text-center text-zinc-500">请通过链接 ?storeId= 指定门店</p>
    <p v-else-if="isPending" class="py-24 text-center text-zinc-500">加载工单…</p>
    <div v-else-if="isError" class="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <p class="text-red-400">{{ errorMessage }}</p>
      <p v-if="embedSession" class="text-sm text-zinc-500">请返回门店页重新进入「后厨」</p>
    </div>
    <KdsBoard
      v-else
      class="min-h-0 flex-1"
      :tickets="tickets ?? []"
      :config="kdsConfig"
      :store-name="currentStore?.name ?? ''"
      :connected="connected"
    />
  </div>
</template>

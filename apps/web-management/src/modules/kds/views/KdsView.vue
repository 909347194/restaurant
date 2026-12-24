<script setup lang="ts">
/**
 * 后厨大屏 KDS（web-management 管理形态）：配置 + 兜底查看，只读。
 *
 * 定位：KDS 是"顾客订单与后厨的桥梁"，以订单展示为核心。日常生产形态是
 * desktop-cashier 拉起的第二屏；本页是管理端的查看入口——店长临时看进度、
 * 或没第二屏时在浏览器兜底查看，因此**不提供接单/出餐按钮**（操作权在门店现场）。
 *
 * 展示逻辑来自 @restaurant/kds 共享组件；两端只注入差异：
 * - 身份来源：管理端登录态（http 拦截器注入 token）vs 第二屏设备身份；
 * - 门店来源：本页下拉/URL 参数（数据范围内跨店）vs 第二屏锁本店。
 *
 * 支持通过链接直达：`/kds?storeId=<uuid>`，超管可看任意门店，门店员工仅本店（后端数据范围兜底）。
 */
import { computed, onUnmounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import { KdsBoard, connectKdsRealtime, createKdsApi } from "@restaurant/kds";
import { storeApi } from "@/modules/store/api/store.api";
import { kdsHttpAdapter, createWebKdsRealtimeAdapter } from "../api/kds.adapter";

const route = useRoute();
const queryClient = useQueryClient();
const api = createKdsApi(kdsHttpAdapter);

const { data: stores } = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const storeList = computed(() => stores.value ?? []);

// URL 参数优先：带 storeId 直达指定门店（须在数据范围内，否则接口 403 由请求层提示）
const urlStoreId = typeof route.query.storeId === "string" ? route.query.storeId : "";
const storeId = ref<string>(urlStoreId);

watch(storeList, (list) => {
  // 无 URL 参数时自动选第一家；带参数但不在可见列表也保留，交给接口做 403 判定
  if (!storeId.value && list.length > 0) storeId.value = list[0]!.id;
}, { immediate: true });

const currentStore = computed(() => storeList.value.find((s) => s.id === storeId.value));

const connected = ref(false);
const refreshTickets = () => {
  void queryClient.invalidateQueries({ queryKey: ["kds-tickets"] });
};

const adapter = createWebKdsRealtimeAdapter();
let realtime: ReturnType<typeof adapter.connect> | null = null;

const { data: tickets, isPending, isError } = useQuery({
  queryKey: computed(() => ["kds-tickets", storeId.value]),
  queryFn: () => (storeId.value ? api.tickets({ storeId: storeId.value }) : Promise.resolve([])),
  // 断线兜底：仅在未连接时每 30 秒拉一次；实时连上后关闭轮询
  refetchInterval: () => (connected.value ? false : 30_000),
  enabled: computed(() => !!storeId.value),
});

const { data: kdsConfig } = useQuery({
  queryKey: computed(() => ["kds-config", storeId.value]),
  queryFn: () => (storeId.value ? api.config({ storeId: storeId.value }) : Promise.resolve(undefined)),
  enabled: computed(() => !!storeId.value),
  refetchInterval: () => (connected.value ? false : 60_000),
});

watch(
  storeId,
  (id) => {
    realtime?.disconnect();
    realtime = null;
    if (!id) return;
    realtime = connectKdsRealtime(adapter, id, {
      onTicketEvent: (_event, payload) => {
        // 共享层已按 storeId 过滤；这里只提示新单
        if (payload.status === "PAID") toast.info(`新单 · ${payload.orderNo}`);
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
  <div class="flex h-screen flex-col overflow-hidden bg-zinc-950">

    <p v-if="!storeId" class="py-24 text-center text-zinc-500">请通过链接 ?storeId= 指定门店</p>
    <p v-else-if="isPending" class="py-24 text-center text-zinc-500">加载工单…</p>
    <p v-else-if="isError" class="py-24 text-center text-red-400">加载失败（可能无权查看该门店）</p>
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

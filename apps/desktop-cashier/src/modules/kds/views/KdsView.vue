<script setup lang="ts">
/**
 * 后厨第二屏（desktop-cashier 拉起的独立窗口）：无需后厨登录。
 *
 * - 身份：主进程设备身份（门店员工短期 access token + 门店归属），经 auth:bootstrap 注入；
 * - 门店：锁定设备所属门店，不提供跨店切换（跨店查看请走 web-management 的 KDS 页）；
 * - 定位：KDS 是「顾客订单与后厨的桥梁」，以订单展示为核心——本屏只读，接单/出餐在前台终端操作。
 *
 * 展示与实时逻辑来自 @restaurant/kds 共享包，本页只负责引导设备身份与注入两端差异适配器。
 */
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { KdsBoard, connectKdsRealtime, createKdsApi } from "@restaurant/kds";
import {
  bootstrapKdsDevice,
  createDesktopKdsRealtimeAdapter,
  kdsDevice,
  kdsHttpAdapter,
} from "../api/kds.adapter";

const api = createKdsApi(kdsHttpAdapter);
const queryClient = useQueryClient();

const ready = ref(false);
const error = ref("");
const connected = ref(false);
const storeId = computed(() => kdsDevice.storeId);

const adapter = createDesktopKdsRealtimeAdapter();
let realtime: ReturnType<typeof adapter.connect> | null = null;

onMounted(async () => {
  const ok = await bootstrapKdsDevice();
  if (!ok) {
    error.value = "请先在收银台用门店工号登录，再打开后厨第二屏";
    return;
  }
  ready.value = true;
  realtime = connectKdsRealtime(adapter, storeId.value, {
    onTicketEvent: () => {
      void queryClient.invalidateQueries({ queryKey: ["kds-tickets"] });
    },
    // 店长在收银台设置页改了轮换/显示配置 → 立刻重取，新节奏即时生效（无需刷新大屏）
    onConfigEvent: () => {
      void queryClient.invalidateQueries({ queryKey: ["kds-config", storeId.value] });
    },
    onStatus: (status) => {
      connected.value = status === "connected";
    },
  });
});

onUnmounted(() => realtime?.disconnect());

const { data: config } = useQuery({
  queryKey: computed(() => ["kds-config", storeId.value]),
  queryFn: () => (storeId.value ? api.config({ storeId: storeId.value }) : Promise.resolve(undefined)),
  enabled: ready,
  // 兜底：实时通道断开时每 60 秒重取一次配置
  refetchInterval: () => (connected.value ? false : 60_000),
});

const { data: tickets, isPending, isError } = useQuery({
  queryKey: computed(() => ["kds-tickets", storeId.value]),
  queryFn: () => (storeId.value ? api.tickets({ storeId: storeId.value }) : Promise.resolve([])),
  enabled: ready,
  // 断线兜底：仅在未连接时每 30 秒拉一次；实时连上后关闭轮询
  refetchInterval: () => (connected.value ? false : 30_000),
});
</script>

<template>
  <div class="flex h-screen flex-col overflow-hidden bg-zinc-950">
    <p v-if="error" class="py-24 text-center text-lg text-amber-400">{{ error }}</p>
    <p v-else-if="!ready || isPending" class="py-24 text-center text-lg text-zinc-500">加载工单…</p>
    <p v-else-if="isError" class="py-24 text-center text-lg text-red-400">
      加载失败，请检查网络或关闭后重新打开第二屏
    </p>
    <KdsBoard v-else :tickets="tickets ?? []" :config="config" :connected="connected" />
  </div>
</template>

<script setup lang="ts">
/**
 * App 内嵌后厨看板公共入口（`/kds/entry?ticket=…`）。
 *
 * 无需管理端登录：
 * 1. 读取 URL 里的一次性 ticket（120 秒）；
 * 2. 调公开接口 `/kds/embed-session` 兑换只读、锁本店的 KDS 会话令牌；
 * 3. 兑换成功后立刻把 ticket 从地址栏清掉（避免留在历史/日志里），再用内嵌令牌渲染 KdsView。
 *
 * 路由守卫仅对 `requiresAuth:false` 放行，不改管理端 `/kds` 的登录态与权限逻辑。
 */
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { KdsEmbedSession } from "@restaurant/shared";
import { exchangeKdsEmbedTicket } from "../api/kds-embed";
import KdsView from "./KdsView.vue";

const route = useRoute();
const router = useRouter();

const ticket = typeof route.query.ticket === "string" ? route.query.ticket : "";
const phase = ref<"exchanging" | "ready" | "error">("exchanging");
const session = ref<KdsEmbedSession | null>(null);
const errorMessage = ref("");
let submitted = false;

function notifyNative(payload: { type: "kds-embed-ready" } | { type: "kds-embed-error"; message: string }): void {
  try {
    (
      window as unknown as { ReactNativeWebView?: { postMessage: (data: string) => void } }
    ).ReactNativeWebView?.postMessage(JSON.stringify(payload));
  } catch {
    // 普通浏览器打开时不存在宿主桥，忽略即可
  }
}

async function exchange(): Promise<void> {
  if (phase.value === "exchanging") return;
  phase.value = "exchanging";
  errorMessage.value = "";
  try {
    const result = await exchangeKdsEmbedTicket(ticket);
    session.value = result;
    phase.value = "ready";
    void router.replace({ path: route.path });
    notifyNative({ type: "kds-embed-ready" });
  } catch (err) {
    errorMessage.value =
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : "后厨入口已失效，请返回门店重新进入后厨";
    phase.value = "error";
    notifyNative({ type: "kds-embed-error", message: errorMessage.value });
  }
}

onMounted(() => {
  if (!ticket) {
    errorMessage.value = "缺少后厨入口凭证，请返回门店重新进入后厨";
    phase.value = "error";
    notifyNative({ type: "kds-embed-error", message: errorMessage.value });
    return;
  }
  if (submitted) return;
  submitted = true;
  // 首次兑换（phase 初始为 exchanging，直接走请求）
  void (async () => {
    try {
      const result = await exchangeKdsEmbedTicket(ticket);
      session.value = result;
      phase.value = "ready";
      // 清掉地址栏里的 ticket；SAME 文档内替换，不触发路由重载
      void router.replace({ path: route.path });
      notifyNative({ type: "kds-embed-ready" });
    } catch (err) {
      errorMessage.value =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "后厨入口已失效，请返回门店重新进入后厨";
      phase.value = "error";
      notifyNative({ type: "kds-embed-error", message: errorMessage.value });
    }
  })();
});
</script>

<template>
  <div class="flex h-screen flex-col overflow-hidden bg-[#09090b] text-zinc-100" style="height: 100dvh">
    <div v-if="phase === 'exchanging'" class="flex flex-1 items-center justify-center">
      <p class="text-sm text-zinc-500">正在进入后厨看板…</p>
    </div>

    <div
      v-else-if="phase === 'error'"
      class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
    >
      <p class="text-base text-zinc-200">{{ errorMessage }}</p>
      <p class="text-sm text-zinc-500">请返回门店页重新进入「后厨」</p>
      <button
        v-if="ticket"
        type="button"
        class="mt-2 rounded-lg border border-zinc-700 px-4 py-2 text-sm text-zinc-300 active:bg-zinc-800"
        @click="void exchange()"
      >
        重试
      </button>
    </div>

    <KdsView v-else-if="session" :embed-session="session" />
  </div>
</template>

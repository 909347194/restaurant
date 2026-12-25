<script setup lang="ts">
/**
 * App 内嵌后厨看板公共入口（`/kds/entry?ticket=…`）。
 *
 * 无需管理端登录：
 * 1. 优先读取 URL 里的一次性 ticket（120 秒），调公开接口 `/kds/embed-session`
 *    兑换只读、锁本店的 KDS 会话令牌（8 小时）；
 * 2. 兑换成功后把会话存入 sessionStorage，并立刻把 ticket 从地址栏清掉（避免留在历史/日志里）；
 * 3. 刷新/重载且地址栏已无 ticket 时，直接从 sessionStorage 恢复仍在有效期内的会话，
 *    不必再让用户回门店重新进入；
 * 4. 内嵌会话在服务端失效（401/403）时清缓存并通知 App，由 App 重新换票。
 *
 * 路由守卫仅对 `requiresAuth:false` 放行，不改管理端 `/kds` 的登录态与权限逻辑。
 */
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { KdsEmbedSession } from "@restaurant/shared";
import { exchangeKdsEmbedTicket } from "../api/kds-embed";
import {
  clearKdsEmbedSessionCache,
  getKdsSessionStorage,
  parseKdsEmbedTicketIdentity,
  readKdsEmbedSessionCache,
  writeKdsEmbedSessionCache,
} from "../lib/embed-session-store";
import KdsView from "./KdsView.vue";

const route = useRoute();
const router = useRouter();

const ticket = typeof route.query.ticket === "string" ? route.query.ticket : "";
const storage = getKdsSessionStorage();
// 无 ticket 的刷新/重载：同步恢复缓存，首帧直接渲染看板，不闪“正在进入”
const restored = ticket ? null : readKdsEmbedSessionCache(storage);
const phase = ref<"exchanging" | "ready" | "error">(
  restored ? "ready" : ticket ? "exchanging" : "error",
);
const session = ref<KdsEmbedSession | null>(restored?.session ?? null);
const errorMessage = ref(
  restored || ticket ? "" : "缺少后厨入口凭证，请返回门店重新进入后厨",
);
let submitted = false;

function notifyNative(
  payload: { type: "kds-embed-ready" } | { type: "kds-embed-error"; message: string },
): void {
  try {
    (
      window as unknown as { ReactNativeWebView?: { postMessage: (data: string) => void } }
    ).ReactNativeWebView?.postMessage(JSON.stringify(payload));
  } catch {
    // 普通浏览器打开时不存在宿主桥，忽略即可
  }
}

function clearTicketFromUrl(): void {
  // SAME 文档内替换，不触发路由重载；失败也不影响看板使用
  void router.replace({ path: route.path });
}

async function exchange(): Promise<void> {
  if (!ticket) return;
  phase.value = "exchanging";
  errorMessage.value = "";
  const identity = parseKdsEmbedTicketIdentity(ticket);
  try {
    const result = await exchangeKdsEmbedTicket(ticket);
    session.value = result;
    writeKdsEmbedSessionCache(storage, result, identity?.subject ?? null);
    phase.value = "ready";
    clearTicketFromUrl();
    notifyNative({ type: "kds-embed-ready" });
  } catch (err) {
    // 新票失败（过期/已被消费/偶发网络）但本标签页已有同一员工、同一门店的有效会话：直接复用
    const cached = readKdsEmbedSessionCache(storage);
    if (
      cached &&
      identity &&
      cached.session.storeId === identity.storeId &&
      cached.subject === identity.subject
    ) {
      session.value = cached.session;
      phase.value = "ready";
      clearTicketFromUrl();
      notifyNative({ type: "kds-embed-ready" });
      return;
    }
    errorMessage.value =
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : "后厨入口已失效，请返回门店重新进入后厨";
    phase.value = "error";
    notifyNative({ type: "kds-embed-error", message: errorMessage.value });
  }
}

/** 只读会话被服务端拒绝（过期/改密/停用）：清缓存并通知 App 重新换票 */
function handleEmbedInvalid(): void {
  clearKdsEmbedSessionCache(storage);
  session.value = null;
  phase.value = "error";
  errorMessage.value = "后厨入口已失效，请返回门店重新进入后厨";
  notifyNative({ type: "kds-embed-error", message: errorMessage.value });
}

onMounted(() => {
  if (!ticket) {
    if (restored) {
      notifyNative({ type: "kds-embed-ready" });
      return;
    }
    notifyNative({ type: "kds-embed-error", message: errorMessage.value });
    return;
  }
  if (submitted) return;
  submitted = true;
  void exchange();
});
</script>

<template>
  <div class="kds-screen flex h-screen flex-col overflow-hidden bg-[#09090b] text-zinc-100" style="height: 100dvh">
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

    <KdsView v-else-if="session" :embed-session="session" @embed-invalid="handleEmbedInvalid" />
  </div>
</template>
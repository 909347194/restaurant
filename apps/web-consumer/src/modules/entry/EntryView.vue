<script setup lang="ts">
/**
 * 员工代客点单入口（/entry?ticket=…）。
 *
 * 谁会用：服务员在 App「点单」Tab 选桌后，App 用 WebView 打开这个地址。
 * 这里只做一件事：拿一次性 ticket 换游客凭证 → 存进 guest store → 直跳本桌菜单。
 *
 * 为什么不在 App 里直接存凭证：员工令牌（可收银、可退菜）不该进 WebView；
 * 换了 ticket 之后，WebView 里只有 4 小时的顾客级凭证，权限面最小。
 * ticket 120 秒 + 只能兑换一次，所以失败一律提示「回 App 重新发起」。
 */
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ConsumerApiError } from "@restaurant/consumer-core";
import { consumerApi } from "@/shared/api";
import { applyTheme } from "@/shared/theme";
import { useGuestStore } from "@/stores/guest";
import AppIcon from "@/shared/ui/AppIcon.vue";

const route = useRoute();
const router = useRouter();
const guest = useGuestStore();

type Stage = "exchanging" | "error";
const stage = ref<Stage>("exchanging");
const errorMessage = ref("");
/** 能否「再试一次」：网络/服务端异常可重试；换票失效/已使用（401/409）重试必然失败，只能回 App 重新进入 */
const canRetry = ref(false);
/** 同步在途标记：自动兑换与「重试」按钮不能并发（ticket 是一次性的，重复请求会互相当成已用） */
let inFlight = false;

const ticket = computed(() => (typeof route.query.ticket === "string" ? route.query.ticket : ""));
const operatorName = ref("");

/** 向 App WebView 宿主报告入口结果：换票失败时 App 可自动重新换一张新票重试 */
function notifyHost(
  payload:
    | { type: "ordering-entry-ready" }
    | { type: "ordering-entry-error"; message: string; retryable: boolean },
): void {
  try {
    (
      window as unknown as { ReactNativeWebView?: { postMessage: (data: string) => void } }
    ).ReactNativeWebView?.postMessage(JSON.stringify(payload));
  } catch {
    // 普通浏览器/顾客扫码打开时没有宿主桥，忽略
  }
}

async function exchange(): Promise<void> {
  if (inFlight) return;
  if (!ticket.value) {
    stage.value = "error";
    errorMessage.value = "缺少换票凭证，请回到 App 重新发起代客点单";
    canRetry.value = false;
    notifyHost({ type: "ordering-entry-error", message: errorMessage.value, retryable: false });
    return;
  }
  inFlight = true;
  stage.value = "exchanging";
  errorMessage.value = "";
  try {
    const result = await consumerApi.exchangeEntry({ ticket: ticket.value });
    operatorName.value = result.operatorName;
    guest.setCredential(result.sessionId, {
      token: result.guestToken,
      guestId: result.guestId,
      storeId: result.storeId,
      expiresAt: result.expiresAt,
      // 代客点单凭证：H5 据此收敛顾客专属动作（呼叫服务员 / 重新扫码）
      staff: true,
    });
    // 服务端给的是站内相对路径（/s/{id}/menu），前端不猜路由
    await router.replace(result.enterPath);
    notifyHost({ type: "ordering-entry-ready" });
  } catch (err) {
    const apiErr = err instanceof ConsumerApiError ? err : null;
    errorMessage.value = apiErr?.message ?? "换票失败，请回到 App 重新发起代客点单";
    canRetry.value = !apiErr || apiErr.status >= 500;
    stage.value = "error";
    notifyHost({
      type: "ordering-entry-error",
      message: errorMessage.value,
      retryable: canRetry.value,
    });
  } finally {
    inFlight = false;
  }
}

onMounted(() => {
  applyTheme("CLASSIC");
  // 换票在途时并行预加载本桌菜单所需的路由块，避免「换票完成 → 再等菜单 JS」的串行等待
  void import("@/modules/session/SessionLayout.vue");
  void import("@/modules/menu/MenuView.vue");
  void exchange();
});
</script>

<template>
  <div class="flex min-h-[100dvh] flex-col px-5 pb-10 safe-top">
    <header class="flex h-14 items-center justify-between">
      <span class="h-9 w-9" />
      <span class="text-[15px] font-semibold">服务员代客点单</span>
      <span class="h-9 w-9" />
    </header>

    <!-- 兑换中 -->
    <div
      v-if="stage === 'exchanging'"
      class="flex flex-1 flex-col items-center justify-center text-center"
    >
      <div class="relative flex h-24 w-24 items-center justify-center">
        <span class="absolute inset-0 animate-ping rounded-full bg-[var(--c-primary-weak)]" />
        <span
          class="relative flex h-20 w-20 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-lg"
        >
          <AppIcon name="users" :size="32" />
        </span>
      </div>
      <p class="mt-6 text-[17px] font-semibold">正在打开本桌菜单…</p>
      <p class="mt-1.5 text-[13px] text-[var(--c-muted)]">服务员已确认桌台，无需顾客扫码</p>
    </div>

    <!-- 失败 -->
    <div v-else class="flex flex-1 flex-col items-center justify-center text-center">
      <div
        class="flex h-24 w-24 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]"
      >
        <AppIcon name="warning" :size="40" :stroke-width="1.5" />
      </div>
      <h1 class="mt-6 text-[21px] font-bold">这次换票没能完成</h1>
      <p class="mt-2 max-w-[280px] text-[14px] leading-relaxed text-[var(--c-muted)]">
        {{ errorMessage }}
      </p>
      <button
        v-if="canRetry"
        class="press mt-8 w-full max-w-[280px] rounded-full bg-[var(--c-primary)] py-3.5 text-[15px] font-semibold text-[var(--c-on-primary)] shadow-lg"
        @click="exchange"
      >
        再试一次
      </button>
      <p class="mt-6 text-[13px] leading-relaxed text-[var(--c-muted)]">
        请点左上角返回到选桌页，重新进入本桌
      </p>
    </div>
  </div>
</template>

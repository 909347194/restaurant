import { createApp } from "vue";
import { createPinia } from "pinia";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { Toaster, toast } from "vue-sonner";
import App from "./App.vue";
import router from "./router";
import { setupRouterGuard } from "./router/guard";
import { onSessionExpired } from "@/api/http";
import { queryClient } from "@/api/query-client";
import { clearAllCarts } from "@/modules/order/cart-storage";
import { onApiError } from "@/shared/feedback/api-error";
import "vue-sonner/style.css";
import "./styles/main.css";

// 统一错误提示出口：请求层业务错误 → 全局 toast
onApiError((message) => toast.error(message));

// 会话失效（主进程判定 refresh token 已被吊销/过期）→ 丢弃上一个账号的全部缓存并回登录页
onSessionExpired(() => {
  queryClient.clear();
  clearAllCarts();
  const current = router.currentRoute.value;
  if (current.name === "login") return;
  void router.replace({ name: "login", query: { redirect: current.fullPath } });
});

const app = createApp(App);

// 全局兜底：组件渲染/生命周期未捕获异常不白屏，统一提示并记录
app.config.errorHandler = (err, _instance, info) => {
  console.error("[renderer] vue error", info, err);
  toast.error("页面出现异常，请重试或联系管理员");
};
window.addEventListener("unhandledrejection", (event) => {
  console.error("[renderer] unhandled rejection", event.reason);
});

// eslint-disable-next-line vue/multi-word-component-names -- 第三方库组件名为单词，属外部约定
app.component("Toaster", Toaster);

const pinia = createPinia();
app.use(pinia);

// 服务端数据：TanStack Query 全局单例（api/query-client.ts），登出/会话失效/切换账号时整体清空
app.use(VueQueryPlugin, { queryClient });

setupRouterGuard(router, pinia);
app.use(router);

app.mount("#app");

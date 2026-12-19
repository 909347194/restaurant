import { createApp } from "vue";
import { createPinia } from "pinia";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { Toaster, toast } from "vue-sonner";
import App from "./App.vue";
import router from "./router";
import { setupRouterGuard } from "./router/guard";
import { onSessionExpired } from "@/api/http";
import { onApiError } from "@/shared/feedback/api-error";
import "vue-sonner/style.css";
import "./styles/main.css";

// 统一错误提示出口：请求层业务错误 → 全局 toast
onApiError((message) => toast.error(message));

// 会话失效（16h 到期 / 续期失败）→ 回登录页，保留原地址便于登录后回跳
onSessionExpired(() => {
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

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
});
app.use(VueQueryPlugin, { queryClient });

setupRouterGuard(router, pinia);
app.use(router);

app.mount("#app");

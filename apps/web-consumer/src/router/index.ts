import { createRouter, createWebHistory } from "vue-router";
import { useGuestStore } from "@/stores/guest";

const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(_to, _from, saved) {
    return saved ?? { top: 0 };
  },
  routes: [
    {
      path: "/",
      name: "home",
      component: () => import("@/modules/home/HomeView.vue"),
      meta: { title: "扫码点单" },
    },
    {
      path: "/store/:storeId",
      name: "store-preview",
      component: () => import("@/modules/home/StorePreviewView.vue"),
      meta: { title: "门店信息" },
    },
    {
      path: "/preview/:storeId",
      name: "store-style-preview",
      component: () => import("@/modules/home/PreviewView.vue"),
      meta: { title: "风格预览" },
    },
    {
      // 服务员代客点单入口：App 用 WebView 打开 /entry?ticket=…，换票后直跳本桌菜单
      path: "/entry",
      name: "entry",
      component: () => import("@/modules/entry/EntryView.vue"),
      meta: { title: "代客点单" },
    },
    {
      // 联系门店：未扫码也能按门店发起售前咨询（订座/包间/菜单）
      path: "/contact",
      name: "store-contact-picker",
      component: () => import("@/modules/store-chat/StorePickerView.vue"),
      meta: { title: "联系门店" },
    },
    {
      path: "/store-chat/:storeId",
      name: "store-chat",
      component: () => import("@/modules/store-chat/StoreChatView.vue"),
      meta: { title: "联系门店" },
    },
    {
      path: "/scan",
      name: "scan",
      component: () => import("@/modules/scan/ScanView.vue"),
      meta: { title: "扫码点单" },
    },
    {
      path: "/s/:sessionId",
      component: () => import("@/modules/session/SessionLayout.vue"),
      children: [
        { path: "", redirect: (to) => `/s/${String(to.params.sessionId)}/menu` },
        {
          path: "menu",
          name: "menu",
          component: () => import("@/modules/menu/MenuView.vue"),
          meta: { title: "点餐" },
        },
        {
          path: "cart",
          name: "cart",
          component: () => import("@/modules/cart/CartView.vue"),
          meta: { title: "购物车" },
        },
        {
          path: "orders",
          name: "orders",
          component: () => import("@/modules/order/OrdersView.vue"),
          meta: { title: "本桌订单" },
        },
        {
          path: "chat",
          name: "chat",
          component: () => import("@/modules/chat/ChatView.vue"),
          meta: { title: "联系服务员" },
        },
        {
          path: "info",
          name: "info",
          component: () => import("@/modules/info/InfoView.vue"),
          meta: { title: "门店信息" },
        },
      ],
    },
    {
      path: "/:pathMatch(.*)*",
      component: () => import("@/modules/home/HomeView.vue"),
      meta: { title: "扫码点单" },
    },
  ],
});

router.beforeEach((to) => {
  const sessionId = typeof to.params.sessionId === "string" ? to.params.sessionId : null;
  if (to.path.startsWith("/s/") && sessionId) {
    const guest = useGuestStore();
    if (!guest.hydrate(sessionId)) {
      return { path: "/scan", query: { expired: "1" } };
    }
  }
  return true;
});

router.afterEach((to) => {
  const title = typeof to.meta.title === "string" ? to.meta.title : "扫码点单";
  document.title = title === "扫码点单" ? title : `${title} · 扫码点单`;
});

export default router;

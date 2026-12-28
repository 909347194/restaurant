/**
 * 全局配置：页面注册与底部 Tab。
 * Tab 顺序：首页 / 点单 / 我的（点单 Tab 是当前桌会话入口，见设计稿 §五）。
 */
export default defineAppConfig({
  pages: [
    "modules/home/index",
    "modules/order/index",
    "modules/profile/index",
    "modules/scan/index",
    "modules/store/index",
    "modules/menu/index",
    "modules/cart/index",
    "modules/orders/index",
    "modules/history/index",
    "modules/chat/index",
    "modules/store-contact/index",
    "modules/store-chat/index",
  ],
  window: {
    backgroundTextStyle: "light",
    navigationBarBackgroundColor: "#f4efe6",
    navigationBarTitleText: "扫码点单",
    navigationBarTextStyle: "black",
  },
  tabBar: {
    color: "#6c6155",
    selectedColor: "#7a3228",
    backgroundColor: "#fbf8f1",
    borderStyle: "black",
    list: [
      {
        pagePath: "modules/home/index",
        text: "首页",
        iconPath: "assets/tabbar/home.png",
        selectedIconPath: "assets/tabbar/home-active.png",
      },
      {
        pagePath: "modules/order/index",
        text: "点单",
        iconPath: "assets/tabbar/order.png",
        selectedIconPath: "assets/tabbar/order-active.png",
      },
      {
        pagePath: "modules/profile/index",
        text: "我的",
        iconPath: "assets/tabbar/profile.png",
        selectedIconPath: "assets/tabbar/profile-active.png",
      },
    ],
  },
});
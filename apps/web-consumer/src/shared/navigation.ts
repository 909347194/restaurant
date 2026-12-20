import type { Router } from 'vue-router'

/**
 * 返回本桌菜单：历史栈中上一页属于同一桌时用浏览器返回，
 * 保留原菜单滚动位置与浏览历史（移动端左滑/系统返回手势一致）；
 * 直接刷新进入购物车/订单/信息页时改用 replace，避免误退出小程序/网页。
 */
export function backToMenu(router: Router, sessionId: string): void {
  const back = window.history.state?.back
  const prefix = `/s/${sessionId}/`
  if (typeof back === 'string' && back.startsWith(prefix)) {
    router.back()
  } else {
    void router.replace(`/s/${sessionId}/menu`)
  }
}

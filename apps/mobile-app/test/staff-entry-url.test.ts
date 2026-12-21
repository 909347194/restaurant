import { describe, expect, it } from "vitest";

import {
  buildStaffEntryUrl,
  isAllowedOrderingUrl,
  isOutsideSessionPath,
  orderingBootstrapHeaders,
  resolveOrderingUrl,
} from "@/src/modules/ordering/lib/scan-payload";

const BASE = "http://localhost:5175";

describe("代客点单换票地址拼接", () => {
  it("把后端下发的站内路径拼到点单页基地址上，原样保留 ticket", () => {
    const result = buildStaffEntryUrl(BASE, "/entry?ticket=abc.def.ghi");
    expect(result).toEqual({ ok: true, url: "http://localhost:5175/entry?ticket=abc.def.ghi" });
  });

  it("基地址带尾斜杠 / 路径缺前斜杠都能拼对（避免 //entry 这种双斜杠）", () => {
    expect(buildStaffEntryUrl("http://localhost:5175/", "/entry?ticket=x")).toEqual({
      ok: true,
      url: "http://localhost:5175/entry?ticket=x",
    });
    expect(buildStaffEntryUrl(BASE, "entry?ticket=x")).toEqual({
      ok: true,
      url: "http://localhost:5175/entry?ticket=x",
    });
  });

  it("路径若指向站外（下发异常/被篡改）一律拒绝，不把 WebView 带出去", () => {
    expect(buildStaffEntryUrl(BASE, "//evil.example.com/entry")).toMatchObject({ ok: false });
    expect(buildStaffEntryUrl(BASE, "http://evil.example.com/entry")).toMatchObject({
      ok: false,
    });
    expect(buildStaffEntryUrl(BASE, "/entry?ticket=x").ok).toBe(true);
  });

  it("拼出来的地址过得了 WebView 白名单（闭环校验）", () => {
    const result = buildStaffEntryUrl(BASE, "/s/session-1/menu");
    expect(result.ok).toBe(true);
    if (result.ok) expect(isAllowedOrderingUrl(result.url, BASE)).toBe(true);
  });
});

describe("WebView 放行打点头（pinggy 免费隧道免警告页）", () => {
  it("点单页是 pinggy 隧道域名时带 X-Pinggy-No-Screen-Cookie（换放行 Cookie，不是一次性的 X-Pinggy-No-Screen）", () => {
    expect(orderingBootstrapHeaders("https://wwdgx-101-126-53-222.free.pinggy.net")).toEqual({
      "X-Pinggy-No-Screen-Cookie": "true",
    });
    expect(orderingBootstrapHeaders("https://abc.pinggy-free.link")).toEqual({
      "X-Pinggy-No-Screen-Cookie": "true",
    });
    // 用错头会让子资源（JS/CSS）被 pinggy 插警告页 → 真机白屏，这里锁死口径
    expect(orderingBootstrapHeaders("https://abc.pinggy.io")).not.toHaveProperty(
      "X-Pinggy-No-Screen",
    );
  });

  it("本机 / 正式域名不带陌生头；非法地址返回 undefined", () => {
    expect(orderingBootstrapHeaders("http://localhost:5175")).toBeUndefined();
    expect(orderingBootstrapHeaders("https://order.example.com")).toBeUndefined();
    expect(orderingBootstrapHeaders("https://notpinggy.net")).toBeUndefined();
    expect(orderingBootstrapHeaders("not a url")).toBeUndefined();
  });
});

describe("扫码地址解析（既有能力回归）", () => {
  it("同源桌码被规范化，站外桌码被拒绝", () => {
    const storeId = "5c1f0a52-0000-4000-8000-000000000001";
    const tableId = "5c1f0a52-0000-4000-8000-000000000002";
    const ok = resolveOrderingUrl(
      `${BASE}/scan?storeId=${storeId}&tableId=${tableId}&sig=deadbeef`,
      BASE,
    );
    expect(ok.ok).toBe(true);

    const offsite = resolveOrderingUrl(
      `http://evil.example.com/scan?storeId=${storeId}&tableId=${tableId}&sig=deadbeef`,
      BASE,
    );
    expect(offsite.ok).toBe(false);
  });
});

describe("代客点单 WebView 的会话边界（H5 跳出本桌会话 → App 接管回选桌）", () => {
  it("换票入口与本桌会话内地址不算跳出", () => {
    expect(isOutsideSessionPath(`${BASE}/entry?ticket=abc.def.ghi`, BASE)).toBe(false);
    expect(isOutsideSessionPath(`${BASE}/s/session-1/menu`, BASE)).toBe(false);
    expect(isOutsideSessionPath(`${BASE}/s/session-1/orders`, BASE)).toBe(false);
    expect(isOutsideSessionPath(`${BASE}/s/session-1/info`, BASE)).toBe(false);
  });

  it("落到顾客扫码入口 / 首页 / 门店预览页算跳出（WebView 里没有相机，扫码首页是死路）", () => {
    expect(isOutsideSessionPath(`${BASE}/scan?expired=1`, BASE)).toBe(true);
    expect(isOutsideSessionPath(`${BASE}/scan?storeId=s&tableId=t&sig=x`, BASE)).toBe(true);
    expect(isOutsideSessionPath(`${BASE}/`, BASE)).toBe(true);
    expect(isOutsideSessionPath(BASE, BASE)).toBe(true);
    expect(isOutsideSessionPath(`${BASE}/store/store-1`, BASE)).toBe(true);
  });

  it("站外地址不归这里管（由导航白名单拦截）", () => {
    expect(isOutsideSessionPath("https://evil.example.com/s/session-1/menu", BASE)).toBe(false);
  });
});

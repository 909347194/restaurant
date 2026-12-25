import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string) =>
  readFileSync(resolve(__dirname, "../../", relative), "utf8");

describe("App 堂食点单入口体验优化", () => {
  const screen = read("mobile-app/src/modules/ordering/screens/ordering-screen.tsx");
  const webview = read("mobile-app/src/modules/ordering/components/ordering-webview.tsx");
  const entryView = read("web-consumer/src/modules/entry/EntryView.vue");

  it("进入点单 Tab 先并行预取桌台与会话列表，选桌页不再等首次接口", () => {
    expect(screen).toContain("posKeys.tables(storeId)");
    expect(screen).toContain("posKeys.sessions(storeId)");
    expect(screen).toContain('staleTime: 30_000');
    expect(screen).toContain('staleTime: 10_000');
    expect(screen).toContain("useFocusEffect");
  });

  it("H5 换票同时预加载菜单路由块，并向 App 报告入口成功/失败", () => {
    expect(entryView).toContain('import("@/modules/session/SessionLayout.vue")');
    expect(entryView).toContain('import("@/modules/menu/MenuView.vue")');
    expect(entryView).toContain('type: "ordering-entry-ready"');
    expect(entryView).toContain('type: "ordering-entry-error"');
    expect(entryView).toContain("ReactNativeWebView?.postMessage");
  });

  it("代客点单入口报错时 App 自动换新票重试一次，避免停在 H5 失败页", () => {
    expect(webview).toContain('payload.type === "ordering-entry-error"');
    expect(webview).toContain("autoRenewRef.current");
    expect(webview).toContain("void renewEntry()");
    expect(webview).toContain("onRenewEntry &&");
    expect(webview).toContain("!autoRenewRef.current");
  });

  it("一次性票规则不变：仍由父级凭 sessionId 重新换票，不重放旧票", () => {
    expect(screen).toContain("posApi.entryTicket(context.sessionId)");
    expect(webview).toContain("onRenewEntry");
    expect(webview).toContain("liveUrlRef.current === url");
  });
});
/**
 * 店长工作台三组 API 工厂单测（起执：打印任务）。
 * 工厂入参是 HttpClient（收银台主会话 client / 设备凭证 client 同形），这里用假 client 断言
 * 路径、方法与入参原样透传——不真正请求后端，避免把路径拼错带到真机才暴露。
 */
import { describe, expect, it, vi } from "vitest";
import type { HttpClient } from "@/api/http";
import { createPrintApi } from "@/modules/print/api/print.api";

// 被测的是工厂本身，不关心默认单例；mock 掉 http.ts 避免连带加载浏览器侧 bridge
vi.mock("@/api/http", () => ({ http: {} }));

function fakeClient() {
  const calls: Array<{ method: string; url: string; body?: unknown; config?: unknown }> = [];
  const record = (method: string) => (url: string, a?: unknown, b?: unknown) => {
    // get/delete 的入参是 config；post/patch/put 的入参是 body + config
    if (method === "get" || method === "delete") calls.push({ method, url, config: a });
    else calls.push({ method, url, body: a, config: b });
    return Promise.resolve({}) as never;
  };
  const client: HttpClient = {
    get: vi.fn(record("get")) as HttpClient["get"],
    post: vi.fn(record("post")) as HttpClient["post"],
    patch: vi.fn(record("patch")) as HttpClient["patch"],
    put: vi.fn(record("put")) as HttpClient["put"],
    delete: vi.fn(record("delete")) as HttpClient["delete"],
  };
  return { client, calls };
}

describe("createPrintApi", () => {
  it("任务列表按门店与状态查询", async () => {
    const { client, calls } = fakeClient();
    await createPrintApi(client).tasks({ storeId: "s1", status: "UNKNOWN", page: 1, pageSize: 20 });
    expect(calls[0]).toMatchObject({
      method: "get",
      url: "/print/tasks",
      config: { params: { storeId: "s1", status: "UNKNOWN", page: 1, pageSize: 20 } },
    });
  });

  it("异常确认走 POST /print/tasks/:id/resolve，入参原样透传", async () => {
    const { client, calls } = fakeClient();
    await createPrintApi(client).resolve("t1", { decision: "FAILED", note: "打印机缺纸" });
    expect(calls[0]).toMatchObject({
      method: "post",
      url: "/print/tasks/t1/resolve",
      body: { decision: "FAILED", note: "打印机缺纸" },
    });
  });

  it("补打走 POST /print/tasks/:id/reprint，不传说明时默认空对象", async () => {
    const { client, calls } = fakeClient();
    const api = createPrintApi(client);
    await api.reprint("t2");
    await api.reprint("t3", { note: "顾客联撕坏" });
    expect(calls[0]).toMatchObject({ method: "post", url: "/print/tasks/t2/reprint", body: {} });
    expect(calls[1]).toMatchObject({
      method: "post",
      url: "/print/tasks/t3/reprint",
      body: { note: "顾客联撕坏" },
    });
  });

  it("超时扫描走 POST /print/tasks/scan-timeout", async () => {
    const { client, calls } = fakeClient();
    await createPrintApi(client).scanTimeout();
    expect(calls[0]).toMatchObject({ method: "post", url: "/print/tasks/scan-timeout" });
  });

  it("不提供打印设备配置方法（设备配置留 web）", () => {
    const { client } = fakeClient();
    const api = createPrintApi(client) as Record<string, unknown>;
    expect(api.createPrinter).toBeUndefined();
    expect(api.updatePrinter).toBeUndefined();
  });
});

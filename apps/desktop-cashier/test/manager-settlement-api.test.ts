/**
 * 店长工作台日结 API 工厂单测：路径、方法与入参原样透传。
 */
import { describe, expect, it, vi } from "vitest";
import type { HttpClient } from "@/api/http";
import { createSettlementApi } from "@/modules/settlement/api/settlement.api";

vi.mock("@/api/http", () => ({ http: {} }));

function fakeClient() {
  const calls: Array<{ method: string; url: string; body?: unknown; config?: unknown }> = [];
  const record = (method: string) => (url: string, a?: unknown, b?: unknown) => {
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

describe("createSettlementApi", () => {
  it("今日锁定最小状态按门店查询", async () => {
    const { client, calls } = fakeClient();
    await createSettlementApi(client).todayLock("s1");
    expect(calls[0]).toMatchObject({
      method: "get",
      url: "/settlements/today-lock",
      config: { params: { storeId: "s1" } },
    });
  });

  it("列表按门店 + 日期区间 + 状态查询", async () => {
    const { client, calls } = fakeClient();
    await createSettlementApi(client).list({
      storeId: "s1",
      from: "2026-12-01",
      to: "2026-12-21",
      status: "OPEN",
    });
    expect(calls[0]).toMatchObject({
      method: "get",
      url: "/settlements",
      config: {
        params: { storeId: "s1", from: "2026-12-01", to: "2026-12-21", status: "OPEN" },
      },
    });
  });

  it("详情走 GET /settlements/:id", async () => {
    const { client, calls } = fakeClient();
    await createSettlementApi(client).detail("st-1");
    expect(calls[0]).toMatchObject({ method: "get", url: "/settlements/st-1" });
  });

  it("锁定 POST /settlements/lock：storeId + bizDate + 可选说明", async () => {
    const { client, calls } = fakeClient();
    await createSettlementApi(client).lock({ storeId: "s1", bizDate: "2026-12-21" });
    expect(calls[0]).toMatchObject({
      method: "post",
      url: "/settlements/lock",
      body: { storeId: "s1", bizDate: "2026-12-21" },
    });
  });

  it("反结 POST /settlements/:id/unlock：原因必填原样透传", async () => {
    const { client, calls } = fakeClient();
    await createSettlementApi(client).unlock("st-1", { reason: "补录漏单" });
    expect(calls[0]).toMatchObject({
      method: "post",
      url: "/settlements/st-1/unlock",
      body: { reason: "补录漏单" },
    });
  });
});

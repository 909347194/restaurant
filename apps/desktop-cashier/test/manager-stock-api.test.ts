/**
 * 店长工作台库存 API 工厂单测：路径、方法、入参原样透传。
 */
import { describe, expect, it, vi } from "vitest";
import type { HttpClient } from "@/api/http";
import { createStockApi } from "@/modules/stock/api/stock.api";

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

describe("createStockApi", () => {
  it("台账按本店分页查询", async () => {
    const { client, calls } = fakeClient();
    await createStockApi(client).inventories({ storeId: "s1", keyword: "米", page: 1, pageSize: 20 });
    expect(calls[0]).toMatchObject({
      method: "get",
      url: "/stock/inventories",
      config: { params: { storeId: "s1", keyword: "米", page: 1, pageSize: 20 } },
    });
  });

  it("流水按门店 + 商品下钻", async () => {
    const { client, calls } = fakeClient();
    await createStockApi(client).movements({ storeId: "s1", goodsId: "g1", page: 1, pageSize: 50 });
    expect(calls[0]).toMatchObject({
      method: "get",
      url: "/stock/inventory-movements",
      config: { params: { storeId: "s1", goodsId: "g1", page: 1, pageSize: 50 } },
    });
  });

  it("盘点调整走 POST /stock/inventories/adjust", async () => {
    const { client, calls } = fakeClient();
    await createStockApi(client).adjustInventory({
      storeId: "s1",
      goodsId: "g1",
      targetQuantity: 12,
      reason: "盘亏",
    });
    expect(calls[0]).toMatchObject({
      method: "post",
      url: "/stock/inventories/adjust",
      body: { storeId: "s1", goodsId: "g1", targetQuantity: 12, reason: "盘亏" },
    });
  });

  it("采购单列表、详情、建单、审核", async () => {
    const { client, calls } = fakeClient();
    const api = createStockApi(client);
    await api.purchases({ storeId: "s1", status: "DRAFT", page: 1, pageSize: 20 });
    await api.purchase("p1");
    await api.createPurchase({
      storeId: "s1",
      supplierName: "菜商",
      items: [{ goodsId: "g1", quantity: 2, unitCost: 5 }],
    });
    await api.approvePurchase("p1");
    expect(calls[0]).toMatchObject({
      method: "get",
      url: "/stock/purchases",
      config: { params: { storeId: "s1", status: "DRAFT", page: 1, pageSize: 20 } },
    });
    expect(calls[1]).toMatchObject({ method: "get", url: "/stock/purchases/p1" });
    expect(calls[2]).toMatchObject({
      method: "post",
      url: "/stock/purchases",
      body: {
        storeId: "s1",
        supplierName: "菜商",
        items: [{ goodsId: "g1", quantity: 2, unitCost: 5 }],
      },
    });
    expect(calls[3]).toMatchObject({ method: "post", url: "/stock/purchases/p1/approve" });
  });
});

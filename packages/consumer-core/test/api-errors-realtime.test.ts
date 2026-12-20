import { describe, expect, it, vi } from "vitest";
import { ERROR_CODES, SOCKET_EVENTS } from "@restaurant/shared";
import { createConsumerApi } from "../src/api.js";
import { ConsumerApiError, consumerErrorMessage, isUnauthorized } from "../src/errors.js";
import { mapRealtimeEvent } from "../src/realtime.js";
import { consumerInvalidateTargets, consumerQueryKeys, createConsumerQueryOptions } from "../src/queries.js";
import type { HttpAdapter } from "../src/adapters.js";

function fakeHttp() {
  const calls: Array<{ method: string; path: string; body?: unknown; query?: Record<string, string>; token: string }> = [];
  let token = "";
  const http: HttpAdapter & { setAuthToken(t: string | null): void } = {
    setAuthToken(t) {
      token = t ?? "";
    },
    get: vi.fn(async (path: string) => {
      calls.push({ method: "get", path, token });
      return [];
    }),
    post: vi.fn(async (path: string, body?: unknown) => {
      calls.push({ method: "post", path, body, token });
      return {};
    }),
    patch: vi.fn(async (path: string, body?: unknown) => {
      calls.push({ method: "patch", path, body, token });
      return {};
    }),
    delete: vi.fn(async (path: string, query?: Record<string, string>) => {
      calls.push({ method: "delete", path, query, token });
      return {};
    }),
  };
  return { http, calls };
}

describe("ConsumerApi 接口编排", () => {
  it("公开接口清空令牌，会话接口注入游客令牌，路径参数正确编码", async () => {
    const { http, calls } = fakeHttp();
    const api = createConsumerApi(http);

    await api.listStores();
    await api.getStore("store/1");
    await api.resolveQr({ storeId: "11111111-1111-4111-8111-111111111111", tableId: "22222222-2222-4222-8222-222222222222", signature: "sig", partySize: 2 });
    expect(calls.map((c) => c.token)).toEqual(["", "", ""]);

    await api.getSession("guest-token");
    await api.getMenu("guest-token");
    await api.getCart("guest-token");
    expect(calls.slice(3).every((c) => c.token === "guest-token")).toBe(true);
    expect(calls[1]!.path).toBe("/api/v1/consumer/stores/store%2F1");

    await api.addCartItem("guest-token", {
      opId: "op-12345678",
      storeGoodsId: "sg-1",
      optionIds: ["o1", "o2"],
      quantity: 2,
    });
    await api.updateCartItem("guest-token", "item/1", { opId: "op-22345678", quantity: 3 });
    await api.removeCartItem("guest-token", "item/1", "op-32345678");
    await api.clearCart("guest-token", "op-42345678");
    await api.submitOrder("guest-token", { opId: "op-52345678", remark: "少辣" });

    expect(calls.at(-5)).toMatchObject({ method: "post", path: "/api/v1/consumer/cart/items", token: "guest-token" });
    expect(calls.at(-4)).toMatchObject({ method: "patch", path: "/api/v1/consumer/cart/items/item%2F1", body: { opId: "op-22345678", quantity: 3 } });
    expect(calls.at(-3)).toMatchObject({ method: "delete", path: "/api/v1/consumer/cart/items/item%2F1", query: { opId: "op-32345678" } });
    expect(calls.at(-2)).toMatchObject({ method: "delete", path: "/api/v1/consumer/cart", query: { opId: "op-42345678" } });
    expect(calls.at(-1)).toMatchObject({ method: "post", path: "/api/v1/consumer/orders", body: { opId: "op-52345678", remark: "少辣" } });
  });
});

describe("错误文案与鉴权判断", () => {
  it("优先使用后端具体文案，否则按业务码映射", () => {
    expect(consumerErrorMessage(ERROR_CODES.VALIDATION_FAILED, " 规格已停用 ")).toBe("规格已停用");
    expect(consumerErrorMessage(ERROR_CODES.CART_EMPTY)).toBe("购物车是空的，请先选择菜品");
    expect(consumerErrorMessage(ERROR_CODES.SESSION_NOT_OPEN)).toContain("已结账");
    expect(consumerErrorMessage(999999)).toBe("网络异常，请稍后重试");
  });

  it("仅 401 或 UNAUTHORIZED 业务码视为登录失效", () => {
    expect(isUnauthorized(new ConsumerApiError("x", ERROR_CODES.UNAUTHORIZED, 401))).toBe(true);
    expect(isUnauthorized(new ConsumerApiError("x", ERROR_CODES.FORBIDDEN, 403))).toBe(false);
    expect(isUnauthorized(new Error("x"))).toBe(false);
  });
});

describe("实时事件映射与查询键", () => {
  it("购物车/会话/订单/菜单事件映射到需要失效的缓存范围", () => {
    expect(mapRealtimeEvent(SOCKET_EVENTS.CONSUMER_CART_UPDATED)).toEqual(["cart"]);
    expect(mapRealtimeEvent(SOCKET_EVENTS.CONSUMER_SESSION_UPDATED)).toEqual(["session", "cart"]);
    expect(mapRealtimeEvent(SOCKET_EVENTS.CONSUMER_ORDER_UPDATED)).toEqual(["session", "cart"]);
    expect(mapRealtimeEvent(SOCKET_EVENTS.CONSUMER_MENU_CHANGED)).toEqual(["menu", "cart"]);
    expect(mapRealtimeEvent("unknown")).toBeNull();
  });

  it("query key 携带 sessionId 且分组失效目标互不串桌", () => {
    expect(consumerQueryKeys.session("s1")).toEqual(["consumer", "s1", "session"]);
    expect(consumerQueryKeys.menu("s1")).not.toEqual(consumerQueryKeys.menu("s2"));
    expect(consumerInvalidateTargets.orders("s1")).toEqual([["consumer", "s1", "session"]]);
    const fakeApi = {} as Parameters<typeof createConsumerQueryOptions>[0];
    const options = createConsumerQueryOptions(fakeApi, "t", "s1");
    expect(options.session.queryKey).toEqual(consumerQueryKeys.session("s1"));
    expect(options.session.retry).toBe(false);
  });
});

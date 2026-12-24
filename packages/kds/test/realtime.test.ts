/**
 * KDS 实时订阅单测：注入假 RealtimeAdapter，验证事件翻译与门店过滤。
 * 这是"别店事件别刷新本屏"的关键判断，web 与桌面第二屏都依赖它。
 */
import { describe, expect, it } from "vitest";
import type { KdsTicketEventPayload } from "@restaurant/shared";
import type { RealtimeAdapter, RealtimeHandlers, RealtimeStatus } from "../src/adapters.js";
import { connectKdsRealtime } from "../src/realtime.js";

/** 假适配器：记录 connect 的 handlers、订阅门店，并暴露手动推事件的能力 */
function fakeAdapter() {
  let handlers: RealtimeHandlers | null = null;
  const subscribed: string[] = [];
  let disconnected = false;
  const adapter: RealtimeAdapter = {
    connect(h) {
      handlers = h;
      return { disconnect: () => { disconnected = true; } };
    },
    subscribeStore(storeId) {
      subscribed.push(storeId);
    },
  };
  return {
    adapter,
    subscribed,
    isDisconnected: () => disconnected,
    emit(event: string, payload: unknown) {
      handlers?.onEvent(event, payload);
    },
    status(s: RealtimeStatus) {
      handlers?.onStatus?.(s);
    },
  };
}

const ticket = (storeId: string): KdsTicketEventPayload => ({
  storeId,
  orderId: "o1",
  orderNo: "20261220001",
  status: "PAID",
});

describe("connectKdsRealtime", () => {
  it("建立连接后订阅指定门店 Room", () => {
    const fake = fakeAdapter();
    connectKdsRealtime(fake.adapter, "store-A", { onTicketEvent: () => {} });
    expect(fake.subscribed).toEqual(["store-A"]);
  });

  it("本店的新单/状态变更事件转发给回调", () => {
    const fake = fakeAdapter();
    const received: Array<[string, KdsTicketEventPayload]> = [];
    connectKdsRealtime(fake.adapter, "store-A", {
      onTicketEvent: (event, payload) => received.push([event, payload]),
    });

    fake.emit("kds:ticket:new", ticket("store-A"));
    fake.emit("kds:ticket:changed", { ...ticket("store-A"), status: "PREPARING" });

    expect(received).toHaveLength(2);
    expect(received[0]![0]).toBe("kds:ticket:new");
    expect(received[1]![1].status).toBe("PREPARING");
  });

  it("异店工单事件丢弃，不触发刷新", () => {
    const fake = fakeAdapter();
    let calls = 0;
    connectKdsRealtime(fake.adapter, "store-A", { onTicketEvent: () => { calls += 1; } });

    fake.emit("kds:ticket:new", ticket("store-B"));
    expect(calls).toBe(0);
  });

  it("非 KDS 事件（顾客端/打印）丢弃", () => {
    const fake = fakeAdapter();
    let calls = 0;
    connectKdsRealtime(fake.adapter, "store-A", { onTicketEvent: () => { calls += 1; } });

    fake.emit("consumer:cart:updated", ticket("store-A"));
    fake.emit("print:task:dispatch", ticket("store-A"));
    fake.emit("unknown-event", ticket("store-A"));
    expect(calls).toBe(0);
  });

  it("本店大屏配置变更转发给 onConfigEvent", () => {
    const fake = fakeAdapter();
    let calls = 0;
    connectKdsRealtime(fake.adapter, "store-A", {
      onTicketEvent: () => {},
      onConfigEvent: () => { calls += 1; },
    });
    fake.emit("kds:config:changed", { storeId: "store-A", at: "2026-12-24T00:00:00.000Z" });
    expect(calls).toBe(1);
    fake.emit("kds:config:changed", { storeId: "store-B", at: "2026-12-24T00:00:00.000Z" });
    expect(calls).toBe(1);
  });

  it("连接状态透传给宿主回调", () => {
    const fake = fakeAdapter();
    const statuses: RealtimeStatus[] = [];
    connectKdsRealtime(fake.adapter, "store-A", {
      onTicketEvent: () => {},
      onStatus: (s) => statuses.push(s),
    });

    fake.status("connected");
    fake.status("reconnecting");
    fake.status("disconnected");
    expect(statuses).toEqual(["connected", "reconnecting", "disconnected"]);
  });

  it("返回的句柄可断开连接", () => {
    const fake = fakeAdapter();
    const conn = connectKdsRealtime(fake.adapter, "store-A", { onTicketEvent: () => {} });
    conn.disconnect();
    expect(fake.isDisconnected()).toBe(true);
  });
});

/**
 * KDS 展示域纯函数单测：等待时长 / 状态色调 / 门店过滤 / 事件映射。
 * 这些函数两端共用，一旦漂移会导致 web 与桌面第二屏显示不一致，故集中锁定行为。
 */
import { describe, expect, it } from "vitest";
import type { Order } from "@restaurant/shared";
import { eventMatchesStore, mapKdsEvent, ticketTone, waitMinutes } from "../src/domain.js";

/** 只构造 waitMinutes 用到的时间字段，其余以断言补齐类型 */
const orderAt = (createdAt: string, paidAt: string | null): Order =>
  ({ id: "o1", createdAt, paidAt }) as Order;

describe("waitMinutes：等待时长", () => {
  const NOW = new Date("2026-12-20T12:00:00.000Z").getTime();

  it("已收款订单从 paidAt 起算，忽略 createdAt", () => {
    const order = orderAt("2026-12-20T11:00:00.000Z", "2026-12-20T11:45:00.000Z");
    expect(waitMinutes(order, NOW)).toBe(15);
  });

  it("未收款回退到 createdAt 起算", () => {
    const order = orderAt("2026-12-20T11:50:00.000Z", null);
    expect(waitMinutes(order, NOW)).toBe(10);
  });

  it("不足一分钟向下取整为 0", () => {
    const order = orderAt("2026-12-20T11:59:30.000Z", null);
    expect(waitMinutes(order, NOW)).toBe(0);
  });

  it("未来时间钳到 0，不出现负等待", () => {
    const order = orderAt("2026-12-20T12:30:00.000Z", null);
    expect(waitMinutes(order, NOW)).toBe(0);
  });

  it("跨天订单按真实分钟差计算（12.5 小时 = 750 分钟）", () => {
    const order = orderAt("2026-12-19T23:30:00.000Z", null);
    expect(waitMinutes(order, NOW)).toBe(750);
  });

  it("默认参数用当前时间：刚刚创建的单等待为 0", () => {
    const order = orderAt(new Date().toISOString(), null);
    expect(waitMinutes(order)).toBe(0);
  });
});

describe("ticketTone：状态色调", () => {
  it("PREPARING → preparing，PAID → paid，其余 → other", () => {
    expect(ticketTone("PREPARING")).toBe("preparing");
    expect(ticketTone("PAID")).toBe("paid");
    expect(ticketTone("CREATED")).toBe("other");
    expect(ticketTone("COMPLETED")).toBe("other");
    expect(ticketTone("CANCELLED")).toBe("other");
  });
});

describe("eventMatchesStore：门店过滤", () => {
  const payload = {
    storeId: "store-A",
    orderId: "o1",
    orderNo: "20261220001",
    status: "PAID" as const,
  };

  it("同店事件命中，异店事件丢弃", () => {
    expect(eventMatchesStore(payload, "store-A")).toBe(true);
    expect(eventMatchesStore(payload, "store-B")).toBe(false);
  });

  it("门店 ID 精确匹配，不做前缀/模糊匹配", () => {
    expect(eventMatchesStore(payload, "store-A-extra")).toBe(false);
    expect(eventMatchesStore(payload, "")).toBe(false);
  });
});

describe("mapKdsEvent：事件映射", () => {
  it("新单与状态变更都映射为 tickets 刷新", () => {
    expect(mapKdsEvent("kds:ticket:new")).toEqual(["tickets"]);
    expect(mapKdsEvent("kds:ticket:changed")).toEqual(["tickets"]);
  });

  it("无关事件（顾客端等）返回 null", () => {
    expect(mapKdsEvent("consumer:cart:updated")).toBeNull();
    expect(mapKdsEvent("print:task:dispatch")).toBeNull();
    expect(mapKdsEvent("unknown")).toBeNull();
  });
});

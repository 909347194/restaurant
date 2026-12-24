/**
 * KDS 展示域纯函数单测：等待时长 / 状态色调 / 门店过滤 / 事件映射。
 * 这些函数两端共用，一旦漂移会导致 web 与桌面第二屏显示不一致，故集中锁定行为。
 */
import { describe, expect, it } from "vitest";
import type { Order } from "@restaurant/shared";
import {
  KDS_WAIT_LATE_MINUTES,
  KDS_WAIT_WARN_MINUTES,
  eventMatchesStore,
  groupTicketsByTable,
  isLiveItem,
  mapKdsEvent,
  ticketTone,
  waitLevel,
  waitMinutes,
} from "../src/domain.js";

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

/** 构造一张最小可用工单：桌号/时间/菜品数量可控 */
const ticket = (input: {
  id: string;
  tableNo?: string | null;
  createdAt: string;
  status?: Order["status"];
  dineType?: Order["dineType"];
  items?: Array<{ quantity: number; voidedQuantity?: number; pricingType?: string }>;
}): Order =>
  ({
    id: input.id,
    orderNo: `SO-20261224-${input.id.slice(-4).padStart(4, "0")}`,
    tableNo: input.tableNo ?? null,
    createdAt: input.createdAt,
    status: input.status ?? "PAID",
    dineType: input.dineType ?? "DINE_IN",
    items: (input.items ?? [{ quantity: 1 }]).map((it, index) => ({
      id: `${input.id}-i${index}`,
      goodsName: "宫保鸡丁",
      quantity: it.quantity,
      voidedQuantity: it.voidedQuantity ?? 0,
      pricingType: it.pricingType ?? "COUNT",
    })),
  }) as unknown as Order;

describe("waitLevel：等待分级", () => {
  it("按 5 / 10 分钟两档切分", () => {
    expect(waitLevel(0)).toBe("calm");
    expect(waitLevel(KDS_WAIT_WARN_MINUTES - 1)).toBe("calm");
    expect(waitLevel(KDS_WAIT_WARN_MINUTES)).toBe("warn");
    expect(waitLevel(KDS_WAIT_LATE_MINUTES - 1)).toBe("warn");
    expect(waitLevel(KDS_WAIT_LATE_MINUTES)).toBe("late");
    expect(waitLevel(999)).toBe("late");
  });
});

describe("groupTicketsByTable：按桌聚合", () => {
  const NOW = new Date("2026-12-24T12:30:00.000Z").getTime();

  it("同一桌的多张单聚成一组，桌内按单时间升序", () => {
    const groups = groupTicketsByTable(
      [
        ticket({ id: "o2", tableNo: "A01", createdAt: "2026-12-24T12:20:00.000Z" }),
        ticket({ id: "o1", tableNo: "A01", createdAt: "2026-12-24T12:10:00.000Z" }),
      ],
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.label).toBe("A01");
    expect(groups[0]!.ticketCount).toBe(2);
    expect(groups[0]!.tickets.map((t) => t.id)).toEqual(["o1", "o2"]);
  });

  it("桌间按最早单时间排序（先到先做），与桌号字母序无关", () => {
    const groups = groupTicketsByTable(
      [
        ticket({ id: "b", tableNo: "B02", createdAt: "2026-12-24T12:05:00.000Z" }),
        ticket({ id: "a", tableNo: "A01", createdAt: "2026-12-24T12:15:00.000Z" }),
      ],
      NOW,
    );
    expect(groups.map((g) => g.label)).toEqual(["B02", "A01"]);
  });

  it("无桌号的单各自成组，标签带单号后四位（外带不串桌）", () => {
    const groups = groupTicketsByTable(
      [
        ticket({ id: "take1", createdAt: "2026-12-24T12:10:00.000Z", dineType: "TAKEOUT" }),
        ticket({ id: "take2", createdAt: "2026-12-24T12:12:00.000Z", dineType: "TAKEOUT" }),
      ],
      NOW,
    );
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.tableNo === null)).toBe(true);
    expect(groups[0]!.label.startsWith("外带 ")).toBe(true);
  });

  it("份数按有效数量计：整行退掉不计，称重行记 1 份", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "x1",
          tableNo: "A01",
          createdAt: "2026-12-24T12:00:00.000Z",
          items: [
            { quantity: 2 },
            { quantity: 1, voidedQuantity: 1 },
            { quantity: 1, pricingType: "WEIGHTED" },
          ],
        }),
      ],
      NOW,
    );
    expect(groups[0]!.dishCount).toBe(2);
    expect(groups[0]!.portionCount).toBe(3);
  });

  it("组内存在未收款单时标记 hasUnpaid，等待按最早单起算", () => {
    const groups = groupTicketsByTable(
      [
        ticket({ id: "u1", tableNo: "A01", createdAt: "2026-12-24T12:20:00.000Z", status: "CREATED" }),
        ticket({ id: "u2", tableNo: "A01", createdAt: "2026-12-24T12:10:00.000Z", status: "PAID" }),
      ],
      NOW,
    );
    expect(groups[0]!.hasUnpaid).toBe(true);
    expect(groups[0]!.waitMinutes).toBe(20);
    expect(groups[0]!.level).toBe("late");
  });

  it("空列表返回空组，不抛错", () => {
    expect(groupTicketsByTable([], NOW)).toEqual([]);
  });
});

describe("isLiveItem：整行退掉的行不上屏", () => {
  it("计数行退满为 0 时隐藏，未退满仍显示", () => {
    expect(isLiveItem({ quantity: 2, voidedQuantity: 2 } as never)).toBe(false);
    expect(isLiveItem({ quantity: 2, voidedQuantity: 1 } as never)).toBe(true);
  });
});

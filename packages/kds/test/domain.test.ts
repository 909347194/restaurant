/**
 * KDS 展示域纯函数单测：等待时长 / 状态色调 / 门店过滤 / 事件映射。
 * 这些函数两端共用，一旦漂移会导致 web 与桌面第二屏显示不一致，故集中锁定行为。
 */
import { describe, expect, it } from "vitest";
import type { KdsTicket, Order } from "@restaurant/shared";
import {
  KDS_WAIT_LATE_MINUTES,
  KDS_WAIT_WARN_MINUTES,
  KDS_SCROLL_DEFAULT_SPEED,
  KDS_SCROLL_MAX_SPEED,
  describeItemSpec,
  eventMatchesStore,
  formatItemQuantity,
  formatWaitMinutes,
  groupTicketsByTable,
  isLiveItem,
  locateAfterRefresh,
  mapKdsEvent,
  nextRotationIndex,
  orderGroups,
  planKdsRotation,
  ticketTone,
  waitLevel,
  waitMinutes,
} from "../src/domain.js";

/** 只构造 waitMinutes 用到的时间字段，其余以断言补齐类型 */
const orderAt = (createdAt: string, paidAt: string | null): Order =>
  ({ id: "o1", createdAt, paidAt }) as Order;

describe("formatWaitMinutes：等待时长展示（超过 1 小时封顶）", () => {
  it("不足 60 分钟按实际分钟展示", () => {
    expect(formatWaitMinutes(0)).toBe("0 分");
    expect(formatWaitMinutes(59)).toBe("59 分");
  });

  it("满 60 分钟统一显示 60+ 分，不出现几千分钟", () => {
    expect(formatWaitMinutes(60)).toBe("60+ 分");
    expect(formatWaitMinutes(3302)).toBe("60+ 分");
  });

  it("负数与小数按非负整数兜底", () => {
    expect(formatWaitMinutes(-3)).toBe("0 分");
    expect(formatWaitMinutes(12.9)).toBe("12 分");
  });
});

describe("waitMinutes：等待时长（按下单时间起算）", () => {
  const NOW = new Date("2026-12-20T12:00:00.000Z").getTime();

  it("从顾客下单时间 createdAt 起算，与是否已收款无关", () => {
    const order = orderAt("2026-12-20T11:00:00.000Z", "2026-12-20T11:45:00.000Z");
    expect(waitMinutes(order, NOW)).toBe(60);
  });

  it("未收款单同样从 createdAt 起算", () => {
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

  it("等叫期间不计等待；叫起后从 calledAt 重新计时", () => {
    const held = { ...orderAt("2026-12-20T10:00:00.000Z", null), holdAt: "2026-12-20T10:05:00.000Z", calledAt: null };
    expect(waitMinutes(held, NOW)).toBe(0);
    const called = {
      ...orderAt("2026-12-20T10:00:00.000Z", null),
      holdAt: "2026-12-20T10:05:00.000Z",
      calledAt: "2026-12-20T11:50:00.000Z",
    };
    expect(waitMinutes(called, NOW)).toBe(10);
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

  it("大屏配置变更映射为 config 刷新", () => {
    expect(mapKdsEvent("kds:config:changed")).toEqual(["config"]);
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
  partySize?: number | null;
  holdAt?: string | null;
  calledAt?: string | null;
  remark?: string | null;
  items?: Array<{
    quantity: number;
    voidedQuantity?: number;
    pricingType?: string;
    goodsName?: string;
    skuName?: string | null;
    modifiersSnapshot?: Array<{ optionName: string }>;
    remark?: string | null;
    weight?: number | null;
    unit?: string;
    servedAt?: string | null;
  }>;
}): KdsTicket =>
  ({
    id: input.id,
    orderNo: `SO-20261224-${input.id.slice(-4).padStart(4, "0")}`,
    tableNo: input.tableNo ?? null,
    partySize: input.partySize ?? null,
    holdAt: input.holdAt ?? null,
    calledAt: input.calledAt ?? null,
    createdAt: input.createdAt,
    status: input.status ?? "PAID",
    dineType: input.dineType ?? "DINE_IN",
    remark: input.remark ?? null,
    items: (input.items ?? [{ quantity: 1 }]).map((it, index) => ({
      id: `${input.id}-i${index}`,
      goodsName: it.goodsName ?? "宫保鸡丁",
      quantity: it.quantity,
      voidedQuantity: it.voidedQuantity ?? 0,
      pricingType: it.pricingType ?? "COUNT",
      skuName: it.skuName ?? null,
      modifiersSnapshot: it.modifiersSnapshot ?? [],
      remark: it.remark ?? null,
      weight: it.weight ?? null,
      unit: it.unit ?? "份",
      servedAt: it.servedAt ?? null,
    })),
  }) as unknown as KdsTicket;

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

  it("带出桌台人数；未上菜为待出餐，部分已上为上菜中；外带无人数", () => {
    const groups = groupTicketsByTable(
      [
        ticket({ id: "p1", tableNo: "A01", partySize: 4, createdAt: "2026-12-24T12:10:00.000Z" }),
        ticket({
          id: "p2",
          tableNo: "A02",
          partySize: 2,
          createdAt: "2026-12-24T12:12:00.000Z",
          items: [
            { quantity: 1, servedAt: "2026-12-24T12:20:00.000Z" },
            { quantity: 1 },
          ],
        }),
        ticket({ id: "p3", dineType: "TAKEOUT", createdAt: "2026-12-24T12:13:00.000Z" }),
      ],
      NOW,
    );
    const a01 = groups.find((g) => g.label === "A01")!;
    const a02 = groups.find((g) => g.label === "A02")!;
    const takeout = groups.find((g) => g.tableNo === null)!;
    expect(a01.partySize).toBe(4);
    expect(a01.serviceState).toBe("WAITING");
    expect(a02.partySize).toBe(2);
    expect(a02.serviceState).toBe("SERVING");
    expect(takeout.partySize).toBeNull();
  });

  it("整桌等叫为 HELD，菜行标 held，等待不计；叫起后回到待出餐并重新计时", () => {
    const held = groupTicketsByTable(
      [
        ticket({
          id: "h1",
          tableNo: "A01",
          createdAt: "2026-12-24T10:00:00.000Z",
          holdAt: "2026-12-24T10:05:00.000Z",
        }),
      ],
      NOW,
    )[0]!;
    expect(held.serviceState).toBe("HELD");
    expect(held.waitMinutes).toBe(0);
    expect(held.dishes.every((dish) => dish.held)).toBe(true);

    const called = groupTicketsByTable(
      [
        ticket({
          id: "h1",
          tableNo: "A01",
          createdAt: "2026-12-24T10:00:00.000Z",
          holdAt: "2026-12-24T10:05:00.000Z",
          calledAt: "2026-12-24T12:20:00.000Z",
        }),
      ],
      NOW,
    )[0]!;
    expect(called.serviceState).toBe("WAITING");
    expect(called.waitMinutes).toBe(10);
    expect(called.dishes.every((dish) => !dish.held)).toBe(true);
  });

  it("同桌既有已叫起单又有等叫单：桌台仍可出餐，等叫菜单独标 held", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "m1",
          tableNo: "A01",
          createdAt: "2026-12-24T12:00:00.000Z",
          items: [{ quantity: 1, goodsName: "先做的菜" }],
        }),
        ticket({
          id: "m2",
          tableNo: "A01",
          createdAt: "2026-12-24T12:05:00.000Z",
          holdAt: "2026-12-24T12:05:00.000Z",
          items: [{ quantity: 1, goodsName: "等叫的菜" }],
        }),
      ],
      NOW,
    );
    expect(groups[0]!.serviceState).toBe("WAITING");
    expect(groups[0]!.dishes.map((dish) => [dish.goodsName, dish.held])).toEqual([
      ["先做的菜", false],
      ["等叫的菜", true],
    ]);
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

describe("菜品平铺：整桌全部列出，不折叠", () => {
  it("同桌多单的菜按单时间顺序平铺；后一批单的菜标记 added（加菜）", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "a1", tableNo: "A01", createdAt: "2026-12-24T12:00:00.000Z",
          items: [
            { quantity: 2, goodsName: "宫保鸡丁", skuName: "大份", modifiersSnapshot: [{ optionName: "微辣" }], remark: "不要花生" },
            { quantity: 1, goodsName: "米饭" },
          ],
        }),
        ticket({
          id: "a2", tableNo: "A01", createdAt: "2026-12-24T12:10:00.000Z",
          items: [{ quantity: 2, goodsName: "酸梅汤", remark: "少冰" }],
        }),
        // 加菜：与首单同菜同规格同备注，也不合并进首单的 ×2，而是另起一行追加并标「加」
        ticket({
          id: "a3", tableNo: "A01", createdAt: "2026-12-24T12:12:00.000Z",
          items: [
            { quantity: 1, goodsName: "宫保鸡丁", skuName: "大份", modifiersSnapshot: [{ optionName: "微辣" }], remark: "不要花生" },
            { quantity: 1, goodsName: "酸梅汤", remark: "少冰" },
            { quantity: 1, goodsName: "酸梅汤", remark: "少冰" },
          ],
        }),
      ],
      new Date("2026-12-24T12:15:00.000Z").getTime(),
    );
    const g = groups[0]!;
    expect(g.dishes.map((d) => d.goodsName)).toEqual(["宫保鸡丁", "米饭", "酸梅汤", "宫保鸡丁", "酸梅汤"]);
    expect(g.dishes.map((d) => d.added)).toEqual([false, false, true, true, true]);
    expect(g.dishes.map((d) => d.quantityText)).toEqual(["× 2", "× 1", "× 2", "× 1", "× 2"]);
    expect(g.dishes[0]!.spec).toBe("大份 · 微辣");
    expect(g.dishes[0]!.remark).toBe("不要花生");
    expect(g.dishes[3]!.remark).toBe("不要花生");
  });

  it("单菜备注挂在各自菜品行上；卡底只剩整单备注（按单时间顺序）", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "r1", tableNo: "A01", createdAt: "2026-12-24T12:00:00.000Z",
          remark: "三位，先上凉菜",
          items: [{ quantity: 1, goodsName: "宫保鸡丁", remark: "不要花生（过敏）" }],
        }),
        ticket({
          id: "r2", tableNo: "A01", createdAt: "2026-12-24T12:10:00.000Z",
          remark: "孩子在场不要太油",
          items: [{ quantity: 1, goodsName: "米饭" }],
        }),
      ],
      new Date("2026-12-24T12:15:00.000Z").getTime(),
    );
    const g = groups[0]!;
    expect(g.dishes[0]!.remark).toBe("不要花生（过敏）");
    expect(g.dishes[1]!.remark).toBeNull();
    expect(g.remarks).toEqual([
      { key: "order:r1", label: "整单", text: "三位，先上凉菜" },
      { key: "order:r2", label: "整单", text: "孩子在场不要太油" },
    ]);
  });

  it("整桌菜全被退掉时该桌不上屏", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "e1", tableNo: "A01", createdAt: "2026-12-24T12:00:00.000Z",
          items: [{ quantity: 1, goodsName: "已退菜", voidedQuantity: 1 }],
        }),
        ticket({
          id: "e2", tableNo: "A02", createdAt: "2026-12-24T12:01:00.000Z",
          items: [{ quantity: 1, goodsName: "米饭" }],
        }),
      ],
      new Date("2026-12-24T12:15:00.000Z").getTime(),
    );
    expect(groups.map((g) => g.label)).toEqual(["A02"]);
  });

  it("整行退掉的菜不进入列表；称重行数量显示重量", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "v1", tableNo: "A01", createdAt: "2026-12-24T12:00:00.000Z",
          items: [
            { quantity: 1, goodsName: "已退菜", voidedQuantity: 1 },
            { quantity: 1, goodsName: "清蒸鲈鱼", pricingType: "WEIGHTED", weight: 1.5, unit: "斤" },
          ],
        }),
      ],
      new Date("2026-12-24T12:15:00.000Z").getTime(),
    );
    const g = groups[0]!;
    expect(g.dishes.map((d) => d.goodsName)).toEqual(["清蒸鲈鱼"]);
    expect(g.dishes[0]!.quantityText).toBe("1.5 斤");
    expect(g.dishes[0]!.portions).toBe(1);
    expect(g.dishCount).toBe(1);
    expect(g.portionCount).toBe(1);
  });

  it("describeItemSpec / formatItemQuantity 工具函数", () => {
    expect(describeItemSpec({ skuName: null, modifiersSnapshot: [] } as never)).toBe("");
    expect(describeItemSpec({ skuName: "小份", modifiersSnapshot: [{ optionName: "免辣" }, { optionName: "免葱" }] } as never)).toBe("小份 · 免辣 / 免葱");
    expect(formatItemQuantity({ pricingType: "FIXED", quantity: 3, voidedQuantity: 1 } as never)).toBe("× 2");
  });
});

describe("orderGroups：轮换顺序", () => {
  const NOW = new Date("2026-12-24T12:30:00.000Z").getTime();
  const groups = groupTicketsByTable(
    [
      ticket({ id: "t1", tableNo: "B02", createdAt: "2026-12-24T12:05:00.000Z" }),
      ticket({ id: "t2", tableNo: "A10", createdAt: "2026-12-24T12:20:00.000Z" }),
      ticket({ id: "t3", tableNo: "A2", createdAt: "2026-12-24T12:15:00.000Z" }),
      ticket({ id: "t4", createdAt: "2026-12-24T12:01:00.000Z", dineType: "TAKEOUT" }),
    ],
    NOW,
  );

  it("FIFO：先到先做（最早下单在前）", () => {
    expect(orderGroups(groups, "FIFO").map((g) => g.label)).toEqual(["外带 00t4", "B02", "A2", "A10"]);
  });

  it("TABLE：按桌号自然序（A2 在 A10 前），外带/无桌恒排最后", () => {
    expect(orderGroups(groups, "TABLE").map((g) => g.label)).toEqual(["A2", "A10", "B02", "外带 00t4"]);
  });

  it("不修改入参顺序（返回新数组）", () => {
    const before = groups.map((g) => g.label);
    orderGroups(groups, "TABLE");
    expect(groups.map((g) => g.label)).toEqual(before);
  });
});

describe("轮换定位", () => {
  it("nextRotationIndex：到末尾回到第一张，空队列恒为 0", () => {
    expect(nextRotationIndex(0, 3)).toBe(1);
    expect(nextRotationIndex(2, 3)).toBe(0);
    expect(nextRotationIndex(0, 1)).toBe(0);
    expect(nextRotationIndex(5, 0)).toBe(0);
  });

  it("locateAfterRefresh：当前桌还在就留在原桌，不因别桌进出而跳走", () => {
    expect(locateAfterRefresh(["A01", "A03", "A02"], "A03", 1)).toBe(1);
    expect(locateAfterRefresh(["A09", "A01", "A03", "A02"], "A03", 1)).toBe(2);
  });

  it("locateAfterRefresh：当前桌出队后落到它后面那张，越界回到第 1 张", () => {
    expect(locateAfterRefresh(["A01", "A02"], "A03", 1)).toBe(1);
    expect(locateAfterRefresh(["A01"], "A03", 1)).toBe(0);
    expect(locateAfterRefresh([], "A03", 1)).toBe(0);
  });
});

describe("isLiveItem：整行退掉的行不上屏", () => {
  it("计数行退满为 0 时隐藏，未退满仍显示", () => {
    expect(isLiveItem({ quantity: 2, voidedQuantity: 2 } as never)).toBe(false);
    expect(isLiveItem({ quantity: 2, voidedQuantity: 1 } as never)).toBe(true);
  });
});

describe("planKdsRotation：内容感知停留与极端长单提速", () => {
  const baseDwellMs = 5_000;

  it("内容放得下：完全按门店配置停留，不改变滚动速度", () => {
    const plan = planKdsRotation({ scrollDistance: 0, baseDwellMs });
    expect(plan).toEqual({ dwellMs: baseDwellMs, speedPxPerSec: KDS_SCROLL_DEFAULT_SPEED });
  });

  it("内容不足两行：停留延长到滚动到底 + 底部停留 + 安全余量", () => {
    const plan = planKdsRotation({ scrollDistance: 200, baseDwellMs });
    // 400 + 1600 + 400 + 200/24*1000 = 10733.33...
    expect(plan.dwellMs).toBe(10_734);
    expect(plan.speedPxPerSec).toBe(KDS_SCROLL_DEFAULT_SPEED);
    expect(plan.dwellMs).toBeGreaterThan(baseDwellMs);
  });

  it("门店配置停留大于基础时长时，不会被缩短", () => {
    const plan = planKdsRotation({ scrollDistance: 200, baseDwellMs: 20_000 });
    expect(plan.dwellMs).toBe(20_000);
    expect(plan.speedPxPerSec).toBe(KDS_SCROLL_DEFAULT_SPEED);
  });

  it("极端长单：停留封顶，仅本单在可读上限内自适应提速", () => {
    const plan = planKdsRotation({ scrollDistance: 1_000, baseDwellMs });
    expect(plan.dwellMs).toBe(24_000);
    expect(plan.speedPxPerSec).toBeGreaterThan(KDS_SCROLL_DEFAULT_SPEED);
    expect(plan.speedPxPerSec).toBeLessThanOrEqual(KDS_SCROLL_MAX_SPEED);
  });

  it("异常超长单：速度不超过可读上限", () => {
    const plan = planKdsRotation({ scrollDistance: 10_000, baseDwellMs });
    expect(plan.dwellMs).toBe(24_000);
    expect(plan.speedPxPerSec).toBe(KDS_SCROLL_MAX_SPEED);
  });
});

describe("出餐进度：已上菜保留原位标记 served，整桌全上才下屏", () => {
  const NOW = new Date("2026-12-24T12:30:00.000Z").getTime();

  it("部分已上：菜行不隐藏，served 标记区分待做与已上；待做计数只算未上", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "o1",
          tableNo: "A01",
          createdAt: "2026-12-24T12:10:00.000Z",
          items: [
            { quantity: 1, goodsName: "已上的菜", servedAt: "2026-12-24T12:15:00.000Z" },
            { quantity: 2, goodsName: "待做的菜" },
          ],
        }),
      ],
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.dishes.map((d) => [d.goodsName, d.served])).toEqual([
      ["已上的菜", true],
      ["待做的菜", false],
    ]);
    expect(groups[0]!.dishCount).toBe(1);
    expect(groups[0]!.portionCount).toBe(2);
  });

  it("全部已上：整桌从大屏队列消失", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "o1",
          tableNo: "A01",
          createdAt: "2026-12-24T12:10:00.000Z",
          items: [{ quantity: 1, servedAt: "2026-12-24T12:15:00.000Z" }],
        }),
      ],
      NOW,
    );
    expect(groups).toHaveLength(0);
  });

  it("同菜已上/未上不合并成一行（避免把已上份数混进待做数量）", () => {
    const groups = groupTicketsByTable(
      [
        ticket({
          id: "o1",
          tableNo: "A01",
          createdAt: "2026-12-24T12:10:00.000Z",
          items: [
            { quantity: 1, servedAt: "2026-12-24T12:15:00.000Z" },
            { quantity: 2 },
          ],
        }),
      ],
      NOW,
    );
    expect(groups[0]!.dishes).toHaveLength(2);
    expect(groups[0]!.dishes.map((d) => d.served)).toEqual([true, false]);
    expect(groups[0]!.portionCount).toBe(2);
  });
});

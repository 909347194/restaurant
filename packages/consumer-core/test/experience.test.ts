import { describe, expect, it } from "vitest";
import { SOCKET_EVENTS } from "@restaurant/shared/constants";
import {
  consumerRealtimeNotice,
  customerOrderStatusLabel,
  orderPaymentHint,
  orderTimingNotice,
} from "../src/index.js";

describe("顾客视角体验辅助函数", () => {
  it("先付后做（ON_PAY）未付款订单显示待前台付款，并给出持续付款引导", () => {
    const unpaid = { status: "CREATED" as const, unpaidAmount: 38 };
    expect(customerOrderStatusLabel(unpaid, "ON_PAY")).toBe("待前台付款");
    expect(customerOrderStatusLabel(unpaid, "ON_ORDER")).toBe("已下单");
    expect(customerOrderStatusLabel({ status: "PAID", unpaidAmount: 0 }, "ON_PAY")).toBe("已付款");
    expect(customerOrderStatusLabel({ status: "COMPLETED", unpaidAmount: 0 }, "ON_PAY")).toBe("已完成");

    expect(orderTimingNotice("ON_PAY")).toContain("请到前台/收银台付款");
    expect(orderTimingNotice("ON_ORDER")).toBeNull();
    expect(orderPaymentHint(unpaid, "ON_PAY")).toContain("付款后开始制作");
    expect(orderPaymentHint({ status: "CREATED", unpaidAmount: 38 }, "ON_ORDER")).toBeNull();
    expect(orderPaymentHint({ status: "PREPARING", unpaidAmount: 38 }, "ON_PAY")).toBeNull();
  });

  it("同桌协同提示只对同会话其他游客触发，自己的操作与缺失身份不提示", () => {
    const cartPayload = { storeId: "s", sessionId: "x", version: 1, actorGuestId: "guest-b" };
    expect(consumerRealtimeNotice(SOCKET_EVENTS.CONSUMER_CART_UPDATED, cartPayload, "guest-a")).toBe(
      "同桌刚更新了购物车",
    );
    expect(consumerRealtimeNotice(SOCKET_EVENTS.CONSUMER_CART_UPDATED, cartPayload, "guest-b")).toBeNull();
    expect(consumerRealtimeNotice(SOCKET_EVENTS.CONSUMER_CART_UPDATED, cartPayload, null)).toBeNull();

    // 同桌下单会伴随购物车清空事件，购物车事件静默、仅订单事件提示一次
    const orderedCart = { ...cartPayload, reason: "ORDER_SUBMITTED" };
    expect(consumerRealtimeNotice(SOCKET_EVENTS.CONSUMER_CART_UPDATED, orderedCart, "guest-a")).toBeNull();
    expect(
      consumerRealtimeNotice(SOCKET_EVENTS.CONSUMER_ORDER_UPDATED, cartPayload, "guest-a"),
    ).toBe("同桌刚提交了一笔订单");
    expect(
      consumerRealtimeNotice(SOCKET_EVENTS.CONSUMER_SESSION_UPDATED, cartPayload, "guest-a"),
    ).toBe("同桌刚更新了本桌信息");
    expect(
      consumerRealtimeNotice(
        SOCKET_EVENTS.CONSUMER_SESSION_UPDATED,
        { ...cartPayload, reason: "CALL_UP" },
        "guest-a",
      ),
    ).toBe("同桌刚通知后厨开始上菜");

    // 员工触发的订单状态更新（无 actorGuestId）不误报成同桌操作
    expect(
      consumerRealtimeNotice(
        SOCKET_EVENTS.CONSUMER_ORDER_UPDATED,
        { ...cartPayload, actorGuestId: null },
        "guest-a",
      ),
    ).toBeNull();
  });
});

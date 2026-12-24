import { beforeEach, describe, expect, it } from "vitest";

import {
  clearOrderingTableIntent,
  consumeOrderingTableIntent,
  peekOrderingTableIntent,
  requestOrderingForTable,
} from "@/src/modules/ordering/lib/table-intent";

describe("门店现场 → 代客点单的一次性预选桌意图", () => {
  beforeEach(() => {
    clearOrderingTableIntent();
  });

  it("peek 可读不消费；consume 读一次后清空，避免旧桌残留到下次进入点单", () => {
    expect(peekOrderingTableIntent()).toBeNull();
    requestOrderingForTable("table-a");
    expect(peekOrderingTableIntent()).toBe("table-a");
    expect(peekOrderingTableIntent()).toBe("table-a"); // 首次挂载 peek 不清空，StrictMode 重调也不丢
    expect(consumeOrderingTableIntent()).toBe("table-a");
    expect(peekOrderingTableIntent()).toBeNull();
    expect(consumeOrderingTableIntent()).toBeNull();
  });

  it("连续点击不同桌以最后一次为准；清理后不再预选", () => {
    requestOrderingForTable("table-a");
    requestOrderingForTable("table-b");
    expect(peekOrderingTableIntent()).toBe("table-b");
    clearOrderingTableIntent();
    expect(consumeOrderingTableIntent()).toBeNull();
  });
});

/**
 * 架构守卫：KDS 是只读展示能力，状态流转在门店前台终端完成。
 * 这里用源码断言锁死约束——防止未来有人"顺手"把接单/出餐按钮或写接口加回共享包，
 * 导致两个部署点出现不一致的操作入口（这类回归 typecheck 抓不到，必须有显式守卫）。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("KDS 只读架构约束", () => {
  it("HttpAdapter 只暴露 GET，不含任何写方法", () => {
    const src = read("../src/adapters.ts");
    expect(src).toContain("get<T>");
    for (const write of ["patch<T>", "post<T>", "put<T>", "delete<T>"]) {
      expect(src, `HttpAdapter 不应有 ${write}`).not.toContain(write);
    }
  });

  it("KdsApi 只有 tickets 读取，没有 updateStatus 等写接口", () => {
    const src = read("../src/api.ts");
    expect(src).toContain("tickets(query");
    expect(src).not.toContain("updateStatus");
  });

  it("共享看板不含操作按钮结构（emit / showActions / <button>）", () => {
    const src = read("../src/components/KdsBoard.vue");
    for (const token of ["showActions", "defineEmits", "emit('operate'", "<button"]) {
      expect(src, `KdsBoard 不应含 ${token}`).not.toContain(token);
    }
  });

  it("两个部署点都只消费 tickets，不调用状态流转", () => {
    const files = [
      "../../../apps/web-management/src/modules/kds/views/KdsView.vue",
      "../../../apps/desktop-cashier/src/modules/kds/views/KdsView.vue",
    ];
    for (const file of files) {
      const src = read(file);
      expect(src, `${file} 不应传 showActions`).not.toContain("showActions");
      expect(src, `${file} 不应调用 updateStatus`).not.toContain("updateStatus");
    }
  });

  it("门店过滤走共享函数，禁止在 realtime 里另写一份判断", () => {
    const src = read("../src/realtime.ts");
    expect(src).toContain("eventMatchesStore");
    expect(src).not.toContain("ticket.storeId !== storeId");
  });
});

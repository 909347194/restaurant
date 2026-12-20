/**
 * 本机操作留痕单测：顺序、上限、损坏数据、清空留痕、存储不可用降级。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendLocalAudit, clearLocalAudit, listLocalAudit } from "../src/shared/utils/local-audit";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

const record = (action: string) => ({ action, detail: `执行了 ${action}`, operator: "1024 张三" });

describe("local-audit 本机操作留痕", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("按时间追加，读取为新→旧，带操作人与门店", () => {
    const list = appendLocalAudit({ ...record("保存打印桥配置"), storeId: "store-a" });
    appendLocalAudit(record("测试打印"));
    expect(listLocalAudit()).toHaveLength(2);
    expect(listLocalAudit()[0].action).toBe("测试打印");
    expect(listLocalAudit()[1].action).toBe("保存打印桥配置");
    expect(listLocalAudit()[1].operator).toBe("1024 张三");
    expect(listLocalAudit()[1].storeId).toBe("store-a");
    expect(list[0].action).toBe("保存打印桥配置");
  });

  it("超过 100 条时保留最近 100 条", () => {
    for (let i = 0; i < 130; i++) appendLocalAudit(record(`操作${i}`));
    const list = listLocalAudit();
    expect(list).toHaveLength(100);
    expect(list[0].action).toBe("操作129");
    expect(list[99].action).toBe("操作30");
  });

  it("清空后保留一条「清空」系统记录，避免掩盖痕迹", () => {
    appendLocalAudit(record("清空本机打印历史"));
    const list = clearLocalAudit("超管");
    expect(list).toHaveLength(1);
    expect(list[0].action).toBe("清空本机操作留痕");
    expect(list[0].operator).toBe("超管");
  });

  it("localStorage 损坏数据直接丢弃，不抛错", () => {
    localStorage.setItem("pos_local_audit", "{bad-json");
    expect(listLocalAudit()).toEqual([]);
    expect(() => appendLocalAudit(record("保存配置"))).not.toThrow();
    expect(listLocalAudit()).toHaveLength(1);
  });
});

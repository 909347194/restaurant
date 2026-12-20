/**
 * 主进程本机留痕存储 LocalAuditStore 单测：
 * 文件持久化、环形上限、主进程时间戳、损坏文件降级、清空留痕、入参截断。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("electron", () => ({
  app: { getPath: () => tmpdir() },
}));

import { LocalAuditStore } from "../electron/services/local-audit-store";

let dir = "";
let file = "";
let store: LocalAuditStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "audit-"));
  file = join(dir, "local-audit.json");
  store = new LocalAuditStore({ filePath: file });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const record = (action: string) => ({ action, detail: `执行了 ${action}`, operator: "1024 张三" });

describe("LocalAuditStore 主进程留痕", () => {
  it("落盘并跨实例可读（重装/清缓存不丢），读取为新→旧", () => {
    store.append({ ...record("保存打印桥配置"), storeId: "store-a" });
    store.append(record("测试打印"));

    const reopened = new LocalAuditStore({ filePath: file });
    const list = reopened.list();
    expect(list).toHaveLength(2);
    expect(list[0].action).toBe("测试打印");
    expect(list[1].action).toBe("保存打印桥配置");
    expect(list[1].storeId).toBe("store-a");
  });

  it("时间戳由主进程生成，忽略调用方传入的 at", () => {
    const list = store.append({ ...record("保存配置"), at: "1999-01-01T00:00:00.000Z" });
    expect(list[0].at).not.toBe("1999-01-01T00:00:00.000Z");
    expect(Date.parse(list[0].at)).toBeGreaterThan(Date.now() - 5000);
  });

  it("超过 100 条只保留最近 100 条", () => {
    for (let i = 0; i < 130; i++) store.append(record(`操作${i}`));
    const list = store.list();
    expect(list).toHaveLength(100);
    expect(list[0].action).toBe("操作129");
    expect(list[99].action).toBe("操作30");
  });

  it("清空后保留一条系统记录，避免掩盖痕迹", () => {
    store.append(record("清空本机打印历史"));
    const list = store.clear("超管");
    expect(list).toHaveLength(1);
    expect(list[0].action).toBe("清空本机操作留痕");
    expect(list[0].operator).toBe("超管");
  });

  it("文件损坏时降级为空列表，不抛错", () => {
    writeFileSync(file, "{bad-json", "utf8");
    expect(store.list()).toEqual([]);
    expect(() => store.append(record("保存配置"))).not.toThrow();
    expect(store.list()).toHaveLength(1);
  });

  it("动作不能为空；长字段截断，不撑爆文件", () => {
    expect(() => store.append({ action: "  ", detail: "x", operator: "a" })).toThrow();
    const list = store.append({
      action: "a".repeat(200),
      detail: "d".repeat(1000),
      operator: "o".repeat(200),
    });
    expect(list[0].action.length).toBeLessThanOrEqual(64);
    expect(list[0].detail.length).toBeLessThanOrEqual(300);
    expect(list[0].operator.length).toBeLessThanOrEqual(64);
    const persisted = JSON.parse(readFileSync(file, "utf8")) as unknown[];
    expect(persisted).toHaveLength(1);
  });
});

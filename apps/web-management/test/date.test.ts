import { describe, expect, it } from "vitest";

import {
  formatBeijingDateTime,
  formatBeijingTime,
  isoDate,
  parseBeijingInput,
  toBeijingInput,
} from "@/shared/utils/date";

/**
 * 管理端时间展示统一按 Asia/Shanghai：测试进程无论跑在哪个时区（CI 常为 UTC），
 * 同一 ISO 都必须渲染成北京挂钟时间，且跨日边界的归属日不能错。
 */
describe("web-management 北京时间格式化", () => {
  it("ISO → 北京挂钟 YYYY-MM-DD HH:mm（跨日边界正确）", () => {
    expect(formatBeijingDateTime("2026-12-21T16:30:05.000Z")).toBe("2026-12-22 00:30");
    expect(formatBeijingDateTime("2026-12-21T16:30:05.000Z", { withSeconds: true })).toBe(
      "2026-12-22 00:30:05",
    );
    expect(formatBeijingTime("2026-12-21T16:30:05.000Z")).toBe("00:30");
  });

  it("空值 / 非法时间返回占位符「—」，不抛错", () => {
    expect(formatBeijingDateTime(null)).toBe("—");
    expect(formatBeijingDateTime(undefined)).toBe("—");
    expect(formatBeijingDateTime("")).toBe("—");
    expect(formatBeijingDateTime("not-a-date")).toBe("—");
    expect(formatBeijingTime(null)).toBe("—");
  });

  it("datetime-local 输入值按北京挂钟双向换算（显式 +08:00，不猜浏览器时区）", () => {
    const iso = "2026-12-21T16:30:00.000Z";
    expect(toBeijingInput(iso)).toBe("2026-12-22T00:30");
    expect(parseBeijingInput("2026-12-22T00:30").toISOString()).toBe(iso);
    expect(toBeijingInput(null)).toBe("");
  });

  it("isoDate 按北京自然日切分", () => {
    expect(isoDate(new Date("2026-12-21T16:30:00.000Z"))).toBe("2026-12-22");
    expect(isoDate(new Date("2026-12-21T15:59:59.000Z"))).toBe("2026-12-21");
  });
});
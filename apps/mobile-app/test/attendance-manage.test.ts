import { describe, expect, it } from "vitest";
import type { AttendanceBoardRow, AttendanceRecord } from "@restaurant/shared";

import {
  formatClock,
  groupBoardRows,
  isValidHm,
  patchCapability,
  pendingStatusLabel,
  resolveManageRange,
  shiftRangeText,
  toStoreInstant,
  workedDurationText,
} from "@/src/modules/attendance/lib/attendance-manage";

function makeRecord(overrides: Partial<AttendanceRecord> = {}): AttendanceRecord {
  return {
    id: "rec-1",
    storeId: "store-1",
    storeName: "江汉路店",
    employeeId: "emp-1",
    workDate: "2026-12-20",
    scheduleShiftCode: "FULL",
    scheduleStartTime: "09:30",
    scheduleEndTime: "21:30",
    clockInAt: "2026-12-20T01:30:00.000Z",
    clockOutAt: "2026-12-20T13:05:00.000Z",
    clockInDistance: 12,
    clockInAccuracy: 8,
    clockOutDistance: 15,
    clockOutAccuracy: 9,
    status: "NORMAL",
    lateMinutes: 0,
    earlyLeaveMinutes: 0,
    geofenceRadiusM: 100,
    clockInSource: "APP",
    clockOutSource: "APP",
    patchedByName: null,
    patchedAt: null,
    patchReason: null,
    reviewedByName: null,
    reviewedAt: null,
    ...overrides,
  };
}

function makeRow(overrides: Partial<AttendanceBoardRow> = {}): AttendanceBoardRow {
  return {
    employeeId: "emp-1",
    employeeName: "张三",
    employeeNo: "A001",
    workDate: "2026-12-20",
    shiftCode: "FULL",
    scheduleStartTime: "09:30",
    scheduleEndTime: "21:30",
    status: "NORMAL",
    record: makeRecord(),
    ...overrides,
  };
}

describe("考勤管理区间快捷", () => {
  const now = new Date("2026-12-21T10:00:00+08:00");

  it("今天 = 当天的单日区间（按门店时区）", () => {
    expect(resolveManageRange("TODAY", now)).toEqual({ from: "2026-12-21", to: "2026-12-21" });
    expect(resolveManageRange("TODAY", new Date("2026-12-21T16:30:00.000Z"))).toEqual({
      from: "2026-12-22",
      to: "2026-12-22",
    });
  });

  it("近 7 天含今天", () => {
    expect(resolveManageRange("DAYS_7", now)).toEqual({ from: "2026-12-15", to: "2026-12-21" });
  });

  it("近 14 天含今天", () => {
    expect(resolveManageRange("DAYS_14", now)).toEqual({ from: "2026-12-08", to: "2026-12-21" });
  });

  it("本月 / 上月按自然月", () => {
    expect(resolveManageRange("THIS_MONTH", now)).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(resolveManageRange("LAST_MONTH", now)).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
  });

  it("一月时上月跨年", () => {
    expect(resolveManageRange("LAST_MONTH", new Date("2027-01-05T09:00:00+08:00"))).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });

  it("按门店时区（Asia/Shanghai）算今天：UTC 16:30 已是次日 00:30", () => {
    expect(resolveManageRange("DAYS_7", new Date("2026-12-21T16:30:00.000Z"))).toEqual({
      from: "2026-12-16",
      to: "2026-12-22",
    });
  });
});

describe("补卡时间换算", () => {
  it("HH:mm 校验", () => {
    expect(isValidHm("09:30")).toBe(true);
    expect(isValidHm("00:00")).toBe(true);
    expect(isValidHm("23:59")).toBe(true);
    expect(isValidHm("24:00")).toBe(false);
    expect(isValidHm("9:30")).toBe(false);
    expect(isValidHm("09:30:00")).toBe(false);
    expect(isValidHm("")).toBe(false);
  });

  it("门店日历日 + HH:mm → 带时区的 ISO（按 +08:00 换算）", () => {
    expect(toStoreInstant("2026-12-20", "09:30")).toBe("2026-12-20T01:30:00.000Z");
    expect(toStoreInstant("2026-12-20", "21:30")).toBe("2026-12-20T13:30:00.000Z");
  });

  it("格式不对或不存在的日期返回 null", () => {
    expect(toStoreInstant("2026-12-20", "24:00")).toBeNull();
    expect(toStoreInstant("2026-02-31", "09:00")).toBeNull();
    expect(toStoreInstant("2026-12-20", "9:00")).toBeNull();
  });

  it("ISO 时间按门店时区显示 HH:mm", () => {
    expect(formatClock("2026-12-20T01:30:00.000Z")).toBe("09:30");
    expect(formatClock("2026-12-20T13:05:00.000Z")).toBe("21:05");
    expect(formatClock(null)).toBe("—");
    expect(formatClock("")).toBe("—");
    expect(formatClock("not-a-date")).toBe("—");
  });
});

describe("工时文案", () => {
  it("分钟 / 整小时 / 小时+分", () => {
    expect(workedDurationText(0)).toBe("0 分钟");
    expect(workedDurationText(45)).toBe("45 分钟");
    expect(workedDurationText(420)).toBe("7 小时");
    expect(workedDurationText(1420)).toBe("23 小时 40 分");
  });
});

describe("补卡资格", () => {
  const today = "2026-12-21";

  it("未来日期不能补卡", () => {
    expect(
      patchCapability(makeRow({ workDate: "2026-12-22", status: null, record: null }), today),
    ).toBeNull();
  });

  it("整天没记录 → BOTH（含今天）", () => {
    expect(patchCapability(makeRow({ record: null }), today)).toBe("BOTH");
    expect(patchCapability(makeRow({ workDate: "2026-12-21", record: null }), today)).toBe("BOTH");
  });

  it("只有上班卡 → 补下班卡；只有下班卡 → 补上班卡", () => {
    expect(
      patchCapability(
        makeRow({ record: makeRecord({ clockOutAt: null, clockOutSource: null }) }),
        today,
      ),
    ).toBe("CLOCK_OUT");
    expect(
      patchCapability(
        makeRow({ record: makeRecord({ clockInAt: null, clockInSource: "MANUAL" }) }),
        today,
      ),
    ).toBe("CLOCK_IN");
  });

  it("两张卡都齐了不能再补", () => {
    expect(patchCapability(makeRow(), today)).toBeNull();
  });
});

describe("看板分组与班次文案", () => {
  const today = "2026-12-21";

  it("按员工分组并保持员工先后顺序，组内按日期升序", () => {
    const rows = [
      makeRow({ employeeId: "emp-2", employeeName: "李四", workDate: "2026-12-20" }),
      makeRow({ employeeId: "emp-1", employeeName: "张三", workDate: "2026-12-20" }),
      makeRow({ employeeId: "emp-2", employeeName: "李四", workDate: "2026-12-19" }),
    ];
    const groups = groupBoardRows(rows);
    expect(groups.map((g) => g.employeeId)).toEqual(["emp-2", "emp-1"]);
    expect(groups[0]?.rows.map((r) => r.workDate)).toEqual(["2026-12-19", "2026-12-20"]);
    expect(groups[1]?.rows).toHaveLength(1);
  });

  it("班次区间文案", () => {
    expect(shiftRangeText(makeRow())).toBe("上班 · 09:30–21:30");
    expect(
      shiftRangeText(
        makeRow({ shiftCode: "REST_FULL", scheduleStartTime: null, scheduleEndTime: null }),
      ),
    ).toBe("休息（全天）");
    expect(
      shiftRangeText(
        makeRow({
          shiftCode: "REST_AM",
          scheduleStartTime: "16:30:00",
          scheduleEndTime: "21:30:00",
        }),
      ),
    ).toBe("休上午 · 16:30–21:30");
    expect(
      shiftRangeText(makeRow({ shiftCode: null, scheduleStartTime: null, scheduleEndTime: null })),
    ).toBe("默认上班");
  });

  it("无记录格子的胶囊文案：休息 / 待出勤 / 待打卡", () => {
    expect(
      pendingStatusLabel(
        makeRow({
          shiftCode: "REST_FULL",
          status: null,
          record: null,
          scheduleStartTime: null,
          scheduleEndTime: null,
        }),
        today,
      ),
    ).toBe("休息");
    expect(
      pendingStatusLabel(makeRow({ workDate: "2026-12-23", status: null, record: null }), today),
    ).toBe("待出勤");
    expect(
      pendingStatusLabel(makeRow({ workDate: "2026-12-21", status: null, record: null }), today),
    ).toBe("待打卡");
    expect(
      pendingStatusLabel(
        makeRow({ workDate: "2026-12-19", shiftCode: "REST_PM", status: null, record: null }),
        today,
      ),
    ).toBe("—");
  });
});

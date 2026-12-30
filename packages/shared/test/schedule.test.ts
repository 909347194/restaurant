import { describe, expect, it } from "vitest";

import {
  isRestShiftCode,
  normalizeScheduleShiftCode,
  resolveEffectiveSchedule,
} from "../src/logic/schedule.js";

describe("排班生效口径（默认全员上班）", () => {
  it("没有排班行 / 历史 FULL 行 / 未知值 → 默认全天上班 09:30–21:30", () => {
    for (const row of [
      null,
      undefined,
      { shiftCode: null },
      { shiftCode: "FULL" },
      { shiftCode: "UNKNOWN" },
    ]) {
      expect(normalizeScheduleShiftCode(row?.shiftCode)).toBe("FULL");
      expect(resolveEffectiveSchedule(row)).toEqual({
        shiftCode: "FULL",
        startTime: "09:30",
        endTime: "21:30",
        note: null,
      });
    }
    expect(isRestShiftCode("FULL")).toBe(false);
    expect(isRestShiftCode("REST_AM")).toBe(true);
  });

  it("历史 FULL 行保留自定义起止快照", () => {
    expect(
      resolveEffectiveSchedule({ shiftCode: "FULL", startTime: "10:00", endTime: "20:00" }),
    ).toEqual({
      shiftCode: "FULL",
      startTime: "10:00",
      endTime: "20:00",
      note: null,
    });
  });

  it("休息行按休息粒度覆盖默认：休上午只上下午段，休下午只上上午段，休全天无时间", () => {
    expect(resolveEffectiveSchedule({ shiftCode: "REST_AM" })).toEqual({
      shiftCode: "REST_AM",
      startTime: "16:30",
      endTime: "21:30",
      note: null,
    });
    expect(resolveEffectiveSchedule({ shiftCode: "REST_PM", note: "调休" })).toEqual({
      shiftCode: "REST_PM",
      startTime: "09:30",
      endTime: "14:00",
      note: "调休",
    });
    expect(resolveEffectiveSchedule({ shiftCode: "REST_FULL" })).toEqual({
      shiftCode: "REST_FULL",
      startTime: null,
      endTime: null,
      note: null,
    });
  });
});

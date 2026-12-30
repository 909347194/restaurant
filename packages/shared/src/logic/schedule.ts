import {
  DEFAULT_SCHEDULE_SHIFT_CODE,
  SCHEDULE_SHIFT_TEMPLATES,
  type ScheduleShiftCode,
} from "../constants/schedule.js";

export interface ScheduleLike {
  shiftCode?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  note?: string | null;
}

export interface EffectiveSchedule {
  shiftCode: ScheduleShiftCode;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
}

/** 是否为需要显式落库的「休息」安排 */
export function isRestShiftCode(code: string | null | undefined): code is "REST_AM" | "REST_PM" | "REST_FULL" {
  return code === "REST_AM" || code === "REST_PM" || code === "REST_FULL";
}

/**
 * 归一化班次码：没有排班行 / 历史 FULL 行 / 未知值 → 默认 FULL（全天上班）。
 * 休息安排保持原样。
 */
export function normalizeScheduleShiftCode(code: string | null | undefined): ScheduleShiftCode {
  return isRestShiftCode(code) ? code : DEFAULT_SCHEDULE_SHIFT_CODE;
}

/**
 * 解析某员工某天的**生效排班**：
 * - 无排班行（或历史 FULL 行）→ 默认全天上班 09:30–21:30；
 * - 休息行 → 原班次；半天休保留行内快照时间（无快照则回落到模板时间）；
 * - 历史 FULL 行若带自定义起止时间，则保留该快照（兼容历史缓存/测试数据）。
 */
export function resolveEffectiveSchedule(row?: ScheduleLike | null): EffectiveSchedule {
  if (!row || !isRestShiftCode(row.shiftCode)) {
    const template = SCHEDULE_SHIFT_TEMPLATES[DEFAULT_SCHEDULE_SHIFT_CODE]!;
    return {
      shiftCode: DEFAULT_SCHEDULE_SHIFT_CODE,
      startTime: row?.startTime ?? template.startTime,
      endTime: row?.endTime ?? template.endTime,
      note: row?.note ?? null,
    };
  }
  if (row.shiftCode === "REST_FULL") {
    return { shiftCode: "REST_FULL", startTime: null, endTime: null, note: row.note ?? null };
  }
  const template = SCHEDULE_SHIFT_TEMPLATES[row.shiftCode]!;
  return {
    shiftCode: row.shiftCode,
    startTime: row.startTime ?? template.startTime,
    endTime: row.endTime ?? template.endTime,
    note: row.note ?? null,
  };
}

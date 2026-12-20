import {
  SCHEDULE_SHIFT_LABELS,
  SCHEDULE_SHIFT_SHORT_LABELS,
  type ScheduleShiftCode,
} from "@restaurant/shared";

/**
 * 班次视觉口径（日历格子 / 图例 / 详情卡共用一处，避免三个地方各写一套颜色）。
 * 只用语义色（primary 绿 / info 蓝 / warning 橙 / muted 灰），跟随亮暗色自动切换。
 */
export interface ShiftStyle {
  /** 详情卡/图例的胶囊底色 + 文字色 */
  chip: string;
  /** 日历格子里短标（早/中/晚/休）的文字色 */
  marker: string;
  /** 日历格子选中/有班次的淡底 */
  tint: string;
  /** 原生色值（点状图例等不便用类名处） */
  hex: string;
}

export const SHIFT_STYLES: Record<ScheduleShiftCode, ShiftStyle> = {
  MORNING: {
    chip: "bg-secondary text-primary",
    marker: "text-primary",
    tint: "bg-secondary",
    hex: "#089151",
  },
  MIDDLE: {
    chip: "bg-info/10 text-info",
    marker: "text-info",
    tint: "bg-info/10",
    hex: "#2563EB",
  },
  EVENING: {
    chip: "bg-warning/10 text-warning",
    marker: "text-warning",
    tint: "bg-warning/10",
    hex: "#C76005",
  },
  REST: {
    chip: "bg-muted text-muted-foreground",
    marker: "text-muted-foreground",
    tint: "bg-muted",
    hex: "#8A94A3",
  },
};

/** 所有可选班次（排班管理页段选顺序：早 / 中 / 晚 / 休） */
export const SHIFT_OPTIONS: readonly ScheduleShiftCode[] = ["MORNING", "MIDDLE", "EVENING", "REST"];

export function shiftLabel(code: ScheduleShiftCode): string {
  return SCHEDULE_SHIFT_LABELS[code];
}

export function shiftShortLabel(code: ScheduleShiftCode): string {
  return SCHEDULE_SHIFT_SHORT_LABELS[code];
}

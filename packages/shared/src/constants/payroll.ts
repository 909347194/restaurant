/**
 * 工资条口径（员工 App「考勤 → 工资」列 + 后端 payroll 模块共用）。
 *
 * 业务规则（用户 2026-12-21 确认）：
 * - 工资条按「月」出，一条工资单 = 一名员工一个月；员工端**只读本人**，不能改、不能替他人查；
 * - 金额只展示到元分（NUMERIC(12,2)），由财务在管理端核算后发布；
 * - 工资单 = 应发项（EARNING，正数累加）+ 扣款项（DEDUCTION，正数累减），
 *   实发 net = Σ应发 − Σ扣款，由服务端算好下发，客户端不自行加减（避免四舍五入口径漂移）；
 * - 状态三态：核算中 DRAFT / 待发放 CONFIRMED / 已发放 PAID；只有 PAID 才带发放时间。
 */

/** 工资单状态（顺序即业务流转：核算中 → 待发放 → 已发放） */
export const PAYROLL_STATEMENT_STATUSES = ["DRAFT", "CONFIRMED", "PAID"] as const;
export type PayrollStatementStatus = (typeof PAYROLL_STATEMENT_STATUSES)[number];

export const PAYROLL_STATUS_LABELS: Record<PayrollStatementStatus, string> = {
  DRAFT: "核算中",
  CONFIRMED: "待发放",
  PAID: "已发放",
};

/** 明细项方向：应发 / 扣款 */
export const PAYROLL_ITEM_KINDS = ["EARNING", "DEDUCTION"] as const;
export type PayrollItemKind = (typeof PAYROLL_ITEM_KINDS)[number];

export const PAYROLL_ITEM_KIND_LABELS: Record<PayrollItemKind, string> = {
  EARNING: "应发",
  DEDUCTION: "扣款",
};

/**
 * 明细科目：前端分组标题与图标由 kind 决定，`label` 是会计科目中文名。
 * 新增科目只在这里加一行，App 与后端同时生效（不在两端各自硬编码中文）。
 */
export const PAYROLL_ITEM_CATEGORIES = {
  BASE: { kind: "EARNING", label: "基本工资" },
  POSITION: { kind: "EARNING", label: "岗位工资" },
  OVERTIME: { kind: "EARNING", label: "加班费" },
  BONUS: { kind: "EARNING", label: "奖金" },
  MEAL: { kind: "EARNING", label: "餐补" },
  OTHER_EARNING: { kind: "EARNING", label: "其他应发" },
  SOCIAL_INSURANCE: { kind: "DEDUCTION", label: "社保个人部分" },
  HOUSING_FUND: { kind: "DEDUCTION", label: "公积金个人部分" },
  TAX: { kind: "DEDUCTION", label: "个人所得税" },
  ATTENDANCE: { kind: "DEDUCTION", label: "考勤扣款" },
  OTHER_DEDUCTION: { kind: "DEDUCTION", label: "其他扣款" },
} as const satisfies Record<string, { kind: PayrollItemKind; label: string }>;

export type PayrollItemCategory = keyof typeof PAYROLL_ITEM_CATEGORIES;

export const PAYROLL_ITEM_CATEGORY_CODES = Object.keys(
  PAYROLL_ITEM_CATEGORIES,
) as PayrollItemCategory[];

/** 月份字符串 YYYY-MM（东八区自然月，工资单归属月） */
export const PAYROLL_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 「我的工资」默认展示的月份数（下拉可翻看的历史月上限） */
export const PAYROLL_MONTH_HISTORY_LIMIT = 12;

/** 工资条备注最大长度（如「含 11 月加班费」） */
export const PAYROLL_NOTE_MAX = 120;

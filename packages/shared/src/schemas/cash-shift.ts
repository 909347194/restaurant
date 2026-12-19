import { z } from "zod";
import { CASH_SHIFT_CHANNELS } from "../constants/cash-shift.js";

/** 时间戳校验：接受 ISO 8601 字符串（含时区），必须是真实时间 */
const isoDateTimeSchema = z
  .string()
  .min(1, "时间不能为空")
  .refine((value) => !Number.isNaN(Date.parse(value)), "时间格式不正确");

/** 单渠道汇总行（交班快照）：笔数 / 收款金额 / 找零金额 */
export const cashShiftChannelSchema = z.object({
  channel: z.enum(CASH_SHIFT_CHANNELS),
  count: z.number().int(),
  amount: z.number(),
  changeAmount: z.number(),
});
export type CashShiftChannelSummary = z.infer<typeof cashShiftChannelSchema>;

/** 交班记录输出（服务端算渠道汇总与长短款） */
export const cashShiftReportSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  cashierId: z.string(),
  cashierName: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
  /** 应收现金 = 渠道汇总中现金笔自动算 */
  cashExpected: z.number(),
  /** 备用金（手输） */
  cashFloat: z.number(),
  /** 实收现金（手输盘点） */
  cashCounted: z.number(),
  /** 长短款 = 实收 - 备用金 - 应收（服务端算） */
  cashDiff: z.number(),
  channelSummary: z.array(cashShiftChannelSchema),
  remark: z.string().nullable(),
  createdAt: z.string(),
});
export type CashShiftReport = z.infer<typeof cashShiftReportSchema>;

/** 交班入参：时间段 + 备用金 + 实收现金；渠道汇总与长短款由服务端算，不接受前端传入 */
export const createCashShiftSchema = z
  .object({
    storeId: z.string().uuid("门店 ID 须为 UUID"),
    startedAt: isoDateTimeSchema,
    endedAt: isoDateTimeSchema,
    cashFloat: z.number().min(0, "备用金不能为负").max(999999.99, "备用金超出上限"),
    cashCounted: z.number().min(0, "实收现金不能为负").max(999999.99, "实收现金超出上限"),
    remark: z.string().trim().max(200, "备注最多 200 字").optional(),
  })
  .refine((v) => Date.parse(v.startedAt) <= Date.parse(v.endedAt), {
    message: "结束时间不能早于开始时间",
    path: ["endedAt"],
  });
export type CreateCashShiftInput = z.infer<typeof createCashShiftSchema>;

/** 交班记录查询：门店 + 时间区间 */
export const listCashShiftsQuerySchema = z
  .object({
    storeId: z.string().uuid("门店 ID 须为 UUID"),
    from: isoDateTimeSchema.optional(),
    to: isoDateTimeSchema.optional(),
  })
  .refine((v) => !v.from || !v.to || Date.parse(v.from) <= Date.parse(v.to), {
    message: "结束时间不能早于开始时间",
    path: ["to"],
  });
export type ListCashShiftsQuery = z.infer<typeof listCashShiftsQuerySchema>;

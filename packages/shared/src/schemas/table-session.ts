import { z } from "zod";
import {
  DINING_TABLE_STATUSES,
  TABLE_SESSION_PARTY_SIZE_MAX,
  TABLE_SESSION_PARTY_SIZE_MIN,
  TABLE_SESSION_SOURCES,
  TABLE_SESSION_STATUSES,
} from "../constants/table-session.js";
import { orderSchema } from "./order.js";

/** 桌台档案（后台配置，desktop 只读消费，D1） */
export const diningTableSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  name: z.string(),
  /** 区域/分区（大厅/包间/露台…），为空归入「未分区」 */
  zone: z.string().nullable(),
  capacity: z.number().int().positive(),
  status: z.enum(DINING_TABLE_STATUSES),
  sortOrder: z.number().int(),
  createdAt: z.string(),
});
export type DiningTable = z.infer<typeof diningTableSchema>;

/** 桌台档案新增（管理端配置；桌面端/扫码只读消费） */
export const createDiningTableSchema = z.object({
  name: z.string().trim().min(1, "桌台名称不能为空").max(32, "桌台名称最多 32 字"),
  zone: z.string().trim().max(32, "区域最多 32 字").optional(),
  capacity: z.number().int("座位数须为整数").min(1, "座位数至少 1").max(99, "座位数超出上限").default(4),
  status: z.enum(DINING_TABLE_STATUSES).default("ENABLED"),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});
export type CreateDiningTableInput = z.infer<typeof createDiningTableSchema>;

/** 桌台档案修改：至少一项；zone 传 null 表示清空区域 */
export const updateDiningTableSchema = z
  .object({
    name: z.string().trim().min(1, "桌台名称不能为空").max(32, "桌台名称最多 32 字").optional(),
    zone: z.string().trim().max(32, "区域最多 32 字").nullable().optional(),
    capacity: z.number().int("座位数须为整数").min(1, "座位数至少 1").max(99, "座位数超出上限").optional(),
    status: z.enum(DINING_TABLE_STATUSES).optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateDiningTableInput = z.infer<typeof updateDiningTableSchema>;

/** 开台入参：桌台 + 就餐人数（1–99）；同桌已有 OPEN 会话由后端返回 409 */
export const createTableSessionSchema = z.object({
  tableId: z.string().uuid("桌台 ID 须为 UUID"),
  partySize: z
    .number()
    .int("人数须为整数")
    .min(TABLE_SESSION_PARTY_SIZE_MIN, "人数至少 1 人")
    .max(TABLE_SESSION_PARTY_SIZE_MAX, "人数超出上限"),
  remark: z.string().trim().max(200).optional(),
});
export type CreateTableSessionInput = z.infer<typeof createTableSessionSchema>;

/** 换桌 / 改人数 / 改备注：至少一项；换桌时目标桌必须空闲 */
export const updateTableSessionSchema = z
  .object({
    tableId: z.string().uuid("桌台 ID 须为 UUID").optional(),
    partySize: z
      .number()
      .int("人数须为整数")
      .min(TABLE_SESSION_PARTY_SIZE_MIN)
      .max(TABLE_SESSION_PARTY_SIZE_MAX)
      .optional(),
    remark: z.string().trim().max(200).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "至少修改一项" });
export type UpdateTableSessionInput = z.infer<typeof updateTableSessionSchema>;

/** 并台入参：目标 OPEN 会话吸收本会话全部订单，本会话置 CLOSED */
export const mergeTableSessionSchema = z.object({
  targetSessionId: z.string().uuid("目标会话 ID 须为 UUID"),
});
export type MergeTableSessionInput = z.infer<typeof mergeTableSessionSchema>;

/**
 * 桌台会话输出：含订单聚合视图（订单数/总额/已收/未收），
 * 详情接口附带 orders（含行快照），列表接口可省略以控制体积。
 */
export const tableSessionSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  tableId: z.string(),
  tableName: z.string(),
  zone: z.string().nullable(),
  status: z.enum(TABLE_SESSION_STATUSES),
  partySize: z.number().int(),
  openedBy: z.string().nullable(),
  openedByName: z.string(),
  source: z.enum(TABLE_SESSION_SOURCES),
  openedAt: z.string(),
  settledAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  remark: z.string().nullable(),
  orderCount: z.number().int(),
  totalAmount: z.number(),
  paidAmount: z.number(),
  unpaidAmount: z.number(),
  unpaidCount: z.number().int(),
  orders: z.array(orderSchema).optional(),
});
export type TableSession = z.infer<typeof tableSessionSchema>;

/** 会话列表查询：门店 + 可选状态过滤（不传=全部状态） */
export const listTableSessionsQuerySchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  status: z.enum(TABLE_SESSION_STATUSES).optional(),
});
export type ListTableSessionsQuery = z.infer<typeof listTableSessionsQuerySchema>;

/** 扫码开台（P3 预留，D11）：桌码带 storeId + tableId + HMAC 签名，验签失败 403 */
export const qrOpenTableSessionSchema = z.object({
  storeId: z.string().uuid("门店 ID 须为 UUID"),
  tableId: z.string().uuid("桌台 ID 须为 UUID"),
  signature: z.string().min(1, "缺少桌码签名"),
  partySize: z
    .number()
    .int()
    .min(TABLE_SESSION_PARTY_SIZE_MIN)
    .max(TABLE_SESSION_PARTY_SIZE_MAX)
    .optional(),
});
export type QrOpenTableSessionInput = z.infer<typeof qrOpenTableSessionSchema>;

/** 扫码开台结果：created=false 表示同桌已有 OPEN 会话，直接进入既有会话 */
export const qrOpenTableSessionResultSchema = z.object({
  session: tableSessionSchema,
  created: z.boolean(),
});
export type QrOpenTableSessionResult = z.infer<typeof qrOpenTableSessionResultSchema>;

/**
 * 桌码发放结果（管理端配置台台页展示，打印/贴桌用）：
 * 二维码内容约定为 https://<customer-host>/scan?storeId=..&tableId=..&sig=.. ，
 * 这里只回传组成与签名，前端自行拼成二维码/链接（不存 URL 配置，避免环境漂移）。
 */
export const tableQrCodeSchema = z.object({
  storeId: z.string(),
  tableId: z.string(),
  tableName: z.string(),
  signature: z.string(),
  /** 顾客端扫码入口相对路径（带参数），前端按自己部署的域名拼绝对地址 */
  scanPath: z.string(),
  /** 二维码待编码内容（纯文本：扫码链接），前端用二维码组件渲染成图片打印贴桌 */
  qrContent: z.string(),
  /** 桌码签发时间（重新发码/轮换密钥后旧码失效） */
  issuedAt: z.string(),
});
export type TableQrCode = z.infer<typeof tableQrCodeSchema>;

/**
 * API 协议类型：统一响应结构（全链路唯一口径）。
 * 成功 → data 有值、message 为空；失败 → data 为空、message 承载可读错误。
 * 不设 details；字段级校验错误并入 message。
 */

/** 统一响应信封 */
export interface ApiResponse<T> {
  code: number;
  data: T | null;
  message: string;
}

/** 分页数据体（放在 data 里） */
export interface PageData<T> {
  list: T[];
  total: number;
}

/** 分页查询参数（query string 传 "1" => 由 schema 转成 number） */
export interface PageQuery {
  page: number;
  pageSize: number;
}

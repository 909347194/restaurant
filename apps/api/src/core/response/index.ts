/**
 * 统一响应结构（全链路唯一口径，类型与错误码来自 @restaurant/shared）：
 * 成功 → data 有值、message 为空；失败 → data 为空、message 承载可读错误信息。
 * 不设 details 字段；字段级校验错误并入 message。
 */
import type { Request, Response } from "express";
import { ERROR_CODES, SUCCESS_CODE, type ApiResponse, type PageData } from "@restaurant/shared";

export function success<T>(res: Response, data: T, status = 200): Response {
  const body: ApiResponse<T> = { code: SUCCESS_CODE, data, message: "" };
  return res.status(status).json(body);
}

export function page<T>(res: Response, list: T[], total: number, status = 200): Response {
  const body: ApiResponse<PageData<T>> = { code: SUCCESS_CODE, data: { list, total }, message: "" };
  return res.status(status).json(body);
}

export function fail(res: Response, code: number, message: string, status = 400): Response {
  const body: ApiResponse<null> = { code, data: null, message };
  return res.status(status).json(body);
}

/** 404 兜底（放在错误中间件之前） */
export function notFound(_req: Request, res: Response): Response {
  return fail(res, ERROR_CODES.NOT_FOUND, "接口不存在", 404);
}

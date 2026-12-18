/**
 * 统一响应结构（全链路唯一口径）：
 * 成功 → data 有值、message 为空；失败 → data 为空、message 承载可读错误信息。
 * 不设 details 字段；字段级校验错误并入 message。
 */
import type { Request, Response } from "express";

export function success<T>(res: Response, data: T, status = 200): Response {
  return res.status(status).json({ code: 0, data, message: "" });
}

export function page<T>(res: Response, list: T[], total: number, status = 200): Response {
  return res.status(status).json({ code: 0, data: { list, total }, message: "" });
}

export function fail(res: Response, code: number, message: string, status = 400): Response {
  return res.status(status).json({ code, data: null, message });
}

/** 404 兜底（放在错误中间件之前） */
export function notFound(_req: Request, res: Response): Response {
  return fail(res, 404, "接口不存在", 404);
}

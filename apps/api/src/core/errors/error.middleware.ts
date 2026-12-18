/**
 * 全局错误中间件：永远挂最后。
 * 生产环境只返回通用信息，错误堆栈只写日志不回客户端（后端规范 4/9 节）。
 */
import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { ERROR_CODES } from "@restaurant/shared";
import { pinoLogger } from "../middleware/logger.js";
import { BusinessError } from "./business.error.js";

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof BusinessError) {
    res.status(err.httpStatus).json({ code: err.bizCode, data: null, message: err.bizMessage });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      code: ERROR_CODES.VALIDATION_FAILED,
      data: null,
      message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    });
    return;
  }
  pinoLogger.error({ err }, "unhandled error");
  const message = process.env.NODE_ENV === "production" ? "服务异常，请稍后再试" : String(err);
  res.status(500).json({ code: ERROR_CODES.INTERNAL_ERROR, data: null, message });
};

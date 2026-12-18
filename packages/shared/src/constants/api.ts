/**
 * API 协议常量：前后端唯一口径，改协议只改这里。
 */

/** API 路径前缀大版本号（原生 APP 发版慢，版本兼容从 v1 立规矩） */
export const API_VERSION = "v1";

/** 统一响应成功业务码（成功时 data 有值、message 为空） */
export const SUCCESS_CODE = 0;

/**
 * 业务错误码（与 HTTP 状态码分离）：
 * - HTTP 状态码表达传输/语义层结果（400/401/403/404/500）
 * - 业务码表达具体业务分支，客户端按 code 处理特殊逻辑
 */
export const ERROR_CODES = {
  /** 参数校验失败（HTTP 400），字段级错误并入 message */
  VALIDATION_FAILED: 40001,
  /** 未登录 / 令牌无效（HTTP 401） */
  UNAUTHORIZED: 40100,
  /** 登录已过期，需刷新或重新登录（HTTP 401） */
  TOKEN_EXPIRED: 40101,
  /** 刷新令牌无效，必须重新登录（HTTP 401） */
  REFRESH_TOKEN_INVALID: 40102,
  /** 无权限（HTTP 403） */
  FORBIDDEN: 40300,
  /** 首次登录或重置后尚未修改初始密码，禁止调用业务接口（HTTP 403） */
  PASSWORD_CHANGE_REQUIRED: 40301,
  /** 登录尝试过于频繁（HTTP 429） */
  RATE_LIMITED: 42900,
  /** 资源不存在（HTTP 404） */
  NOT_FOUND: 404,
  /** 资源冲突（如手机号已占用）（HTTP 409） */
  CONFLICT: 40900,
  /** 服务内部异常（HTTP 500），生产不回堆栈 */
  INTERNAL_ERROR: 50000,
} as const;
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

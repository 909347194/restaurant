import { ERROR_CODES } from "@restaurant/shared";

/**
 * 客户端唯一的错误模型。
 *
 * 与后端的对应关系（《后端工程规范》）：HTTP 状态码表达传输/语义层结果，
 * 业务码（ERROR_CODES）表达业务分支。这里两者都保留：
 * - status 决定要不要重试、要不要跳登录；
 * - code 决定文案与分支（例如 PASSWORD_CHANGE_REQUIRED 强制跳改密）。
 *
 * transient 是「能不能重试」的唯一判据，禁止在业务层自己拼 5xx 判断。
 */
export class ApiError extends Error {
  readonly code: number;
  readonly status: number;
  readonly transient: boolean;

  constructor(
    message: string,
    options: { code?: number; status?: number; transient?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ApiError";
    this.code = options.code ?? ERROR_CODES.INTERNAL_ERROR;
    this.status = options.status ?? 500;
    this.transient = options.transient ?? isTransientStatus(this.status);
  }

  get isUnauthorized(): boolean {
    return (
      this.status === 401 ||
      this.code === ERROR_CODES.UNAUTHORIZED ||
      this.code === ERROR_CODES.TOKEN_EXPIRED
    );
  }

  /** 首登/重置后必须改密：这是唯一允许「已登录但拦业务」的分支 */
  get requiresPasswordChange(): boolean {
    return this.code === ERROR_CODES.PASSWORD_CHANGE_REQUIRED;
  }
}

/** 传输层失败、限流、服务端异常可重试；4xx 业务拒绝重试只会放大错误 */
export function isTransientStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

interface AxiosLikeError {
  isAxiosError?: boolean;
  code?: string;
  message?: string;
  response?: { status?: number; data?: unknown };
}

/** 把 axios 的各类失败（超时/断网/HTTP 错误）归一成 ApiError */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;

  const candidate = error as AxiosLikeError | null;
  if (candidate?.isAxiosError) {
    const status = candidate.response?.status ?? 0;
    const payload = candidate.response?.data as { message?: unknown; code?: unknown } | undefined;
    const message =
      typeof payload?.message === "string" && payload.message.trim()
        ? payload.message
        : status === 0
          ? "网络异常，请检查网络后重试"
          : `请求失败（HTTP ${status}）`;
    const code = typeof payload?.code === "number" ? payload.code : undefined;
    return new ApiError(message, { status, code, cause: error });
  }

  if (error instanceof Error) {
    return new ApiError(error.message, { status: 0, transient: true, cause: error });
  }
  return new ApiError("未知错误", { status: 0, transient: true, cause: error });
}

/** 业务码 → 员工可读文案（后端 message 更具体时优先用后端 message） */
const FALLBACK_MESSAGES: Record<number, string> = {
  [ERROR_CODES.VALIDATION_FAILED]: "填写内容有误，请检查后重试",
  [ERROR_CODES.UNAUTHORIZED]: "登录已失效，请重新登录",
  [ERROR_CODES.TOKEN_EXPIRED]: "登录已过期，请重新登录",
  [ERROR_CODES.FORBIDDEN]: "当前账号没有该操作权限",
  [ERROR_CODES.PASSWORD_CHANGE_REQUIRED]: "请先修改初始密码",
  [ERROR_CODES.RATE_LIMITED]: "操作过于频繁，请稍后再试",
  [ERROR_CODES.NOT_FOUND]: "数据不存在或已被删除",
  [ERROR_CODES.CONFLICT]: "操作冲突，请刷新后重试",
  [ERROR_CODES.INTERNAL_ERROR]: "服务异常，请稍后重试",
};

export function readableMessage(error: unknown): string {
  const apiError = toApiError(error);
  if (apiError.message && apiError.message.trim()) return apiError.message;
  return FALLBACK_MESSAGES[apiError.code] ?? "操作失败，请稍后重试";
}

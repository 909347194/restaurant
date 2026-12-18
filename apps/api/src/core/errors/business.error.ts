/**
 * 业务错误：controller/service 只管抛错，不写 try-catch；
 * 全局错误中间件统一转成 { code, data: null, message }。
 */
export class BusinessError extends Error {
  constructor(
    public readonly bizCode: number,
    public readonly bizMessage: string,
    public readonly httpStatus = 400,
  ) {
    super(bizMessage);
    this.name = "BusinessError";
  }
}

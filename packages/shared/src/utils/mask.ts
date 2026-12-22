/**
 * 隐私字段脱敏（前后端同一份规则）：
 * - 后端列表接口用它们生成脱敏摘要（不返明文）；
 * - 前端发薪名册用它们默认打码展示、点「显示完整信息」再切明文。
 *
 * 规则：保留头尾若干位、中间逐位打星；值过短（保留位已覆盖全文）整体打星，
 * 宁可多打星也不泄露原串片段。
 */

/** 保留头 keepStart 位、尾 keepEnd 位，中间替换为等长 `*`；过短值整体打星 */
export function maskMiddle(value: string, keepStart: number, keepEnd: number): string {
  if (value.length === 0) return "";
  if (value.length <= keepStart + keepEnd) return "*".repeat(value.length);
  return (
    value.slice(0, keepStart) +
    "*".repeat(value.length - keepStart - keepEnd) +
    value.slice(value.length - keepEnd)
  );
}

/** 手机号：138****5678 */
export function maskPhone(value: string): string {
  return maskMiddle(value, 3, 4);
}

/** 银行卡号：6222********7890 */
export function maskBankCardNo(value: string): string {
  return maskMiddle(value, 4, 4);
}

/** 身份证号：110***********1234 */
export function maskIdCardNo(value: string): string {
  return maskMiddle(value, 3, 4);
}

/** 微信号：w*******12 */
export function maskWechat(value: string): string {
  return maskMiddle(value, 1, 2);
}

/** 电子邮箱：z***@example.com（域名保留，便于辨认；本地部分只留首字符） */
export function maskEmail(value: string): string {
  const at = value.lastIndexOf("@");
  if (at <= 0) return maskMiddle(value, 1, 0);
  const local = value.slice(0, at);
  return `${local.slice(0, 1)}***@${value.slice(at + 1)}`;
}

/** 空值友好的脱敏包装：null/undefined 保持 null，非空才套 mask 函数 */
export function maskNullable(
  value: string | null | undefined,
  masker: (value: string) => string,
): string | null {
  return value === null || value === undefined || value === "" ? null : masker(value);
}

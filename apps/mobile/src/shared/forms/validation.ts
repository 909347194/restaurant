import type { ZodError } from "zod";

/**
 * 把 Zod 校验结果压成「字段 → 首条错误」。
 *
 * 刻意只留首条：移动端表单一行放不下多条错误文案，且同一字段的多条规则
 * （必填/格式/长度）用户一次只能修一个，显示首条反而更清楚。
 */
export function pickFieldErrors(error: ZodError): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key !== "string" || result[key]) continue;
    result[key] = issue.message;
  }
  return result;
}

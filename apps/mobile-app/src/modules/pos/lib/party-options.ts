import { TABLE_SESSION_QUICK_PARTY_SIZES } from "@restaurant/shared";

/**
 * 开台人数快捷档位（App 里「选桌开台」与「门店现场开台」共用同一份口径）。
 *
 * - 基础档位 = shared 常量 `TABLE_SESSION_QUICK_PARTY_SIZES`（1–12，与收银台一致）；
 * - 桌容量超过 12 时补上「桌容量」这一档，大桌也能一键选到整桌人数。
 * 以前选桌浮层自己写死了 `[1,2,3,4,5,6,8,10]`（少 7/9/11/12、不认桌容量），
 * 和门店现场的开台表单不是一套档位——同一个「开台」在两个入口能选的人数不一样，现统一到这里。
 */
export function openTablePartyOptions(capacity?: number | null): number[] {
  const options: number[] = [...TABLE_SESSION_QUICK_PARTY_SIZES];
  const maxQuick = TABLE_SESSION_QUICK_PARTY_SIZES[TABLE_SESSION_QUICK_PARTY_SIZES.length - 1]!;
  if (typeof capacity === "number" && capacity > maxQuick && !options.includes(capacity)) {
    options.push(capacity);
  }
  return options;
}

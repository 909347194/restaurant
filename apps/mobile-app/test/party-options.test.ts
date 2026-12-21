import { describe, expect, it } from "vitest";
import { TABLE_SESSION_QUICK_PARTY_SIZES } from "@restaurant/shared";

import { openTablePartyOptions } from "@/src/modules/pos/lib/party-options";

describe("开台人数快捷档位（选桌开台 / 门店现场开台共用）", () => {
  it("基础档位与 shared 常量一致（1–12），不再是自己写死的那 8 档", () => {
    const options = openTablePartyOptions();
    expect(options).toEqual([...TABLE_SESSION_QUICK_PARTY_SIZES]);
    expect(options).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("桌容量超过 12 时补上「桌容量」这一档；不超过 12 不补", () => {
    expect(openTablePartyOptions(16)).toEqual([...TABLE_SESSION_QUICK_PARTY_SIZES, 16]);
    expect(openTablePartyOptions(12)).toEqual([...TABLE_SESSION_QUICK_PARTY_SIZES]);
    expect(openTablePartyOptions(4)).toEqual([...TABLE_SESSION_QUICK_PARTY_SIZES]);
    expect(openTablePartyOptions(20)).toEqual([...TABLE_SESSION_QUICK_PARTY_SIZES, 20]);
  });

  it("容量为空 / 0 时退回基础档位，且每次返回新数组（不污染 shared 常量）", () => {
    const options = openTablePartyOptions(null);
    options.push(99);
    expect(openTablePartyOptions(undefined)).toEqual([...TABLE_SESSION_QUICK_PARTY_SIZES]);
    expect(TABLE_SESSION_QUICK_PARTY_SIZES.includes(99 as never)).toBe(false);
  });
});

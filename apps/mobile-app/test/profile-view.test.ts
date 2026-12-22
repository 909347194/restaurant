import { describe, expect, it } from "vitest";

import {
  PROFILE_GENDER_TEXT,
  PROFILE_STATUS_TEXT,
  affiliationText,
  bankCardText,
  idCardText,
  plainText,
  roleText,
  salaryText,
} from "@/src/modules/profile/lib/profile-view";

describe("我的档案展示口径", () => {
  it("敏感字段默认打码，点显示后才出明文；空值统一「未填写」", () => {
    expect(idCardText("420106199001011234", false)).toBe("420***********1234");
    expect(idCardText("420106199001011234", true)).toBe("420106199001011234");
    expect(bankCardText("6222021234567890123", false)).toBe("6222***********0123");
    expect(bankCardText("6222021234567890123", true)).toBe("6222021234567890123");
    expect(idCardText(null, true)).toBe("未填写");
    expect(bankCardText("   ", false)).toBe("未填写");
    expect(salaryText(6000, false)).toBe("¥ ••••");
    expect(salaryText(6000, true)).toBe("¥6000.00");
  });

  it("归属：总部职能不绑定门店；无门店为未分配；门店账号显示店名", () => {
    expect(affiliationText({ roles: ["SUPER_ADMIN"], storeId: null }, null)).toBe(
      "总部职能（不绑定门店）",
    );
    expect(affiliationText({ roles: ["STAFF"], storeId: null }, null)).toBe("未分配门店");
    expect(affiliationText({ roles: ["STAFF"], storeId: "s1" }, "江汉路店")).toBe("江汉路店");
    expect(affiliationText({ roles: ["STAFF"], storeId: "s1" }, null)).toBe("—");
  });

  it("角色 / 性别 / 状态文案与普通文本兜底", () => {
    expect(roleText(["STORE_MANAGER", "MANAGER"])).toContain("店长");
    expect(roleText([])).toBe("—");
    expect(PROFILE_GENDER_TEXT.UNKNOWN).toBe("未填写");
    expect(PROFILE_STATUS_TEXT.ACTIVE).toBe("在职");
    expect(plainText("")).toBe("未填写");
    expect(plainText("江汉路 1 号")).toBe("江汉路 1 号");
  });
});

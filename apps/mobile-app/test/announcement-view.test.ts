import { describe, expect, it } from "vitest";

import {
  canRevokeAnnouncement,
  formatMoment,
  formatWindow,
  pickNewAnnouncementIds,
  resolvePublishWindow,
  scopeText,
  signatureText,
} from "@/src/modules/announcement/lib/view";

/**
 * 公告展示纯函数（署名 / 范围 / 时间 / 发布窗口 / 可撤回判定）。
 * 口径：署名 = 姓名 · 身份快照；范围 ALL=全部门店、STORES=门店名列表；可撤回 = 展示中 / 未开始。
 */
describe("公告署名与范围文案", () => {
  it("signatureText：姓名 · 身份快照；缺名回落「管理后台」", () => {
    expect(signatureText({ createdByName: "王强", createdByTitle: "武汉光谷店 · 店长" })).toBe(
      "王强 · 武汉光谷店 · 店长",
    );
    expect(signatureText({ createdByName: "张三", createdByTitle: "总部 · 超级管理员" })).toBe(
      "张三 · 总部 · 超级管理员",
    );
    expect(signatureText({ createdByName: "", createdByTitle: "" })).toBe("管理后台");
  });

  it("scopeText：ALL → 全部门店；STORES → 名单，超过 3 家折叠", () => {
    expect(scopeText({ scopeType: "ALL", stores: [] })).toBe("全部门店");
    expect(
      scopeText({
        scopeType: "STORES",
        stores: [
          { id: "1", name: "光谷店" },
          { id: "2", name: "江汉路店" },
        ],
      }),
    ).toBe("光谷店、江汉路店");
    expect(
      scopeText({
        scopeType: "STORES",
        stores: ["A", "B", "C", "D"].map((name, i) => ({ id: String(i), name: `${name}店` })),
      }),
    ).toBe("A店、B店、C店 等 4 家门店");
  });
});

describe("公告时间与可撤回判定", () => {
  it("resolvePublishWindow：立即生效，按所选时长算结束时间", () => {
    const now = new Date("2026-12-21T06:00:00.000Z");
    expect(resolvePublishWindow("2h", now)).toEqual({
      startAt: "2026-12-21T06:00:00.000Z",
      endAt: "2026-12-21T08:00:00.000Z",
    });
    expect(resolvePublishWindow("7d", now).endAt).toBe("2026-12-28T06:00:00.000Z");
  });

  it("可撤回：展示中 / 未开始可撤；已过期 / 已撤回不可撤", () => {
    expect(canRevokeAnnouncement({ status: "ACTIVE" })).toBe(true);
    expect(canRevokeAnnouncement({ status: "SCHEDULED" })).toBe(true);
    expect(canRevokeAnnouncement({ status: "EXPIRED" })).toBe(false);
    expect(canRevokeAnnouncement({ status: "REVOKED" })).toBe(false);
  });

  it("formatMoment / formatWindow：非法时间安全回落空串", () => {
    expect(formatMoment(null)).toBe("");
    expect(formatMoment("not-a-date")).toBe("");
    expect(formatWindow("bad", "bad")).toBe("");
    const start = new Date(2026, 11, 21, 9, 30).toISOString();
    const end = new Date(2026, 11, 21, 13, 30).toISOString();
    expect(formatWindow(start, end)).toBe("12月21日 09:30–13:30");
  });
});

describe("新公告提示判定", () => {
  it("pickNewAnnouncementIds：只返回没见过 id（保序），空列表返回空，已见全部命中时返回空", () => {
    const seen = new Set(["a", "c"]);
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(pickNewAnnouncementIds(seen, items)).toEqual(["b", "d"]);
    expect(pickNewAnnouncementIds(new Set(), items)).toEqual(["a", "b", "c", "d"]);
    expect(pickNewAnnouncementIds(new Set(["a", "b", "c", "d"]), items)).toEqual([]);
    expect(pickNewAnnouncementIds(seen, [])).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { EmployeeGroup } from "@restaurant/shared";

import { toGroupDraft, validateGroupDraft } from "@/src/modules/schedule/lib/group-draft";

const EMP = "11111111-1111-4111-8111-111111111111";
const EMP2 = "22222222-2222-4222-8222-222222222222";

describe("快捷名单草稿：toGroupDraft", () => {
  it("复制服务端名单为本地草稿（不改原数组、每组独立本地 key）", () => {
    const groups: EmployeeGroup[] = [
      { id: "g1", name: "后厨", employeeIds: [EMP] },
      { id: "g2", name: "前厅", employeeIds: [EMP, EMP2] },
    ];
    const draft = toGroupDraft(groups);
    expect(draft.map((g) => ({ name: g.name, employeeIds: g.employeeIds }))).toEqual(
      groups.map((g) => ({ name: g.name, employeeIds: g.employeeIds })),
    );
    expect(draft[0]!.key).not.toBe(draft[1]!.key);
    draft[0]!.employeeIds.push(EMP2);
    expect(groups[0]!.employeeIds).toEqual([EMP]);
  });
});

describe("快捷名单草稿：validateGroupDraft", () => {
  it("合法名单（空成员也允许）通过", () => {
    expect(validateGroupDraft([])).toBeNull();
    expect(validateGroupDraft([{ name: "后厨", employeeIds: [] }])).toBeNull();
    expect(validateGroupDraft([{ name: " 后厨 ", employeeIds: [EMP, EMP2] }])).toBeNull();
  });

  it("空名 / 超长名 / 重名 / 组内重复成员：返回第一条问题及所在分组下标", () => {
    expect(validateGroupDraft([{ name: "   ", employeeIds: [] }])).toEqual({
      message: "请给每个名单起个名字",
      groupIndex: 0,
    });
    expect(
      validateGroupDraft([
        { name: "后厨", employeeIds: [] },
        { name: "一二三四五六七八九十一二三四五六七八九十一", employeeIds: [] },
      ]),
    ).toEqual({ message: "名单名称最长 20 字", groupIndex: 1 });
    // 名称先去空白再判重：「后厨」与「 后厨 」算重名
    expect(
      validateGroupDraft([
        { name: "后厨", employeeIds: [] },
        { name: "前厅", employeeIds: [] },
        { name: " 后厨 ", employeeIds: [] },
      ]),
    ).toEqual({ message: "名单名称不能重复（后厨）", groupIndex: 2 });
    expect(validateGroupDraft([{ name: "后厨", employeeIds: [EMP, EMP] }])).toEqual({
      message: "名单「后厨」里同一员工不能重复",
      groupIndex: 0,
    });
  });

  it("超量：最多 10 组、每组最多 50 人", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({
      name: `名单${i + 1}`,
      employeeIds: [],
    }));
    expect(validateGroupDraft(eleven)).toEqual({
      message: "每个门店最多 10 个名单",
      groupIndex: null,
    });

    const tooMany = Array.from({ length: 51 }, (_, i) => `emp-${i}`);
    expect(validateGroupDraft([{ name: "后厨", employeeIds: tooMany }])).toEqual({
      message: "每组最多 50 人",
      groupIndex: 0,
    });
  });
});

/**
 * 排班快捷名单（门店员工分组）的草稿规则（纯函数：供排班页管理弹层与单测共用）。
 *
 * 与服务端 packages/shared/src/schemas/employee-group.ts 同口径：
 * 名称 trim 后 1–20 字、门店内不重名、组内成员不重复、每店最多 10 组、每组最多 50 人。
 * 客户端先拦一遍只是即时反馈；真正的权威校验在服务端。
 */
import {
  EMPLOYEE_GROUP_MAX_COUNT,
  EMPLOYEE_GROUP_MAX_MEMBERS,
  EMPLOYEE_GROUP_NAME_MAX,
  type EmployeeGroup,
} from "@restaurant/shared";

/** 弹层内的草稿分组：key 只是本地列表 key（服务端整店整体替换，id 每次都会重新生成） */
export interface GroupDraft {
  key: string;
  name: string;
  employeeIds: string[];
}

let draftSeq = 0;

export function nextGroupDraftKey(): string {
  draftSeq += 1;
  return `group-draft-${draftSeq}`;
}

export function toGroupDraft(groups: readonly EmployeeGroup[]): GroupDraft[] {
  return groups.map((group) => ({
    key: nextGroupDraftKey(),
    name: group.name,
    employeeIds: [...group.employeeIds],
  }));
}

export interface GroupDraftIssue {
  message: string;
  /** 出问题的分组下标（用于自动展开那一组）；整份名单的问题为 null */
  groupIndex: number | null;
}

/** 保存前校验：通过返回 null；不通过返回第一条问题（含所在分组，便于弹层定位） */
export function validateGroupDraft(
  draft: readonly { name: string; employeeIds: readonly string[] }[],
): GroupDraftIssue | null {
  if (draft.length > EMPLOYEE_GROUP_MAX_COUNT) {
    return {
      message: `每个门店最多 ${EMPLOYEE_GROUP_MAX_COUNT} 个名单`,
      groupIndex: null,
    };
  }

  const names = draft.map((group) => group.name.trim());

  const emptyIndex = names.findIndex((name) => !name);
  if (emptyIndex >= 0) {
    return { message: "请给每个名单起个名字", groupIndex: emptyIndex };
  }

  const overlongIndex = names.findIndex((name) => name.length > EMPLOYEE_GROUP_NAME_MAX);
  if (overlongIndex >= 0) {
    return {
      message: `名单名称最长 ${EMPLOYEE_GROUP_NAME_MAX} 字`,
      groupIndex: overlongIndex,
    };
  }

  const duplicateNameIndex = names.findIndex((name, index) => names.indexOf(name) !== index);
  if (duplicateNameIndex >= 0) {
    return {
      message: `名单名称不能重复（${names[duplicateNameIndex]}）`,
      groupIndex: duplicateNameIndex,
    };
  }

  for (let index = 0; index < draft.length; index += 1) {
    const group = draft[index]!;
    if (group.employeeIds.length > EMPLOYEE_GROUP_MAX_MEMBERS) {
      return {
        message: `每组最多 ${EMPLOYEE_GROUP_MAX_MEMBERS} 人`,
        groupIndex: index,
      };
    }
    if (new Set(group.employeeIds).size !== group.employeeIds.length) {
      return {
        message: `名单「${names[index]}」里同一员工不能重复`,
        groupIndex: index,
      };
    }
  }

  return null;
}

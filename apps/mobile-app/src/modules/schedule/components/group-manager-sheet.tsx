import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Plus, Trash2, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  EMPLOYEE_GROUP_MAX_COUNT,
  EMPLOYEE_GROUP_MAX_MEMBERS,
  EMPLOYEE_GROUP_NAME_MAX,
  type EmployeeGroup,
  type SaveEmployeeGroupsInput,
  type ScheduleRosterEmployee,
} from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/utils";
import { InlineError } from "@/src/core/ui/inline-error";
import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";
import { readableError } from "@/src/modules/pos/lib/format";
import { employeeGroupApi } from "../api";
import {
  nextGroupDraftKey,
  toGroupDraft,
  validateGroupDraft,
  type GroupDraft,
} from "../lib/group-draft";

export interface GroupManagerSheetProps {
  storeId: string;
  /** 服务端当前名单（已过滤离职成员） */
  groups: readonly EmployeeGroup[];
  /** 本店在职员工：弹层里唯一可勾选的成员范围（与后端校验同口径） */
  employees: readonly ScheduleRosterEmployee[];
  onClose: () => void;
  /** 保存成功：父级拿最新名单更新缓存并关闭弹层 */
  onSaved: (groups: EmployeeGroup[]) => void;
}

/**
 * 管理快捷名单（排班页顶部的显示筛选）。
 *
 * 交互模型：整份名单当一份文档编辑（新建 / 改名 / 勾选成员 / 删除都在草稿里），底部「保存名单」一次提交
 * PUT /employee-groups 全量覆盖；「取消」/点遮罩直接丢弃草稿。
 * 只影响排班页显示哪些人，不限制谁能排班——成员范围就是本店在职员工，服务端再校验一遍。
 */
export function GroupManagerSheet({
  storeId,
  groups,
  employees,
  onClose,
  onSaved,
}: GroupManagerSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const [draft, setDraft] = useState<GroupDraft[]>(() => toGroupDraft(groups));
  /** 当前展开编辑的分组（同一时刻只展开一个，避免手机上滚动太长） */
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (input: SaveEmployeeGroupsInput) => employeeGroupApi.save(input),
    onSuccess: (data) => onSaved(data.groups),
    onError: (err) => setError(readableError(err, "名单保存失败，请稍后重试")),
  });
  const pending = saveMutation.isPending;

  const addGroup = (): void => {
    if (draft.length >= EMPLOYEE_GROUP_MAX_COUNT) {
      setError(`每个门店最多 ${EMPLOYEE_GROUP_MAX_COUNT} 个名单`);
      return;
    }
    const key = nextGroupDraftKey();
    setDraft((current) => [...current, { key, name: "", employeeIds: [] }]);
    setOpenKey(key);
    setError(null);
  };

  const removeGroup = (key: string): void => {
    setDraft((current) => current.filter((group) => group.key !== key));
    setOpenKey((current) => (current === key ? null : current));
    setError(null);
  };

  const renameGroup = (key: string, name: string): void => {
    setDraft((current) => current.map((group) => (group.key === key ? { ...group, name } : group)));
    if (error) setError(null);
  };

  const toggleMember = (key: string, employeeId: string): void => {
    const target = draft.find((group) => group.key === key);
    if (!target) return;
    const selected = target.employeeIds.includes(employeeId);
    if (!selected && target.employeeIds.length >= EMPLOYEE_GROUP_MAX_MEMBERS) {
      setError(`每组最多 ${EMPLOYEE_GROUP_MAX_MEMBERS} 人`);
      return;
    }
    setDraft((current) =>
      current.map((group) => {
        if (group.key !== key) return group;
        return {
          ...group,
          employeeIds: selected
            ? group.employeeIds.filter((id) => id !== employeeId)
            : [...group.employeeIds, employeeId],
        };
      }),
    );
    setError(null);
  };

  const handleSave = (): void => {
    setError(null);
    const issue = validateGroupDraft(draft);
    if (issue) {
      if (issue.groupIndex !== null) setOpenKey(draft[issue.groupIndex]!.key);
      setError(issue.message);
      return;
    }
    saveMutation.mutate({
      storeId,
      groups: draft.map((group) => ({
        name: group.name.trim(),
        employeeIds: group.employeeIds,
      })),
    });
  };

  return (
    <View className="absolute inset-0 z-20 justify-end">
      <Pressable
        className="absolute inset-0 bg-black/40"
        accessibilityLabel="关闭名单管理"
        onPress={pending ? undefined : onClose}
      />
      <View
        className="bg-card rounded-t-3xl px-5 pt-5"
        style={[
          { paddingBottom: Math.max(insets.bottom, 12) + 10, maxHeight: "86%" },
          sheetFrameStyle(isWide, insets.bottom),
        ]}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-1">
            <Text className="text-foreground text-[17px] font-bold">管理快捷名单</Text>
            <Text className="text-muted-foreground mt-0.5 text-[12px]">
              只影响排班页显示哪些人，不影响谁能排班
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭名单管理"
            disabled={pending}
            onPress={onClose}
            className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={X} size={18} className="text-foreground" />
          </Pressable>
        </View>

        <ScrollView
          className="mt-3"
          style={{ flexShrink: 1 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {draft.length === 0 ? (
            <View className="border-border/70 bg-background rounded-2xl border px-4 py-5">
              <Text className="text-muted-foreground text-center text-[13px] leading-5">
                还没有快捷名单。比如建一个「后厨」、一个「前厅」，排班时点一下只看这些人。
              </Text>
            </View>
          ) : (
            <View className="border-border/70 bg-background overflow-hidden rounded-2xl border">
              {draft.map((group, index) => {
                const open = openKey === group.key;
                const name = group.name.trim();
                return (
                  <View
                    key={group.key}
                    className={index > 0 ? "border-border/60 border-t" : undefined}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: open }}
                      accessibilityLabel={`${name || "未命名名单"}，已选 ${group.employeeIds.length} 人`}
                      onPress={() => setOpenKey(open ? null : group.key)}
                      className="flex-row items-center justify-between px-4 py-3 active:opacity-80"
                    >
                      <View className="flex-1">
                        <Text
                          className={cn(
                            "text-[14px] font-semibold",
                            name ? "text-foreground" : "text-muted-foreground",
                          )}
                          numberOfLines={1}
                        >
                          {name || "未命名名单"}
                        </Text>
                        <Text className="text-muted-foreground mt-0.5 text-[11px]">
                          已选 {group.employeeIds.length} 人
                        </Text>
                      </View>
                      <Icon
                        as={open ? ChevronUp : ChevronDown}
                        size={16}
                        className="text-muted-foreground"
                      />
                    </Pressable>

                    {open ? (
                      <View className="px-4 pb-4">
                        <Input
                          value={group.name}
                          onChangeText={(text) => renameGroup(group.key, text)}
                          placeholder="名单名称，例如：后厨"
                          accessibilityLabel="名单名称"
                          maxLength={EMPLOYEE_GROUP_NAME_MAX}
                          editable={!pending}
                        />
                        <Text className="text-muted-foreground mt-2 text-[12px]">
                          选人（本店在职 {employees.length} 人，可多选）
                        </Text>
                        {employees.length === 0 ? (
                          <Text className="text-muted-foreground mt-2 text-[12px]">
                            本店暂无在职员工。
                          </Text>
                        ) : (
                          <View className="mt-2 flex-row flex-wrap gap-2">
                            {employees.map((employee) => {
                              const selected = group.employeeIds.includes(employee.id);
                              return (
                                <Pressable
                                  key={employee.id}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected }}
                                  accessibilityLabel={`${employee.name} ${selected ? "已选" : "未选"}`}
                                  disabled={pending}
                                  onPress={() => toggleMember(group.key, employee.id)}
                                  className={cn(
                                    "rounded-full border px-3 py-1.5 active:opacity-80",
                                    selected
                                      ? "border-primary bg-primary"
                                      : "border-border bg-card",
                                  )}
                                >
                                  <Text
                                    className={cn(
                                      "text-[12px] font-semibold",
                                      selected
                                        ? "text-primary-foreground"
                                        : "text-muted-foreground",
                                    )}
                                  >
                                    {employee.name}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        )}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`删除名单 ${name || "未命名名单"}`}
                          disabled={pending}
                          onPress={() => removeGroup(group.key)}
                          className="mt-3 flex-row items-center gap-1.5 self-start active:opacity-70"
                        >
                          <Icon as={Trash2} size={14} className="text-destructive" />
                          <Text className="text-destructive text-[12px] font-semibold">
                            删除这个名单
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}

          <Button
            variant="outline"
            size="sm"
            className="mt-3 self-start"
            disabled={pending || draft.length >= EMPLOYEE_GROUP_MAX_COUNT}
            onPress={addGroup}
          >
            <Icon as={Plus} size={14} className="text-foreground" />
            <Text>新建名单</Text>
          </Button>
        </ScrollView>

        {error ? <InlineError message={error} className="mt-3" /> : null}

        <View className="mt-4 flex-row gap-3">
          <Button
            variant="outline"
            size="lg"
            className="flex-1"
            disabled={pending}
            onPress={onClose}
          >
            <Text>取消</Text>
          </Button>
          <Button size="lg" className="flex-1" disabled={pending} onPress={handleSave}>
            <Text>{pending ? "保存中…" : "保存名单"}</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}

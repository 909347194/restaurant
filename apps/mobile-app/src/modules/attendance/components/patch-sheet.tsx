import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { X } from "lucide-react-native";
import {
  ATTENDANCE_PATCH_REASON_MAX,
  type AttendanceBoardRow,
  type AttendanceRecord,
  type AttendancePatchInput,
} from "@restaurant/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { sheetFrameStyle, useResponsive } from "@/src/core/ui/responsive";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { InlineError } from "@/src/core/ui/inline-error";
import { formatDayTitle, todayString } from "@/src/modules/schedule/lib/calendar";
import { readableError } from "@/src/modules/pos/lib/format";
import { attendanceApi } from "../api";
import {
  PATCH_MODE_LABELS,
  formatClock,
  isValidHm,
  normalizeHm,
  shiftRangeText,
  toStoreInstant,
  type PatchMode,
} from "../lib/attendance-manage";

export interface PatchSheetProps {
  /** 要补卡的那一格（员工 + 日期 + 排班/现有记录快照）；null 时不渲染 */
  row: AttendanceBoardRow | null;
  /** 由 row 推导的补卡场景：整天没记录 / 只缺上班卡 / 只缺下班卡 */
  mode: PatchMode | null;
  onClose: () => void;
  /** 补卡成功：父级负责刷新看板/汇总并提示 */
  onDone: (record: AttendanceRecord) => void;
}

/**
 * 补卡浮层（叠在页面之上，不用嵌套 Modal——iOS 上同时呈现两个 Modal 会互相抢占动画）。
 *
 * 口径与后端 /attendance/manage/patch 一致：
 * - 至少补一张卡、原因必填（1–100 字）；
 * - 整天没记录必须先补上班卡（下班卡可同时补也可只补上班）；只缺下班卡时不允许再传上班卡；
 * - 时间换算成带 +08:00 偏移的 ISO 提交，不能晚于当前时间、下班必须晚于上班——端上先拦一遍，服务端还有一份权威校验。
 */
export function PatchSheet({ row, mode, onClose, onDone }: PatchSheetProps) {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const [clockInText, setClockInText] = useState("");
  const [clockOutText, setClockOutText] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const rowKey = row ? `${row.employeeId}|${row.workDate}|${mode ?? ""}` : null;

  useEffect(() => {
    if (!row || !mode) return;
    const isToday = row.workDate === todayString();
    const nowHm = formatClock(new Date().toISOString());
    const startDefault = normalizeHm(row.scheduleStartTime);
    const endDefault = normalizeHm(row.scheduleEndTime);
    // 预填口径：缺的卡优先按班次模板时间预填；当天是今天时，晚于此刻的模板值不预填（否则默认值本身就通不过校验）
    const usableToday = (hm: string): string => (isToday && hm && hm > nowHm ? "" : hm);
    if (mode === "BOTH") {
      setClockInText(usableToday(startDefault));
      setClockOutText(usableToday(endDefault));
    } else if (mode === "CLOCK_IN") {
      setClockInText(usableToday(startDefault));
      setClockOutText("");
    } else {
      // 只缺下班卡：班次模板时间预填；今天且模板时间还没到就用当前时间
      setClockInText("");
      setClockOutText(
        isToday ? (endDefault && endDefault <= nowHm ? endDefault : nowHm) : endDefault,
      );
    }
    setReason("");
    setError(null);
    // 只在切换到另一格/另一种补卡场景时重置表单（rowKey 已把这几个值拼在一起）
  }, [rowKey]);

  const mutation = useMutation({
    mutationFn: (input: AttendancePatchInput) => attendanceApi.managePatch(input),
    onSuccess: (record) => onDone(record),
    onError: (err) => setError(readableError(err, "补卡失败，请稍后重试")),
  });

  if (!row || !mode) return null;

  const existing = row.record;
  const needIn = mode !== "CLOCK_OUT";
  const needOut = mode !== "CLOCK_IN";
  const clockInRequired = mode === "BOTH" || mode === "CLOCK_IN";

  const handleSubmit = () => {
    setError(null);
    const trimmedReason = reason.trim();
    if (needIn && clockInRequired && !clockInText.trim()) {
      setError("请填写上班卡时间（HH:mm）");
      return;
    }
    if (needOut && mode === "CLOCK_OUT" && !clockOutText.trim()) {
      setError("请填写下班卡时间（HH:mm）");
      return;
    }
    if (needIn && clockInText.trim() && !isValidHm(clockInText)) {
      setError("上班卡时间格式应为 HH:mm，例如 09:30");
      return;
    }
    if (needOut && clockOutText.trim() && !isValidHm(clockOutText)) {
      setError("下班卡时间格式应为 HH:mm，例如 21:30");
      return;
    }
    if (!trimmedReason) {
      setError("请填写补卡原因");
      return;
    }
    if (trimmedReason.length > ATTENDANCE_PATCH_REASON_MAX) {
      setError(`补卡原因最多 ${ATTENDANCE_PATCH_REASON_MAX} 字`);
      return;
    }

    const inInstant =
      needIn && clockInText.trim() ? toStoreInstant(row.workDate, clockInText) : null;
    const outInstant =
      needOut && clockOutText.trim() ? toStoreInstant(row.workDate, clockOutText) : null;
    if (needIn && clockInText.trim() && !inInstant) {
      setError("上班卡时间无效（日期不存在或格式不对）");
      return;
    }
    if (needOut && clockOutText.trim() && !outInstant) {
      setError("下班卡时间无效（日期不存在或格式不对）");
      return;
    }
    if (!inInstant && !outInstant) {
      setError("至少补一张卡");
      return;
    }
    if (inInstant && outInstant && outInstant <= inInstant) {
      setError("下班卡时间必须晚于上班卡");
      return;
    }
    const nowMs = Date.now();
    if (inInstant && new Date(inInstant).getTime() > nowMs) {
      setError("上班卡时间不能晚于当前时间");
      return;
    }
    if (outInstant && new Date(outInstant).getTime() > nowMs) {
      setError("下班卡时间不能晚于当前时间");
      return;
    }

    mutation.mutate({
      employeeId: row.employeeId,
      workDate: row.workDate,
      ...(inInstant ? { clockInAt: inInstant } : {}),
      ...(outInstant ? { clockOutAt: outInstant } : {}),
      reason: trimmedReason,
    });
  };

  const pending = mutation.isPending;

  return (
    <View className="absolute inset-0 z-20 justify-end">
      <Pressable
        className="absolute inset-0 bg-black/40"
        accessibilityLabel="关闭补卡"
        onPress={pending ? undefined : onClose}
      />
      <View
        className="bg-card rounded-t-3xl px-5 pt-5"
        style={[
          { paddingBottom: Math.max(insets.bottom, 12) + 10 },
          sheetFrameStyle(isWide, insets.bottom),
        ]}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-1">
            <Text className="text-foreground text-[17px] font-bold">
              {PATCH_MODE_LABELS[mode]} · {row.employeeName}
            </Text>
            <Text className="text-muted-foreground mt-0.5 text-[12px]">
              {formatDayTitle(row.workDate)} · 班次 {shiftRangeText(row)}
              {row.employeeNo ? ` · 工号 ${row.employeeNo}` : ""}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭补卡"
            disabled={pending}
            onPress={onClose}
            className="bg-muted h-9 w-9 items-center justify-center rounded-full active:opacity-80"
          >
            <Icon as={X} size={18} className="text-foreground" />
          </Pressable>
        </View>

        {mode === "BOTH" ? (
          <Text className="text-muted-foreground mt-3 text-[12px] leading-5">
            当天没有任何打卡记录：必须补上班卡，下班卡可一起补，也可以之后只补下班卡。
          </Text>
        ) : null}

        {needIn ? (
          <View className="mt-4">
            <Text className="text-foreground text-[13px] font-semibold">
              上班卡时间{clockInRequired ? "（必填）" : "（可不填）"}
            </Text>
            <Input
              className="mt-2"
              value={clockInText}
              onChangeText={(text) => {
                setClockInText(text.replace(/[^\d:]/g, "").slice(0, 5));
                setError(null);
              }}
              keyboardType="numbers-and-punctuation"
              placeholder="HH:mm，例如 09:30"
              accessibilityLabel="上班卡时间"
              editable={!pending}
            />
          </View>
        ) : (
          <View className="border-border/70 bg-background mt-4 flex-row items-center justify-between rounded-2xl border px-4 py-3">
            <Text className="text-muted-foreground text-[12px]">已有上班卡</Text>
            <Text className="text-foreground text-[14px] font-semibold">
              {formatClock(existing?.clockInAt)}
            </Text>
          </View>
        )}

        {needOut ? (
          <View className="mt-4">
            <Text className="text-foreground text-[13px] font-semibold">
              下班卡时间{mode === "BOTH" ? "（可不填，之后可再补）" : "（必填）"}
            </Text>
            <Input
              className="mt-2"
              value={clockOutText}
              onChangeText={(text) => {
                setClockOutText(text.replace(/[^\d:]/g, "").slice(0, 5));
                setError(null);
              }}
              keyboardType="numbers-and-punctuation"
              placeholder="HH:mm，例如 21:30"
              accessibilityLabel="下班卡时间"
              editable={!pending}
            />
          </View>
        ) : (
          <View className="border-border/70 bg-background mt-4 flex-row items-center justify-between rounded-2xl border px-4 py-3">
            <Text className="text-muted-foreground text-[12px]">已有下班卡</Text>
            <Text className="text-foreground text-[14px] font-semibold">
              {formatClock(existing?.clockOutAt)}
            </Text>
          </View>
        )}

        <View className="mt-4">
          <Text className="text-foreground text-[13px] font-semibold">补卡原因（必填）</Text>
          <Input
            className="mt-2"
            value={reason}
            onChangeText={(text) => {
              setReason(text);
              setError(null);
            }}
            placeholder="例如：手机没电，实际 09:28 已到岗"
            accessibilityLabel="补卡原因"
            maxLength={ATTENDANCE_PATCH_REASON_MAX}
            editable={!pending}
          />
          <Text className="text-muted-foreground mt-1 text-right text-[11px]">
            {reason.trim().length}/{ATTENDANCE_PATCH_REASON_MAX}
          </Text>
        </View>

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
          <Button size="lg" className="flex-[2]" disabled={pending} onPress={handleSubmit}>
            <Text>{pending ? "提交中…" : `提交${PATCH_MODE_LABELS[mode]}`}</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}

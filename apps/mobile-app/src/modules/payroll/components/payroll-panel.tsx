import { useState } from "react";
import { Pressable, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ClipboardList, Info, Wallet } from "lucide-react-native";
import {
  PAYROLL_ITEM_KIND_LABELS,
  PAYROLL_STATUS_LABELS,
  type PayrollItem,
  type PayrollStatement,
} from "@restaurant/shared";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { useSessionStore } from "@/src/core/auth/session.store";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { readableError } from "@/src/modules/pos/lib/format";
import { formatMoney } from "@/src/shared/format/money";
import { cn } from "@/lib/utils";
import { payrollApi, payrollKeys } from "../api";
import {
  currentMonth,
  formatAmount,
  formatDeduction,
  formatMonthTitle,
  formatPaidAt,
  shiftMonth,
} from "../lib/format";

/** 明细分组：应发在上、扣款在下（与工资条的会计顺序一致），组内按返回顺序 */
function ItemGroup({
  kind,
  items,
  total,
}: {
  kind: PayrollItem["kind"];
  items: PayrollItem[];
  total: number;
}) {
  if (items.length === 0) return null;
  const deduction = kind === "DEDUCTION";
  return (
    <View className="mt-4">
      <View className="flex-row items-center justify-between px-1">
        <Text className="text-muted-foreground text-[11px] font-semibold tracking-wide">
          {PAYROLL_ITEM_KIND_LABELS[kind]}（{items.length}）
        </Text>
        <Text className="text-muted-foreground text-[11px]">
          {deduction ? `合计 ${formatDeduction(total)}` : `合计 ${formatAmount(total)}`}
        </Text>
      </View>
      <View className="border-border/70 bg-card mt-2 overflow-hidden rounded-2xl border">
        {items.map((item, index) => (
          <View
            key={item.id}
            className={cn(
              "flex-row items-center justify-between px-4 py-3",
              index > 0 && "border-border/60 border-t",
            )}
          >
            <Text className="text-foreground flex-1 text-[13px]">{item.label}</Text>
            <Text
              className={cn(
                "text-[14px] font-semibold tabular-nums",
                deduction ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {deduction ? formatDeduction(item.amount) : formatAmount(item.amount)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function StatementBody({ statement }: { statement: PayrollStatement }) {
  const earnings = statement.items.filter((item) => item.kind === "EARNING");
  const deductions = statement.items.filter((item) => item.kind === "DEDUCTION");
  const paidAt = formatPaidAt(statement.paidAt);
  const earningTotal = earnings.reduce((sum, item) => sum + item.amount, 0);
  const deductionTotal = deductions.reduce((sum, item) => sum + item.amount, 0);

  return (
    <>
      {/* 主卡：实发金额第一眼可见（参考支付宝账单头 / iOS 钱包卡），其余数字降一级 */}
      <View className="bg-primary mt-3 overflow-hidden rounded-3xl px-5 pb-5 pt-5">
        <View className="flex-row items-center justify-between">
          <Text className="text-[11px] font-medium text-white/75">实发工资</Text>
          <View className="rounded-full bg-white/15 px-2.5 py-1">
            <Text className="text-[11px] font-semibold text-white">
              {PAYROLL_STATUS_LABELS[statement.status]}
            </Text>
          </View>
        </View>
        <View className="mt-2 flex-row items-baseline gap-1">
          <Text className="text-[18px] font-semibold text-white/85">¥</Text>
          <Text className="text-[34px] font-bold leading-10 tracking-tight text-white tabular-nums">
            {formatAmount(statement.netAmount)}
          </Text>
        </View>
        <View className="mt-3 h-px bg-white/20" />
        <View className="mt-3 flex-row">
          <View className="flex-1">
            <Text className="text-[11px] text-white/70">应发合计</Text>
            <Text className="mt-0.5 text-[14px] font-semibold text-white tabular-nums">
              ¥{formatAmount(statement.grossAmount)}
            </Text>
          </View>
          <View className="flex-1">
            <Text className="text-[11px] text-white/70">扣款合计</Text>
            <Text className="mt-0.5 text-[14px] font-semibold text-white tabular-nums">
              -¥{formatAmount(statement.deductionAmount)}
            </Text>
          </View>
          <View className="flex-1 items-end">
            <Text className="text-[11px] text-white/70">{paidAt ? "发放时间" : "状态"}</Text>
            <Text className="mt-0.5 text-[12px] font-medium text-white">
              {paidAt ?? PAYROLL_STATUS_LABELS[statement.status]}
            </Text>
          </View>
        </View>
      </View>

      <ItemGroup kind="EARNING" items={earnings} total={earningTotal} />
      <ItemGroup kind="DEDUCTION" items={deductions} total={deductionTotal} />

      {/* 核对行：应发 − 扣款 = 实发（数字对不上时员工会第一时间发现，所以显式写出来） */}
      <View className="border-border/70 bg-card mt-4 rounded-2xl border px-4 py-3">
        <View className="flex-row items-center justify-between">
          <Text className="text-muted-foreground text-[12px]">
            {formatAmount(statement.grossAmount)} − {formatAmount(statement.deductionAmount)}
          </Text>
          <Text className="text-foreground text-[13px] font-semibold tabular-nums">
            实发 {formatMoney(statement.netAmount)}
          </Text>
        </View>
        {statement.note ? (
          <Text className="text-muted-foreground mt-2 text-[12px] leading-5">
            备注：{statement.note}
          </Text>
        ) : null}
      </View>
    </>
  );
}

/**
 * 工资条面板（本人只读）。
 *
 * 同时被两处复用，避免两份 UI 漂移：
 * - 考勤 Tab 的「工资」列（AttendanceScreen）；
 * - 工作台「工资」二级页（PayrollScreen）。
 *
 * 交互参考微信「我 → 服务 → 工资」与支付宝账单：顶部翻月份，主卡只看一个数（实发），
 * 明细按应发/扣款分组，扣款一律带负号；查不到就是空态，不放假数据。
 */
export function PayrollPanel({ className }: { className?: string }) {
  const user = useSessionStore((state) => state.user);
  // month=null 表示「跟随服务端最近一个有工资单的月」：默认进来先看最近这张，
  // 避免「1 月打开看到 1 月还没出」的空态（工资条通常滞后一个月发放）。翻月后才锁到具体月份。
  const [month, setMonth] = useState<string | null>(null);

  const query = useQuery({
    queryKey: payrollKeys.mine(user?.id ?? null, month),
    queryFn: () => payrollApi.mine(month ?? undefined),
    enabled: Boolean(user),
    staleTime: 60_000,
  });

  const statement = query.data?.statement ?? null;
  const months = query.data?.months ?? [];
  const latestMonth = months[0] ?? null;
  const shownMonth = month ?? query.data?.month ?? currentMonth();
  const isLatest = latestMonth === shownMonth;

  return (
    <View className={cn("mt-4", className)}>
      {/* 月份切换：左右箭头 + 居中月份；「回到最近」只在翻离最近月时出现 */}
      <View className="border-border/70 bg-card flex-row items-center justify-between rounded-2xl border px-2 py-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一个月"
          hitSlop={8}
          onPress={() => setMonth(shiftMonth(shownMonth, -1))}
          className="active:bg-accent h-9 w-9 items-center justify-center rounded-full"
        >
          <Icon as={ChevronLeft} size={18} className="text-foreground" />
        </Pressable>
        <View className="items-center">
          <Text className="text-foreground text-[14px] font-semibold">
            {formatMonthTitle(shownMonth)}
          </Text>
          <Text className="text-muted-foreground mt-0.5 text-[10px]">
            {statement ? "工资条" : "暂无工资条"}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一个月"
          hitSlop={8}
          onPress={() => setMonth(shiftMonth(shownMonth, 1))}
          className="active:bg-accent h-9 w-9 items-center justify-center rounded-full"
        >
          <Icon as={ChevronRight} size={18} className="text-foreground" />
        </Pressable>
      </View>

      {query.isPending ? (
        <LoadingState label="正在读取工资条…" />
      ) : query.isError ? (
        <>
          <InlineError message={readableError(query.error, "工资条加载失败")} />
          <Button variant="outline" className="mt-3" onPress={() => query.refetch()}>
            重新加载
          </Button>
        </>
      ) : statement ? (
        <StatementBody statement={statement} />
      ) : (
        <>
          <View className="border-border/70 bg-card mt-3 items-center rounded-3xl border px-5 py-8">
            <View className="bg-muted h-12 w-12 items-center justify-center rounded-2xl">
              <Icon as={Wallet} size={22} className="text-muted-foreground" />
            </View>
            <Text className="text-foreground mt-3 text-[14px] font-semibold">
              {formatMonthTitle(shownMonth)} 的工资条还没出
            </Text>
            <Text className="text-muted-foreground mt-1 text-center text-[12px] leading-5">
              财务核算完成后会出现在这里，发放当日可查看实发与明细。
            </Text>
            {latestMonth && !isLatest ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-4"
                onPress={() => setMonth(latestMonth)}
              >
                查看最近工资条（{formatMonthTitle(latestMonth)}）
              </Button>
            ) : null}
          </View>

          {months.length > 0 ? (
            <View className="border-border/70 bg-card mt-3 rounded-2xl border px-4 py-3">
              <View className="flex-row items-center gap-2">
                <Icon as={ClipboardList} size={14} className="text-muted-foreground" />
                <Text className="text-muted-foreground text-[11px] font-semibold">
                  有工资条的月份
                </Text>
              </View>
              <View className="mt-2 flex-row flex-wrap gap-2">
                {months.slice(0, 6).map((item) => (
                  <Pressable
                    key={item}
                    accessibilityRole="button"
                    accessibilityLabel={formatMonthTitle(item)}
                    onPress={() => setMonth(item)}
                    className={cn(
                      "active:bg-accent rounded-full px-3 py-1.5",
                      item === shownMonth ? "bg-primary/10" : "bg-muted",
                    )}
                  >
                    <Text
                      className={cn(
                        "text-[12px] font-medium",
                        item === shownMonth ? "text-primary" : "text-muted-foreground",
                      )}
                    >
                      {formatMonthTitle(item)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
        </>
      )}

      {/* 只读说明：员工问「为什么和我想的不一样」时，先指向财务，不给人改数的错觉 */}
      <View className="bg-muted/70 mt-3 flex-row gap-2 rounded-2xl p-3.5">
        <Icon as={Info} size={14} className="text-muted-foreground mt-0.5" />
        <Text className="text-muted-foreground flex-1 text-[11px] leading-5">
          工资条由财务核算后发放，员工端只读。金额有疑问请联系店长或财务，不以本页数字做结算依据。
        </Text>
      </View>
    </View>
  );
}

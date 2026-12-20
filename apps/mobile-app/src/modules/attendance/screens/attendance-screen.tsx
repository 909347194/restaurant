import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { CalendarCheck, Clock, Wallet } from "lucide-react-native";

import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Screen } from "@/src/core/ui/screen";
import { PendingFeature } from "@/src/core/ui/pending-feature";
import { featureState } from "@/src/core/features/availability";
import { useSessionStore } from "@/src/core/auth/session.store";
import { roleLabels } from "@/src/core/permissions/access";
import { useStoreName } from "@/src/modules/profile/api";
import { cn } from "@/lib/utils";

type AttendanceTab = "clock" | "payroll";

const TABS: { key: AttendanceTab; label: string }[] = [
  { key: "clock", label: "打卡" },
  { key: "payroll", label: "工资" },
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function clockText(now: Date): { date: string; time: string } {
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
  };
}

/**
 * 考勤（底部第 4 格）：顶部两列切换「打卡 / 工资」。
 *
 * 为什么合成一个 Tab：员工问的是同一件事——"我这个月的班和钱"。拆成两个一级入口会把底栏
 * 塞满低频页；合成一页、两列切换，也比从「我的」里翻两层更贴合每天上班打卡的动作。
 *
 * 现状（honest）：后端还没有 attendance 模块（签到/签退/补卡/日汇总）与「本人工资条」接口，
 * 两列都只展示**真实身份信息 + 待接入说明**，不放假记录、不做点了没反应的假按钮。
 */
export function AttendanceScreen() {
  const user = useSessionStore((state) => state.user);
  const storeName = useStoreName(user?.storeId ?? null);
  const [tab, setTab] = useState<AttendanceTab>("clock");
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 20_000);
    return () => clearInterval(timer);
  }, []);

  const clock = clockText(now);
  const roles = roleLabels(user).join(" / ");

  return (
    <Screen edges={["top", "left", "right"]} className="bg-primary">
      <ScrollView
        className="flex-1 bg-primary"
        contentContainerStyle={{ flexGrow: 1, paddingBottom: 112 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="px-5 pb-14 pt-3">
          <Text className="text-primary-foreground/65 text-[12px]">考勤</Text>
          <Text className="text-primary-foreground mt-1 text-[26px] font-bold tracking-tight">
            {tab === "clock" ? "今天上班打卡" : "我的工资"}
          </Text>
          <Text className="text-primary-foreground/70 mt-1 text-[13px]">
            {user ? `${user.name}${roles ? ` · ${roles}` : ""}` : "—"}
          </Text>
        </View>

        <View className="bg-background -mt-8 flex-1 rounded-t-[28px] px-4 pb-8 pt-5">
          {/* 顶部两列切换：白卡上浮表示选中，未选中只剩灰字（参考微信"收付款/钱包"的分段） */}
          <View className="bg-muted flex-row gap-1 rounded-2xl p-1">
            {TABS.map((item) => {
              const active = tab === item.key;
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="tab"
                  accessibilityLabel={item.label}
                  accessibilityState={{ selected: active }}
                  onPress={() => setTab(item.key)}
                  className={cn(
                    "h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-xl",
                    active ? "bg-card" : "active:opacity-70",
                  )}
                >
                  <Icon
                    as={item.key === "clock" ? Clock : Wallet}
                    size={15}
                    className={active ? "text-primary" : "text-muted-foreground"}
                  />
                  <Text
                    className={cn(
                      "text-[13px]",
                      active
                        ? "text-foreground font-semibold"
                        : "text-muted-foreground font-medium",
                    )}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {tab === "clock" ? (
            <>
              {/* 今天的真实信息：日期、时间、门店、工号 —— 不编造打卡记录 */}
              <View className="border-border/70 bg-card mt-4 rounded-3xl border p-5">
                <View className="flex-row items-center gap-2">
                  <View className="bg-primary/10 h-10 w-10 items-center justify-center rounded-2xl">
                    <Icon as={CalendarCheck} size={19} className="text-primary" />
                  </View>
                  <View className="flex-1">
                    <Text className="text-foreground text-[13px] font-semibold">{clock.date}</Text>
                    <Text className="text-muted-foreground text-[11px]">门店 · {storeName}</Text>
                  </View>
                  <Text className="text-foreground text-[26px] font-bold leading-8 tracking-tight">
                    {clock.time}
                  </Text>
                </View>

                <View className="bg-border/70 my-4 h-px" />

                <View className="flex-row justify-between">
                  <View>
                    <Text className="text-muted-foreground text-[11px]">工号</Text>
                    <Text className="text-foreground mt-0.5 text-[13px] font-semibold">
                      {user?.employeeNo ?? "—"}
                    </Text>
                  </View>
                  <View className="items-end">
                    <Text className="text-muted-foreground text-[11px]">今日打卡</Text>
                    <Text className="text-muted-foreground mt-0.5 text-[13px] font-semibold">
                      待接入
                    </Text>
                  </View>
                </View>
              </View>

              <View className="mt-3">
                <PendingFeature
                  title="签到打卡"
                  state={featureState("attendance")}
                  className="mt-0"
                />
              </View>

              <View className="bg-muted/70 mt-3 rounded-2xl p-4">
                <Text className="text-muted-foreground text-[12px] leading-5">
                  上线后的口径：到店 100
                  米内才能签到（定位围栏），签到时间由服务端记录、员工不可改；
                  迟到/忘卡由店长在管理端补卡留痕，不在手机端自己改。
                </Text>
              </View>
            </>
          ) : (
            <>
              <View className="border-border/70 bg-card mt-4 rounded-3xl border p-5">
                <View className="flex-row items-center justify-between">
                  <Text className="text-foreground text-[14px] font-bold">本月工资</Text>
                  <View className="bg-muted rounded-full px-2.5 py-1">
                    <Text className="text-muted-foreground text-[10px]">待接入</Text>
                  </View>
                </View>
                <Text className="text-muted-foreground mt-2 text-[12px] leading-5">
                  工资条（应发、社保、个税、实发与发放状态）需要「本人视角」接口。
                </Text>
                <View className="bg-border/70 my-4 h-px" />
                <View className="flex-row items-center justify-between">
                  <Text className="text-muted-foreground text-[12px]">所属门店</Text>
                  <Text className="text-foreground text-[13px] font-semibold">{storeName}</Text>
                </View>
              </View>

              <View className="mt-3">
                <PendingFeature
                  title="工资条与发放记录"
                  state={featureState("payroll")}
                  className="mt-0"
                />
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

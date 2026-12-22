import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Eye, EyeOff } from "lucide-react-native";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { InfoRow } from "@/src/core/ui/info-row";
import { InlineError } from "@/src/core/ui/inline-error";
import { LoadingState } from "@/src/core/ui/loading";
import { ScreenScroll } from "@/src/core/ui/screen";
import { ScreenHeader } from "@/src/core/ui/screen-header";
import { readableError } from "@/src/modules/pos/lib/format";
import { useMyProfile, useStoreName } from "../api";
import {
  PROFILE_GENDER_TEXT,
  PROFILE_STATUS_TEXT,
  affiliationText,
  bankCardText,
  idCardText,
  plainText,
  roleText,
  salaryText,
} from "../lib/profile-view";

/**
 * 我的档案（本人只读，与 web「我的档案」同一接口 GET /employees/me）。
 *
 * 为什么默认打码：手机屏幕在门店/通勤场景容易被旁人扫到，身份证号、工资卡号、月薪默认打码，
 * 点页头眼睛图标临时显示明文；手机号/微信/邮箱本人日常就在用，直接展示。
 * 有意只读：档案变更走管理员（员工管理），本人不提供自助修改入口（避免绕过审核改薪资/银行卡）。
 */
export function MyProfileScreen() {
  const [revealed, setRevealed] = useState(false);
  const query = useMyProfile();
  const profile = query.data;
  const storeName = useStoreName(profile?.storeId ?? null);

  return (
    <View className="flex-1">
      <ScreenScroll>
        <ScreenHeader
          title="我的档案"
          description="仅本人可见 · 信息有误请联系管理员更新"
          right={
            profile ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={revealed ? "隐藏敏感信息" : "显示敏感信息"}
                accessibilityState={{ selected: revealed }}
                hitSlop={10}
                onPress={() => setRevealed((value) => !value)}
                className="border-border bg-card active:bg-accent h-10 w-10 items-center justify-center rounded-full border"
              >
                <Icon as={revealed ? EyeOff : Eye} size={18} className="text-foreground" />
              </Pressable>
            ) : undefined
          }
        />

        {query.isLoading ? (
          <View className="py-12">
            <LoadingState label="正在读取档案…" />
          </View>
        ) : query.isError || !profile ? (
          <View className="gap-3 py-6">
            <InlineError message={readableError(query.error, "档案加载失败")} />
            <Button variant="outline" onPress={() => void query.refetch()}>
              <Text>重试</Text>
            </Button>
          </View>
        ) : (
          <View className="gap-4 pb-6">
            <SectionCard title="基本信息">
              <InfoRow label="工号" value={profile.employeeNo} />
              <InfoRow label="姓名" value={profile.name} />
              <InfoRow label="性别" value={PROFILE_GENDER_TEXT[profile.gender]} />
              <InfoRow label="状态" value={PROFILE_STATUS_TEXT[profile.status]} />
              <InfoRow label="角色" value={roleText(profile.roles)} />
              <InfoRow label="归属" value={affiliationText(profile, storeName)} />
              <InfoRow label="入职日期" value={profile.hireDate} />
              <InfoRow label="建档日期" value={profile.createdAt.slice(0, 10)} />
            </SectionCard>

            <SectionCard title="联系方式">
              <InfoRow label="手机号" value={profile.phone} />
              <InfoRow label="微信号" value={plainText(profile.wechat)} />
              <InfoRow label="电子邮箱" value={plainText(profile.email)} />
              <InfoRow label="身份证号" value={idCardText(profile.idCardNo, revealed)} />
              <InfoRow label="现居住址" value={plainText(profile.address)} />
            </SectionCard>

            <SectionCard title="紧急联系人">
              <InfoRow label="姓名" value={plainText(profile.emergencyContactName)} />
              <InfoRow label="电话" value={plainText(profile.emergencyContactPhone)} />
            </SectionCard>

            <SectionCard title="薪酬与发薪">
              <InfoRow label="月薪" value={salaryText(profile.monthlySalary, revealed)} />
              <InfoRow label="开户行" value={plainText(profile.bankName)} />
              <InfoRow label="工资卡号" value={bankCardText(profile.bankCardNo, revealed)} />
            </SectionCard>
          </View>
        )}
      </ScreenScroll>
    </View>
  );
}

function SectionCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="border-border/70 bg-card rounded-3xl border px-5 py-4">
      <Text className="text-foreground mb-1 text-[15px] font-bold">{title}</Text>
      {children}
    </View>
  );
}
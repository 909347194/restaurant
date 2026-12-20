<script setup lang="ts">
/**
 * 我的档案（个人中心）：任何已登录、已改密的员工都能看自己的完整档案（含隐私字段明文）。
 * 数据来自 GET /employees/me——服务端零参数，只按登录令牌取本人 id，无法通过改参数看他人。
 * 有意只读：档案变更走超管「员工管理」，本人不提供自助修改入口（避免绕过审核改薪资/银行卡）。
 */
import { computed } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { ROLE_LABELS, isHqRole, type EmployeeStatus, type Gender } from "@restaurant/shared";
import { employeeApi } from "../api/employee.api";
import { storeApi } from "../../store/api/store.api";

const STATUS_LABELS: Record<EmployeeStatus, string> = {
  ACTIVE: "正常",
  DISABLED: "已停用",
  CANCELLED: "已注销（离职）",
};
const GENDER_LABELS: Record<Gender, string> = { MALE: "男", FEMALE: "女", UNKNOWN: "未填写" };

const {
  data: profile,
  isPending,
  isError,
  error,
} = useQuery({
  queryKey: ["my-profile"],
  queryFn: () => employeeApi.me(),
});
// 门店名仅用于展示；无门店数据范围的账号可能拿到空列表，届时降级显示，不影响档案主体
const { data: storesData } = useQuery({
  queryKey: ["stores"],
  queryFn: () => storeApi.stores(),
  retry: false,
});
const storeNameById = computed(() => new Map((storesData.value ?? []).map((s) => [s.id, s.name])));

const p = computed(() => profile.value ?? null);
const affiliation = computed(() => {
  const me = p.value;
  if (!me) return "—";
  if (me.roles.some((r) => isHqRole(r))) return "总部职能（不绑定门店）";
  if (!me.storeId) return "未分配门店";
  return storeNameById.value.get(me.storeId) ?? "门店（名称不可见或已归档）";
});

/** 空值统一显示为「未填写」，避免出现 null / undefined 字样 */
const text = (v: string | null | undefined): string => (v && v.length > 0 ? v : "未填写");
const money = (n: number): string => `¥${n.toFixed(2)}`;
const dash = (v: string | null | undefined): string => (v && v.length > 0 ? v : "—");
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">我的档案</h2>
      <p class="text-xs text-muted-foreground">
        以下信息仅本人、超级管理员与财务可见；如发现信息有误，请联系超级管理员（人事）更新。
      </p>
    </div>

    <div
      v-if="isPending"
      class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-muted-foreground"
    >
      加载中…
    </div>
    <div
      v-else-if="isError"
      class="rounded-lg border bg-card px-3 py-12 text-center text-sm text-destructive"
    >
      加载失败：{{ error?.message }}
    </div>

    <template v-else-if="p">
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="rounded-lg border bg-card p-4">
          <h3 class="mb-3 text-sm font-medium">基本信息</h3>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
            <div>
              <dt class="text-xs text-muted-foreground">工号</dt>
              <dd class="font-mono">{{ p.employeeNo }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">姓名</dt>
              <dd>{{ p.name }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">性别</dt>
              <dd>{{ GENDER_LABELS[p.gender] }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">状态</dt>
              <dd>{{ STATUS_LABELS[p.status] }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">角色</dt>
              <dd class="flex flex-wrap gap-1">
                <span
                  v-for="r in p.roles"
                  :key="r"
                  class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                  >{{ ROLE_LABELS[r] }}</span
                >
              </dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">归属</dt>
              <dd>{{ affiliation }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">入职日期</dt>
              <dd>{{ p.hireDate }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">建档日期</dt>
              <dd>{{ p.createdAt.slice(0, 10) }}</dd>
            </div>
          </dl>
        </div>

        <div class="rounded-lg border bg-card p-4">
          <h3 class="mb-1 text-sm font-medium">联系方式</h3>
          <p class="mb-3 text-xs text-muted-foreground">隐私信息：仅本人、超级管理员与财务可见</p>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
            <div>
              <dt class="text-xs text-muted-foreground">手机号</dt>
              <dd class="font-mono">{{ p.phone }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">微信号</dt>
              <dd>{{ text(p.wechat) }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">电子邮箱</dt>
              <dd>{{ text(p.email) }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">身份证号</dt>
              <dd class="font-mono">{{ text(p.idCardNo) }}</dd>
            </div>
            <div class="col-span-2">
              <dt class="text-xs text-muted-foreground">现居住址</dt>
              <dd>{{ text(p.address) }}</dd>
            </div>
          </dl>
        </div>

        <div class="rounded-lg border bg-card p-4">
          <h3 class="mb-3 text-sm font-medium">紧急联系人</h3>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
            <div>
              <dt class="text-xs text-muted-foreground">姓名</dt>
              <dd>{{ text(p.emergencyContactName) }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">电话</dt>
              <dd class="font-mono">{{ text(p.emergencyContactPhone) }}</dd>
            </div>
          </dl>
        </div>

        <div class="rounded-lg border bg-card p-4">
          <h3 class="mb-1 text-sm font-medium">薪酬与发薪</h3>
          <p class="mb-3 text-xs text-muted-foreground">隐私信息：仅本人、超级管理员与财务可见</p>
          <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm">
            <div>
              <dt class="text-xs text-muted-foreground">月薪</dt>
              <dd class="font-medium">{{ money(p.monthlySalary) }}</dd>
            </div>
            <div>
              <dt class="text-xs text-muted-foreground">开户行</dt>
              <dd>{{ dash(p.bankName) }}</dd>
            </div>
            <div class="col-span-2">
              <dt class="text-xs text-muted-foreground">工资卡号</dt>
              <dd class="font-mono">{{ dash(p.bankCardNo) }}</dd>
            </div>
          </dl>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
/**
 * 员工管理（仅超级管理员可见，路由 meta.roles 控制）。
 * 服务端数据统一走 TanStack Query；写操作成功后失效 ['employees'] 缓存。
 *
 * 隐私：列表接口只回脱敏摘要（phoneMasked 等），不含明文隐私字段；
 * 「编辑」打开前先 employeeApi.get(id) 拉完整档案（明文），再交给表单弹窗。
 */
import { computed, ref } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  ROLE_CODES,
  ROLE_LABELS,
  isHqRole,
  type EmployeeListItem,
  type EmployeeProfile,
  type EmployeeStatus,
} from "@restaurant/shared";
import { employeeApi } from "../api/employee.api";
import { storeApi } from "../../store/api/store.api";
import EmployeeFormDialog from "../components/EmployeeFormDialog.vue";
import PermissionDialog from "../components/PermissionDialog.vue";
import ResetPasswordDialog from "../components/ResetPasswordDialog.vue";
import FundPinDialog from "../components/FundPinDialog.vue";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";

const STATUS_LABELS: Record<EmployeeStatus, string> = {
  ACTIVE: "正常",
  DISABLED: "已停用",
  CANCELLED: "已注销（离职）",
};

const page = ref(1);
const pageSize = ref(10);
const keywordInput = ref("");
const keyword = ref("");
const statusFilter = ref<"" | EmployeeStatus>("");
/** 角色筛选：后端早已支持 role 参数，此前界面没入口 */
const roleFilter = ref<"" | keyof typeof ROLE_LABELS>("");

const params = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  keyword: keyword.value || undefined,
  status: statusFilter.value || undefined,
  role: roleFilter.value || undefined,
}));

const { data, isPending, isError, error } = useQuery({
  queryKey: computed(() => ["employees", params.value]),
  queryFn: () => employeeApi.list(params.value),
});
const { data: storesData } = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const { data: orgUnitsData } = useQuery({
  queryKey: ["org-units"],
  queryFn: () => storeApi.orgUnits(),
});
const storeNameById = computed(() => new Map((storesData.value ?? []).map((s) => [s.id, s.name])));
const orgNameById = computed(() => new Map((orgUnitsData.value ?? []).map((u) => [u.id, u.name])));

/** 员工归属口径：总部职能不绑定门店；门店职能展示具体门店或组织授权范围 */
function affiliationText(e: EmployeeListItem): string {
  const roles = e.roles ?? [];
  if (roles.some((r) => isHqRole(r))) {
    if (roles.includes(ROLE_CODES.SUPER_ADMIN)) return "总部 · 全局全店";
    const n = e.scopeStoreIds?.length ?? 0;
    return n > 0 ? `总部 · 财务（限定 ${n} 家门店）` : "总部 · 财务（全店只读）";
  }
  if (e.storeId) return storeNameById.value.get(e.storeId) ?? "门店（已归档/未找到）";
  if (e.orgUnitId) return `${orgNameById.value.get(e.orgUnitId) ?? "组织节点"}（组织范围）`;
  return "未分配门店";
}

const rows = computed(() => data.value?.list ?? []);
const total = computed(() => data.value?.total ?? 0);
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));

function search() {
  keyword.value = keywordInput.value.trim();
  page.value = 1;
}
function resetFilters() {
  keywordInput.value = "";
  keyword.value = "";
  statusFilter.value = "";
  roleFilter.value = "";
  page.value = 1;
}

/** 权限来源：按角色 or 自定义例外（额外授予 / 收回的条数） */
function permissionSummary(e: EmployeeListItem): string {
  const grants = e.permissionGrants?.length ?? 0;
  const revokes = e.permissionRevokes?.length ?? 0;
  if (grants === 0 && revokes === 0) return "按角色";
  const parts: string[] = [];
  if (grants > 0) parts.push(`+${grants}`);
  if (revokes > 0) parts.push(`−${revokes}`);
  return `自定义 ${parts.join(" / ")}`;
}
function hasPermissionOverride(e: EmployeeListItem): boolean {
  return (e.permissionGrants?.length ?? 0) > 0 || (e.permissionRevokes?.length ?? 0) > 0;
}

// 弹窗状态
const formOpen = ref(false);
const editing = ref<EmployeeProfile | null>(null);
const passwordOpen = ref(false);
const passwordTarget = ref<EmployeeListItem | null>(null);
const fundPinOpen = ref(false);
const fundPinTarget = ref<EmployeeListItem | null>(null);
const permissionOpen = ref(false);
const permissionTarget = ref<EmployeeListItem | null>(null);

function openCreate() {
  editing.value = null;
  formOpen.value = true;
}
/**
 * 编辑前先拉详情：列表行只有脱敏值（138****5678），直接回填会把掩码写回库里。
 * 拉取失败只提示、不打开弹窗，避免用户对着空表单误以为档案未填写。
 */
const loadingEditId = ref<string | null>(null);
async function openEdit(employee: EmployeeListItem) {
  notice.value = "";
  loadingEditId.value = employee.id;
  try {
    const full = await employeeApi.get(employee.id);
    editing.value = full;
    formOpen.value = true;
  } catch (err) {
    noticeIsError.value = true;
    notice.value = err instanceof Error ? err.message : "加载员工档案失败，请稍后重试";
  } finally {
    loadingEditId.value = null;
  }
}
function openResetPassword(employee: EmployeeListItem) {
  passwordTarget.value = employee;
  passwordOpen.value = true;
}
function openFundPin(employee: EmployeeListItem) {
  fundPinTarget.value = employee;
  fundPinOpen.value = true;
}
function openPermissions(employee: EmployeeListItem) {
  permissionTarget.value = employee;
  permissionOpen.value = true;
}

// 行内动作
const notice = ref("");
const noticeIsError = ref(false);
const actingId = ref<string | null>(null);
const queryClient = useQueryClient();

async function runAction(
  employee: EmployeeListItem,
  action: () => Promise<EmployeeProfile>,
  okText: string,
) {
  notice.value = "";
  actingId.value = employee.id;
  try {
    await action();
    await queryClient.invalidateQueries({ queryKey: ["employees"] });
    noticeIsError.value = false;
    notice.value = okText;
  } catch (err) {
    noticeIsError.value = true;
    notice.value = err instanceof Error ? err.message : "操作失败，请稍后重试";
  } finally {
    actingId.value = null;
  }
}

// 确认对话框状态：{ 动作，标题，说明，按钮文案，危险 }
type PendingAction = {
  run: () => Promise<EmployeeProfile>;
  title: string;
  description: string;
  confirmText: string;
  okText: string;
  danger?: boolean;
};
const confirmOpen = ref(false);
const pending = ref<PendingAction | null>(null);

function askAction(action: PendingAction) {
  pending.value = action;
  confirmOpen.value = true;
}

function onConfirmAction() {
  const action = pending.value;
  confirmOpen.value = false;
  pending.value = null;
  if (!action) return;
  // 目标员工在 run 闭包中已绑定，直接执行动作
  void action
    .run()
    .then((employee) => {
      noticeIsError.value = false;
      notice.value = action.okText || `已处理 ${employee.name}`;
      return queryClient.invalidateQueries({ queryKey: ["employees"] });
    })
    .catch((err) => {
      noticeIsError.value = true;
      notice.value = err instanceof Error ? err.message : "操作失败，请稍后重试";
    });
}

function onDisable(employee: EmployeeListItem) {
  askAction({
    run: () => employeeApi.disable(employee.id),
    title: "停用员工账户",
    description: `确认停用 ${employee.name}（${employee.employeeNo}）？停用后无法登录，现有会话立即失效，可再启用。`,
    confirmText: "停用",
    okText: `已停用 ${employee.name}`,
  });
}

function onEnable(employee: EmployeeListItem) {
  void runAction(employee, () => employeeApi.enable(employee.id), `已启用 ${employee.name}`);
}

function onCancelEmployee(employee: EmployeeListItem) {
  askAction({
    run: () => employeeApi.cancel(employee.id),
    title: "注销员工账户",
    description: `确认注销 ${employee.name}（${employee.employeeNo}）？注销为终态，不可恢复，将记录离职日期。`,
    confirmText: "注销",
    okText: `已注销 ${employee.name}`,
    danger: true,
  });
}

function onSaved(employeeName?: string) {
  noticeIsError.value = false;
  notice.value = employeeName ? `已保存 ${employeeName}` : "已保存";
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">员工管理</h2>
        <p class="text-xs text-muted-foreground">
          入职建档由超级管理员办理：系统自动生成 11 位工号，分配角色与初始密码。
        </p>
        <p class="mt-0.5 text-xs text-muted-foreground">
          列表中的手机号已脱敏；微信、银行卡号、身份证号、住址等隐私信息仅在详情 /
          编辑中可见（仅本人、超管、财务可看）。
        </p>
      </div>
      <button
        class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground"
        @click="openCreate"
      >
        新建员工账户
      </button>
    </div>

    <!-- 筛选 -->
    <div class="flex flex-wrap items-center gap-2 text-sm">
      <input
        v-model="keywordInput"
        class="h-9 w-56 rounded-md border px-3"
        placeholder="工号 / 姓名 / 手机号"
        @keyup.enter="search"
      />
      <select
        v-model="statusFilter"
        class="h-9 rounded-md border px-2"
        @change="
          page = 1;
          search();
        "
      >
        <option value="">全部状态</option>
        <option value="ACTIVE">正常</option>
        <option value="DISABLED">已停用</option>
        <option value="CANCELLED">已注销</option>
      </select>
      <select
        v-model="roleFilter"
        class="h-9 rounded-md border px-2"
        @change="
          page = 1;
          search();
        "
      >
        <option value="">全部角色</option>
        <option v-for="(label, code) in ROLE_LABELS" :key="code" :value="code">{{ label }}</option>
      </select>
      <button class="h-9 rounded-md border px-3" @click="search">查询</button>
      <button class="h-9 rounded-md border px-3 text-muted-foreground" @click="resetFilters">
        重置
      </button>
    </div>

    <p
      v-if="notice"
      class="rounded-md border px-3 py-2 text-xs"
      :class="noticeIsError ? 'border-destructive text-destructive' : 'border-primary text-primary'"
    >
      {{ notice }}
    </p>

    <!-- 列表 -->
    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">工号</th>
            <th class="px-3 py-2 font-medium">姓名</th>
            <th class="px-3 py-2 font-medium">手机号</th>
            <th class="px-3 py-2 font-medium">角色</th>
            <th class="px-3 py-2 font-medium">权限</th>
            <th class="px-3 py-2 font-medium">所属门店 / 总部职能</th>
            <th class="px-3 py-2 font-medium">入职日期</th>
            <th class="px-3 py-2 font-medium">月薪（元）</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending">
            <td colspan="10" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="isError">
            <td colspan="10" class="px-3 py-8 text-center text-destructive">
              加载失败：{{ error?.message }}
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="10" class="px-3 py-8 text-center text-muted-foreground">暂无员工数据</td>
          </tr>
          <tr v-for="e in rows" v-else :key="e.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ e.employeeNo }}</td>
            <td class="px-3 py-2">{{ e.name }}</td>
            <td class="px-3 py-2 font-mono text-xs" title="已脱敏，完整号码见详情">
              {{ e.phoneMasked }}
            </td>
            <td class="px-3 py-2">
              <span class="flex flex-wrap gap-1">
                <span
                  v-for="r in e.roles"
                  :key="r"
                  class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                  >{{ ROLE_LABELS[r] }}</span
                >
              </span>
            </td>
            <td class="px-3 py-2 text-xs">
              <span
                :class="
                  hasPermissionOverride(e)
                    ? 'rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-amber-700'
                    : 'text-muted-foreground'
                "
                >{{ permissionSummary(e) }}</span
              >
            </td>
            <td class="px-3 py-2 text-xs">
              <span
                v-if="e.roles.some((r) => isHqRole(r))"
                class="rounded border border-primary/30 bg-primary/5 px-1.5 py-0.5 text-primary"
                >{{ affiliationText(e) }}</span
              >
              <span v-else>{{ affiliationText(e) }}</span>
            </td>
            <td class="px-3 py-2 text-xs">{{ e.hireDate }}</td>
            <td class="px-3 py-2 text-xs">{{ e.monthlySalary.toFixed(2) }}</td>
            <td class="px-3 py-2 text-xs">{{ STATUS_LABELS[e.status] }}</td>
            <td class="px-3 py-2">
              <div class="flex flex-wrap gap-1 text-xs">
                <button
                  class="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                  :disabled="loadingEditId === e.id"
                  @click="openEdit(e)"
                >
                  {{ loadingEditId === e.id ? "加载中…" : "编辑" }}
                </button>
                <button class="rounded border px-2 py-1 hover:bg-muted" @click="openPermissions(e)">
                  权限
                </button>
                <button
                  v-if="e.status === 'ACTIVE'"
                  class="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                  :disabled="actingId === e.id"
                  @click="onDisable(e)"
                >
                  停用
                </button>
                <button
                  v-if="e.status === 'DISABLED'"
                  class="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                  :disabled="actingId === e.id"
                  @click="onEnable(e)"
                >
                  启用
                </button>
                <button
                  class="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                  :disabled="actingId === e.id"
                  @click="openResetPassword(e)"
                >
                  重置密码
                </button>
                <button
                  v-if="e.status === 'ACTIVE'"
                  class="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                  :disabled="actingId === e.id"
                  @click="openFundPin(e)"
                >
                  复核PIN
                </button>
                <button
                  v-if="e.status !== 'CANCELLED'"
                  class="rounded border px-2 py-1 text-destructive hover:bg-muted disabled:opacity-50"
                  :disabled="actingId === e.id"
                  @click="onCancelEmployee(e)"
                >
                  注销
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 分页 -->
    <div class="flex items-center justify-end gap-3 text-xs text-muted-foreground">
      <span>共 {{ total }} 条 · 第 {{ page }} / {{ totalPages }} 页</span>
      <button
        class="rounded border px-2 py-1 disabled:opacity-40"
        :disabled="page <= 1"
        @click="page -= 1"
      >
        上一页
      </button>
      <button
        class="rounded border px-2 py-1 disabled:opacity-40"
        :disabled="page >= totalPages"
        @click="page += 1"
      >
        下一页
      </button>
    </div>

    <EmployeeFormDialog
      :open="formOpen"
      :employee="editing"
      @close="formOpen = false"
      @saved="onSaved(editing?.name)"
    />
    <PermissionDialog
      :open="permissionOpen"
      :employee="permissionTarget"
      @close="permissionOpen = false"
      @saved="onSaved(permissionTarget?.name)"
    />
    <ResetPasswordDialog
      :open="passwordOpen"
      :employee="passwordTarget"
      @close="
        passwordOpen = false;
        onSaved();
      "
    />
    <FundPinDialog
      :open="fundPinOpen"
      :employee="fundPinTarget"
      @close="
        fundPinOpen = false;
        onSaved();
      "
    />
    <ConfirmDialog
      v-model:open="confirmOpen"
      :title="pending?.title"
      :description="pending?.description"
      :confirm-text="pending?.confirmText ?? '确认'"
      :danger="pending?.danger ?? false"
      @confirm="onConfirmAction"
    />
  </section>
</template>

<script setup lang="ts">
/**
 * 权限配置（RBAC 运行时配置，仅超管可进）：
 * 运行时有效权限集 = 角色直接授权 ∪ 继承父角色的有效权限（后端按两张配置表计算并缓存）。
 *
 * 页面职责：
 * 1. 直接授权矩阵：权限码 × 角色可勾选，保存即覆盖该角色的直接授权；
 * 2. 角色继承边：每个角色的父角色（继承来源）可改，成环 / 自继承由服务端拒绝；
 * 3. 恢复默认：把两张表重置为 shared 代码里的默认矩阵；
 * 4. 参照区：shared 静态矩阵（PAGE_ACCESS / PAGE_VISIBILITY / POS_ACCESS）只读展示，便于对照"默认口径"。
 *
 * 写入后服务端递增权限缓存版本号，全量失效——已登录用户下一个请求即按新配置准入，无需重新登录。
 */
import { computed, reactive, ref, watch } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import {
  ALL_PERMISSIONS,
  ALL_ROLE_CODES,
  ORG_UNIT_LABELS,
  PAGE_ACCESS,
  PAGE_VISIBILITY,
  PERMISSION_GROUPS,
  PERMISSION_LABELS,
  POS_ACCESS,
  ROLE_LABELS,
  type EmployeePermissionException,
  type PermissionCode,
  type RoleCode,
  type ScopePreview,
} from "@restaurant/shared";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@restaurant/ui";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";
import { permissionApi } from "../api/permission.api";
import { employeeApi } from "../../employee/api/employee.api";
import { storeApi } from "../../store/api/store.api";

const queryClient = useQueryClient();

const {
  data: config,
  isPending: configPending,
  isError: configError,
  error: configErrorValue,
} = useQuery({ queryKey: ["rbac-config"], queryFn: () => permissionApi.config() });

// ---------- 直接授权矩阵（草稿态：按角色存可编辑集合，保存时整角色覆盖） ----------
/** 草稿：role → 勾选中的权限码集合（加载配置后同步） */
const drafts = reactive<Record<string, Set<PermissionCode>>>({});
const dirtyRoles = computed<RoleCode[]>(() => {
  const cfg = config.value;
  if (!cfg) return [];
  return ALL_ROLE_CODES.filter((role) => {
    const draft = drafts[role];
    if (!draft) return false;
    const saved = new Set(cfg.direct[role] ?? []);
    if (draft.size !== saved.size) return true;
    for (const p of draft) if (!saved.has(p)) return true;
    return false;
  });
});

watch(
  config,
  (cfg) => {
    if (!cfg) return;
    for (const role of ALL_ROLE_CODES) {
      // 只同步未改动的角色，避免刷新把正在编辑的勾选冲掉
      if (drafts[role] && dirtyRoles.value.includes(role)) continue;
      drafts[role] = new Set((cfg.direct[role] ?? []) as PermissionCode[]);
    }
  },
  { immediate: true },
);

function isGranted(role: RoleCode, permission: PermissionCode): boolean {
  return drafts[role]?.has(permission) ?? false;
}
function toggle(role: RoleCode, permission: PermissionCode): void {
  if (!drafts[role]) drafts[role] = new Set();
  if (drafts[role].has(permission)) drafts[role].delete(permission);
  else drafts[role].add(permission);
}

// 未分组兜底：新增权限码忘了登记分组时仍可见，不会被静默隐藏
const groupedPermissions = computed(
  (): Array<{ key: string; label: string; permissions: PermissionCode[] }> => {
    const known = new Set<PermissionCode>();
    const groups: Array<{ key: string; label: string; permissions: PermissionCode[] }> =
      PERMISSION_GROUPS.map((g) => {
        for (const p of g.permissions) known.add(p);
        return { key: g.key, label: g.label, permissions: [...g.permissions] };
      });
    const rest = ALL_PERMISSIONS.filter((p) => !known.has(p));
    if (rest.length > 0) groups.push({ key: "other", label: "其他", permissions: rest });
    return groups;
  },
);

const savingRole = ref<RoleCode | null>(null);
async function saveRole(role: RoleCode): Promise<void> {
  const draft = drafts[role];
  if (!draft) return;
  savingRole.value = role;
  try {
    await permissionApi.setRolePermissions(role, { permissions: [...draft] });
    toast.success(`「${ROLE_LABELS[role]}」权限已保存，立即生效`);
    await queryClient.invalidateQueries({ queryKey: ["rbac-config"] });
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "保存失败");
  } finally {
    savingRole.value = null;
  }
}
function discardRole(role: RoleCode): void {
  const saved = config.value?.direct[role] ?? [];
  drafts[role] = new Set(saved as PermissionCode[]);
}

// ---------- 继承边 ----------
const editingInherits = ref<RoleCode | null>(null);
const parentDraft = reactive(new Set<RoleCode>());
function openInherits(role: RoleCode): void {
  editingInherits.value = role;
  parentDraft.clear();
  for (const p of config.value?.inherits[role] ?? []) parentDraft.add(p);
}
function toggleParent(parent: RoleCode): void {
  if (parentDraft.has(parent)) parentDraft.delete(parent);
  else parentDraft.add(parent);
}
const savingInherits = ref(false);
async function saveInherits(): Promise<void> {
  const role = editingInherits.value;
  if (!role) return;
  savingInherits.value = true;
  try {
    await permissionApi.setRoleInherits(role, { parents: [...parentDraft] });
    toast.success(`「${ROLE_LABELS[role]}」的继承关系已保存`);
    editingInherits.value = null;
    await queryClient.invalidateQueries({ queryKey: ["rbac-config"] });
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "保存失败");
  } finally {
    savingInherits.value = false;
  }
}

// ---------- 统一二次确认（ConfirmDialog：危险操作高亮 + loading 防连点，不用浏览器原生确认框） ----------
interface PendingConfirm {
  title: string;
  description: string;
  confirmText: string;
  danger: boolean;
  run: () => Promise<void>;
}
const pendingConfirm = ref<PendingConfirm | null>(null);
const confirmOpen = computed({
  get: () => pendingConfirm.value !== null,
  set: (v: boolean) => {
    if (!v) pendingConfirm.value = null;
  },
});
const confirmLoading = ref(false);
async function runPendingConfirm(): Promise<void> {
  const pending = pendingConfirm.value;
  if (!pending || confirmLoading.value) return;
  confirmLoading.value = true;
  try {
    await pending.run();
    pendingConfirm.value = null;
  } finally {
    confirmLoading.value = false;
  }
}

// ---------- 恢复默认 ----------
const resetting = ref(false);
function resetToDefault(): void {
  pendingConfirm.value = {
    title: "恢复默认权限配置",
    description:
      "将把全部角色的直接授权与继承关系重置为系统默认矩阵，已做的自定义授权与账号级例外配置的参照关系会失效。确定继续？",
    confirmText: "恢复默认",
    danger: true,
    run: doResetToDefault,
  };
}
async function doResetToDefault(): Promise<void> {
  resetting.value = true;
  try {
    await permissionApi.reset();
    toast.success("已恢复默认权限配置");
    await queryClient.invalidateQueries({ queryKey: ["rbac-config"] });
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "恢复默认失败");
  } finally {
    resetting.value = false;
  }
}

// ---------- 账号级权限例外（按人配置，挂在员工档案上） ----------
const {
  data: overrides,
  isPending: overridesPending,
  isError: overridesError,
} = useQuery({ queryKey: ["rbac-overrides"], queryFn: () => permissionApi.overrides() });
const clearingOverrideId = ref<string | null>(null);

function permissionLabel(code: string): string {
  return PERMISSION_LABELS[code as PermissionCode] ?? code;
}

/** 清除某账号的例外：覆盖式写空数组，回到「完全按角色」口径（先二次确认） */
function clearOverride(row: EmployeePermissionException): void {
  pendingConfirm.value = {
    title: "清除账号权限例外",
    description: `清除「${row.name}」的账号权限例外？清除后该账号将完全按角色权限生效。`,
    confirmText: "确认清除",
    danger: true,
    run: () => doClearOverride(row),
  };
}
async function doClearOverride(row: EmployeePermissionException): Promise<void> {
  clearingOverrideId.value = row.id;
  try {
    await employeeApi.setPermissions(row.id, { grants: [], revokes: [] });
    toast.success(`已清除 ${row.name} 的账号权限例外`);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["rbac-overrides"] }),
      queryClient.invalidateQueries({ queryKey: ["employees"] }),
      queryClient.invalidateQueries({ queryKey: ["employee-permissions", row.id] }),
    ]);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "清除失败");
  } finally {
    clearingOverrideId.value = null;
  }
}

// ---------- 参照区：shared 静态矩阵 ----------
interface MatrixRow {
  key: string;
  label: string;
  note: string;
  roles: readonly RoleCode[];
}
const accessLabels: Record<keyof typeof PAGE_ACCESS, { label: string; note: string }> = {
  employees: { label: "员工管理", note: "账户、角色与门店归属" },
  financePayroll: { label: "薪资核算", note: "在职员工月薪汇总" },
  reportSales: { label: "销售报表", note: "全店营收与商品排行" },
  orderAdjustments: { label: "售后调整", note: "退款、退菜与折扣登记" },
  fundsDaily: { label: "资金日报", note: "跨店按日净额与售后汇总" },
  reportCost: { label: "成本分析", note: "真实食材成本与毛利（店外只读）" },
  expenses: { label: "期间费用", note: "直接归属门店的房租/水电/折旧/平台抽佣等录入" },
  targets: { label: "门店目标", note: "门店月度目标设定（店外）" },
  reportOverview: { label: "经营总览", note: "按月门店 × 指标一表看全 + 目标达成（店外只读）" },
  stockPurchases: { label: "采购入库·写", note: "建单与审核入库" },
  stockPurchasesRead: { label: "采购入库·读", note: "列表与详情，供成本审计追溯" },
  stockAdjust: { label: "库存盘点调整", note: "盘账差异调整" },
  printManagement: { label: "打印管理", note: "设备配置、异常确认与补打审批" },
  dailySettlement: { label: "日结·写", note: "日结锁定与反结（资金闸门）" },
  dailySettlementRead: { label: "日结·读", note: "日结单列表与详情" },
  diningTables: { label: "桌台档案配置", note: "店外配置桌台（读接口供店内开台，不设静态门槛）" },
  storeMenuWrite: { label: "门店菜品上架", note: "新增门店菜品（配置态）；沽清不在此列" },
  storeGoodsPrice: { label: "门店改价", note: "字段级：只拦 PATCH 的 price，沽清归前厅" },
  suppliers: { label: "供应商维护", note: "总部维护主数据；门店只读，用于采购单选供应商" },
  suppliersRead: { label: "供应商查看", note: "门店建采购单选供应商（只读）" },
  payables: { label: "应付账款", note: "看欠款与登记付款（采购入库自动生成）" },
};
const visibilityLabels: Record<keyof typeof PAGE_VISIBILITY, { label: string; note: string }> = {
  storeOrg: { label: "组织与门店", note: "组织树与门店档案" },
  consumerBrand: { label: "门店风格与品牌", note: "总部统一配置主题/模板/素材/公告，支持发布回滚" },
  storeCategories: { label: "商品分类", note: "总部配置" },
  storeGoods: { label: "品牌商品库", note: "商品、分类与分发范围" },
  storeMenu: { label: "门店菜品", note: "按数据范围看本店或全店" },
  orders: { label: "订单管理", note: "店外只读查询与收款审计" },
  reportCost: { label: "成本分析", note: "店外只读" },
  reportOverview: { label: "经营总览", note: "店外只读" },
  expenses: { label: "期间费用", note: "总部财务录入，直接归属门店" },
  suppliers: { label: "供应商", note: "总部维护，门店在采购单里选" },
  payables: { label: "应付账款", note: "总部看欠款、登记付款" },
  stockInventories: { label: "库存台账", note: "按数据范围看本店或全店" },
  diningTables: { label: "桌台管理", note: "店外配置桌台，店内收银台只读消费" },
  kds: { label: "后厨大屏", note: "后厨职能线接单大屏" },
  permissions: { label: "权限配置", note: "本页，仅超管" },
  operationLogs: { label: "操作日志", note: "关键动作审计留痕，按数据范围查看" },
};
const posLabels: Record<keyof typeof POS_ACCESS, { label: string; note: string }> = {
  floor: { label: "开台点单", note: "开台/换桌/并台/点单" },
  cashier: { label: "收款结账", note: "收款/结账/清台/交班" },
  dashboard: { label: "经营概况", note: "店内经营数字" },
  shiftRead: { label: "交班记录", note: "收银线与财务只读" },
};
function toRows<T extends Record<string, readonly RoleCode[]>>(
  matrix: T,
  labels: Record<keyof T, { label: string; note: string }>,
): MatrixRow[] {
  return (Object.keys(matrix) as Array<keyof T>).map((key) => ({
    key: String(key),
    label: labels[key].label,
    note: labels[key].note,
    roles: matrix[key],
  }));
}
const accessRows = toRows(PAGE_ACCESS, accessLabels);
const visibilityRows = toRows(PAGE_VISIBILITY, visibilityLabels);
const posRows = toRows(POS_ACCESS, posLabels);
const allows = (row: MatrixRow, role: RoleCode) => row.roles.includes(role);

// ---------- 可见门店预览：与后端真实鉴权共用同一套 scope 计算 ----------
const previewRole = ref<RoleCode>("STORE_MANAGER");
const previewOrgUnitId = ref<string>("");
const previewScopeStoreIds = ref<string[]>([]);
const orgUnitsQuery = useQuery({ queryKey: ["org-units"], queryFn: () => storeApi.orgUnits() });
const storesQuery = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const previewIsFinance = computed(() => previewRole.value === "FINANCE");
const previewQuery = useQuery({
  queryKey: computed(() => [
    "scope-preview",
    previewRole.value,
    previewOrgUnitId.value,
    [...previewScopeStoreIds.value].sort().join(","),
  ]),
  queryFn: () =>
    permissionApi.scopePreview({
      role: previewRole.value,
      ...(previewOrgUnitId.value ? { orgUnitId: previewOrgUnitId.value } : {}),
      ...(previewIsFinance.value && previewScopeStoreIds.value.length
        ? { scopeStoreIds: previewScopeStoreIds.value.join(",") }
        : {}),
    }),
});
const preview = computed<ScopePreview | null>(() => previewQuery.data.value ?? null);
// 总部根不作为员工挂点（与后端 fail-close 防线一致），不出现在选项里
const orgUnitOptions = computed(() =>
  (orgUnitsQuery.data.value ?? []).filter((u) => u.type !== "HQ"),
);
function togglePreviewStore(id: string) {
  const cur = previewScopeStoreIds.value;
  previewScopeStoreIds.value = cur.includes(id) ? cur.filter((s) => s !== id) : [...cur, id];
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold">权限配置</h2>
        <p class="text-xs text-muted-foreground">
          运行时有效权限集 = 角色直接授权 ∪
          继承的父角色权限；保存后立即生效（服务端权限缓存全量失效）。 数据范围（本店 /
          跨店）仍由服务端按门店归属统一兜底，不在此配置。
        </p>
      </div>
      <button
        class="h-9 rounded-md border px-3 text-sm"
        :disabled="resetting || configPending"
        @click="resetToDefault"
      >
        {{ resetting ? "恢复中…" : "恢复默认配置" }}
      </button>
    </div>

    <Card v-if="configError" class="border-destructive/40 bg-destructive/5">
      <CardContent class="py-3 text-sm text-destructive">
        读取权限配置失败：{{
          configErrorValue instanceof Error ? configErrorValue.message : "请稍后重试"
        }}
      </CardContent>
    </Card>

    <Card v-else>
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">一、角色直接授权（可勾选，按角色保存）</CardTitle>
        <CardDescription class="text-xs">
          ✓ 表示该角色被直接授予该权限码；继承自父角色的权限在运行时叠加，不在此显示。
          未保存的勾选仅在本地草稿中。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p v-if="configPending" class="py-6 text-center text-sm text-muted-foreground">加载中…</p>
        <div v-else class="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead class="min-w-40">权限码</TableHead>
                <TableHead v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">
                  <span class="block">{{ ROLE_LABELS[role] }}</span>
                  <span
                    v-if="dirtyRoles.includes(role)"
                    class="mt-1 block text-[10px] font-normal text-amber-600"
                    >未保存</span
                  >
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody v-for="group in groupedPermissions" :key="group.key">
              <TableRow class="bg-muted/40">
                <TableCell
                  :colspan="ALL_ROLE_CODES.length + 1"
                  class="py-1 text-xs font-medium text-muted-foreground"
                >
                  {{ group.label }}
                </TableCell>
              </TableRow>
              <TableRow v-for="perm in group.permissions" :key="perm">
                <TableCell>
                  <p class="font-medium">{{ PERMISSION_LABELS[perm] }}</p>
                  <p class="font-mono text-[11px] text-muted-foreground">{{ perm }}</p>
                </TableCell>
                <TableCell v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">
                  <input
                    type="checkbox"
                    class="h-4 w-4 cursor-pointer align-middle"
                    :checked="isGranted(role, perm)"
                    :aria-label="`${ROLE_LABELS[role]} - ${PERMISSION_LABELS[perm]}`"
                    @change="toggle(role, perm)"
                  />
                </TableCell>
              </TableRow>
              <TableRow v-if="group === groupedPermissions[groupedPermissions.length - 1]">
                <TableCell class="bg-muted/30" />
                <TableCell
                  v-for="role in ALL_ROLE_CODES"
                  :key="role"
                  class="bg-muted/30 text-center"
                >
                  <button
                    v-if="dirtyRoles.includes(role)"
                    class="rounded bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
                    :disabled="savingRole === role"
                    @click="saveRole(role)"
                  >
                    {{ savingRole === role ? "保存中…" : `保存${ROLE_LABELS[role]}` }}
                  </button>
                  <button
                    v-if="dirtyRoles.includes(role)"
                    class="ml-1 rounded border px-2 py-1 text-xs"
                    :disabled="savingRole === role"
                    @click="discardRole(role)"
                  >
                    放弃
                  </button>
                  <span v-if="!dirtyRoles.includes(role)" class="text-xs text-muted-foreground"
                    >—</span
                  >
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>

    <Card v-if="!configPending && !configError && config">
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">二、角色继承关系（RBAC1：可继承多个父角色）</CardTitle>
        <CardDescription class="text-xs">
          子角色自动获得全部父角色的有效权限。保存前服务端会试算是否成环（自继承 /
          循环继承会被拒绝）。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div class="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead class="min-w-40">角色</TableHead>
                <TableHead>继承的父角色</TableHead>
                <TableHead class="w-24 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="role in ALL_ROLE_CODES" :key="role">
                <TableCell>
                  <p class="font-medium">{{ ROLE_LABELS[role] }}</p>
                  <p class="font-mono text-[11px] text-muted-foreground">{{ role }}</p>
                </TableCell>
                <TableCell>
                  <div class="flex flex-wrap gap-1">
                    <Badge
                      v-for="parent in config.inherits[role] ?? []"
                      :key="parent"
                      variant="outline"
                      >{{ ROLE_LABELS[parent] }}</Badge
                    >
                    <span
                      v-if="(config.inherits[role] ?? []).length === 0"
                      class="text-xs text-muted-foreground"
                    >
                      无（独立授权）
                    </span>
                  </div>
                </TableCell>
                <TableCell class="text-right">
                  <button class="rounded border px-2 py-1 text-xs" @click="openInherits(role)">
                    编辑
                  </button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
        <p class="mt-3 text-xs text-muted-foreground">
          当前配置版本：<span class="font-mono">{{ config.version }}</span
          >（每次变更递增，旧缓存随之失效）
        </p>
      </CardContent>
    </Card>

    <!-- 账号级权限例外：按人叠加在角色基线之上 -->
    <Card>
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">三、账号级权限例外（按人配置）</CardTitle>
        <CardDescription class="text-xs">
          有效权限 = 角色基线 ∪ 额外授予 − 收回。例外随员工档案保存，改完下一次请求即生效；
          建档与日常调整在「员工管理」页办理，这里只做总览与清理。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p v-if="overridesPending" class="py-4 text-center text-sm text-muted-foreground">
          加载中…
        </p>
        <p v-else-if="overridesError" class="py-4 text-center text-sm text-destructive">
          读取账号例外失败，请稍后重试
        </p>
        <p
          v-else-if="!overrides || overrides.length === 0"
          class="py-4 text-center text-sm text-muted-foreground"
        >
          当前没有账号配置例外，所有账号都完全按角色权限生效。
        </p>
        <div v-else class="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead class="min-w-36">账号</TableHead>
                <TableHead class="min-w-32">角色</TableHead>
                <TableHead class="min-w-48">额外授予</TableHead>
                <TableHead class="min-w-48">收回</TableHead>
                <TableHead class="w-24 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="row in overrides" :key="row.id">
                <TableCell>
                  <p class="font-medium">{{ row.name }}</p>
                  <p class="font-mono text-[11px] text-muted-foreground">{{ row.employeeNo }}</p>
                </TableCell>
                <TableCell class="text-xs">
                  {{ row.roles.map((r) => ROLE_LABELS[r]).join(" / ") }}
                </TableCell>
                <TableCell>
                  <div class="flex flex-wrap gap-1">
                    <Badge
                      v-for="code in row.grants"
                      :key="code"
                      variant="outline"
                      class="border-emerald-300 text-emerald-700"
                      >{{ permissionLabel(code) }}</Badge
                    >
                    <span v-if="row.grants.length === 0" class="text-xs text-muted-foreground"
                      >—</span
                    >
                  </div>
                </TableCell>
                <TableCell>
                  <div class="flex flex-wrap gap-1">
                    <Badge
                      v-for="code in row.revokes"
                      :key="code"
                      variant="outline"
                      class="border-amber-300 text-amber-700"
                      >{{ permissionLabel(code) }}</Badge
                    >
                    <span v-if="row.revokes.length === 0" class="text-xs text-muted-foreground"
                      >—</span
                    >
                  </div>
                </TableCell>
                <TableCell class="text-right">
                  <button
                    class="rounded border px-2 py-1 text-xs disabled:opacity-50"
                    :disabled="clearingOverrideId === row.id || row.status === 'CANCELLED'"
                    @click="clearOverride(row)"
                  >
                    {{ clearingOverrideId === row.id ? "清除中…" : "清除例外" }}
                  </button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>

    <!-- 继承边编辑弹层 -->
    <div
      v-if="editingInherits"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      @click.self="editingInherits = null"
    >
      <div class="w-[420px] rounded-xl border bg-card p-6 shadow-lg">
        <h3 class="mb-1 text-base font-semibold">
          编辑「{{ ROLE_LABELS[editingInherits] }}」的继承父角色
        </h3>
        <p class="mb-4 text-xs text-muted-foreground">
          勾选该角色要继承哪些角色的权限；自身不可勾选，成环的组合会被服务端拒绝。
        </p>
        <div class="max-h-[50vh] space-y-1 overflow-y-auto">
          <label
            v-for="candidate in ALL_ROLE_CODES.filter((r) => r !== editingInherits)"
            :key="candidate"
            class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
          >
            <input
              type="checkbox"
              class="h-4 w-4"
              :checked="parentDraft.has(candidate)"
              @change="toggleParent(candidate)"
            />
            <span>{{ ROLE_LABELS[candidate] }}</span>
            <span class="font-mono text-[11px] text-muted-foreground">{{ candidate }}</span>
          </label>
        </div>
        <div class="mt-4 flex justify-end gap-2">
          <button class="h-9 rounded-md border px-3 text-sm" @click="editingInherits = null">
            取消
          </button>
          <button
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="savingInherits"
            @click="saveInherits"
          >
            {{ savingInherits ? "保存中…" : "保存" }}
          </button>
        </div>
      </div>
    </div>

    <!-- 参照区：代码里的默认矩阵 -->
    <details class="rounded-lg border bg-card">
      <summary class="cursor-pointer px-4 py-3 text-sm font-medium">
        四、共享矩阵参照（shared 代码默认口径，只读）
      </summary>
      <div class="space-y-4 p-4 pt-0">
        <div
          v-for="section in [
            { title: '页面与接口访问（PAGE_ACCESS）', rows: accessRows },
            { title: '菜单可见性（PAGE_VISIBILITY）', rows: visibilityRows },
            { title: '收银台操作（POS_ACCESS）', rows: posRows },
          ]"
          :key="section.title"
        >
          <h4 class="mb-2 text-xs font-medium text-muted-foreground">{{ section.title }}</h4>
          <div class="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead class="min-w-40">能力</TableHead>
                  <TableHead v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">
                    {{ ROLE_LABELS[role] }}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="row in section.rows" :key="row.key">
                  <TableCell>
                    <p class="font-medium">{{ row.label }}</p>
                    <p class="text-xs text-muted-foreground">{{ row.note }}</p>
                  </TableCell>
                  <TableCell v-for="role in ALL_ROLE_CODES" :key="role" class="text-center">
                    <span v-if="allows(row, role)" class="text-sm font-semibold text-primary"
                      >✓</span
                    >
                    <span v-else class="text-sm text-muted-foreground">—</span>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>
        <p class="text-xs text-muted-foreground">
          共 {{ ALL_ROLE_CODES.length }} 个角色 · {{ ALL_PERMISSIONS.length }} 个权限码 ·
          默认来源：<Badge variant="outline">@restaurant/shared</Badge>
        </p>
      </div>
    </details>

    <!-- 数据范围预览：与真实鉴权同源，改配置后可立即确认角色能看到哪些店 -->
    <Card>
      <CardHeader class="pb-2">
        <CardTitle class="text-sm">五、可见门店预览（角色 × 归属挂点）</CardTitle>
        <CardDescription class="text-xs">
          预览与后端鉴权共用同一套数据范围计算：换角色或挂点后立即看到该角色实际能访问的门店。
          总部根不作为员工挂点，不在选项中。
        </CardDescription>
      </CardHeader>
      <CardContent class="space-y-3">
        <div class="flex flex-wrap items-end gap-3">
          <label class="text-xs">
            <span class="mb-1 block text-muted-foreground">角色</span>
            <select v-model="previewRole" class="h-9 rounded-md border bg-background px-2 text-sm">
              <option v-for="role in ALL_ROLE_CODES" :key="role" :value="role">
                {{ ROLE_LABELS[role] }}
              </option>
            </select>
          </label>
          <label v-if="!previewIsFinance" class="text-xs">
            <span class="mb-1 block text-muted-foreground">归属挂点（留空 = 无归属）</span>
            <select
              v-model="previewOrgUnitId"
              class="h-9 min-w-56 rounded-md border bg-background px-2 text-sm"
            >
              <option value="">无归属（普通角色零范围 / 全局角色全店）</option>
              <option v-for="unit in orgUnitOptions" :key="unit.id" :value="unit.id">
                {{ ORG_UNIT_LABELS[unit.type] }} · {{ unit.name }}
              </option>
            </select>
          </label>
        </div>
        <!-- 财务：指定门店范围（白名单）；不勾 = 全店只读，勾选 = 仅这几家店 -->
        <div v-if="previewIsFinance" class="space-y-2">
          <p class="text-xs text-muted-foreground">
            财务指定门店范围（可多选）：不勾选 = 全店只读；勾选后仅看这几家店。
          </p>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="store in storesQuery.data.value ?? []"
              :key="store.id"
              type="button"
              class="rounded-md border px-2 py-1 text-xs"
              :class="
                previewScopeStoreIds.includes(store.id)
                  ? 'border-primary text-primary'
                  : 'text-muted-foreground'
              "
              @click="togglePreviewStore(store.id)"
            >
              {{ store.name }}
            </button>
            <button
              v-if="previewScopeStoreIds.length"
              type="button"
              class="rounded-md border px-2 py-1 text-xs text-muted-foreground"
              @click="previewScopeStoreIds = []"
            >
              清除（回到全店）
            </button>
          </div>
        </div>
        <div v-if="previewQuery.isPending.value" class="text-xs text-muted-foreground">计算中…</div>
        <div v-else-if="preview" class="space-y-2">
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <span class="text-muted-foreground">数据范围：</span>
            <Badge v-if="preview.anchor" variant="outline">
              {{ ORG_UNIT_LABELS[preview.anchor.type] }} · {{ preview.anchor.name }}
            </Badge>
            <Badge v-else variant="outline">不按挂点限制</Badge>
            <span class="text-muted-foreground">
              {{
                preview.crossStore
                  ? "跨店（全部门店）"
                  : previewIsFinance
                    ? "仅指定门店"
                    : "仅挂点子树门店"
              }}
              ·
              {{ preview.dataScopeWritable ? "可写" : "只读" }}
            </span>
          </div>
          <div v-if="preview.stores.length" class="flex flex-wrap gap-2">
            <Badge v-for="store in preview.stores" :key="store.id" variant="outline">{{
              store.name
            }}</Badge>
          </div>
          <p v-else class="text-xs text-amber-600">零范围：该角色在当前归属下看不到任何门店。</p>
        </div>
      </CardContent>
    </Card>

    <ConfirmDialog
      v-model:open="confirmOpen"
      :title="pendingConfirm?.title ?? ''"
      :description="pendingConfirm?.description ?? ''"
      :confirm-text="pendingConfirm?.confirmText ?? '确认'"
      :danger="pendingConfirm?.danger ?? false"
      :loading="confirmLoading"
      @confirm="runPendingConfirm"
    />
  </section>
</template>

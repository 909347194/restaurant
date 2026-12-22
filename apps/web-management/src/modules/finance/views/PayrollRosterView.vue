<script setup lang="ts">
/**
 * 发薪名册：财务 / 超管只读，在职员工 + 发薪必需的联系方式与银行卡。
 * 数据来自 GET /employees/payroll-roster——门店范围由后端 resolveStoreScope 收口
 * （财务白名单生效：白名单外的门店选不到也查不到；跨店时带上总部未分配员工，与薪资核算同口径）。
 *
 * 隐私保护：
 * - 页面默认全部打码展示（shared 的 mask* 与后端列表同一套规则）；
 * - 点「显示完整信息」需二次确认，切回明文，离开页面不持久化；
 * - 导出 Excel 含完整明文，导出前再次确认并提示妥善保管。
 */
import { computed, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import {
  maskBankCardNo,
  maskEmail,
  maskIdCardNo,
  maskPhone,
  maskWechat,
  type PayrollRosterItem,
} from "@restaurant/shared";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";
import { exportExcel } from "@/shared/utils/export-excel";
import { todayISO } from "@/shared/utils/date";
import { storeApi } from "@/modules/store/api/store.api";
import { employeeApi } from "@/modules/employee/api/employee.api";

const storeId = ref<string>("");
const keywordInput = ref("");
const keyword = ref("");
const reveal = ref(false);

/** 经营统计口径：默认按数据范围「全部门店」汇总（不跟随顶栏「当前门店」的作业上下文），
 * 本页下拉只做临时下钻；单店账号无需选择，选择器隐藏。 */
const { data: stores } = useQuery({ queryKey: ["stores"], queryFn: () => storeApi.stores() });
const storeList = computed(() => stores.value ?? []);
const isCrossStore = computed(() => storeList.value.length > 1);

const params = computed(() => ({
  storeId: storeId.value || undefined,
  keyword: keyword.value || undefined,
}));
const {
  data: roster,
  isPending,
  isError,
  error,
  isFetching,
  refetch,
} = useQuery({
  queryKey: computed(() => ["payroll-roster", params.value]),
  queryFn: () => employeeApi.payrollRoster(params.value),
});
const rows = computed<PayrollRosterItem[]>(() => roster.value ?? []);

function search() {
  keyword.value = keywordInput.value.trim();
}
function resetFilters() {
  storeId.value = "";
  keywordInput.value = "";
  keyword.value = "";
}

const TOTAL_SALARY = computed(() => rows.value.reduce((sum, r) => sum + r.monthlySalary, 0));
const money = (n: number) => `¥${n.toFixed(2)}`;

/** 打码展示：显示完整信息关闭时套 mask；字段为空显示「—」 */
function shown(value: string | null | undefined, masker: (v: string) => string): string {
  if (!value) return "—";
  return reveal.value ? value : masker(value);
}
function plain(value: string | null | undefined): string {
  if (!value) return "—";
  return reveal.value ? value : "••••••（已隐藏）";
}

/** 过滤条件（门店/关键字）一变就回到打码态：避免切换查询后明文泄露到另一批员工 */
watch(params, () => {
  reveal.value = false;
});

/** 隐私二次确认：走统一 ConfirmDialog（danger 高亮 + 键盘可达），不弹出浏览器原生确认框 */
type PrivacyConfirm = "reveal" | "export";
const pendingConfirm = ref<PrivacyConfirm | null>(null);
const confirmOpen = computed({
  get: () => pendingConfirm.value !== null,
  set: (v: boolean) => {
    if (!v) pendingConfirm.value = null;
  },
});
const confirmTitle = computed(() =>
  pendingConfirm.value === "reveal" ? "显示完整隐私信息" : "导出含隐私信息的 Excel",
);
const confirmDescription = computed(() => {
  if (pendingConfirm.value === "reveal") {
    return "即将显示员工完整隐私信息（手机号、微信、邮箱、身份证号、住址、银行卡号）。请确认当前屏幕无人旁观，且信息仅用于发薪核对。";
  }
  return `导出的 Excel 将包含 ${rows.value.length} 名员工的完整隐私信息（含手机号、身份证号、银行卡号、住址等明文）。请妥善保管，仅用于发薪，切勿转发。确认导出？`;
});
const confirmText = computed(() => (pendingConfirm.value === "reveal" ? "确认显示" : "确认导出"));

function toggleReveal() {
  if (reveal.value) {
    reveal.value = false;
    return;
  }
  pendingConfirm.value = "reveal";
}

function onExport() {
  if (rows.value.length === 0) return;
  pendingConfirm.value = "export";
}

function onConfirm() {
  const action = pendingConfirm.value;
  pendingConfirm.value = null;
  if (action === "reveal") reveal.value = true;
  else if (action === "export") void doExport();
}

async function doExport() {
  await exportExcel(`发薪名册_${todayISO()}.xlsx`, [
    {
      name: "发薪名册",
      headers: [
        "工号",
        "姓名",
        "门店",
        "入职日期",
        "月薪",
        "开户行",
        "工资卡号",
        "身份证号",
        "手机号",
        "微信号",
        "电子邮箱",
        "现居住址",
        "紧急联系人",
        "紧急联系人电话",
      ],
      rows: rows.value.map((r) => ({
        工号: r.employeeNo,
        姓名: r.name,
        门店: r.storeName,
        入职日期: r.hireDate,
        月薪: r.monthlySalary,
        开户行: r.bankName ?? "",
        工资卡号: r.bankCardNo ?? "",
        身份证号: r.idCardNo ?? "",
        手机号: r.phone,
        微信号: r.wechat ?? "",
        电子邮箱: r.email ?? "",
        现居住址: r.address ?? "",
        紧急联系人: r.emergencyContactName ?? "",
        紧急联系人电话: r.emergencyContactPhone ?? "",
      })),
    },
  ]);
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="text-lg font-semibold">发薪名册</h2>
        <p class="text-xs text-muted-foreground">
          财务 / 超级管理员只读 · 在职员工 · 含隐私信息（仅本人、超管、财务可见），默认打码展示。
        </p>
        <p class="mt-0.5 text-xs text-muted-foreground">
          门店范围随账号数据范围确定；跨店查看时包含总部 / 未分配门店员工，与「薪资核算」同口径。
        </p>
      </div>
      <div class="flex items-center gap-2">
        <button
          class="h-8 rounded-md border px-3 text-xs"
          :class="reveal ? 'border-destructive text-destructive' : 'text-muted-foreground'"
          @click="toggleReveal"
        >
          {{ reveal ? "隐藏完整信息" : "显示完整信息" }}
        </button>
        <button
          class="h-8 rounded-md border px-3 text-xs disabled:opacity-50"
          :disabled="isFetching"
          @click="refetch()"
        >
          {{ isFetching ? "刷新中…" : "刷新" }}
        </button>
        <button
          class="h-8 rounded-md bg-primary px-3 text-xs text-primary-foreground disabled:opacity-50"
          :disabled="rows.length === 0"
          @click="onExport"
        >
          导出 Excel
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-sm">
      <select v-if="isCrossStore" v-model="storeId" class="h-9 rounded-md border bg-background px-2" aria-label="门店筛选">
        <option value="">全部门店（数据范围内）</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <input
        v-model="keywordInput"
        class="h-9 w-56 rounded-md border px-3"
        placeholder="工号 / 姓名 / 手机号"
        @keyup.enter="search"
      />
      <button class="h-9 rounded-md border px-3" @click="search">查询</button>
      <button class="h-9 rounded-md border px-3 text-muted-foreground" @click="resetFilters">
        重置
      </button>
      <span class="ml-auto text-xs text-muted-foreground">
        共 {{ rows.length }} 人 · 月薪合计 {{ money(TOTAL_SALARY) }}
      </span>
    </div>

    <p
      v-if="reveal"
      class="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
    >
      当前正在显示完整隐私信息，请勿截屏或让无关人员旁观；用完请点「隐藏完整信息」。
    </p>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">工号</th>
            <th class="px-3 py-2 font-medium">姓名</th>
            <th class="px-3 py-2 font-medium">门店</th>
            <th class="px-3 py-2 font-medium">月薪（元）</th>
            <th class="px-3 py-2 font-medium">开户行</th>
            <th class="px-3 py-2 font-medium">工资卡号</th>
            <th class="px-3 py-2 font-medium">身份证号</th>
            <th class="px-3 py-2 font-medium">手机号</th>
            <th class="px-3 py-2 font-medium">微信号</th>
            <th class="px-3 py-2 font-medium">电子邮箱</th>
            <th class="px-3 py-2 font-medium">现居住址</th>
            <th class="px-3 py-2 font-medium">紧急联系人</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending">
            <td colspan="12" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
          </tr>
          <tr v-else-if="isError">
            <td colspan="12" class="px-3 py-8 text-center text-destructive">
              加载失败：{{ error?.message }}
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="12" class="px-3 py-8 text-center text-muted-foreground">
              数据范围内暂无在职员工
            </td>
          </tr>
          <tr v-for="r in rows" v-else :key="r.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ r.employeeNo }}</td>
            <td class="px-3 py-2">{{ r.name }}</td>
            <td class="px-3 py-2 text-xs">{{ r.storeName }}</td>
            <td class="px-3 py-2 text-xs">{{ r.monthlySalary.toFixed(2) }}</td>
            <td class="px-3 py-2 text-xs">
              {{ reveal ? (r.bankName ?? "—") : plain(r.bankName) }}
            </td>
            <td class="px-3 py-2 font-mono text-xs">{{ shown(r.bankCardNo, maskBankCardNo) }}</td>
            <td class="px-3 py-2 font-mono text-xs">{{ shown(r.idCardNo, maskIdCardNo) }}</td>
            <td class="px-3 py-2 font-mono text-xs">{{ shown(r.phone, maskPhone) }}</td>
            <td class="px-3 py-2 text-xs">{{ shown(r.wechat, maskWechat) }}</td>
            <td class="px-3 py-2 text-xs">{{ shown(r.email, maskEmail) }}</td>
            <td class="px-3 py-2 text-xs">{{ plain(r.address) }}</td>
            <td class="px-3 py-2 text-xs">
              <template v-if="r.emergencyContactName || r.emergencyContactPhone">
                {{ r.emergencyContactName ?? "—" }} ·
                {{ shown(r.emergencyContactPhone, maskPhone) }}
              </template>
              <template v-else>—</template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <ConfirmDialog
      v-model:open="confirmOpen"
      :title="confirmTitle"
      :description="confirmDescription"
      :confirm-text="confirmText"
      danger
      @confirm="onConfirm"
    />
  </section>
</template>

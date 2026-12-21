<script setup lang="ts">
/**
 * 公告管理（总部职能域专用 · 方案 A）：
 * - 菜单/路由门槛 = 权限码 announcement:publish ∧ HQ 角色域（router/routes.ts roleDomain）。
 *   该权限码种子也授予店长，但店长发公告走 App「工作台 → 公告」（范围锁本店）；店长在 web 保持轻、不出现本页。
 * - 定位：总部低频/批量/精确定时发布 + 全公司公告台账（含已撤回、撤回人、署名快照）。
 * - 范围（对齐 shared createAnnouncementSchema）：ALL 全部门店（仅总部可发）/ STORES 指定门店多选 1..500 家。
 * - 状态由服务端按当前时间与撤回状态计算（展示中 / 未开始 / 已过期 / 已撤回），前端只按 status 渲染。
 * - 发布 / 撤回均写操作日志（ANNOUNCEMENT_PUBLISH / ANNOUNCEMENT_REVOKE），来源端由服务端自动记录。
 */
import { computed, reactive, ref, watchEffect } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_MAX_DURATION_DAYS,
  ANNOUNCEMENT_SCOPE_LABELS,
  ANNOUNCEMENT_SCOPE_TYPES,
  ANNOUNCEMENT_STATUS_LABELS,
  ANNOUNCEMENT_STORES_MAX,
  ANNOUNCEMENT_TITLE_MAX,
  ROLE_LABELS,
  isHqRole,
  type Announcement,
  type AnnouncementScopeType,
  type AnnouncementStatus,
  type AnnouncementStoreTarget,
  type CreateAnnouncementInput,
  type RoleCode,
  type Store,
} from "@restaurant/shared";
import ConfirmDialog from "@/shared/feedback/ConfirmDialog.vue";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { storeApi } from "@/modules/store/api/store.api";
import { announcementApi } from "../api/announcement.api";

const auth = useAuthStore();
const queryClient = useQueryClient();

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** 台账状态筛选顺序：先看在展/待生效，再看归档 */
const STATUS_FILTER_ORDER: readonly AnnouncementStatus[] = [
  "ACTIVE",
  "SCHEDULED",
  "EXPIRED",
  "REVOKED",
];
/** 结束时间快捷时长（相对开始时间） */
const DURATION_PRESETS = [
  { label: "2 小时", hours: 2 },
  { label: "8 小时", hours: 8 },
  { label: "1 天", hours: 24 },
  { label: "3 天", hours: 72 },
  { label: "7 天", hours: 168 },
] as const;

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// ---------- 当前登录人：总部职能域判定与署名预览 ----------
const hqRole = computed<RoleCode | null>(
  () => (auth.user?.roles ?? []).find((role) => isHqRole(role)) ?? null,
);
/** 「全部门店」范围仅总部职能域可发（后端同样校验：非总部发 ALL → 403） */
const canPublishAll = computed(() => hqRole.value !== null);
const signatureHint = computed(() => {
  const name = auth.user?.name ?? "当前登录人";
  const title = hqRole.value ? `总部 · ${ROLE_LABELS[hqRole.value]}` : "身份快照";
  return `发布后署名：${name} · ${title}（发布时快照，不可修改）`;
});

// ---------- 发布表单 ----------
const form = reactive({
  title: "",
  body: "",
  scopeType: "ALL" as AnnouncementScopeType,
  storeIds: [] as string[],
  startAt: toLocalInput(new Date()),
  endAt: toLocalInput(new Date(Date.now() + 4 * HOUR_MS)),
});
const submitting = ref(false);

// 非总部视角（正常不会进到本页，路由已拦）：不提供「全部门店」，默认锁定本人所属门店
watchEffect(() => {
  if (canPublishAll.value) return;
  if (form.scopeType === "ALL") form.scopeType = "STORES";
  if (form.storeIds.length === 0 && auth.user?.storeId) form.storeIds = [auth.user.storeId];
});

// 门店候选：统一取 GET /store/stores（后端已按数据范围收口，财务白名单时只出现白名单门店）
const { data: storesData, isPending: storesPending } = useQuery({
  queryKey: ["stores"],
  queryFn: () => storeApi.stores(),
});
const storeList = computed<Store[]>(() => storesData.value ?? []);
const storeKeyword = ref("");
const filteredStores = computed(() => {
  const kw = storeKeyword.value.trim().toLowerCase();
  if (!kw) return storeList.value;
  return storeList.value.filter((s) => s.name.toLowerCase().includes(kw));
});
/** 已选门店（按已选顺序展示；门店列表尚未加载时退化为占位名） */
const selectedStores = computed<AnnouncementStoreTarget[]>(() =>
  form.storeIds.map((id) => {
    const hit = storeList.value.find((s) => s.id === id);
    return { id, name: hit?.name ?? "门店加载中…" };
  }),
);
const storeLimitReached = computed(() => form.storeIds.length >= ANNOUNCEMENT_STORES_MAX);

function toggleStore(storeId: string): void {
  if (form.storeIds.includes(storeId)) {
    form.storeIds = form.storeIds.filter((id) => id !== storeId);
    return;
  }
  if (storeLimitReached.value) {
    toast.warning(`指定门店最多 ${ANNOUNCEMENT_STORES_MAX} 家`);
    return;
  }
  form.storeIds = [...form.storeIds, storeId];
}

function selectFilteredStores(): void {
  const merged = [...form.storeIds];
  for (const store of filteredStores.value) {
    if (merged.length >= ANNOUNCEMENT_STORES_MAX) break;
    if (!merged.includes(store.id)) merged.push(store.id);
  }
  form.storeIds = merged;
}

function clearSelectedStores(): void {
  form.storeIds = [];
}

const durationText = computed(() => {
  const start = new Date(form.startAt).getTime();
  const end = new Date(form.endAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return "";
  const hours = (end - start) / HOUR_MS;
  return hours >= 24 && hours % 24 === 0
    ? `持续 ${hours / 24} 天`
    : `持续 ${Number(hours.toFixed(1))} 小时`;
});

function applyDuration(hours: number): void {
  const start = new Date(form.startAt);
  const base = Number.isNaN(start.getTime()) ? new Date() : start;
  form.endAt = toLocalInput(new Date(base.getTime() + hours * HOUR_MS));
}
function setStartNow(): void {
  form.startAt = toLocalInput(new Date());
}

async function submit(): Promise<void> {
  if (submitting.value) return;
  const title = form.title.trim();
  const body = form.body.trim();
  if (!title || !body) {
    toast.error("请填写公告标题和内容");
    return;
  }
  const start = new Date(form.startAt);
  const end = new Date(form.endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    toast.error("请填写生效开始和结束时间");
    return;
  }
  if (end.getTime() <= start.getTime()) {
    toast.error("结束时间必须晚于开始时间");
    return;
  }
  if (end.getTime() - start.getTime() > ANNOUNCEMENT_MAX_DURATION_DAYS * DAY_MS) {
    toast.error(`单条公告最长持续 ${ANNOUNCEMENT_MAX_DURATION_DAYS} 天`);
    return;
  }
  if (form.scopeType === "ALL" && !canPublishAll.value) {
    toast.error("只有总部账号可以发布全部门店公告");
    return;
  }
  if (form.scopeType === "STORES") {
    if (form.storeIds.length === 0) {
      toast.error("请选择至少一个门店");
      return;
    }
    if (form.storeIds.length > ANNOUNCEMENT_STORES_MAX) {
      toast.error(`指定门店最多 ${ANNOUNCEMENT_STORES_MAX} 家`);
      return;
    }
  }
  const payload: CreateAnnouncementInput = {
    title,
    body,
    scopeType: form.scopeType,
    ...(form.scopeType === "STORES" ? { storeIds: [...form.storeIds] } : {}),
    startAt: start.toISOString(),
    endAt: end.toISOString(),
  };
  submitting.value = true;
  try {
    await announcementApi.publish(payload);
    toast.success("公告已发布：生效时间窗内展示在员工 App 群聊顶部");
    form.title = "";
    form.body = "";
    form.startAt = toLocalInput(new Date());
    form.endAt = toLocalInput(new Date(Date.now() + 4 * HOUR_MS));
    await queryClient.invalidateQueries({ queryKey: ["announcements-manage"] });
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "发布失败");
  } finally {
    submitting.value = false;
  }
}

// ---------- 公告台账（管理列表：含已撤回） ----------
// 状态由服务端按当前时间计算，30s 轮询让「未开始 → 展示中 → 已过期」翻转无需手动刷新
const { data, isPending, isFetching, isError, error, refetch } = useQuery({
  queryKey: ["announcements-manage"],
  queryFn: () => announcementApi.manageList(),
  refetchInterval: 30_000,
});
const rows = computed<Announcement[]>(() => data.value?.items ?? []);

const filterStatus = ref<"" | AnnouncementStatus>("");
const filterScope = ref<"" | AnnouncementScopeType>("");
const filterStoreId = ref("");
const hasFilter = computed(
  () => filterStatus.value !== "" || filterScope.value !== "" || filterStoreId.value !== "",
);
/** 台账筛选（纯前端，管理列表一次返回范围内全部 ≤100 条） */
const filteredRows = computed<Announcement[]>(() =>
  rows.value.filter((row) => {
    if (filterStatus.value && row.status !== filterStatus.value) return false;
    if (filterScope.value && row.scopeType !== filterScope.value) return false;
    // 「涉及门店」：覆盖该店的公告 = 全部门店公告 + 指定门店包含该店的公告
    if (filterStoreId.value) {
      const covers =
        row.scopeType === "ALL" || row.stores.some((store) => store.id === filterStoreId.value);
      if (!covers) return false;
    }
    return true;
  }),
);
function resetFilters(): void {
  filterStatus.value = "";
  filterScope.value = "";
  filterStoreId.value = "";
}

function formatTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : "—";
}

function statusVariant(status: AnnouncementStatus): string {
  switch (status) {
    case "ACTIVE":
      return "border-green-500/40 bg-green-500/10 text-green-700";
    case "SCHEDULED":
      return "border-blue-500/40 bg-blue-500/10 text-blue-700";
    case "EXPIRED":
      return "border bg-muted text-muted-foreground";
    case "REVOKED":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    default:
      return "border bg-muted text-muted-foreground";
  }
}

/** 指定门店摘要：≤3 家全列出；>3 家折叠「前三家 等 N 家」（完整名单放 title 悬浮） */
function storeNamesSummary(stores: readonly AnnouncementStoreTarget[]): string {
  if (stores.length === 0) return "—";
  if (stores.length <= 3) return stores.map((s) => s.name).join("、");
  return `${stores
    .slice(0, 3)
    .map((s) => s.name)
    .join("、")} 等 ${stores.length} 家`;
}
function storeNamesFull(stores: readonly AnnouncementStoreTarget[]): string {
  return stores.map((s) => s.name).join("、");
}
function scopeText(row: Announcement): string {
  if (row.scopeType === "ALL") return ANNOUNCEMENT_SCOPE_LABELS.ALL;
  return row.stores.length > 0
    ? `${ANNOUNCEMENT_SCOPE_LABELS.STORES} · ${row.stores.length} 家`
    : ANNOUNCEMENT_SCOPE_LABELS.STORES;
}

// ---------- 撤回（二次确认 + 危险高亮） ----------
const revokeOpen = ref(false);
const revokeTarget = ref<Announcement | null>(null);
const revoking = ref(false);
const revokeDescription = computed(() => {
  const target = revokeTarget.value;
  if (!target) return "";
  return `公告「${target.title}」（${scopeText(target)}）将立即从员工端消失：App 群聊顶部悬浮条与公告列表不再展示。撤回后不可恢复，撤回记录、撤回人与撤回时间会保留在台账与操作日志中。`;
});
function askRevoke(row: Announcement): void {
  revokeTarget.value = row;
  revokeOpen.value = true;
}
async function confirmRevoke(): Promise<void> {
  const target = revokeTarget.value;
  if (!target || revoking.value) return;
  revoking.value = true;
  try {
    await announcementApi.revoke(target.id);
    toast.success("已撤回：员工端立即消失，台账保留撤回记录与撤回人");
    revokeOpen.value = false;
    revokeTarget.value = null;
    await queryClient.invalidateQueries({ queryKey: ["announcements-manage"] });
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "撤回失败");
  } finally {
    revoking.value = false;
  }
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">公告管理</h2>
      <p class="mt-1 max-w-4xl text-xs text-muted-foreground">
        总部职能域（含超管）在网页端发布与台账管理：支持全部门店 /
        指定门店多选与精确起止时间；生效时间窗内展示在员工 App
        群聊顶部，过期自动消失、撤回立即消失并保留撤回记录。店长发公告请走 App「工作台 →
        公告」（范围锁本店）。
      </p>
    </div>

    <!-- 发布表单 -->
    <form class="rounded-lg border bg-card" @submit.prevent="submit">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div>
          <h3 class="text-sm font-semibold">发布新公告</h3>
          <p class="mt-0.5 text-xs text-muted-foreground">
            未到开始时间不展示；单条最长持续 {{ ANNOUNCEMENT_MAX_DURATION_DAYS }} 天
          </p>
        </div>
        <span class="rounded-md border bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
          {{ signatureHint }}
        </span>
      </div>

      <div class="space-y-4 p-4">
        <div class="grid gap-4 lg:grid-cols-2">
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-muted-foreground">
              公告标题（{{ form.title.length }}/{{ ANNOUNCEMENT_TITLE_MAX }}）
            </span>
            <input
              v-model="form.title"
              type="text"
              :maxlength="ANNOUNCEMENT_TITLE_MAX"
              placeholder="例如：今天下午 15:00 前厅例会"
              class="h-9 rounded-md border bg-background px-2 text-sm"
            />
          </label>

          <div class="flex flex-col gap-1 text-sm">
            <span class="text-muted-foreground">发布范围</span>
            <div class="flex flex-wrap items-center gap-2">
              <div class="inline-flex rounded-md border p-0.5" role="group" aria-label="发布范围">
                <button
                  type="button"
                  class="h-8 rounded px-3 text-xs font-medium transition-colors"
                  :class="
                    form.scopeType === 'ALL'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-muted'
                  "
                  :disabled="!canPublishAll"
                  :title="canPublishAll ? undefined : '只有总部账号可以发布全部门店公告'"
                  @click="form.scopeType = 'ALL'"
                >
                  全部门店
                </button>
                <button
                  type="button"
                  class="h-8 rounded px-3 text-xs font-medium transition-colors"
                  :class="
                    form.scopeType === 'STORES'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-muted'
                  "
                  @click="form.scopeType = 'STORES'"
                >
                  指定门店{{ form.storeIds.length > 0 ? `（${form.storeIds.length}）` : "" }}
                </button>
              </div>
              <span class="text-xs text-muted-foreground">
                {{
                  form.scopeType === "ALL"
                    ? "数据范围内全部门店可见"
                    : `已选 ${form.storeIds.length} / ${ANNOUNCEMENT_STORES_MAX} 家`
                }}
              </span>
            </div>
          </div>
        </div>

        <!-- 指定门店多选 -->
        <div v-if="form.scopeType === 'STORES'" class="rounded-md border bg-background">
          <div class="flex flex-wrap items-center gap-2 border-b p-2">
            <input
              v-model="storeKeyword"
              type="search"
              placeholder="搜索门店名称"
              aria-label="搜索门店"
              class="h-8 w-48 rounded-md border px-2 text-sm"
            />
            <button
              type="button"
              class="h-8 rounded-md border px-2 text-xs disabled:opacity-50"
              :disabled="filteredStores.length === 0"
              @click="selectFilteredStores"
            >
              全选当前结果
            </button>
            <button
              type="button"
              class="h-8 rounded-md border px-2 text-xs disabled:opacity-50"
              :disabled="form.storeIds.length === 0"
              @click="clearSelectedStores"
            >
              清空
            </button>
            <span
              class="ml-auto text-xs"
              :class="storeLimitReached ? 'text-amber-600' : 'text-muted-foreground'"
            >
              已选 {{ form.storeIds.length }} / {{ ANNOUNCEMENT_STORES_MAX }} 家
            </span>
          </div>
          <div v-if="selectedStores.length > 0" class="flex flex-wrap gap-1.5 border-b p-2">
            <span
              v-for="s in selectedStores"
              :key="s.id"
              class="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-xs"
            >
              {{ s.name }}
              <button
                type="button"
                class="text-muted-foreground hover:text-destructive"
                :aria-label="`移除 ${s.name}`"
                @click="toggleStore(s.id)"
              >
                ×
              </button>
            </span>
          </div>
          <div class="max-h-52 overflow-y-auto p-1">
            <p v-if="storesPending" class="px-2 py-3 text-center text-xs text-muted-foreground">
              门店加载中…
            </p>
            <p
              v-else-if="filteredStores.length === 0"
              class="px-2 py-3 text-center text-xs text-muted-foreground"
            >
              没有匹配的门店
            </p>
            <label
              v-for="s in filteredStores"
              :key="s.id"
              class="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/60"
            >
              <input
                type="checkbox"
                :checked="form.storeIds.includes(s.id)"
                :disabled="!form.storeIds.includes(s.id) && storeLimitReached"
                @change="toggleStore(s.id)"
              />
              <span>{{ s.name }}</span>
              <span
                v-if="s.status === 'DISABLED'"
                class="rounded border px-1 text-xs text-muted-foreground"
              >
                已停用
              </span>
            </label>
          </div>
        </div>

        <label class="flex flex-col gap-1 text-sm">
          <span class="text-muted-foreground">
            公告内容（{{ form.body.length }}/{{ ANNOUNCEMENT_BODY_MAX }}）
          </span>
          <textarea
            v-model="form.body"
            rows="3"
            :maxlength="ANNOUNCEMENT_BODY_MAX"
            placeholder="写明时间、地点、要做什么"
            class="rounded-md border bg-background px-2 py-1.5 text-sm"
          />
        </label>

        <div class="flex flex-wrap items-end gap-3">
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-muted-foreground">开始展示</span>
            <input
              v-model="form.startAt"
              type="datetime-local"
              class="h-9 rounded-md border bg-background px-2 text-sm"
            />
          </label>
          <button
            type="button"
            class="h-9 rounded-md border px-2 text-xs"
            title="把开始时间设为当前时刻"
            @click="setStartNow"
          >
            现在
          </button>
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-muted-foreground">过期消失</span>
            <input
              v-model="form.endAt"
              type="datetime-local"
              class="h-9 rounded-md border bg-background px-2 text-sm"
            />
          </label>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs text-muted-foreground">结束时间设为开始后</span>
            <button
              v-for="p in DURATION_PRESETS"
              :key="p.hours"
              type="button"
              class="h-8 rounded-md border px-2 text-xs hover:bg-muted"
              @click="applyDuration(p.hours)"
            >
              {{ p.label }}
            </button>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-3 border-t pt-3">
          <button
            type="submit"
            :disabled="submitting"
            class="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            {{ submitting ? "发布中…" : "发布公告" }}
          </button>
          <span v-if="durationText" class="text-xs text-muted-foreground">{{ durationText }}</span>
          <span class="text-xs text-muted-foreground">
            发布后按上方「开始展示 ~ 过期消失」生效；撤回随时可在下方台账操作。
          </span>
        </div>
      </div>
    </form>

    <!-- 公告台账 -->
    <div class="rounded-lg border bg-card">
      <div class="flex flex-wrap items-end gap-3 border-b p-4">
        <div class="mr-auto">
          <h3 class="text-sm font-semibold">公告台账</h3>
          <p class="mt-0.5 text-xs text-muted-foreground">
            共 {{ rows.length }} 条<template v-if="hasFilter">
              · 筛选后 {{ filteredRows.length }} 条</template
            >（含已撤回，仅管理列表可见）
          </p>
        </div>
        <label class="flex flex-col gap-1 text-xs">
          <span>状态</span>
          <select
            v-model="filterStatus"
            class="h-9 w-32 rounded-md border bg-background px-2 text-sm"
            aria-label="状态筛选"
          >
            <option value="">全部状态</option>
            <option v-for="s in STATUS_FILTER_ORDER" :key="s" :value="s">
              {{ ANNOUNCEMENT_STATUS_LABELS[s] }}
            </option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-xs">
          <span>范围类型</span>
          <select
            v-model="filterScope"
            class="h-9 w-32 rounded-md border bg-background px-2 text-sm"
            aria-label="范围类型筛选"
          >
            <option value="">全部范围</option>
            <option v-for="s in ANNOUNCEMENT_SCOPE_TYPES" :key="s" :value="s">
              {{ ANNOUNCEMENT_SCOPE_LABELS[s] }}
            </option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-xs">
          <span>涉及门店</span>
          <select
            v-model="filterStoreId"
            class="h-9 w-44 rounded-md border bg-background px-2 text-sm"
            aria-label="涉及门店筛选"
            title="筛选某门店时，同时包含覆盖该店的全部门店公告"
          >
            <option value="">不限门店</option>
            <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </label>
        <button
          type="button"
          class="h-9 rounded-md border px-3 text-sm disabled:opacity-50"
          :disabled="!hasFilter"
          @click="resetFilters"
        >
          重置筛选
        </button>
      </div>

      <p v-if="isPending" class="px-4 py-8 text-center text-sm text-muted-foreground">加载中…</p>
      <div v-else-if="isError" class="px-4 py-8 text-center text-sm text-destructive">
        读取失败：{{ error instanceof Error ? error.message : "请稍后重试" }}
        <button
          type="button"
          class="ml-2 rounded-md border px-2 py-0.5 text-xs text-foreground"
          @click="refetch()"
        >
          重试
        </button>
      </div>
      <p v-else-if="rows.length === 0" class="px-4 py-8 text-center text-sm text-muted-foreground">
        还没发过公告，在上方填写后发布第一条
      </p>
      <p
        v-else-if="filteredRows.length === 0"
        class="px-4 py-8 text-center text-sm text-muted-foreground"
      >
        没有符合筛选条件的公告
      </p>

      <div v-else class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 font-medium">标题 / 内容</th>
              <th class="px-3 py-2 font-medium">状态</th>
              <th class="px-3 py-2 font-medium">范围</th>
              <th class="px-3 py-2 font-medium">署名</th>
              <th class="px-3 py-2 font-medium">发布时间</th>
              <th class="px-3 py-2 font-medium">生效窗口</th>
              <th class="px-3 py-2 font-medium">撤回人 / 时间</th>
              <th class="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in filteredRows"
              :key="row.id"
              class="border-b align-top last:border-b-0"
            >
              <td class="max-w-sm px-3 py-2">
                <div class="font-medium">{{ row.title }}</div>
                <div class="mt-0.5 whitespace-pre-wrap text-xs text-muted-foreground">
                  {{ row.body }}
                </div>
              </td>
              <td class="whitespace-nowrap px-3 py-2">
                <span
                  class="inline-flex rounded-full border px-2 py-0.5 text-xs"
                  :class="statusVariant(row.status)"
                >
                  {{ ANNOUNCEMENT_STATUS_LABELS[row.status] }}
                </span>
              </td>
              <td class="px-3 py-2 text-xs">
                <span
                  class="inline-block rounded border px-1.5 py-0.5"
                  :class="
                    row.scopeType === 'ALL'
                      ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-700'
                      : 'border bg-muted'
                  "
                >
                  {{ ANNOUNCEMENT_SCOPE_LABELS[row.scopeType] }}
                </span>
                <div
                  v-if="row.scopeType === 'STORES'"
                  class="mt-1 max-w-44 text-muted-foreground"
                  :title="storeNamesFull(row.stores)"
                >
                  {{ storeNamesSummary(row.stores) }}
                </div>
              </td>
              <td class="px-3 py-2 text-xs">
                <div class="font-medium text-foreground">{{ row.createdByName }}</div>
                <div class="text-muted-foreground">{{ row.createdByTitle }}</div>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-xs">{{ formatTime(row.createdAt) }}</td>
              <td class="whitespace-nowrap px-3 py-2 text-xs">
                <div>{{ formatTime(row.startAt) }}</div>
                <div class="text-muted-foreground">至 {{ formatTime(row.endAt) }}</div>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-xs">
                <template v-if="row.revokedAt">
                  <div class="text-foreground">{{ row.revokedByName ?? "—" }}</div>
                  <div class="text-muted-foreground">{{ formatTime(row.revokedAt) }}</div>
                </template>
                <span v-else class="text-muted-foreground">—</span>
              </td>
              <td class="whitespace-nowrap px-3 py-2 text-right">
                <button
                  v-if="row.status === 'ACTIVE' || row.status === 'SCHEDULED'"
                  type="button"
                  class="rounded-md border px-2 py-1 text-xs text-destructive hover:bg-destructive/10"
                  @click="askRevoke(row)"
                >
                  撤回
                </button>
                <span v-else class="text-xs text-muted-foreground">—</span>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="isFetching" class="border-t px-3 py-2 text-xs text-muted-foreground">
          刷新中…
        </div>
      </div>
    </div>

    <ConfirmDialog
      v-model:open="revokeOpen"
      title="撤回公告"
      :description="revokeDescription"
      confirm-text="确认撤回"
      danger
      :loading="revoking"
      @confirm="confirmRevoke"
    />
  </section>
</template>

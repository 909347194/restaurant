<script setup lang="ts">
/**
 * 组织与门店管理（总部超管）：
 * - 左侧组织树（总部→业态/区域→门店，递归缩进展示），点击节点可筛选右侧门店；
 * - 右侧门店列表支持一站式新建门店（同时创建 STORE 组织单元）或绑定已有门店组织；
 * - 门店基础档案（名称/地址/电话/营业时间/启停状态）与出单时机在此维护；
 * - 门店名称修改与所属组织单元名称同事务同步，避免组织树、门店列表、顾客端口径不一致；
 * - 顾客端主题/模板/品牌/公告统一在「门店风格与品牌」页配置，不在本页混排。
 */
import { computed, ref } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import {
  KITCHEN_PRINT_TIMINGS,
  KITCHEN_PRINT_TIMING_HINTS,
  KITCHEN_PRINT_TIMING_LABELS,
  ORG_UNIT_LABELS,
  type KitchenPrintTiming,
  type OrgUnit,
  type OrgUnitType,
  type Store,
} from "@restaurant/shared";
type CreatableOrgType = Exclude<OrgUnitType, "HQ">;
import { storeApi } from "../api/store.api";
import StoreLocationPicker from "../components/StoreLocationPicker.vue";

const queryClient = useQueryClient();
const errorText = (err: unknown) => (err instanceof Error ? err.message : "请稍后重试");
const { data: orgUnits, isPending: orgPending } = useQuery({
  queryKey: ["org-units"],
  queryFn: () => storeApi.orgUnits(),
});
const { data: stores, isPending: storePending, isError: storesLoadError, refetch: refetchStores } = useQuery({
  queryKey: ["stores"],
  queryFn: () => storeApi.stores(),
});

const units = computed(() => orgUnits.value ?? []);
const allStores = computed(() => stores.value ?? []);
const selectedUnitId = ref<string | null>(null);

/** 位置选点用的对标门店（提示是否与已有门店重复落点） */
const locationPeers = computed(() =>
  allStores.value.map((s) => ({
    id: s.id,
    name: s.name,
    latitude: s.latitude,
    longitude: s.longitude,
  })),
);
const editLocationPeers = computed(() =>
  locationPeers.value.filter((peer) => peer.id !== editTarget.value?.id),
);
/** 在营但没坐标的门店：考勤围栏对它们不生效，页面上必须显式提醒 */
const storesMissingLocation = computed(() =>
  allStores.value.filter(
    (s) => s.status === "ACTIVE" && (s.latitude === null || s.longitude === null),
  ),
);

/** 邻接表转树 + 深度优先展开为带层级的扁平列表（支持总部→业态→区域→门店任意层级） */
interface FlatNode {
  unit: OrgUnit;
  depth: number;
}
const flatTree = computed<FlatNode[]>(() => {
  const children = new Map<string | null, OrgUnit[]>();
  const ids = new Set(units.value.map((u) => u.id));
  for (const u of units.value) {
    const parent = u.parentId && ids.has(u.parentId) ? u.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(u);
  }
  const result: FlatNode[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const unit of children.get(parentId) ?? []) {
      result.push({ unit, depth });
      walk(unit.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
});

const storeByUnit = computed(() => {
  const map = new Map<string, Store>();
  for (const s of allStores.value) map.set(s.orgUnitId, s);
  return map;
});

const selectedUnit = computed(() => units.value.find((u) => u.id === selectedUnitId.value) ?? null);
const selectedUnitSubtree = computed<Set<string> | null>(() => {
  if (!selectedUnitId.value) return null;
  const children = new Map<string, string[]>();
  for (const u of units.value) {
    if (!u.parentId) continue;
    if (!children.has(u.parentId)) children.set(u.parentId, []);
    children.get(u.parentId)!.push(u.id);
  }
  const result = new Set<string>();
  const stack = [selectedUnitId.value];
  while (stack.length) {
    const id = stack.pop()!;
    result.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return result;
});
const filteredStores = computed(() => {
  const subtree = selectedUnitSubtree.value;
  if (!subtree) return allStores.value;
  return allStores.value.filter((s) => subtree.has(s.orgUnitId));
});

function selectUnit(unit: OrgUnit): void {
  selectedUnitId.value = selectedUnitId.value === unit.id ? null : unit.id;
}

// ---------- 新建组织单元 ----------
const unitOpen = ref(false);
const unitParent = ref<OrgUnit | null>(null);
const unitForm = ref<{ code: string; name: string; type: CreatableOrgType }>({
  code: "",
  name: "",
  type: "STORE",
});
const unitError = ref("");
const unitTypeOptions = computed<Array<{ value: CreatableOrgType; label: string }>>(() => {
  const parentType = unitParent.value?.type;
  if (parentType === "HQ") {
    return [
      { value: "CONCEPT", label: "业态" },
      { value: "REGION", label: "区域" },
      { value: "STORE", label: "门店" },
    ];
  }
  if (parentType === "CONCEPT") {
    return [
      { value: "REGION", label: "区域" },
      { value: "STORE", label: "门店" },
    ];
  }
  return [
    { value: "CONCEPT", label: "业态" },
    { value: "STORE", label: "门店" },
  ];
});
function openUnit(parent: OrgUnit): void {
  unitParent.value = parent;
  const options = unitTypeOptions.value;
  unitForm.value = { code: "", name: "", type: options[0]?.value ?? "STORE" };
  unitError.value = "";
  unitOpen.value = true;
}
async function submitUnit(): Promise<void> {
  if (!unitParent.value) return;
  unitError.value = "";
  try {
    await storeApi.createOrgUnit({
      ...unitForm.value,
      parentId: unitParent.value.id,
      sortOrder: 0,
    });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["org-units"] }),
      queryClient.invalidateQueries({ queryKey: ["stores"] }),
    ]);
    unitOpen.value = false;
    toast.success("组织单元已创建");
  } catch (err) {
    unitError.value = err instanceof Error ? err.message : "创建失败";
  }
}

// ---------- 新建门店（一站式新建 / 绑定已有 STORE 组织） ----------
const storeOpen = ref(false);
const storeMode = ref<"new" | "existing">("new");
const storeError = ref("");
const storeSubmitting = ref(false);
const storeForm = ref({
  parentId: "",
  name: "",
  code: "",
  orgUnitId: "",
  address: "",
  phone: "",
  businessHours: "",
  kitchenPrintTiming: "ON_ORDER" as KitchenPrintTiming,
  latitude: null as number | null,
  longitude: null as number | null,
});
const parentUnitOptions = computed(() =>
  units.value.filter(
    (u) =>
      u.status === "ACTIVE" && (u.type === "HQ" || u.type === "CONCEPT" || u.type === "REGION"),
  ),
);
const freeStoreUnits = computed(() =>
  units.value.filter((u) => u.type === "STORE" && !storeByUnit.value.has(u.id)),
);
function openStore(): void {
  const hq = units.value.find((u) => u.type === "HQ");
  storeMode.value = "new";
  storeForm.value = {
    parentId: hq?.id ?? "",
    name: "",
    code: "",
    orgUnitId: freeStoreUnits.value[0]?.id ?? "",
    address: "",
    phone: "",
    businessHours: "",
    kitchenPrintTiming: "ON_ORDER",
    latitude: null,
    longitude: null,
  };
  storeError.value = "";
  storeOpen.value = true;
}
async function submitStore(): Promise<void> {
  storeError.value = "";
  if (storeMode.value === "existing" && !storeForm.value.orgUnitId) {
    storeError.value = "请选择要绑定的门店组织单元，或切换到「新建门店」";
    return;
  }
  storeSubmitting.value = true;
  try {
    const common = {
      address: storeForm.value.address.trim() || null,
      phone: storeForm.value.phone.trim() || null,
      businessHours: storeForm.value.businessHours.trim() || null,
      kitchenPrintTiming: storeForm.value.kitchenPrintTiming,
      latitude: storeForm.value.latitude,
      longitude: storeForm.value.longitude,
    };
    if (storeMode.value === "existing") {
      await storeApi.createStore({ ...common, orgUnitId: storeForm.value.orgUnitId });
    } else {
      await storeApi.createStore({
        ...common,
        name: storeForm.value.name.trim(),
        code: storeForm.value.code.trim(),
        parentId: storeForm.value.parentId,
      });
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["stores"] }),
      queryClient.invalidateQueries({ queryKey: ["org-units"] }),
      queryClient.invalidateQueries({ queryKey: ["consumer-settings-overview"] }),
    ]);
    storeOpen.value = false;
    toast.success("门店已创建，可前往「门店风格与品牌」配置顾客端风格");
  } catch (err) {
    storeError.value = err instanceof Error ? err.message : "创建失败";
  } finally {
    storeSubmitting.value = false;
  }
}

// ---------- 编辑门店档案 ----------
const editOpen = ref(false);
const editTarget = ref<Store | null>(null);
const editError = ref("");
const editSubmitting = ref(false);
const editForm = ref({
  name: "",
  address: "",
  phone: "",
  businessHours: "",
  status: "ACTIVE" as "ACTIVE" | "DISABLED",
  kitchenPrintTiming: "ON_ORDER" as KitchenPrintTiming,
  latitude: null as number | null,
  longitude: null as number | null,
});
function openEdit(store: Store): void {
  editTarget.value = store;
  editForm.value = {
    name: store.name,
    address: store.address ?? "",
    phone: store.phone ?? "",
    businessHours: store.businessHours ?? "",
    status: store.status,
    kitchenPrintTiming: store.kitchenPrintTiming,
    latitude: store.latitude,
    longitude: store.longitude,
  };
  editError.value = "";
  editOpen.value = true;
}
async function submitEdit(): Promise<void> {
  const target = editTarget.value;
  if (!target || editSubmitting.value) return;
  editError.value = "";
  if (!editForm.value.name.trim()) {
    editError.value = "请输入门店名称";
    return;
  }
  editSubmitting.value = true;
  try {
    await storeApi.updateStore(target.id, {
      name: editForm.value.name.trim(),
      address: editForm.value.address.trim() || null,
      phone: editForm.value.phone.trim() || null,
      businessHours: editForm.value.businessHours.trim() || null,
      status: editForm.value.status,
      kitchenPrintTiming: editForm.value.kitchenPrintTiming,
      latitude: editForm.value.latitude,
      longitude: editForm.value.longitude,
    });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["stores"] }),
      queryClient.invalidateQueries({ queryKey: ["org-units"] }),
      queryClient.invalidateQueries({ queryKey: ["consumer-settings-overview"] }),
    ]);
    editOpen.value = false;
    toast.success(`「${editForm.value.name.trim()}」门店档案已更新`);
  } catch (err) {
    editError.value = err instanceof Error ? err.message : "保存失败";
  } finally {
    editSubmitting.value = false;
  }
}

// 门店级「出单时机」快捷切换（店长/经理在收银台设置页也可调整）
const timingSavingId = ref<string | null>(null);
async function updateTiming(store: Store, timing: KitchenPrintTiming): Promise<void> {
  if (timingSavingId.value || timing === store.kitchenPrintTiming) return;
  timingSavingId.value = store.id;
  try {
    await storeApi.updateStore(store.id, { kitchenPrintTiming: timing });
    await queryClient.invalidateQueries({ queryKey: ["stores"] });
    toast.success(`「${store.name}」出单时机已设为：${KITCHEN_PRINT_TIMING_LABELS[timing]}`);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "保存失败");
  } finally {
    timingSavingId.value = null;
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">组织与门店</h2>
        <p class="text-xs text-muted-foreground">
          总部为唯一根节点，可按「总部 → 业态 / 区域 →
          门店」管理；员工归属与数据范围以组织树和门店为准。
        </p>
      </div>
      <button
        class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground"
        @click="openStore"
      >
        新建门店
      </button>
    </div>

    <div class="grid grid-cols-[280px_1fr] gap-4">
      <!-- 组织树（完整层级） -->
      <div class="rounded-lg border bg-card p-2">
        <div class="flex items-center justify-between px-2 py-1">
          <p class="text-xs font-medium text-muted-foreground">组织架构</p>
          <button
            v-if="selectedUnitId"
            class="text-[11px] text-primary hover:underline"
            @click="selectedUnitId = null"
          >
            查看全部门店
          </button>
        </div>
        <div v-if="orgPending" class="px-2 py-4 text-sm text-muted-foreground">加载中…</div>
        <ul v-else class="space-y-0.5 text-sm">
          <li
            v-for="node in flatTree"
            :key="node.unit.id"
            class="flex items-center justify-between gap-1 rounded-md px-2 py-1.5 hover:bg-muted"
            :class="selectedUnitId === node.unit.id ? 'bg-primary/10 text-primary' : ''"
            :style="{ paddingLeft: `${8 + node.depth * 14}px` }"
          >
            <button class="min-w-0 flex-1 truncate text-left" @click="selectUnit(node.unit)">
              <span :class="node.unit.type === 'HQ' ? 'font-medium' : ''">{{
                node.unit.name
              }}</span>
              <span class="ml-1 text-[11px] text-muted-foreground">{{
                ORG_UNIT_LABELS[node.unit.type]
              }}</span>
              <span
                v-if="node.unit.type === 'STORE'"
                class="ml-1 text-[11px]"
                :class="storeByUnit.has(node.unit.id) ? 'text-green-600' : 'text-muted-foreground'"
                >{{ storeByUnit.has(node.unit.id) ? "已开店" : "待开店" }}</span
              >
            </button>
            <button
              v-if="node.unit.type !== 'STORE'"
              class="shrink-0 rounded px-1 text-xs text-primary hover:bg-primary/10"
              title="新建下级组织"
              @click="openUnit(node.unit)"
            >
              +
            </button>
          </li>
        </ul>
      </div>

      <!-- 门店列表 -->
      <div class="min-w-0 space-y-2">
        <div v-if="selectedUnit" class="flex items-center gap-2 text-xs text-muted-foreground">
          <span>当前筛选：{{ selectedUnit.name }}（含下级组织门店）</span>
          <button class="text-primary hover:underline" @click="selectedUnitId = null">
            清除筛选
          </button>
        </div>
        <p
          v-if="storesMissingLocation.length"
          class="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700"
        >
          有 {{ storesMissingLocation.length }} 家在营门店未配置位置（{{
            storesMissingLocation.map((s) => s.name).join("、")
          }}）： 员工在这些门店打卡会记为「未做距离校验」，考勤围栏不生效。点「编辑」补上位置即可。
        </p>
        <div class="overflow-x-auto rounded-lg border bg-card">
          <table class="w-full text-left text-sm">
            <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th class="px-3 py-2 font-medium">门店</th>
                <th class="px-3 py-2 font-medium">地址</th>
                <th
                  class="px-3 py-2 font-medium"
                  title="门店打卡围栏的圆心；考勤按任意门店 100 米判定"
                >
                  位置
                </th>
                <th class="px-3 py-2 font-medium">联系电话</th>
                <th class="px-3 py-2 font-medium">营业时间</th>
                <th
                  class="px-3 py-2 font-medium"
                  title="后厨单（KITCHEN）在落单时出还是收款后出；结账单恒在收款时出"
                >
                  出单时机
                </th>
                <th class="px-3 py-2 font-medium">状态</th>
                <th class="px-3 py-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="storePending">
                <td colspan="8" class="px-3 py-8 text-center text-muted-foreground">加载中…</td>
              </tr>
              <tr v-else-if="storesLoadError">
                <td colspan="8" class="px-3 py-8 text-center text-destructive">
                  读取失败：{{ errorText(storesLoadError) }}
                  <button type="button" class="ml-2 underline" @click="refetchStores()">重试</button>
                </td>
              </tr>
              <tr v-else-if="filteredStores.length === 0">
                <td colspan="8" class="px-3 py-8 text-center text-muted-foreground">
                  {{ selectedUnit ? "该组织下暂无门店" : "暂无门店，点击右上角新建" }}
                </td>
              </tr>
              <tr v-for="s in filteredStores" :key="s.id" class="border-b last:border-b-0">
                <td class="px-3 py-2 font-medium">{{ s.name }}</td>
                <td class="px-3 py-2 text-xs">{{ s.address ?? "—" }}</td>
                <td class="px-3 py-2 text-[11px]">
                  <span
                    v-if="s.latitude !== null && s.longitude !== null"
                    class="text-muted-foreground"
                  >
                    {{ s.latitude.toFixed(5) }}, {{ s.longitude.toFixed(5) }}
                  </span>
                  <span v-else class="text-amber-600">未配坐标</span>
                </td>
                <td class="px-3 py-2 text-xs">{{ s.phone ?? "—" }}</td>
                <td class="px-3 py-2 text-xs">{{ s.businessHours ?? "—" }}</td>
                <td class="px-3 py-2">
                  <select
                    :value="s.kitchenPrintTiming"
                    class="h-8 rounded-md border bg-background px-2 text-xs disabled:opacity-50"
                    :disabled="timingSavingId === s.id"
                    :title="KITCHEN_PRINT_TIMING_HINTS[s.kitchenPrintTiming]"
                    @change="
                      updateTiming(
                        s,
                        ($event.target as HTMLSelectElement).value as KitchenPrintTiming,
                      )
                    "
                  >
                    <option v-for="timing in KITCHEN_PRINT_TIMINGS" :key="timing" :value="timing">
                      {{ KITCHEN_PRINT_TIMING_LABELS[timing] }}
                    </option>
                  </select>
                  <div class="mt-1 text-[11px] text-muted-foreground">
                    {{ s.kitchenPrintTiming === "ON_ORDER" ? "正餐先吃后付" : "快餐先付后吃" }}
                  </div>
                </td>
                <td class="px-3 py-2 text-xs">
                  <span :class="s.status === 'ACTIVE' ? 'text-green-600' : 'text-muted-foreground'">
                    {{ s.status === "ACTIVE" ? "正常" : "停用" }}
                  </span>
                </td>
                <td class="px-3 py-2">
                  <button
                    class="h-8 rounded-md border px-3 text-xs hover:bg-muted"
                    @click="openEdit(s)"
                  >
                    编辑
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- 新建组织单元 -->
    <div
      v-if="unitOpen"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <form class="w-[400px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitUnit">
        <h3 class="mb-1 text-base font-semibold">新建组织单元</h3>
        <p class="mb-4 text-xs text-muted-foreground">
          上级组织：{{ unitParent?.name }}（{{
            unitParent ? ORG_UNIT_LABELS[unitParent.type] : ""
          }}）
        </p>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"
            ><span>名称 *</span><input v-model="unitForm.name" class="h-9 rounded-md border px-3"
          /></label>
          <label class="flex flex-col gap-1"
            ><span>编码 *（大写字母/数字）</span
            ><input v-model="unitForm.code" class="h-9 rounded-md border px-3"
          /></label>
          <label class="flex flex-col gap-1"
            ><span>类型</span>
            <select v-model="unitForm.type" class="h-9 rounded-md border px-2">
              <option v-for="opt in unitTypeOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </label>
          <p v-if="unitForm.type === 'STORE'" class="text-xs text-muted-foreground">
            门店类型组织单元需在「新建门店」中绑定为经营实体；如直接开新店，建议使用右上角「新建门店」一步完成。
          </p>
          <p v-if="unitError" class="text-xs text-destructive">{{ unitError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button
            type="button"
            class="h-9 rounded-md border px-4 text-sm"
            @click="unitOpen = false"
          >
            取消
          </button>
          <button
            type="submit"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground"
          >
            创建
          </button>
        </div>
      </form>
    </div>

    <!-- 新建门店 -->
    <div
      v-if="storeOpen"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <form
        class="w-[520px] max-h-[90vh] overflow-y-auto rounded-xl border bg-card p-6 shadow-lg"
        @submit.prevent="submitStore"
      >
        <h3 class="mb-3 text-base font-semibold">新建门店</h3>
        <div class="mb-4 flex gap-2 text-xs">
          <button
            type="button"
            class="rounded-md px-3 py-1.5"
            :class="
              storeMode === 'new'
                ? 'bg-primary text-primary-foreground'
                : 'border text-muted-foreground'
            "
            @click="storeMode = 'new'"
          >
            新建门店（同时建组织）
          </button>
          <button
            type="button"
            class="rounded-md px-3 py-1.5"
            :class="
              storeMode === 'existing'
                ? 'bg-primary text-primary-foreground'
                : 'border text-muted-foreground'
            "
            :disabled="freeStoreUnits.length === 0"
            :title="freeStoreUnits.length === 0 ? '当前没有未绑定的 STORE 组织单元' : undefined"
            @click="storeMode = 'existing'"
          >
            绑定已有门店组织{{ freeStoreUnits.length ? `（${freeStoreUnits.length}）` : "" }}
          </button>
        </div>
        <div class="flex flex-col gap-3 text-sm">
          <template v-if="storeMode === 'new'">
            <label class="flex flex-col gap-1"
              ><span>上级组织 *</span>
              <select v-model="storeForm.parentId" class="h-9 rounded-md border px-2">
                <option v-for="u in parentUnitOptions" :key="u.id" :value="u.id">
                  {{ u.name }}（{{ ORG_UNIT_LABELS[u.type] }}）
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1"
              ><span>门店名称 *</span>
              <input
                v-model="storeForm.name"
                class="h-9 rounded-md border px-3"
                placeholder="如：光谷烤肉店"
              />
            </label>
            <label class="flex flex-col gap-1"
              ><span>门店编码 *（大写字母/数字）</span>
              <input
                v-model="storeForm.code"
                class="h-9 rounded-md border px-3"
                placeholder="如：WHGG_01"
              />
            </label>
          </template>
          <template v-else>
            <label class="flex flex-col gap-1"
              ><span>门店组织单元 *</span>
              <select v-model="storeForm.orgUnitId" class="h-9 rounded-md border px-2">
                <option v-for="u in freeStoreUnits" :key="u.id" :value="u.id">{{ u.name }}</option>
              </select>
            </label>
          </template>
          <label class="flex flex-col gap-1"
            ><span>地址</span>
            <input v-model="storeForm.address" class="h-9 rounded-md border px-3" />
          </label>
          <label class="flex flex-col gap-1"
            ><span>联系电话（手机或固话）</span>
            <input
              v-model="storeForm.phone"
              class="h-9 rounded-md border px-3"
              placeholder="如 027-87654321 或 13800000000"
            />
          </label>
          <label class="flex flex-col gap-1"
            ><span>营业时间</span>
            <input
              v-model="storeForm.businessHours"
              class="h-9 rounded-md border px-3"
              placeholder="如 10:00-22:00"
            />
          </label>
          <StoreLocationPicker
            v-model:lat="storeForm.latitude"
            v-model:lng="storeForm.longitude"
            :peers="locationPeers"
          />
          <label class="flex flex-col gap-1"
            ><span>出单时机</span>
            <select v-model="storeForm.kitchenPrintTiming" class="h-9 rounded-md border px-2">
              <option v-for="timing in KITCHEN_PRINT_TIMINGS" :key="timing" :value="timing">
                {{ KITCHEN_PRINT_TIMING_LABELS[timing] }}（{{
                  KITCHEN_PRINT_TIMING_HINTS[timing]
                }}）
              </option>
            </select>
          </label>
          <p class="text-xs text-muted-foreground">
            新门店默认未开启顾客扫码点单；创建后前往「门店风格与品牌」统一配置。
          </p>
          <p v-if="storeError" class="text-xs text-destructive">{{ storeError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button
            type="button"
            class="h-9 rounded-md border px-4 text-sm"
            @click="storeOpen = false"
          >
            取消
          </button>
          <button
            type="submit"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="storeSubmitting"
          >
            {{ storeSubmitting ? "创建中…" : "创建" }}
          </button>
        </div>
      </form>
    </div>

    <!-- 编辑门店档案 -->
    <div
      v-if="editOpen && editTarget"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <form
        class="w-[520px] max-h-[90vh] overflow-y-auto rounded-xl border bg-card p-6 shadow-lg"
        @submit.prevent="submitEdit"
      >
        <h3 class="mb-1 text-base font-semibold">编辑门店档案</h3>
        <p class="mb-4 text-xs text-muted-foreground">
          门店名称修改会同步更新组织树与顾客端展示名称。
        </p>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"
            ><span>门店名称 *</span>
            <input v-model="editForm.name" class="h-9 rounded-md border px-3" />
          </label>
          <label class="flex flex-col gap-1"
            ><span>地址</span>
            <input v-model="editForm.address" class="h-9 rounded-md border px-3" />
          </label>
          <label class="flex flex-col gap-1"
            ><span>联系电话（手机或固话）</span>
            <input v-model="editForm.phone" class="h-9 rounded-md border px-3" />
          </label>
          <label class="flex flex-col gap-1"
            ><span>营业时间</span>
            <input
              v-model="editForm.businessHours"
              class="h-9 rounded-md border px-3"
              placeholder="如 10:00-22:00"
            />
          </label>
          <StoreLocationPicker
            v-model:lat="editForm.latitude"
            v-model:lng="editForm.longitude"
            :peers="editLocationPeers"
          />
          <label class="flex flex-col gap-1"
            ><span>出单时机</span>
            <select v-model="editForm.kitchenPrintTiming" class="h-9 rounded-md border px-2">
              <option v-for="timing in KITCHEN_PRINT_TIMINGS" :key="timing" :value="timing">
                {{ KITCHEN_PRINT_TIMING_LABELS[timing] }}
              </option>
            </select>
          </label>
          <label class="flex flex-col gap-1"
            ><span>经营状态</span>
            <select v-model="editForm.status" class="h-9 rounded-md border px-2">
              <option value="ACTIVE">正常营业</option>
              <option value="DISABLED">停用（顾客端不再展示，组织范围同步失效）</option>
            </select>
          </label>
          <p
            v-if="editForm.status === 'DISABLED' && editTarget.status === 'ACTIVE'"
            class="text-xs text-amber-700"
          >
            停用后该门店将从顾客端公开门店列表移除，员工数据范围随组织节点停用一并失效；已有营业数据保留。
          </p>
          <p v-if="editError" class="text-xs text-destructive">{{ editError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button
            type="button"
            class="h-9 rounded-md border px-4 text-sm"
            @click="editOpen = false"
          >
            取消
          </button>
          <button
            type="submit"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="editSubmitting"
          >
            {{ editSubmitting ? "保存中…" : "保存" }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * 组织与门店管理（超管）：左侧组织树（总部→区域→门店），右侧门店列表。
 * 组织单元与门店均在此配置；总部为唯一根节点，不参与经营统计。
 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  CONSUMER_THEME_PRESETS,
  CONSUMER_THEME_PRESET_LABELS,
  KITCHEN_PRINT_TIMINGS,
  KITCHEN_PRINT_TIMING_HINTS,
  KITCHEN_PRINT_TIMING_LABELS,
  ORG_UNIT_LABELS,
  type ConsumerThemePreset,
  type KitchenPrintTiming,
  type OrgUnit,
  type OrgUnitType,
  type Store,
  type StoreConsumerSettings,
} from '@restaurant/shared'
type CreatableOrgType = Exclude<OrgUnitType, 'HQ'>
import { storeApi } from '../api/store.api'

const queryClient = useQueryClient()
const { data: orgUnits, isPending: orgPending } = useQuery({
  queryKey: ['org-units'],
  queryFn: () => storeApi.orgUnits(),
})
const { data: stores, isPending: storePending } = useQuery({
  queryKey: ['stores'],
  queryFn: () => storeApi.stores(),
})

const units = computed(() => orgUnits.value ?? [])
const allStores = computed(() => stores.value ?? [])
const selectedUnitId = ref<string | null>(null)

// 树：按 parentId 组织（配置态前端构树，闭包用于后端数据范围）
interface TreeNode { unit: OrgUnit; children: TreeNode[] }
const tree = computed(() => {
  const map = new Map<string, TreeNode>()
  for (const u of units.value) map.set(u.id, { unit: u, children: [] })
  const roots: TreeNode[] = []
  for (const u of units.value) {
    const node = map.get(u.id)!
    if (u.parentId && map.has(u.parentId)) map.get(u.parentId)!.children.push(node)
    else roots.push(node)
  }
  return roots
})

const storeByUnit = computed(() => {
  const map = new Map<string, Store>()
  for (const s of allStores.value) map.set(s.orgUnitId, s)
  return map
})

// ---------- 顾客扫码点单配置（门店级） ----------
const consumerOpen = ref(false)
const consumerStore = ref<Store | null>(null)
const consumerLoading = ref(false)
const consumerSaving = ref(false)
const consumerForm = ref({
  orderingEnabled: false,
  acceptingOrders: true,
  allowSelfOpen: true,
  announcement: '',
  themePreset: 'CLASSIC' as ConsumerThemePreset,
})

async function openConsumer(s: Store): Promise<void> {
  consumerStore.value = s
  consumerOpen.value = true
  consumerLoading.value = true
  try {
    const settings: StoreConsumerSettings = await storeApi.consumerSettings(s.id)
    consumerForm.value = {
      orderingEnabled: settings.orderingEnabled,
      acceptingOrders: settings.acceptingOrders,
      allowSelfOpen: settings.allowSelfOpen,
      announcement: settings.announcement ?? '',
      themePreset: settings.themePreset,
    }
  } catch {
    consumerOpen.value = false
  } finally {
    consumerLoading.value = false
  }
}

async function saveConsumer(): Promise<void> {
  const target = consumerStore.value
  if (!target || consumerSaving.value) return
  consumerSaving.value = true
  try {
    await storeApi.updateConsumerSettings(target.id, {
      orderingEnabled: consumerForm.value.orderingEnabled,
      acceptingOrders: consumerForm.value.acceptingOrders,
      allowSelfOpen: consumerForm.value.allowSelfOpen,
      announcement: consumerForm.value.announcement.trim() || null,
      themePreset: consumerForm.value.themePreset,
    })
    toast.success(`「${target.name}」顾客扫码点单配置已保存`)
    consumerOpen.value = false
  } catch {
    // 请求层已提示
  } finally {
    consumerSaving.value = false
  }
}

// 新建组织单元弹窗
const unitOpen = ref(false)
const unitForm = ref<{ code: string; name: string; type: CreatableOrgType; parentId: string }>({
  code: '', name: '', type: 'STORE', parentId: '',
})
const unitError = ref('')
function openUnit(unit: OrgUnit) {
  unitForm.value = { code: '', name: '', type: 'STORE', parentId: unit.id }
  unitError.value = ''
  unitOpen.value = true
}
async function submitUnit() {
  unitError.value = ''
  try {
    await storeApi.createOrgUnit({ ...unitForm.value, sortOrder: 0 })
    await queryClient.invalidateQueries({ queryKey: ['org-units'] })
    unitOpen.value = false
    toast.success('组织单元已创建')
  } catch (err) {
    unitError.value = err instanceof Error ? err.message : '创建失败'
  }
}

// 新建门店弹窗：选一个尚未绑定门店的 STORE 单元
const storeOpen = ref(false)
const storeForm = ref({ orgUnitId: '', address: '', phone: '' })
const storeError = ref('')
const freeStoreUnits = computed(() =>
  units.value.filter((u) => u.type === 'STORE' && !storeByUnit.value.has(u.id)),
)
function openStore() {
  storeForm.value = { orgUnitId: freeStoreUnits.value[0]?.id ?? '', address: '', phone: '' }
  storeError.value = ''
  storeOpen.value = true
}
async function submitStore() {
  storeError.value = ''
  try {
    await storeApi.createStore({
      orgUnitId: storeForm.value.orgUnitId,
      address: storeForm.value.address || null,
      phone: storeForm.value.phone || null,
    })
    await queryClient.invalidateQueries({ queryKey: ['stores'] })
    storeOpen.value = false
    toast.success('门店已创建')
  } catch (err) {
    storeError.value = err instanceof Error ? err.message : '创建失败'
  }
}

// 门店级「出单时机」开关：总部/超管在此统一配置，店长/经理也可在收银台设置页切换
const timingSavingId = ref<string | null>(null)
async function updateTiming(store: Store, timing: KitchenPrintTiming) {
  if (timingSavingId.value || timing === store.kitchenPrintTiming) return
  timingSavingId.value = store.id
  try {
    await storeApi.updateStore(store.id, { kitchenPrintTiming: timing })
    await queryClient.invalidateQueries({ queryKey: ['stores'] })
    toast.success(`「${store.name}」出单时机已设为：${KITCHEN_PRINT_TIMING_LABELS[timing]}`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '保存失败')
  } finally {
    timingSavingId.value = null
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">组织与门店</h2>
        <p class="text-xs text-muted-foreground">总部为唯一根节点；门店挂在区域或总部下，按组织树隔离数据范围。</p>
      </div>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openStore">新建门店</button>
    </div>

    <div class="grid grid-cols-[260px_1fr] gap-4">
      <!-- 组织树 -->
      <div class="rounded-lg border bg-card p-2">
        <p class="px-2 py-1 text-xs font-medium text-muted-foreground">组织架构</p>
        <div v-if="orgPending" class="px-2 py-4 text-sm text-muted-foreground">加载中…</div>
        <ul v-else class="space-y-0.5 text-sm">
          <li v-for="root in tree" :key="root.unit.id">
            <div class="flex items-center justify-between rounded-md px-2 py-1.5 hover:bg-muted">
              <button class="flex-1 text-left" @click="selectedUnitId = root.unit.id">
                <span class="font-medium">{{ root.unit.name }}</span>
                <span class="ml-1 text-xs text-muted-foreground">{{ ORG_UNIT_LABELS[root.unit.type] }}</span>
              </button>
              <button v-if="root.unit.type !== 'STORE'" class="text-xs text-primary" @click="openUnit(root.unit)">+</button>
            </div>
            <ul class="ml-4 space-y-0.5 border-l pl-2">
              <li v-for="child in root.children" :key="child.unit.id" class="flex items-center justify-between rounded-md px-2 py-1 hover:bg-muted">
                <button class="flex-1 text-left" @click="selectedUnitId = child.unit.id">
                  {{ child.unit.name }}
                  <span class="text-xs text-muted-foreground">{{ ORG_UNIT_LABELS[child.unit.type] }}</span>
                  <span v-if="storeByUnit.has(child.unit.id)" class="ml-1 text-xs text-green-600">已开</span>
                </button>
                <button v-if="child.unit.type === 'REGION'" class="text-xs text-primary" @click="openUnit(child.unit)">+</button>
              </li>
            </ul>
          </li>
        </ul>
      </div>

      <!-- 门店列表 -->
      <div class="overflow-x-auto rounded-lg border bg-card">
        <table class="w-full text-left text-sm">
          <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2 font-medium">门店</th>
              <th class="px-3 py-2 font-medium">地址</th>
              <th class="px-3 py-2 font-medium">联系电话</th>
              <th class="px-3 py-2 font-medium">营业时间</th>
              <th class="px-3 py-2 font-medium" title="后厨单（KITCHEN）在落单时出还是收款后出；结账单恒在收款时出">出单时机</th>
              <th class="px-3 py-2 font-medium">扫码点单</th>
              <th class="px-3 py-2 font-medium">状态</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="storePending"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
            <tr v-else-if="allStores.length === 0"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">暂无门店，点击右上角新建</td></tr>
            <tr v-for="s in allStores" :key="s.id" class="border-b last:border-b-0">
              <td class="px-3 py-2 font-medium">{{ s.name }}</td>
              <td class="px-3 py-2 text-xs">{{ s.address ?? '—' }}</td>
              <td class="px-3 py-2 text-xs">{{ s.phone ?? '—' }}</td>
              <td class="px-3 py-2 text-xs">{{ s.businessHours ?? '—' }}</td>
              <td class="px-3 py-2">
                <select
                  :value="s.kitchenPrintTiming"
                  class="h-8 rounded-md border bg-background px-2 text-xs disabled:opacity-50"
                  :disabled="timingSavingId === s.id"
                  :title="KITCHEN_PRINT_TIMING_HINTS[s.kitchenPrintTiming]"
                  @change="updateTiming(s, ($event.target as HTMLSelectElement).value as KitchenPrintTiming)"
                >
                  <option v-for="timing in KITCHEN_PRINT_TIMINGS" :key="timing" :value="timing">
                    {{ KITCHEN_PRINT_TIMING_LABELS[timing] }}
                  </option>
                </select>
                <div class="mt-1 text-[11px] text-muted-foreground">{{ s.kitchenPrintTiming === 'ON_ORDER' ? '正餐先吃后付' : '快餐先付后吃' }}</div>
              </td>
              <td class="px-3 py-2">
                <button class="h-8 rounded-md border px-3 text-xs hover:bg-muted" @click="openConsumer(s)">
                  配置
                </button>
              </td>
              <td class="px-3 py-2 text-xs">{{ s.status === 'ACTIVE' ? '正常' : '停用' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 新建组织单元 -->
    <div v-if="unitOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[400px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitUnit">
        <h3 class="mb-4 text-base font-semibold">新建组织单元</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"><span>名称 *</span><input v-model="unitForm.name" class="h-9 rounded-md border px-3" /></label>
          <label class="flex flex-col gap-1"><span>编码 *（大写字母/数字）</span><input v-model="unitForm.code" class="h-9 rounded-md border px-3" /></label>
          <label class="flex flex-col gap-1"><span>类型</span>
            <select v-model="unitForm.type" class="h-9 rounded-md border px-2">
              <option value="REGION">区域</option>
              <option value="STORE">门店</option>
            </select>
          </label>
          <p v-if="unitError" class="text-xs text-destructive">{{ unitError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="unitOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">创建</button>
        </div>
      </form>
    </div>

    <!-- 新建门店 -->
    <div v-if="storeOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[400px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitStore">
        <h3 class="mb-4 text-base font-semibold">新建门店</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"><span>组织单元 *</span>
            <select v-model="storeForm.orgUnitId" class="h-9 rounded-md border px-2">
              <option v-for="u in freeStoreUnits" :key="u.id" :value="u.id">{{ u.name }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1"><span>地址</span><input v-model="storeForm.address" class="h-9 rounded-md border px-3" /></label>
          <label class="flex flex-col gap-1"><span>联系电话</span><input v-model="storeForm.phone" class="h-9 rounded-md border px-3" /></label>
          <p v-if="storeError" class="text-xs text-destructive">{{ storeError }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="storeOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">创建</button>
        </div>
      </form>
    </div>

    <!-- 顾客扫码点单配置 -->
    <div v-if="consumerOpen && consumerStore" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[460px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="saveConsumer">
        <h3 class="text-base font-semibold">顾客扫码点单 · {{ consumerStore.name }}</h3>
        <p class="mt-1 text-xs text-muted-foreground">控制本店桌码是否对外开放点单，以及页面公告与主题风格</p>
        <div v-if="consumerLoading" class="py-8 text-center text-sm text-muted-foreground">加载中…</div>
        <div v-else class="mt-4 flex flex-col gap-3.5 text-sm">
          <label class="flex items-center justify-between gap-3">
            <span>
              <span class="font-medium">开启扫码点单</span>
              <span class="mt-0.5 block text-xs text-muted-foreground">关闭后顾客扫码会提示暂未开放，不影响店内员工点单</span>
            </span>
            <input v-model="consumerForm.orderingEnabled" type="checkbox" class="h-4 w-4" />
          </label>
          <label class="flex items-center justify-between gap-3">
            <span>
              <span class="font-medium">正常接单</span>
              <span class="mt-0.5 block text-xs text-muted-foreground">高峰/临时情况可暂停接单，顾客仍可查看已下单内容</span>
            </span>
            <input v-model="consumerForm.acceptingOrders" type="checkbox" class="h-4 w-4" />
          </label>
          <label class="flex items-center justify-between gap-3">
            <span>
              <span class="font-medium">允许顾客自助开台</span>
              <span class="mt-0.5 block text-xs text-muted-foreground">关闭后需服务员先开台，顾客扫码才能加入点单</span>
            </span>
            <input v-model="consumerForm.allowSelfOpen" type="checkbox" class="h-4 w-4" />
          </label>
          <label class="flex flex-col gap-1">
            <span>页面主题风格</span>
            <select v-model="consumerForm.themePreset" class="h-9 rounded-md border bg-background px-2">
              <option v-for="preset in CONSUMER_THEME_PRESETS" :key="preset" :value="preset">
                {{ CONSUMER_THEME_PRESET_LABELS[preset] }}
              </option>
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span>门店公告（选填，最多 200 字）</span>
            <textarea
              v-model="consumerForm.announcement"
              rows="3"
              maxlength="200"
              placeholder="如：本店招牌菜现点现做，请耐心等待～"
              class="rounded-md border bg-background px-3 py-2 text-sm"
            />
          </label>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="consumerOpen = false">取消</button>
          <button
            type="submit"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="consumerLoading || consumerSaving"
          >
            {{ consumerSaving ? '保存中…' : '保存' }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

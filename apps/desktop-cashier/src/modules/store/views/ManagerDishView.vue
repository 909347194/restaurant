<script setup lang="ts">
/**
 * 店长工作台 · 本店菜品经营信息（数据范围锁本店，由后端 service 强制）。
 * 店长可维护：售价（走 store_goods 业务接口）、上下架/沽清售罄、出品口径说明、可售时段、
 * 套餐关系、本店做法差异；品牌层事实（配方/过敏原/图片/分类）、可选分量/规格 SKU 与选项组只读，
 * 改动走总部审核，与顾客点餐端消费同一份菜单读模型。
 */
import { computed, onMounted, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@restaurant/ui'
import {
  DISH_ALLERGEN_STATE_LABELS,
  DISH_FOOD_SAFETY_STATUS_LABELS,
  STORE_GOODS_STATUS_LABELS,
  type DishFactsView,
  type StoreDishProfile,
  type StoreGoods,
  type UpsertStoreDishProfileInput,
} from '@restaurant/shared'
import { http, type HttpClient } from '@/api/http'
import ErrorState from '@/shared/feedback/ErrorState.vue'
import { createStoreApi } from '@/modules/store/api/store.api'
import { createDishApi } from '@/modules/store/api/dish.api'

/**
 * 由宿主注入门店与请求 client：
 * - 独立窗口注入 auth:bootstrap 设备凭证 client，门店锁为设备身份门店；
 * - 不读收银台 Pinia 会话，避免两个窗口共享身份造成越店。
 */
const props = defineProps<{
  storeId: string
  apiClient?: HttpClient
}>()
const storeApi = createStoreApi(props.apiClient ?? http)
const dishApi = createDishApi(props.apiClient ?? http)

const queryClient = useQueryClient()
const storeId = computed(() => props.storeId)
const keyword = ref('')
const page = ref(1)
const params = computed(() => ({ page: page.value, pageSize: 50, keyword: keyword.value || undefined }))
const { data, isPending, isError, refetch } = useQuery({
  queryKey: computed(() => ['manager-dish', storeId.value, params.value]),
  queryFn: () => storeApi.storeGoods(storeId.value, params.value),
  enabled: computed(() => !!storeId.value),
})
const rows = computed(() => data.value?.list ?? [])

// 门店层经营信息（按本店 goodsIds 批量取）
const { data: profiles } = useQuery({
  queryKey: computed(() => ['manager-dish-profiles', storeId.value, rows.value.map((r) => r.goodsId).join(',')]),
  queryFn: () => dishApi.storeProfiles(storeId.value, rows.value.map((r) => r.goodsId)),
  enabled: computed(() => !!storeId.value && rows.value.length > 0),
})
const profileByGoods = computed(() => {
  const map = new Map<string, StoreDishProfile>()
  for (const p of profiles.value ?? []) map.set(p.goodsId, p)
  return map
})

// 编辑弹窗
const editing = ref<StoreGoods | null>(null)
const editOpen = computed({
  get: () => !!editing.value,
  set: (value: boolean) => { if (!value) editing.value = null },
})
const form = ref<UpsertStoreDishProfileInput>(emptyForm())
const price = ref(0)
const goodsStatus = ref<StoreGoods['status']>('ON_SALE')
const saving = ref(false)
const error = ref('')
function emptyForm(): UpsertStoreDishProfileInput {
  return { portionNote: null, saleWindows: [], comboGoodsIds: [], practiceNote: null }
}
const windowDays = ref<number[]>([])
const windowStart = ref('11:00')
const windowEnd = ref('14:00')

async function openEdit(sg: StoreGoods) {
  editing.value = sg
  price.value = sg.price
  goodsStatus.value = sg.status
  error.value = ''
  const p = profileByGoods.value.get(sg.goodsId)
  form.value = p
    ? {
        portionNote: p.portionNote ?? null,
        saleWindows: p.saleWindows.map((w) => ({ ...w, days: [...w.days] })),
        comboGoodsIds: [...p.comboGoodsIds], practiceNote: p.practiceNote ?? null,
      }
    : emptyForm()
  const first = form.value.saleWindows[0]
  windowDays.value = first ? [...first.days] : []
  windowStart.value = first?.start ?? '11:00'
  windowEnd.value = first?.end ?? '14:00'
}

// 总部维护的可选分量/规格与选项组（只读展示，与顾客点餐端同源，门店不改）
const skusQuery = useQuery({
  queryKey: computed(() => ['manager-dish-skus', editing.value?.goodsId ?? '']),
  queryFn: () => storeApi.skus(editing.value!.goodsId),
  enabled: computed(() => !!editing.value?.goodsId && editOpen.value),
})
const optionGroupsQuery = useQuery({
  queryKey: computed(() => ['manager-dish-option-groups', editing.value?.goodsId ?? '']),
  queryFn: () => storeApi.optionGroups(editing.value!.goodsId),
  enabled: computed(() => !!editing.value?.goodsId && editOpen.value),
})
function priceAdjustLabel(delta: number): string {
  return delta === 0 ? '不加价' : `${delta > 0 ? '+' : ''}${delta.toFixed(2)}`
}

// 品牌层事实只读预览
const facts = ref<DishFactsView | null>(null)
const factsLoading = ref(false)
async function loadFacts(goodsId: string) {
  factsLoading.value = true
  try {
    facts.value = await dishApi.brandFacts(goodsId, 'STAFF')
  } catch {
    facts.value = null
  } finally {
    factsLoading.value = false
  }
}

function addWindow() {
  form.value.saleWindows.push({ days: [...windowDays.value], start: windowStart.value, end: windowEnd.value })
}
function removeWindow(i: number) {
  form.value.saleWindows.splice(i, 1)
}

async function save() {
  if (!editing.value) return
  saving.value = true
  error.value = ''
  try {
    // 售价/上下架走 store_goods 业务接口（价格范围由后端校验）
    await storeApi.updateStoreGoods(storeId.value, editing.value.id, {
      price: price.value,
      status: goodsStatus.value,
    })
    // 经营信息（规格/时段/套餐/做法差异）走档案接口
    await dishApi.saveStoreProfile(storeId.value, editing.value.goodsId, form.value)
    await queryClient.invalidateQueries({ queryKey: ['manager-dish'] })
    await queryClient.invalidateQueries({ queryKey: ['manager-dish-profiles'] })
    editing.value = null
    toast.success('本店菜品经营信息已保存')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

/** 快捷沽清 / 恢复在售：只改 status，不碰价格 */
async function toggleSoldOut(sg: StoreGoods) {
  const next = sg.status === 'SOLD_OUT' ? 'ON_SALE' : 'SOLD_OUT'
  try {
    await storeApi.updateStoreGoods(storeId.value, sg.id, { status: next })
    await queryClient.invalidateQueries({ queryKey: ['manager-dish'] })
    toast.success(next === 'SOLD_OUT' ? '已置售罄' : '已恢复在售')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}

onMounted(() => {
  facts.value = null
})
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">本店菜品经营</h2>
      <p class="text-xs text-muted-foreground">
        店长工作台 · 仅维护本店经营信息；售价与可售状态以门店业务接口为准。
        品牌层配方/过敏原只读，改动走总部审核。
      </p>
    </div>

    <div class="flex items-center gap-2 text-sm">
      <input v-model="keyword" class="h-10 w-56 rounded-lg border px-3" placeholder="菜名 / 编码" @keyup.enter="page = 1" />
      <button class="h-10 rounded-lg border px-3 text-sm" @click="page = 1">查询</button>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">菜名</th>
            <th class="px-3 py-2 font-medium">售价</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">出品口径</th>
            <th class="px-3 py-2 font-medium">可售时段</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!storeId"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">请先选择门店</td></tr>
          <tr v-else-if="isPending"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError">
            <td colspan="6" class="px-3 py-8">
              <ErrorState message="本店菜品加载失败" hint="请检查网络后重试" @retry="() => refetch()" />
            </td>
          </tr>
          <tr v-else-if="rows.length === 0"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">暂无上架菜品</td></tr>
          <tr v-for="sg in rows" :key="sg.id" class="border-b last:border-b-0">
            <td class="px-3 py-2">{{ sg.goods?.name ?? sg.goodsId }}</td>
            <td class="px-3 py-2">¥{{ sg.price.toFixed(2) }}<span v-if="sg.priceOutOfRange" class="ml-1 text-xs text-destructive">越界</span></td>
            <td class="px-3 py-2 text-xs">{{ STORE_GOODS_STATUS_LABELS[sg.status] }}</td>
            <td class="px-3 py-2 text-xs">{{ profileByGoods.get(sg.goodsId)?.portionNote ?? '—' }}</td>
            <td class="px-3 py-2 text-xs">{{ (profileByGoods.get(sg.goodsId)?.saleWindows ?? []).length }} 段</td>
            <td class="px-3 py-2">
              <div class="flex gap-1">
                <button class="h-10 rounded-lg border px-3 text-sm hover:bg-muted" @click="openEdit(sg)">经营信息</button>
                <button class="h-10 rounded-lg border px-3 text-sm hover:bg-muted" @click="toggleSoldOut(sg)">
                  {{ sg.status === 'SOLD_OUT' ? '恢复在售' : '沽清' }}
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-end gap-3 text-xs text-muted-foreground">
      <span>共 {{ data?.total ?? 0 }} 条 · 第 {{ page }} 页</span>
      <button class="h-10 rounded-lg border px-3 text-sm disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">上一页</button>
      <button class="h-10 rounded-lg border px-3 text-sm" @click="page += 1">下一页</button>
    </div>

    <!-- 编辑弹窗 -->
    <Dialog v-model:open="editOpen">
      <DialogContent class="flex max-h-[90vh] w-[680px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[680px]">
        <template v-if="editing">
          <DialogHeader class="border-b px-6 py-4">
            <DialogTitle>经营信息 · {{ editing.goods?.name ?? editing.goodsId }}</DialogTitle>
            <DialogDescription>仅本店生效 · 品牌层事实只读</DialogDescription>
          </DialogHeader>

          <div class="flex-1 space-y-5 overflow-y-auto px-6 py-5 text-sm">
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1"><span>售价（元）*</span>
                <input v-model.number="price" type="number" step="0.01" class="h-10 rounded-lg border px-3" /></label>
              <label class="flex flex-col gap-1"><span>售卖状态</span>
                <select v-model="goodsStatus" class="h-10 rounded-lg border px-2">
                  <option v-for="(label, val) in STORE_GOODS_STATUS_LABELS" :key="val" :value="val">{{ label }}</option>
                </select></label>
              <label class="flex flex-col gap-1"><span>本店出品口径说明（顾客可见，不参与计价）</span>
                <input v-model="form.portionNote" class="h-10 rounded-lg border px-3" placeholder="如 大份约 500g" /></label>
            </div>

            <!-- 总部维护的可选分量/规格与选项组：与顾客点餐端同一份数据，门店只读 -->
            <section class="rounded-lg border bg-muted/30 p-3 text-xs">
              <div class="mb-2 flex items-center justify-between">
                <h4 class="font-medium text-sm">可选分量 / 规格与加料（总部维护，只读）</h4>
                <span class="text-muted-foreground">顾客点餐端所见即此</span>
              </div>
              <p class="text-muted-foreground">可选分量：{{ (skusQuery.data.value ?? []).map((s) => `${s.name} ${priceAdjustLabel(s.priceAdjust)}`).join('、') || '无' }}</p>
              <p class="mt-1 text-muted-foreground">选项加料：{{ (optionGroupsQuery.data.value ?? []).map((g) => g.name).join('、') || '无' }}</p>
            </section>

            <section>
              <h4 class="mb-2 font-medium">可售时段</h4>
              <div v-for="(w, i) in form.saleWindows" :key="i" class="mb-1 flex items-center gap-2 text-xs">
                <span>周{{ w.days.join('/') || '每日' }} {{ w.start }}–{{ w.end }}</span>
                <button class="text-destructive" @click="removeWindow(i)">删除</button>
              </div>
              <div class="flex items-center gap-2">
                <input v-model="windowStart" class="h-10 w-24 rounded border px-2 text-xs" />
                <span class="text-xs">至</span>
                <input v-model="windowEnd" class="h-10 w-24 rounded border px-2 text-xs" />
                <button class="h-10 rounded-lg border px-3 text-sm hover:bg-muted" @click="addWindow">+ 添加时段</button>
              </div>
            </section>

            <label class="flex flex-col gap-1"><span>本店做法差异（仅授权员工可见）</span>
              <textarea v-model="form.practiceNote" rows="2" class="rounded-lg border px-3 py-2" placeholder="如：本店少辣、外加香菜" /></label>

            <!-- 品牌层事实只读 -->
            <section class="rounded-lg border bg-muted/30 p-3">
              <div class="mb-2 flex items-center justify-between">
                <h4 class="font-medium">品牌层事实（只读）</h4>
                <button class="h-10 rounded-lg border px-3 text-sm hover:bg-muted" @click="loadFacts(editing.goodsId)">查看</button>
              </div>
              <p v-if="factsLoading" class="text-xs text-muted-foreground">加载中…</p>
              <p v-else-if="!facts" class="text-xs text-muted-foreground">暂无已发布事实（未发布/无档案时不展示，不拿草稿当事实）</p>
              <template v-else>
                <p class="text-xs">配方版本：{{ facts.recipeVersion ?? '—' }} · 食安：{{ DISH_FOOD_SAFETY_STATUS_LABELS[facts.foodSafetyStatus] }}</p>
                <p class="mt-1 text-xs">过敏原：{{ facts.allergens.map((a) => `${a.name} ${DISH_ALLERGEN_STATE_LABELS[a.state]}`).join('、') }}</p>
                <p class="mt-1 text-xs text-muted-foreground">售价/库存以门店业务接口为准，不在此维护</p>
              </template>
            </section>

            <p v-if="error" class="text-xs text-destructive">{{ error }}</p>
          </div>

          <DialogFooter class="border-t px-6 py-4">
            <button class="h-10 rounded-lg border px-4 text-sm" @click="editing = null">取消</button>
            <button class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-40" :disabled="saving" @click="save">保存</button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>
  </section>
</template>

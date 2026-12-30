<script setup lang="ts">
/** 品牌菜品库（总部维护）：全局一份菜品，定指导价与门店可改价范围。仅超管可见此页。 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import {
  GOODS_DISTRIBUTION_SCOPE_LABELS,
  GOODS_PRICING_TYPE_LABELS,
  GOODS_UNITS,
  type Category,
  type Goods,
  type GoodsDistributionScope,
  type GoodsPricingType,
  type GoodsUnit,
  type ListGoodsQuery,
} from '@restaurant/shared'
import { storeApi } from '../api/store.api'
import GoodsOptionsDialog from './GoodsOptionsDialog.vue'
import DishProfileDialog from './DishProfileDialog.vue'

const queryClient = useQueryClient()
const page = ref(1)
const keyword = ref('')
const params = computed<Partial<ListGoodsQuery>>(() => ({ page: page.value, pageSize: 20, keyword: keyword.value || undefined }))
const { data, isPending, isError } = useQuery({
  queryKey: computed(() => ['goods', params.value]),
  queryFn: () => storeApi.goods(params.value),
})
const rows = computed(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

// 组织节点（配置分发范围用）：总部是全网语义，不作为可选授权节点
const { data: orgUnits } = useQuery({ queryKey: ['org-units'], queryFn: () => storeApi.orgUnits() })
const selectableUnits = computed(() =>
  (orgUnits.value ?? []).filter((u) => u.type !== 'HQ'),
)

function invalidate() {
  return queryClient.invalidateQueries({ queryKey: ['goods'] })
}

// 分类列表（下拉用）
const { data: categories } = useQuery({ queryKey: ['categories'], queryFn: () => storeApi.categories() })
const categoryName = (id: string | null) =>
  (categories.value ?? []).find((c: Category) => c.id === id)?.name ?? '—'

// 新建 / 编辑弹窗
const open = ref(false)
const editing = ref<Goods | null>(null)
const form = ref({
  code: '', name: '', categoryId: '' as string,
  pricingType: 'FIXED' as GoodsPricingType,
  unit: '份' as GoodsUnit,
  guidePrice: 0, minPrice: 0, maxPrice: 0,
})
const error = ref('')
function openCreate() {
  editing.value = null
  form.value = {
    code: '', name: '', categoryId: '', pricingType: 'FIXED', unit: '份',
    guidePrice: 0, minPrice: 0, maxPrice: 0,
  }
  error.value = ''
  open.value = true
}
function openEdit(d: Goods) {
  editing.value = d
  form.value = {
    code: d.code, name: d.name, categoryId: d.categoryId ?? '',
    pricingType: d.pricingType, unit: d.unit,
    guidePrice: d.guidePrice, minPrice: d.minPrice, maxPrice: d.maxPrice,
  }
  error.value = ''
  open.value = true
}
async function submit() {
  error.value = ''
  const body = {
    code: form.value.code,
    name: form.value.name,
    categoryId: form.value.categoryId || null,
    pricingType: form.value.pricingType,
    unit: form.value.unit,
    guidePrice: form.value.guidePrice,
    minPrice: form.value.minPrice,
    maxPrice: form.value.maxPrice,
  }
  try {
    if (editing.value) await storeApi.updateGoods(editing.value.id, {
      name: body.name, categoryId: body.categoryId,
      pricingType: body.pricingType, unit: body.unit,
      guidePrice: body.guidePrice, minPrice: body.minPrice, maxPrice: body.maxPrice,
    })
    else await storeApi.createGoods(body)
    await invalidate()
    open.value = false
    toast.success(editing.value ? '商品已更新' : '商品已创建')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  }
}

// 规格/选项配置（二期）：总部维护规格差价与选项加价
const optionsGoods = ref<Goods | null>(null)
function openOptions(d: Goods) {
  optionsGoods.value = d
}

// 菜品详细档案（品牌层五组结构化事实，超管全网维护）
const profileGoods = ref<Goods | null>(null)
function openProfile(d: Goods) {
  profileGoods.value = d
}

// 分发范围配置：总部选「全网」或「指定区域/门店」，一期只做白名单
const scopeOpen = ref(false)
const scopeGoods = ref<Goods | null>(null)
const scopeScope = ref<GoodsDistributionScope>('ALL')
const scopeSelected = ref<string[]>([])
const scopeError = ref('')
const scopePending = ref(false)

async function openScope(d: Goods) {
  scopeGoods.value = d
  scopeError.value = ''
  scopePending.value = true
  try {
    const result = await storeApi.goodsScopes(d.id)
    scopeScope.value = result.distributionScope
    scopeSelected.value = result.scopes.map((s) => s.orgUnitId)
    scopeOpen.value = true
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '加载分发范围失败')
  } finally {
    scopePending.value = false
  }
}

async function submitScope() {
  scopeError.value = ''
  if (!scopeGoods.value) return
  if (scopeScope.value === 'PARTIAL' && scopeSelected.value.length === 0) {
    scopeError.value = '请至少选择一个授权节点'
    return
  }
  try {
    await storeApi.setGoodsScopes(scopeGoods.value.id, {
      distributionScope: scopeScope.value,
      orgUnitIds: scopeScope.value === 'ALL' ? [] : scopeSelected.value,
    })
    await invalidate()
    scopeOpen.value = false
    toast.success('分发范围已保存')
  } catch (err) {
    scopeError.value = err instanceof Error ? err.message : '保存失败'
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">品牌商品库</h2>
        <p class="text-xs text-muted-foreground">总部统一维护商品（菜 / 酒水 / 零售）与价格范围；门店只能在此范围内定价。</p>
      </div>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate">新建商品</button>
    </div>

    <div class="flex items-center gap-2 text-sm">
      <input v-model="keyword" class="h-9 w-56 rounded-md border px-3" placeholder="菜名 / 编码 / 分类" @keyup.enter="page = 1" />
      <button class="h-9 rounded-md border px-3" @click="page = 1">查询</button>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">编码</th><th class="px-3 py-2 font-medium">名称</th>
            <th class="px-3 py-2 font-medium">分类</th><th class="px-3 py-2 font-medium">计价</th>
            <th class="px-3 py-2 font-medium">指导价</th><th class="px-3 py-2 font-medium">价格范围</th>
            <th class="px-3 py-2 font-medium">分发</th><th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="9" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError"><td colspan="9" class="px-3 py-8 text-center text-destructive">加载失败</td></tr>
          <tr v-else-if="rows.length === 0"><td colspan="9" class="px-3 py-8 text-center text-muted-foreground">暂无商品</td></tr>
          <tr v-for="d in rows" :key="d.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ d.code }}</td>
            <td class="px-3 py-2">{{ d.name }}</td>
            <td class="px-3 py-2 text-xs">{{ categoryName(d.categoryId) }}</td>
            <td class="px-3 py-2 text-xs">{{ GOODS_PRICING_TYPE_LABELS[d.pricingType] }}<span class="text-muted-foreground"> / {{ d.unit }}</span></td>
            <td class="px-3 py-2">¥{{ d.guidePrice.toFixed(2) }}<span v-if="d.pricingType === 'WEIGHTED'" class="text-xs text-muted-foreground">/{{ d.unit }}</span></td>
            <td class="px-3 py-2 text-xs">¥{{ d.minPrice.toFixed(2) }} ~ {{ d.maxPrice.toFixed(2) }}</td>
            <td class="px-3 py-2 text-xs">{{ GOODS_DISTRIBUTION_SCOPE_LABELS[d.distributionScope] }}</td>
            <td class="px-3 py-2 text-xs">{{ d.status === 'ENABLED' ? '启用' : '停用' }}</td>
            <td class="px-3 py-2">
              <div class="flex gap-1">
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openProfile(d)">档案</button>
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openOptions(d)">规格/选项</button>
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openScope(d)">分发范围</button>
                <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openEdit(d)">编辑</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-end gap-3 text-xs text-muted-foreground">
      <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
      <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">上一页</button>
      <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page * 20 >= total" @click="page += 1">下一页</button>
    </div>

    <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[440px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editing ? '编辑商品' : '新建商品' }}</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"><span>商品名 *</span><input v-model="form.name" class="h-9 rounded-md border px-3" /></label>
          <label class="flex flex-col gap-1"><span>编码 *（大写字母/数字）</span><input v-model="form.code" class="h-9 rounded-md border px-3" :disabled="!!editing" /></label>
          <label class="flex flex-col gap-1"><span>分类</span>
            <select v-model="form.categoryId" class="h-9 rounded-md border px-2">
              <option value="">未分类</option>
              <option v-for="c in (categories ?? [])" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
          <div class="grid grid-cols-2 gap-2">
            <label class="flex flex-col gap-1"><span>计价类型</span>
              <select v-model="form.pricingType" class="h-9 rounded-md border px-2">
                <option v-for="(label, val) in GOODS_PRICING_TYPE_LABELS" :key="val" :value="val">{{ label }}</option>
              </select>
            </label>
            <label class="flex flex-col gap-1"><span>单位</span>
              <select v-model="form.unit" class="h-9 rounded-md border px-2">
                <option v-for="u in GOODS_UNITS" :key="u" :value="u">{{ u }}</option>
              </select>
            </label>
          </div>
          <p v-if="form.pricingType === 'WEIGHTED'" class="text-xs text-muted-foreground">称重计价：下方价格为单位重量单价（如 元/斤）；顾客下单只选菜，金额由员工称重后录入</p>
          <!-- 新建一律全网可售；指定范围统一走列表「分发范围」，不存在零授权半配置态 -->
          <p class="text-xs text-muted-foreground">新建默认全网可售；如需限定门店，保存后通过列表「分发范围」配置授权节点</p>
          <div class="grid grid-cols-3 gap-2">
            <label class="flex flex-col gap-1"><span>指导价 *</span><input v-model.number="form.guidePrice" type="number" step="0.01" class="h-9 rounded-md border px-3" /></label>
            <label class="flex flex-col gap-1"><span>下限 *</span><input v-model.number="form.minPrice" type="number" step="0.01" class="h-9 rounded-md border px-3" /></label>
            <label class="flex flex-col gap-1"><span>上限 *</span><input v-model.number="form.maxPrice" type="number" step="0.01" class="h-9 rounded-md border px-3" /></label>
          </div>
          <p class="text-xs text-muted-foreground">须满足：下限 ≤ 指导价 ≤ 上限</p>
          <p v-if="error" class="text-xs text-destructive">{{ error }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="open = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">保存</button>
        </div>
      </form>
    </div>

    <!-- 分发范围配置：仅白名单，授权到组织节点；门店经闭包继承 -->
    <div v-if="scopeOpen" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="flex max-h-[80vh] w-[520px] flex-col rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submitScope">
        <h3 class="text-base font-semibold">分发范围 · {{ scopeGoods?.name }}</h3>
        <p class="mt-1 mb-4 text-xs text-muted-foreground">授权到区域或门店，区域内门店自动继承。一期只做白名单。</p>
        <div class="flex gap-5 text-sm">
          <label class="flex items-center gap-1"><input v-model="scopeScope" type="radio" value="ALL" /> 全网可售</label>
          <label class="flex items-center gap-1"><input v-model="scopeScope" type="radio" value="PARTIAL" /> 仅指定范围</label>
        </div>
        <div v-if="scopeScope === 'PARTIAL'" class="mt-3 min-h-[200px] flex-1 overflow-y-auto rounded-md border p-2">
          <p v-if="scopePending" class="py-8 text-center text-sm text-muted-foreground">加载中…</p>
          <p v-else-if="selectableUnits.length === 0" class="py-8 text-center text-sm text-muted-foreground">暂无可选区域 / 门店，请先在组织与门店页创建</p>
          <label v-for="u in selectableUnits" :key="u.id" class="flex items-center gap-2 px-1 py-1.5 text-sm">
            <input v-model="scopeSelected" type="checkbox" :value="u.id" />
            <span>{{ u.name }}</span>
            <span class="text-xs text-muted-foreground">{{ u.type === 'REGION' ? '区域' : '门店' }}</span>
          </label>
        </div>
        <p class="mt-2 text-xs text-muted-foreground">已选 {{ scopeSelected.length }} 个节点</p>
        <p v-if="scopeError" class="mt-2 text-xs text-destructive">{{ scopeError }}</p>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="scopeOpen = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">保存</button>
        </div>
      </form>
    </div>

    <GoodsOptionsDialog
      v-if="optionsGoods"
      :goods-id="optionsGoods.id"
      :goods-name="optionsGoods.name"
      @close="optionsGoods = null"
    />

    <DishProfileDialog
      v-if="profileGoods"
      :goods-id="profileGoods.id"
      :goods-name="profileGoods.name"
      @close="profileGoods = null"
    />
  </section>
</template>

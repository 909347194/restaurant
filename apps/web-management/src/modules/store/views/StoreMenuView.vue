<script setup lang="ts">
/**
 * 菜单工作区（web 超管主入口）：一份菜单数据，三端同一对应。
 *
 * 信息架构（替代原「分类 / 品牌库 / 规格 / 门店菜品」割裂入口）：
 * - 左：categories 分类树导航（父分类一级、子分类二级，按顶级祖先聚合）；
 * - 右：品牌商品卡网格，标注本店上架态与售价、总部指导价范围；
 * - 单项抽屉：基础信息 / 可选分量规格与选项 / 门店经营，一次打开编辑一道菜的全部属性。
 *
 * 写能力按角色投影（后端仍有权限码 + 来源硬拦兜底）：
 * - 结构（分类 / 商品 / SKU / 选项）：总部维护，STORE_CONFIG_WRITE；
 * - 经营（门店售价 / 上下架 / 沽清）：门店唯一写入口是 desktop 店长工作台，
 *   web 仅超管例外可写（WEB_STORE_MENU_WRITE_ROLES ∧ MENU_STORE_WRITE）。
 */
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@restaurant/ui'
import {
  GOODS_DISTRIBUTION_SCOPE_LABELS,
  GOODS_PRICING_TYPE_LABELS,
  GOODS_UNITS,
  PERMISSIONS,
  STORE_GOODS_STATUS_LABELS,
  WEB_STORE_MENU_WRITE_ROLES,
  categoryPathNames,
  resolveTopCategoryId,
  topLevelCategories,
  type Goods,
  type GoodsPricingType,
  type GoodsUnit,
  type StoreGoods,
  type StoreGoodsStatus,
} from '@restaurant/shared'
import { useAuthStore } from '@/modules/auth/stores/auth.store'
import { useStoreContext } from '../store-context'
import { storeApi } from '../api/store.api'
import GoodsOptionsDialog from './GoodsOptionsDialog.vue'

const router = useRouter()
const queryClient = useQueryClient()
const auth = useAuthStore()
const { storeList, isCrossStore, storeId } = useStoreContext({ requireStore: true })

/** 写能力投影：web 门店菜品写门槛 = 权限码 ∧ 总部角色；门店管理层只读 */
const canEditStructure = computed(() => auth.hasPermission(PERMISSIONS.STORE_CONFIG_WRITE))
const canWriteInWeb = computed(
  () =>
    auth.hasAnyRole(WEB_STORE_MENU_WRITE_ROLES) &&
    auth.hasPermission(PERMISSIONS.MENU_STORE_WRITE),
)
const canEditPrice = computed(
  () => canWriteInWeb.value && auth.hasPermission(PERMISSIONS.MENU_PRICE_WRITE),
)
const canManageMenu = computed(() => canWriteInWeb.value)
const canChangeStatus = computed(() => canWriteInWeb.value)
const selectedStore = computed(() => storeList.value.find((s) => s.id === storeId.value) ?? null)

/** ---------- 数据查询：分类树 / 品牌商品 / 当前门店售卖态 ---------- */
const { data: categories, isError: categoriesError, refetch: refetchCategories } = useQuery({
  queryKey: ['categories'],
  queryFn: () => storeApi.categories(),
  staleTime: 5 * 60_000,
})
const categoryTree = computed(() => categories.value ?? [])

const keyword = ref('')
const goodsQuery = useQuery({
  queryKey: computed(() => ['menu-workspace-goods', keyword.value]),
  queryFn: async () => {
    const all: Goods[] = []
    let page = 1
    for (;;) {
      const res = await storeApi.goods({ page, pageSize: 100, keyword: keyword.value || undefined })
      all.push(...res.list)
      if (all.length >= res.total || res.list.length === 0) break
      page += 1
    }
    return all
  },
})
const goodsList = computed(() => goodsQuery.data.value ?? [])

const storeGoodsQuery = useQuery({
  queryKey: computed(() => ['menu-workspace-store-goods', storeId.value]),
  queryFn: async () => {
    if (!storeId.value) return [] as StoreGoods[]
    const all: StoreGoods[] = []
    let page = 1
    for (;;) {
      const res = await storeApi.storeGoods(storeId.value, { page, pageSize: 100 })
      all.push(...res.list)
      if (all.length >= res.total || res.list.length === 0) break
      page += 1
    }
    return all
  },
  enabled: computed(() => !!storeId.value),
  refetchInterval: 30_000,
})
const storeGoodsByGoods = computed(() => {
  const map = new Map<string, StoreGoods>()
  for (const sg of storeGoodsQuery.data.value ?? []) map.set(sg.goodsId, sg)
  return map
})

/** 统一读模型投影：品牌商品 + 本店售卖态 + 分类路径（与顾客点餐端、desktop 点单端同源） */
interface WorkspaceItem {
  goods: Goods
  storeGoods: StoreGoods | null
  categoryPath: string[]
  topCategoryId: string | null
}
const viewItems = computed<WorkspaceItem[]>(() =>
  goodsList.value.map((g) => ({
    goods: g,
    storeGoods: storeGoodsByGoods.value.get(g.id) ?? null,
    categoryPath: categoryPathNames(g.categoryId ?? '', categoryTree.value),
    topCategoryId: resolveTopCategoryId(g.categoryId, categoryTree.value),
  })),
)

/** ---------- 左树：顶级分类 + 子分类 + 计数 ---------- */
const activeCategoryId = ref('all')
const categoryNodes = computed(() =>
  topLevelCategories(categoryTree.value).map((top) => ({
    ...top,
    children: categoryTree.value.filter(
      (c) => c.id !== top.id && resolveTopCategoryId(c.id, categoryTree.value) === top.id,
    ),
    count: viewItems.value.filter((i) => i.topCategoryId === top.id).length,
  })),
)
const uncategorizedCount = computed(
  () => categoryTree.value.length > 0 && viewItems.value.filter((i) => !i.topCategoryId).length,
)
const visibleItems = computed(() => {
  const active = activeCategoryId.value
  return viewItems.value.filter((item) => {
    if (active === 'all') return true
    if (active === '__uncategorized__') return !item.topCategoryId
    // 选顶级分类聚合其所有后代；选子分类精确匹配
    if (item.topCategoryId === active) return true
    return item.goods.categoryId === active
  })
})
// 分类被删后回退「全部」，避免停留在无效筛选
watch(categoryNodes, (nodes) => {
  const active = activeCategoryId.value
  if (active === 'all' || active === '__uncategorized__') return
  const exists = nodes.some((n) => n.id === active || n.children.some((c) => c.id === active))
  if (!exists) activeCategoryId.value = 'all'
})

function invalidateMenu() {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['menu-workspace-goods'] }),
    queryClient.invalidateQueries({ queryKey: ['menu-workspace-store-goods'] }),
    queryClient.invalidateQueries({ queryKey: ['categories'] }),
  ])
}

/** ---------- 单项抽屉：基础信息 / 规格选项 / 门店经营 ---------- */
const editing = ref<Goods | null>(null)
const drawerOpen = computed({
  get: () => !!editing.value,
  set: (v: boolean) => { if (!v) { editing.value = null; optionsOpen.value = false } },
})
const optionsOpen = ref(false)
const saving = ref(false)
const drawerError = ref('')
const structForm = ref({
  name: '',
  code: '',
  categoryId: '',
  pricingType: 'FIXED' as GoodsPricingType,
  unit: '份' as GoodsUnit,
  guidePrice: 0,
  minPrice: 0,
  maxPrice: 0,
})
const storeForm = ref({ price: 0, status: 'ON_SALE' as StoreGoodsStatus })
const editingStoreGoods = computed(() =>
  editing.value ? (storeGoodsByGoods.value.get(editing.value.id) ?? null) : null,
)

function openDrawer(goods: Goods) {
  editing.value = goods
  drawerError.value = ''
  structForm.value = {
    name: goods.name,
    code: goods.code,
    categoryId: goods.categoryId ?? '',
    pricingType: goods.pricingType,
    unit: goods.unit,
    guidePrice: goods.guidePrice,
    minPrice: goods.minPrice,
    maxPrice: goods.maxPrice,
  }
  const sg = storeGoodsByGoods.value.get(goods.id)
  storeForm.value = {
    price: sg?.price ?? goods.guidePrice,
    status: sg?.status ?? 'ON_SALE',
  }
}

async function saveStructure() {
  if (!editing.value) return
  saving.value = true
  drawerError.value = ''
  try {
    await storeApi.updateGoods(editing.value.id, {
      name: structForm.value.name,
      categoryId: structForm.value.categoryId || null,
      pricingType: structForm.value.pricingType,
      unit: structForm.value.unit,
      guidePrice: structForm.value.guidePrice,
      minPrice: structForm.value.minPrice,
      maxPrice: structForm.value.maxPrice,
    })
    await invalidateMenu()
    toast.success('菜品结构已保存')
  } catch (err) {
    drawerError.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function saveStoreOperate() {
  if (!editing.value || !storeId.value) return
  saving.value = true
  drawerError.value = ''
  try {
    const sg = editingStoreGoods.value
    if (sg) {
      await storeApi.updateStoreGoods(storeId.value, sg.id, {
        price: storeForm.value.price,
        status: storeForm.value.status,
      })
    } else {
      await storeApi.addStoreGoods(storeId.value, {
        goodsId: editing.value.id,
        price: storeForm.value.price,
      })
    }
    await invalidateMenu()
    toast.success(sg ? '本店经营信息已保存' : '已上架到本店')
  } catch (err) {
    drawerError.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

/** ---------- 新建菜品（同结构表单） ---------- */
const createOpen = ref(false)
const createForm = ref({
  code: '', name: '', categoryId: '',
  pricingType: 'FIXED' as GoodsPricingType, unit: '份' as GoodsUnit,
  guidePrice: 0, minPrice: 0, maxPrice: 0,
})
const createError = ref('')
const creating = ref(false)
function openCreate() {
  createForm.value = {
    code: '', name: '', categoryId: activeCategoryId.value === 'all' ? '' : activeCategoryId.value,
    pricingType: 'FIXED', unit: '份', guidePrice: 0, minPrice: 0, maxPrice: 0,
  }
  createError.value = ''
  createOpen.value = true
}
async function submitCreate() {
  creating.value = true
  createError.value = ''
  try {
    await storeApi.createGoods({
      ...createForm.value,
      categoryId: createForm.value.categoryId || null,
    })
    await invalidateMenu()
    createOpen.value = false
    toast.success('菜品已创建')
  } catch (err) {
    createError.value = err instanceof Error ? err.message : '创建失败'
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 class="text-xl font-semibold">菜单管理</h1>
        <p class="text-xs text-muted-foreground">
          分类 · 菜品 · 可选分量规格 · 门店经营一处对应；结构总部维护，门店经营由店长在收银台维护。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <label v-if="isCrossStore" class="flex items-center gap-2 text-sm">
          <span class="text-muted-foreground">门店</span>
          <select v-model="storeId" aria-label="门店" class="h-10 rounded-lg border bg-background px-3 text-sm">
            <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </label>
        <button
          v-if="canEditStructure"
          class="h-10 rounded-lg border px-3 text-sm hover:bg-muted"
          @click="router.push({ name: 'store-categories' })"
        >
          分类管理
        </button>
        <button
          v-if="canEditStructure"
          class="h-10 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          @click="openCreate"
        >
          + 新建菜品
        </button>
      </div>
    </div>

    <div class="flex items-center gap-2">
      <input
        v-model="keyword"
        class="h-10 w-72 rounded-lg border px-3 text-sm"
        placeholder="搜索菜名 / 编码"
      />
      <span class="text-xs text-muted-foreground">共 {{ viewItems.length }} 道菜品</span>
    </div>

    <div class="flex min-h-[520px] gap-4">
      <!-- 左侧分类树 -->
      <aside class="w-56 shrink-0 rounded-xl border bg-card p-3">
        <div class="mb-2 px-2 text-xs font-semibold text-muted-foreground">分类导航</div>
        <button
          class="mb-1 flex h-10 w-full items-center justify-between rounded-lg px-3 text-sm transition-colors"
          :class="activeCategoryId === 'all' ? 'bg-primary text-primary-foreground font-medium' : 'hover:bg-muted'"
          @click="activeCategoryId = 'all'"
        >
          <span>全部菜品</span><span class="text-xs opacity-70">{{ viewItems.length }}</span>
        </button>
        <div v-if="categoriesError" class="px-2 py-3 text-xs text-destructive">
          分类加载失败 <button class="underline" @click="refetchCategories()">重试</button>
        </div>
        <div v-for="node in categoryNodes" :key="node.id" class="space-y-0.5">
          <button
            class="flex h-9 w-full items-center justify-between rounded-lg px-3 text-sm transition-colors"
            :class="activeCategoryId === node.id ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-muted'"
            @click="activeCategoryId = node.id"
          >
            <span class="truncate">{{ node.name }}</span><span class="text-xs text-muted-foreground">{{ node.count }}</span>
          </button>
          <button
            v-for="child in node.children"
            :key="child.id"
            class="flex h-8 w-full items-center justify-between rounded-lg pl-7 pr-3 text-xs transition-colors"
            :class="activeCategoryId === child.id ? 'bg-primary/10 text-primary font-medium' : 'text-muted-foreground hover:bg-muted'"
            @click="activeCategoryId = child.id"
          >
            <span class="truncate">{{ child.name }}</span>
          </button>
        </div>
        <button
          v-if="uncategorizedCount"
          class="mt-1 flex h-9 w-full items-center justify-between rounded-lg px-3 text-sm hover:bg-muted"
          :class="activeCategoryId === '__uncategorized__' ? 'bg-primary/10 text-primary font-medium' : ''"
          @click="activeCategoryId = '__uncategorized__'"
        >
          <span>未分类</span><span class="text-xs text-muted-foreground">{{ viewItems.filter((i) => !i.topCategoryId).length }}</span>
        </button>
      </aside>

      <!-- 右侧菜品卡 -->
      <div class="flex-1">
        <div v-if="goodsQuery.isPending.value || storeGoodsQuery.isPending.value" class="py-16 text-center text-sm text-muted-foreground">
          加载中…
        </div>
        <div v-else-if="goodsQuery.isError.value" class="rounded-xl border py-12 text-center text-sm text-destructive">
          菜单加载失败，请检查网络后
          <button class="underline" @click="() => goodsQuery.refetch()">重试</button>
        </div>
        <div v-else-if="visibleItems.length === 0" class="py-16 text-center text-sm text-muted-foreground">
          {{ keyword.trim() || activeCategoryId !== 'all' ? '没有匹配的菜品' : '暂无菜品，点击右上角新建' }}
        </div>
        <div v-else class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          <button
            v-for="item in visibleItems"
            :key="item.goods.id"
            type="button"
            class="flex flex-col rounded-xl border bg-card p-4 text-left transition-shadow hover:border-primary/40 hover:shadow-sm"
            @click="openDrawer(item.goods)"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate font-medium">{{ item.goods.name }}</div>
                <div class="mt-0.5 text-xs text-muted-foreground">{{ item.goods.code }}</div>
              </div>
              <span
                v-if="item.storeGoods"
                class="shrink-0 rounded-md border px-2 py-0.5 text-xs"
                :class="item.storeGoods.status === 'SOLD_OUT'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-700'
                  : item.storeGoods.status === 'OFF_SALE'
                    ? 'bg-muted text-muted-foreground'
                    : 'border-green-500/40 bg-green-500/10 text-green-700'"
              >{{ STORE_GOODS_STATUS_LABELS[item.storeGoods.status] }}</span>
              <span v-else class="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">未上架</span>
            </div>
            <p class="mt-2 truncate text-xs text-muted-foreground">
              {{ item.categoryPath.join(' / ') || '未分类' }} · {{ GOODS_PRICING_TYPE_LABELS[item.goods.pricingType] }} / {{ item.goods.unit }}
            </p>
            <div class="mt-3 flex items-baseline justify-between border-t pt-3">
              <div>
                <span v-if="item.storeGoods" class="text-base font-semibold">
                  ¥{{ item.storeGoods.price.toFixed(2) }}<span v-if="item.goods.pricingType === 'WEIGHTED'" class="text-xs font-normal text-muted-foreground">/{{ item.goods.unit }}</span>
                </span>
                <span v-else class="text-xs text-muted-foreground">
                  指导价 ¥{{ item.goods.guidePrice.toFixed(2) }}<template v-if="item.goods.pricingType === 'WEIGHTED'">/{{ item.goods.unit }}</template>
                </span>
              </div>
              <span class="text-xs text-muted-foreground">
                范围 ¥{{ item.goods.minPrice.toFixed(2) }}~{{ item.goods.maxPrice.toFixed(2) }}
              </span>
            </div>
          </button>
        </div>
      </div>
    </div>

    <!-- 单项编辑抽屉：一道菜的全部属性 -->
    <Dialog v-model:open="drawerOpen">
      <DialogContent class="flex max-h-[90vh] w-[720px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[720px]">
        <template v-if="editing">
          <DialogHeader class="border-b px-6 py-4">
            <DialogTitle>{{ editing.name }}</DialogTitle>
            <DialogDescription>
              {{ GOODS_DISTRIBUTION_SCOPE_LABELS[editing.distributionScope] }} · 编码 {{ editing.code }}
            </DialogDescription>
          </DialogHeader>
          <div class="flex-1 space-y-5 overflow-y-auto px-6 py-5 text-sm">
            <section class="space-y-3">
              <h3 class="font-medium">基础信息（总部维护）</h3>
              <div class="grid grid-cols-2 gap-3">
                <label class="flex flex-col gap-1"><span>菜品名称</span>
                  <input v-model="structForm.name" :disabled="!canEditStructure" class="h-10 rounded-lg border px-3 disabled:bg-muted" /></label>
                <label class="flex flex-col gap-1"><span>所属分类</span>
                  <select v-model="structForm.categoryId" :disabled="!canEditStructure" class="h-10 rounded-lg border px-3 disabled:bg-muted">
                    <option value="">未分类</option>
                    <option v-for="c in categoryTree" :key="c.id" :value="c.id">{{ categoryPathNames(c.id, categoryTree).join(' / ') }}</option>
                  </select></label>
                <label class="flex flex-col gap-1"><span>计价类型</span>
                  <select v-model="structForm.pricingType" :disabled="!canEditStructure" class="h-10 rounded-lg border px-3 disabled:bg-muted">
                    <option v-for="(label, val) in GOODS_PRICING_TYPE_LABELS" :key="val" :value="val">{{ label }}</option>
                  </select></label>
                <label class="flex flex-col gap-1"><span>计量单位</span>
                  <select v-model="structForm.unit" :disabled="!canEditStructure" class="h-10 rounded-lg border px-3 disabled:bg-muted">
                    <option v-for="u in GOODS_UNITS" :key="u" :value="u">{{ u }}</option>
                  </select></label>
                <label class="flex flex-col gap-1"><span>指导价</span>
                  <input v-model.number="structForm.guidePrice" type="number" step="0.01" :disabled="!canEditStructure" class="h-10 rounded-lg border px-3 disabled:bg-muted" /></label>
                <label class="flex flex-col gap-1"><span>门店改价下限 / 上限</span>
                  <div class="flex gap-2">
                    <input v-model.number="structForm.minPrice" type="number" step="0.01" :disabled="!canEditStructure" class="h-10 w-full rounded-lg border px-3 disabled:bg-muted" />
                    <input v-model.number="structForm.maxPrice" type="number" step="0.01" :disabled="!canEditStructure" class="h-10 w-full rounded-lg border px-3 disabled:bg-muted" />
                  </div></label>
              </div>
              <button
                v-if="canEditStructure"
                class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-40"
                :disabled="saving"
                @click="saveStructure"
              >保存基础信息</button>
            </section>

            <section class="rounded-lg border bg-muted/30 p-4">
              <div class="flex items-center justify-between">
                <div>
                  <h3 class="font-medium">可选分量 / 规格与选项加料（总部维护）</h3>
                  <p class="mt-0.5 text-xs text-muted-foreground">顾客点餐端、desktop 点单端与此处读取同一份 SKU 与选项组</p>
                </div>
                <button
                  v-if="canEditStructure"
                  class="h-10 rounded-lg border bg-background px-3 text-sm hover:bg-muted"
                  @click="optionsOpen = true"
                >配置规格 / 选项</button>
              </div>
            </section>

            <section class="space-y-3">
              <h3 class="font-medium">门店经营 · {{ selectedStore?.name ?? '本店' }}</h3>
              <p v-if="!canWriteInWeb" class="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                只读（门店层菜品维护请到收银台店长工作台 · 本店菜品）；web 端仅作查看。
              </p>
              <template v-else>
                <div class="grid grid-cols-2 gap-3">
                  <label class="flex flex-col gap-1"><span>门店售价（元）</span>
                    <input v-model.number="storeForm.price" type="number" step="0.01" class="h-10 rounded-lg border px-3" /></label>
                  <label class="flex flex-col gap-1"><span>售卖状态</span>
                    <select v-model="storeForm.status" :disabled="!canChangeStatus" class="h-10 rounded-lg border px-3 disabled:bg-muted">
                      <option v-for="(label, val) in STORE_GOODS_STATUS_LABELS" :key="val" :value="val">{{ label }}</option>
                    </select></label>
                </div>
                <button
                  v-if="canManageMenu"
                  class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-40"
                  :disabled="saving || (!canEditPrice && storeForm.price !== (editingStoreGoods?.price ?? editing.guidePrice))"
                  @click="saveStoreOperate"
                >{{ editingStoreGoods ? '保存门店经营' : '上架到本店' }}</button>
              </template>
            </section>

            <p v-if="drawerError" class="text-xs text-destructive">{{ drawerError }}</p>
          </div>
          <DialogFooter class="border-t px-6 py-3">
            <button class="h-10 rounded-lg border px-4 text-sm" @click="drawerOpen = false">关闭</button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>

    <GoodsOptionsDialog
      v-if="optionsOpen && editing"
      :goods-id="editing.id"
      :goods-name="editing.name"
      @close="optionsOpen = false"
    />

    <!-- 新建菜品 -->
    <Dialog v-model:open="createOpen">
      <DialogContent class="w-[600px] p-6 sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>新建菜品（总部品牌库）</DialogTitle>
          <DialogDescription>先定义名称、分类、计价与价格范围，再到具体门店上架</DialogDescription>
        </DialogHeader>
        <div class="grid grid-cols-2 gap-3 py-4 text-sm">
          <label class="flex flex-col gap-1"><span>菜品名称</span>
            <input v-model="createForm.name" class="h-10 rounded-lg border px-3" /></label>
          <label class="flex flex-col gap-1"><span>编码（大写字母/数字）</span>
            <input v-model="createForm.code" class="h-10 rounded-lg border px-3" /></label>
          <label class="flex flex-col gap-1"><span>所属分类</span>
            <select v-model="createForm.categoryId" class="h-10 rounded-lg border px-3">
              <option value="">未分类</option>
              <option v-for="c in categoryTree" :key="c.id" :value="c.id">{{ categoryPathNames(c.id, categoryTree).join(' / ') }}</option>
            </select></label>
          <label class="flex flex-col gap-1"><span>计价类型</span>
            <select v-model="createForm.pricingType" class="h-10 rounded-lg border px-3">
              <option v-for="(label, val) in GOODS_PRICING_TYPE_LABELS" :key="val" :value="val">{{ label }}</option>
            </select></label>
          <label class="flex flex-col gap-1"><span>计量单位</span>
            <select v-model="createForm.unit" class="h-10 rounded-lg border px-3">
              <option v-for="u in GOODS_UNITS" :key="u" :value="u">{{ u }}</option>
            </select></label>
          <label class="flex flex-col gap-1"><span>指导价</span>
            <input v-model.number="createForm.guidePrice" type="number" step="0.01" class="h-10 rounded-lg border px-3" /></label>
          <label class="flex flex-col gap-1"><span>门店改价下限</span>
            <input v-model.number="createForm.minPrice" type="number" step="0.01" class="h-10 rounded-lg border px-3" /></label>
          <label class="flex flex-col gap-1"><span>门店改价上限</span>
            <input v-model.number="createForm.maxPrice" type="number" step="0.01" class="h-10 rounded-lg border px-3" /></label>
        </div>
        <p v-if="createError" class="text-xs text-destructive">{{ createError }}</p>
        <DialogFooter>
          <button class="h-10 rounded-lg border px-4 text-sm" @click="createOpen = false">取消</button>
          <button class="h-10 rounded-lg bg-primary px-4 text-sm text-primary-foreground disabled:opacity-40" :disabled="creating" @click="submitCreate">创建</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

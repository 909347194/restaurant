<script setup lang="ts">
/**
 * 分厨路由：把后厨类单据（后厨单 / 加菜单 / 退菜单）按菜品分类或单品拆到不同后厨档口打印机。
 * - 匹配顺序：单品规则 > 分类规则（沿分类树向上继承）> 默认后厨机（最早启用的后厨机）；
 * - 规则指向的设备停用/不可用时回退默认后厨机，不漏单；
 * - 前台类单据（结账单 / 退款单 / 交班单 / 预结单）仍走最早启用的前台小票机，不受本页影响；
 * - 保存为整店覆盖：清空某行即取消该分类/单品规则。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import type { Category, PrintRoutingRuleInput } from '@restaurant/shared'
import { useStoreContext } from '@/modules/store/store-context'
import { storeApi } from '@/modules/store/api/store.api'
import { printApi } from '../api/print.api'
import PrintCopyDialog from '../components/PrintCopyDialog.vue'
import { mapRoutingRulesByPrinterCode, routingCopyBlockReason } from '../copy-plan'

const { storeList, isCrossStore, storeId } = useStoreContext({ requireStore: true })
const currentStore = computed(() => storeList.value.find((s) => s.id === storeId.value) ?? null)
const queryClient = useQueryClient()

const { data: printersData, isPending: printersPending } = useQuery({
  queryKey: computed(() => ['print-routing-printers', storeId.value]),
  queryFn: () => printApi.printers({ storeId: storeId.value, kind: 'KITCHEN', pageSize: 100 }),
  enabled: computed(() => Boolean(storeId.value)),
})
const kitchenPrinters = computed(() => printersData.value?.list ?? [])
const enabledKitchenCount = computed(
  () => kitchenPrinters.value.filter((p) => p.status === 'ENABLED').length,
)

const { data: categoriesData, isPending: categoriesPending } = useQuery({
  queryKey: ['store-categories'],
  queryFn: () => storeApi.categories(),
})
const categories = computed<Category[]>(() => categoriesData.value ?? [])

const keyword = ref('')
const { data: goodsData, isPending: goodsPending } = useQuery({
  queryKey: computed(() => ['print-routing-goods', storeId.value, keyword.value.trim()]),
  queryFn: () =>
    storeApi.storeGoods(storeId.value, {
      page: 1,
      pageSize: 100,
      ...(keyword.value.trim() ? { keyword: keyword.value.trim() } : {}),
    }),
  enabled: computed(() => Boolean(storeId.value)),
})
const goodsList = computed(() => goodsData.value?.list ?? [])

const {
  data: routingData,
  isPending: routingPending,
  isError: routingError,
  error: routingErrorObj,
  refetch: refetchRouting,
  isFetching,
} = useQuery({
  queryKey: computed(() => ['print-routing', storeId.value]),
  queryFn: () => printApi.routing(storeId.value),
  enabled: computed(() => Boolean(storeId.value)),
})

const categoryMap = ref<Record<string, string>>({})
const goodsMap = ref<Record<string, string>>({})
const savedSnapshot = ref('{}')
const saving = ref(false)

function normalize(map: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of Object.keys(map).sort()) {
    if (map[key]) out[key] = map[key]!
  }
  return out
}
function snapshotOf(cat: Record<string, string>, goods: Record<string, string>): string {
  return JSON.stringify({ categories: normalize(cat), goods: normalize(goods) })
}
function applyRules(rules: Array<{ scope: string; categoryId: string | null; goodsId: string | null; printerId: string }>): void {
  const nextCat: Record<string, string> = {}
  const nextGoods: Record<string, string> = {}
  for (const rule of rules) {
    if (rule.scope === 'CATEGORY' && rule.categoryId) nextCat[rule.categoryId] = rule.printerId
    if (rule.scope === 'GOODS' && rule.goodsId) nextGoods[rule.goodsId] = rule.printerId
  }
  categoryMap.value = nextCat
  goodsMap.value = nextGoods
  savedSnapshot.value = snapshotOf(nextCat, nextGoods)
}

watch(
  () => routingData.value,
  (value) => {
    if (value) applyRules(value)
  },
  { immediate: true },
)

const dirty = computed(
  () => snapshotOf(categoryMap.value, goodsMap.value) !== savedSnapshot.value,
)

const categoryRows = computed(() => {
  const all = categories.value
  const byParent = new Map<string | null, Category[]>()
  for (const cat of all) {
    const key = cat.parentId ?? null
    const list = byParent.get(key) ?? []
    list.push(cat)
    byParent.set(key, list)
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
  }
  const rows: Array<{ cat: Category; depth: number }> = []
  const seen = new Set<string>()
  const walk = (parentId: string | null, depth: number): void => {
    for (const cat of byParent.get(parentId) ?? []) {
      if (seen.has(cat.id)) continue
      seen.add(cat.id)
      rows.push({ cat, depth })
      walk(cat.id, depth + 1)
    }
  }
  walk(null, 0)
  // 兜底：父分类缺失的分类也展示出来
  for (const cat of all) {
    if (!seen.has(cat.id)) rows.push({ cat, depth: 0 })
  }
  return rows
})

const categoryNameById = computed(() => {
  const map = new Map<string, string>()
  for (const cat of categories.value) map.set(cat.id, cat.name)
  return map
})

function categoryLabel(categoryId: string | null | undefined): string {
  if (!categoryId) return '未分类'
  return categoryNameById.value.get(categoryId) ?? '未知分类'
}

const activeRuleCount = computed(
  () =>
    Object.values(categoryMap.value).filter(Boolean).length +
    Object.values(goodsMap.value).filter(Boolean).length,
)

function resetRules(): void {
  const parsed = JSON.parse(savedSnapshot.value) as {
    categories: Record<string, string>
    goods: Record<string, string>
  }
  categoryMap.value = { ...parsed.categories }
  goodsMap.value = { ...parsed.goods }
}

// ---------- 复制到其他门店（按设备编码映射；整店覆盖） ----------
const copyOpen = ref(false)

/** 把「已保存」规则还原成入参形状（未保存修改不参与复制，入口在 dirty 时禁用） */
function savedRules(): PrintRoutingRuleInput[] {
  const parsed = JSON.parse(savedSnapshot.value) as {
    categories: Record<string, string>
    goods: Record<string, string>
  }
  const rules: PrintRoutingRuleInput[] = []
  for (const [categoryId, printerId] of Object.entries(parsed.categories)) {
    rules.push({ scope: 'CATEGORY', categoryId, printerId })
  }
  for (const [goodsId, printerId] of Object.entries(parsed.goods)) {
    rules.push({ scope: 'GOODS', goodsId, printerId })
  }
  return rules
}

/**
 * 单店复制：分类/单品是总部主数据（跨店同 ID），打印设备是门店级资源，
 * 因此按设备编码把来源店 printerId 映射成目标店同码设备；缺失/停用的在回执里说明。
 */
async function copyRoutingTo(targetStoreId: string): Promise<{ skipped: string[]; note?: string }> {
  if (targetStoreId === storeId.value) return { skipped: [], note: '目标店即当前门店，已跳过' }
  const rules = savedRules()
  const targetPrinters = await printApi.printers({ storeId: targetStoreId, kind: 'KITCHEN', pageSize: 100 })
  const plan = mapRoutingRulesByPrinterCode({
    rules,
    sourcePrinters: kitchenPrinters.value.map((p) => ({
      id: p.id,
      code: p.code,
      kind: p.kind,
      status: p.status,
    })),
    targetPrinters: (targetPrinters.list ?? []).map((p) => ({
      id: p.id,
      code: p.code,
      kind: p.kind,
      status: p.status,
    })),
    names: {
      categoryNames: categoryNameById.value,
      goodsNames: new Map(goodsList.value.map((sg) => [sg.goodsId, sg.goods?.name ?? sg.goodsId])),
    },
  })
  // 一条都映射不出来时不写入：整店覆盖语义下 rules: [] 会清空目标店原有配置
  const blocked = routingCopyBlockReason(plan)
  if (blocked) throw new Error(blocked)
  await printApi.saveRouting({ storeId: targetStoreId, rules: plan.rules })
  return {
    skipped: plan.skipped.map((item) => `${item.label}：${item.reason}`),
    ...(plan.disabledPrinterCodes.length > 0
      ? { note: `已写入；目标店设备 ${plan.disabledPrinterCodes.join('、')} 已停用，启用后才出纸` }
      : {}),
  }
}

async function save(): Promise<void> {
  if (saving.value) return
  if (!storeId.value) {
    toast.error('请先选择门店')
    return
  }
  const rules: PrintRoutingRuleInput[] = []
  for (const [categoryId, printerId] of Object.entries(normalize(categoryMap.value))) {
    rules.push({ scope: 'CATEGORY', categoryId, printerId })
  }
  for (const [goodsId, printerId] of Object.entries(normalize(goodsMap.value))) {
    rules.push({ scope: 'GOODS', goodsId, printerId })
  }
  saving.value = true
  try {
    const saved = await printApi.saveRouting({ storeId: storeId.value, rules })
    applyRules(saved)
    queryClient.setQueryData(['print-routing', storeId.value], saved)
    toast.success('分厨路由已保存，之后新建的后厨类打印任务生效')
  } catch {
    // 请求层已统一提示
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold">分厨路由</h2>
        <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
          把后厨单 / 加菜单 / 退菜单按菜品分类或单品拆到不同后厨档口打印机。匹配顺序：单品规则 &gt;
          分类规则（沿分类树向上继承）&gt; 默认后厨机（最早启用的后厨机）；规则设备停用时回退默认后厨机，不漏单。
        </p>
      </div>
      <label v-if="isCrossStore" class="flex items-center gap-2 text-sm">
        <span class="text-muted-foreground">门店</span>
        <select v-model="storeId" class="h-9 rounded-md border bg-background px-2 text-sm" aria-label="门店">
          <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
    </div>

    <div
      v-if="!printersPending && enabledKitchenCount === 0"
      class="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-800"
    >
      本店还没有启用的「后厨厨单」设备，分厨规则保存后也不会出票。请先到
      <router-link :to="{ name: 'print-printers' }" class="underline">打印设备</router-link>
      新增并启用后厨打印机。
    </div>
    <div
      v-else-if="!printersPending && enabledKitchenCount === 1"
      class="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
    >
      本店当前只启用 1 台后厨打印机；要分档口出单，请到
      <router-link :to="{ name: 'print-printers' }" class="underline">打印设备</router-link>
      再启用至少一台「后厨厨单」设备。
    </div>

    <div
      v-if="!storeId"
      class="rounded-lg border bg-card p-8 text-center text-sm text-muted-foreground"
    >
      暂无门店，请先在「组织与门店」新建门店后再配置分厨路由
    </div>
    <div v-else-if="routingPending || categoriesPending" class="rounded-lg border bg-card p-8 text-center text-sm text-muted-foreground">
      加载中…
    </div>
    <div v-else-if="routingError" class="rounded-lg border bg-card p-8 text-center text-sm text-destructive">
      读取失败：{{ routingErrorObj instanceof Error ? routingErrorObj.message : '请稍后重试' }}
      <button type="button" class="ml-2 underline" @click="refetchRouting()">重试</button>
    </div>
    <template v-else>
      <div class="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-4 py-3">
        <span class="text-sm font-semibold">{{ currentStore?.name ?? '本店' }} · 分厨规则</span>
        <span class="text-xs text-muted-foreground">
          已生效 {{ activeRuleCount }} 条 · 启用后厨机 {{ enabledKitchenCount }} 台
        </span>
        <span v-if="isFetching" class="text-xs text-muted-foreground">刷新中…</span>
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <span v-if="dirty" class="text-xs text-amber-600">有未保存的修改</span>
          <button
            type="button"
            class="h-9 rounded-md border px-3 text-sm hover:bg-muted disabled:opacity-50"
            :disabled="saving || !dirty"
            @click="resetRules"
          >
            重置
          </button>
          <button
            type="button"
            class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
            :disabled="saving || !dirty"
            @click="save"
          >
            {{ saving ? '保存中…' : '保存分厨路由' }}
          </button>
          <button
            type="button"
            class="h-9 rounded-md border px-3 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="saving || dirty || storeList.length < 2 || activeRuleCount === 0"
            :title="
              dirty
                ? '请先保存本店规则，再复制到其他门店'
                : storeList.length < 2
                  ? '当前账号数据范围内只有一家门店'
                  : activeRuleCount === 0
                    ? '本店还没有分厨规则可复制'
                    : '按设备编码把本店分厨规则整店覆盖复制到其他门店'
            "
            @click="copyOpen = true"
          >
            复制到其他门店
          </button>
        </div>
      </div>

      <div class="grid gap-4 lg:grid-cols-2">
        <div class="rounded-lg border bg-card p-4">
          <div class="mb-1 text-sm font-semibold">按分类路由</div>
          <p class="mb-3 text-xs text-muted-foreground">
            分类下的单品默认跟随分类；子分类未单独配置时向上继承父分类规则。留空 = 走默认后厨机。
          </p>
          <div v-if="categoryRows.length === 0" class="py-6 text-center text-sm text-muted-foreground">
            暂无菜品分类
          </div>
          <ul v-else class="divide-y">
            <li
              v-for="row in categoryRows"
              :key="row.cat.id"
              class="flex items-center gap-3 py-2 text-sm"
            >
              <span class="min-w-0 flex-1 truncate" :style="{ paddingLeft: `${row.depth * 16}px` }">
                <span v-if="row.depth > 0" class="text-muted-foreground">└ </span>
                {{ row.cat.name }}
                <span v-if="row.cat.status !== 'ACTIVE'" class="ml-1 text-xs text-muted-foreground">（已停用）</span>
              </span>
              <select
                v-model="categoryMap[row.cat.id]"
                class="h-8 w-44 shrink-0 rounded-md border bg-background px-2 text-xs"
                :aria-label="`${row.cat.name} 的后厨打印机`"
              >
                <option value="">默认后厨机</option>
                <option v-for="p in kitchenPrinters" :key="p.id" :value="p.id">
                  {{ p.name }}{{ p.status === 'ENABLED' ? '' : '（已停用）' }}
                </option>
              </select>
            </li>
          </ul>
        </div>

        <div class="rounded-lg border bg-card p-4">
          <div class="mb-1 flex items-center justify-between gap-2">
            <span class="text-sm font-semibold">按单品覆盖</span>
            <input
              v-model="keyword"
              type="search"
              placeholder="搜索本店菜品名称/编码"
              class="h-8 w-48 rounded-md border px-2 text-xs"
              aria-label="搜索本店菜品"
            />
          </div>
          <p class="mb-3 text-xs text-muted-foreground">
            单品规则优先于分类规则（例如「拍黄瓜」归凉菜，但可单独指定到水吧机）。留空 = 跟分类 / 默认后厨机。
          </p>
          <div v-if="goodsPending" class="py-6 text-center text-sm text-muted-foreground">加载菜品中…</div>
          <div v-else-if="goodsList.length === 0" class="py-6 text-center text-sm text-muted-foreground">
            {{ keyword.trim() ? '没有匹配的本店菜品' : '本店还没有上架菜品' }}
          </div>
          <ul v-else class="max-h-[28rem] divide-y overflow-y-auto">
            <li v-for="sg in goodsList" :key="sg.id" class="flex items-center gap-3 py-2 text-sm">
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ sg.goods?.name ?? sg.goodsId }}</span>
                <span class="block text-xs text-muted-foreground">
                  {{ categoryLabel(sg.goods?.categoryId) }} · ¥{{ sg.price.toFixed(2) }}
                </span>
              </span>
              <select
                v-model="goodsMap[sg.goodsId]"
                class="h-8 w-44 shrink-0 rounded-md border bg-background px-2 text-xs"
                :aria-label="`${sg.goods?.name ?? sg.goodsId} 的后厨打印机`"
              >
                <option value="">跟分类 / 默认后厨机</option>
                <option v-for="p in kitchenPrinters" :key="p.id" :value="p.id">
                  {{ p.name }}{{ p.status === 'ENABLED' ? '' : '（已停用）' }}
                </option>
              </select>
            </li>
          </ul>
          <p class="mt-2 text-xs text-muted-foreground">
            列表最多展示 100 个本店菜品（可用搜索缩小范围）；已保存的规则不会因为筛选而丢失。
          </p>
        </div>
      </div>

      <p class="text-xs text-muted-foreground">
        说明：加菜单 / 退菜单与后厨单共用同一套分厨规则；结账单、退款单、交班单、预结单、压桌单等前台单据仍走最早启用的前台小票机，不受本页影响。保存后只影响之后新建的打印任务。
      </p>
    </template>
    <PrintCopyDialog
      v-model:open="copyOpen"
      :source-store-id="storeId"
      :store-list="storeList"
      title="复制分厨路由到其他门店"
      description="把本店已保存的分类 / 单品规则整店覆盖到选中门店。打印设备是门店级资源，按「设备编码」映射到目标店同一台后厨机；目标店缺该编码设备时该条规则跳过并在回执说明。"
      :copy="copyRoutingTo"
      @done="queryClient.invalidateQueries({ queryKey: ['print-routing'] })"
    />
  </section>
</template>
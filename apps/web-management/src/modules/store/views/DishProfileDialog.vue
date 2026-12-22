<script setup lang="ts">
/**
 * 菜品详细档案编辑（超管，全网品牌层）：精简五组结构化事实 + 审核发布。
 * 防幻觉底线：AI 草拟文案单独字段、永不作为事实；过敏原缺失标未知；
 * 价格/库存不在这里编辑（以门店业务接口为准）；保存即回草稿，显式审核后才对外发布。
 */
import { computed, onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import {
  DISH_ALLERGEN_STATE_LABELS,
  DISH_FOOD_SAFETY_STATUS_LABELS,
  DISH_PROFILE_REVIEW_STATUS_LABELS,
  DISH_SOURCE_KIND_LABELS,
  type DishProfile,
  type UpsertDishProfileInput,
} from '@restaurant/shared'
import { dishApi } from '../api/dish.api'

const props = defineProps<{ goodsId: string; goodsName: string }>()
const emit = defineEmits<{ close: [] }>()

const loading = ref(true)
const saving = ref(false)
const profile = ref<DishProfile | null>(null)
const error = ref('')

// 表单（对齐 UpsertDishProfileInput）
const form = ref<UpsertDishProfileInput>(emptyForm())
function emptyForm(): UpsertDishProfileInput {
  return {
    aliases: [], tags: [], ingredients: [], recipeVersion: null,
    allergens: [], crossContactNote: null, dietaryTags: [],
    foodSafetyStatus: 'UNKNOWN', aiDraftText: null,
    sourceKind: 'UNKNOWN', sourceRef: null,
  }
}
// 逗号分隔的输入辅助
const aliasesText = ref('')
const tagsText = ref('')
const dietaryText = ref('')

function applyProfile(p: DishProfile | null) {
  profile.value = p
  if (!p) {
    form.value = emptyForm()
  } else {
    form.value = {
      aliases: [...p.aliases], tags: [...p.tags],
      ingredients: p.ingredients.map((i) => ({ ...i })),
      recipeVersion: p.recipeVersion,
      allergens: p.allergens.map((a) => ({ ...a })),
      crossContactNote: p.crossContactNote,
      dietaryTags: [...p.dietaryTags],
      foodSafetyStatus: p.foodSafetyStatus,
      aiDraftText: p.aiDraftText,
      sourceKind: p.sourceKind,
      sourceRef: p.sourceRef,
    }
  }
  aliasesText.value = form.value.aliases.join('，')
  tagsText.value = form.value.tags.join('，')
  dietaryText.value = form.value.dietaryTags.join('，')
}

async function reload() {
  loading.value = true
  try {
    applyProfile(await dishApi.brandProfile(props.goodsId))
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '加载档案失败')
  } finally {
    loading.value = false
  }
}
onMounted(reload)

function splitList(text: string): string[] {
  return text.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
}
function syncLists() {
  form.value.aliases = splitList(aliasesText.value)
  form.value.tags = splitList(tagsText.value)
  form.value.dietaryTags = splitList(dietaryText.value)
}

const reviewLabel = computed(() =>
  profile.value ? DISH_PROFILE_REVIEW_STATUS_LABELS[profile.value.reviewStatus] : '未建立',
)

async function save() {
  syncLists()
  saving.value = true
  error.value = ''
  try {
    const saved = await dishApi.saveBrandProfile(props.goodsId, form.value)
    applyProfile(saved)
    toast.success('档案已保存为草稿，提交审核后才成为事实')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function review(status: 'PENDING' | 'PUBLISHED' | 'DRAFT') {
  saving.value = true
  try {
    const updated = await dishApi.reviewBrandProfile(props.goodsId, { status, note: null })
    applyProfile(updated)
    toast.success(`档案状态已更新为「${DISH_PROFILE_REVIEW_STATUS_LABELS[status]}」`)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  } finally {
    saving.value = false
  }
}

// 食材明细增删改
function addIngredient() {
  form.value.ingredients.push({
    name: '', standardQty: null, unit: null, optional: false,
    substitute: null, sourceKind: 'UNKNOWN', sourceRef: null,
  })
}
function removeIngredient(i: number) {
  form.value.ingredients.splice(i, 1)
}
function addAllergen() {
  form.value.allergens.push({ name: '', state: 'UNKNOWN', sourceKind: 'UNKNOWN', sourceRef: null })
}
function removeAllergen(i: number) {
  form.value.allergens.splice(i, 1)
}
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <div class="flex max-h-[90vh] w-[860px] flex-col overflow-hidden rounded-xl border bg-card shadow-lg">
      <!-- 头部 -->
      <div class="flex items-center justify-between border-b px-6 py-4">
        <div>
          <h3 class="text-base font-semibold">菜品档案 · {{ goodsName }}</h3>
          <p class="mt-0.5 text-xs text-muted-foreground">
            品牌层结构化事实（全网共享）· 当前状态：<span class="font-medium">{{ reviewLabel }}</span>
            · 版本 {{ profile?.version ?? '—' }}
          </p>
        </div>
        <button class="rounded-md p-1 text-muted-foreground hover:bg-muted" @click="emit('close')">✕</button>
      </div>

      <!-- 防幻觉提示 -->
      <div class="mx-6 mt-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        档案是"可被 AI 安全消费的事实源"，不是 AI 生成物的存放地。保存后为草稿，须提交审核并发布才成为对外事实；
        过敏原缺失一律显示"未知"，不声称"绝对不含"；售价与库存以门店业务接口为准，不在此维护。
      </div>

      <div class="flex-1 space-y-6 overflow-y-auto px-6 py-5">
        <div v-if="loading" class="py-16 text-center text-sm text-muted-foreground">加载中…</div>
        <template v-else>
          <!-- 组1：基础信息 -->
          <section>
            <h4 class="mb-3 text-sm font-semibold">基础信息（补充检索字段）</h4>
            <p class="mb-3 text-xs text-muted-foreground">名称/图片/分类/描述在"品牌商品库"维护；此处补充别名与标签。</p>
            <div class="grid grid-cols-2 gap-3 text-sm">
              <label class="flex flex-col gap-1"><span>别名（逗号分隔，用于检索）</span>
                <input v-model="aliasesText" class="h-9 rounded-md border px-3" placeholder="如：牛肉面，招牌面" /></label>
              <label class="flex flex-col gap-1"><span>标签（逗号分隔）</span>
                <input v-model="tagsText" class="h-9 rounded-md border px-3" placeholder="如：招牌，热销" /></label>
            </div>
          </section>

          <!-- 组2：食材组成 -->
          <section>
            <div class="mb-3 flex items-center justify-between">
              <h4 class="text-sm font-semibold">食材组成（配方）</h4>
              <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="addIngredient">+ 添加食材</button>
            </div>
            <p class="mb-3 text-xs text-muted-foreground">主动推菜关联的食材必须来自这里已维护的配方，不能由模型猜测；无可靠来源的用量留空表示未知。</p>
            <div v-if="form.ingredients.length === 0" class="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">暂无食材明细</div>
            <div v-for="(ing, i) in form.ingredients" :key="i" class="mb-2 grid grid-cols-12 items-center gap-2 rounded-md border p-2">
              <input v-model="ing.name" class="col-span-3 h-8 rounded border px-2 text-sm" placeholder="食材名" />
              <input v-model.number="ing.standardQty" type="number" class="col-span-2 h-8 rounded border px-2 text-sm" placeholder="标准用量" />
              <input v-model="ing.unit" class="col-span-1 h-8 rounded border px-2 text-sm" placeholder="单位" />
              <select v-model="ing.sourceKind" class="col-span-2 h-8 rounded border px-1 text-xs">
                <option v-for="(label, val) in DISH_SOURCE_KIND_LABELS" :key="val" :value="val">{{ label }}</option>
              </select>
              <input v-model="ing.sourceRef" class="col-span-2 h-8 rounded border px-2 text-sm" placeholder="来源引用" />
              <label class="col-span-1 flex items-center gap-1 text-xs"><input v-model="ing.optional" type="checkbox" />可选</label>
              <button class="col-span-1 text-xs text-destructive" @click="removeIngredient(i)">删除</button>
              <input v-model="ing.substitute" class="col-span-12 h-8 rounded border px-2 text-sm" placeholder="可替换食材（可选）" />
            </div>
            <label class="mt-2 flex items-center gap-2 text-sm"><span>配方版本</span>
              <input v-model="form.recipeVersion" class="h-8 w-40 rounded border px-2" placeholder="如 v3" /></label>
          </section>

          <!-- 组3：食安与过敏原 -->
          <section>
            <div class="mb-3 flex items-center justify-between">
              <h4 class="text-sm font-semibold">食安与过敏原</h4>
              <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="addAllergen">+ 添加过敏原</button>
            </div>
            <p class="mb-3 text-xs text-muted-foreground">结论只有"含有 / 可能交叉接触 / 未知"，没有"绝对不含"；缺失即未知，按门店流程人工确认。</p>
            <div v-for="(al, i) in form.allergens" :key="i" class="mb-2 grid grid-cols-12 items-center gap-2 rounded-md border p-2">
              <input v-model="al.name" class="col-span-3 h-8 rounded border px-2 text-sm" placeholder="过敏原名" />
              <select v-model="al.state" class="col-span-3 h-8 rounded border px-1 text-sm">
                <option v-for="(label, val) in DISH_ALLERGEN_STATE_LABELS" :key="val" :value="val">{{ label }}</option>
              </select>
              <select v-model="al.sourceKind" class="col-span-2 h-8 rounded border px-1 text-xs">
                <option v-for="(label, val) in DISH_SOURCE_KIND_LABELS" :key="val" :value="val">{{ label }}</option>
              </select>
              <input v-model="al.sourceRef" class="col-span-3 h-8 rounded border px-2 text-sm" placeholder="来源引用" />
              <button class="col-span-1 text-xs text-destructive" @click="removeAllergen(i)">删除</button>
            </div>
            <div class="mt-3 grid grid-cols-2 gap-3 text-sm">
              <label class="flex flex-col gap-1"><span>食安审核状态</span>
                <select v-model="form.foodSafetyStatus" class="h-9 rounded-md border px-2">
                  <option v-for="(label, val) in DISH_FOOD_SAFETY_STATUS_LABELS" :key="val" :value="val">{{ label }}</option>
                </select></label>
              <label class="flex flex-col gap-1"><span>交叉接触提示</span>
                <input v-model="form.crossContactNote" class="h-9 rounded-md border px-3" /></label>
              <label class="flex flex-col gap-1"><span>禁忌标签（逗号分隔）</span>
                <input v-model="dietaryText" class="h-9 rounded-md border px-3" /></label>
            </div>
          </section>

          <!-- 组4：来源与审计 + AI 草拟 -->
          <section>
            <h4 class="mb-3 text-sm font-semibold">来源与审计 / AI 草拟</h4>
            <div class="grid grid-cols-2 gap-3 text-sm">
              <label class="flex flex-col gap-1"><span>资料来源类型</span>
                <select v-model="form.sourceKind" class="h-9 rounded-md border px-2">
                  <option v-for="(label, val) in DISH_SOURCE_KIND_LABELS" :key="val" :value="val">{{ label }}</option>
                </select></label>
              <label class="flex flex-col gap-1"><span>来源引用（可核验）</span>
                <input v-model="form.sourceRef" class="h-9 rounded-md border px-3" /></label>
            </div>
            <label class="mt-3 flex flex-col gap-1 text-sm">
              <span>AI 草拟文案 <span class="text-xs text-muted-foreground">（单独存放，永不作为事实发布）</span></span>
              <textarea v-model="form.aiDraftText" rows="2" class="rounded-md border px-3 py-2" placeholder="仅供人工参考，需人工核实后才可改写进结构化事实" />
            </label>
          </section>

          <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
        </template>
      </div>

      <!-- 底部操作：保存草稿 / 提交审核 / 发布 / 打回 -->
      <div class="flex items-center justify-between border-t px-6 py-4">
        <p class="text-xs text-muted-foreground">维护人：{{ profile?.maintainerId ?? '—' }} · 审核人：{{ profile?.reviewerId ?? '—' }}</p>
        <div class="flex gap-2">
          <button class="h-9 rounded-md border px-4 text-sm" @click="emit('close')">关闭</button>
          <button class="h-9 rounded-md border px-4 text-sm disabled:opacity-40" :disabled="loading || saving" @click="save">保存草稿</button>
          <button class="h-9 rounded-md border px-4 text-sm disabled:opacity-40" :disabled="loading || saving || !profile" @click="review('PENDING')">提交审核</button>
          <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-40" :disabled="loading || saving || profile?.reviewStatus !== 'PENDING'" @click="review('PUBLISHED')">审核发布</button>
          <button v-if="profile?.reviewStatus === 'PUBLISHED'" class="h-9 rounded-md border px-4 text-sm text-destructive disabled:opacity-40" :disabled="saving" @click="review('DRAFT')">打回草稿</button>
        </div>
      </div>
    </div>
  </div>
</template>

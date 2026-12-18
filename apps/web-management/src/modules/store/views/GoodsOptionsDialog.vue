<script setup lang="ts">
/** 商品规格/选项组配置（仅超管）：规格差价 + 选项组与选项。总部维护，门店只调基准价。 */
import { onMounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import {
  SELECT_MODE_LABELS,
  type GoodsSku,
  type Option,
  type OptionGroup,
  type OptionGroupSelectMode,
} from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'

const props = defineProps<{ goodsId: string; goodsName: string }>()
const emit = defineEmits<{ close: [] }>()

const skus = ref<GoodsSku[]>([])
const groups = ref<OptionGroup[]>([])
const loading = ref(true)

async function reload() {
  loading.value = true
  try {
    const [s, g] = await Promise.all([
      storeApi.skus(props.goodsId),
      storeApi.optionGroups(props.goodsId),
    ])
    skus.value = s
    groups.value = g
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '加载配置失败')
  } finally {
    loading.value = false
  }
}
onMounted(reload)

// ---------- 规格 ----------
const skuEditingId = ref<string | null>(null)
const skuForm = ref({ code: '', name: '', priceAdjust: 0, sortOrder: 0 })
const skuError = ref('')

function resetSkuForm() {
  skuEditingId.value = null
  skuForm.value = { code: '', name: '', priceAdjust: 0, sortOrder: 0 }
  skuError.value = ''
}
function editSku(s: GoodsSku) {
  skuEditingId.value = s.id
  skuForm.value = { code: s.code, name: s.name, priceAdjust: s.priceAdjust, sortOrder: s.sortOrder }
  skuError.value = ''
}
async function submitSku() {
  skuError.value = ''
  try {
    if (skuEditingId.value) {
      await storeApi.updateSku(skuEditingId.value, {
        name: skuForm.value.name,
        priceAdjust: skuForm.value.priceAdjust,
        sortOrder: skuForm.value.sortOrder,
        status: 'ENABLED',
      })
    } else {
      await storeApi.createSku(props.goodsId, {
        code: skuForm.value.code,
        name: skuForm.value.name,
        priceAdjust: skuForm.value.priceAdjust,
        sortOrder: skuForm.value.sortOrder,
      })
    }
    await reload()
    resetSkuForm()
    toast.success('规格已保存')
  } catch (err) {
    skuError.value = err instanceof Error ? err.message : '保存失败'
  }
}
async function toggleSku(s: GoodsSku) {
  try {
    await storeApi.updateSku(s.id, { status: s.status === 'ENABLED' ? 'DISABLED' : 'ENABLED' })
    await reload()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}

// ---------- 选项组 ----------
const groupForm = ref({ name: '', selectMode: 'SINGLE' as OptionGroupSelectMode, required: false, sortOrder: 0 })
const groupError = ref('')
async function submitGroup() {
  groupError.value = ''
  try {
    await storeApi.createOptionGroup(props.goodsId, { ...groupForm.value })
    groupForm.value = { name: '', selectMode: 'SINGLE', required: false, sortOrder: 0 }
    await reload()
    toast.success('选项组已创建')
  } catch (err) {
    groupError.value = err instanceof Error ? err.message : '创建失败'
  }
}
async function toggleGroup(g: OptionGroup) {
  try {
    await storeApi.updateOptionGroup(g.id, { status: g.status === 'ENABLED' ? 'DISABLED' : 'ENABLED' })
    await reload()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}

// ---------- 选项（内联新增） ----------
const optionFormFor = ref<string | null>(null)
const optionForm = ref({ name: '', priceAdjust: 0 })
const optionError = ref('')
function beginOption(groupId: string) {
  optionFormFor.value = groupId
  optionForm.value = { name: '', priceAdjust: 0 }
  optionError.value = ''
}
async function submitOption(groupId: string) {
  optionError.value = ''
  try {
    await storeApi.createOption(groupId, { ...optionForm.value, sortOrder: 0 })
    optionFormFor.value = null
    await reload()
    toast.success('选项已添加')
  } catch (err) {
    optionError.value = err instanceof Error ? err.message : '添加失败'
  }
}
async function toggleOption(o: Option) {
  try {
    await storeApi.updateOption(o.id, { status: o.status === 'ENABLED' ? 'DISABLED' : 'ENABLED' })
    await reload()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}

// ---------- 删除确认 ----------
const confirmOpen = ref(false)
const pendingDelete = ref<{ kind: 'sku' | 'group' | 'option'; id: string; name: string } | null>(null)
function askDelete(kind: 'sku' | 'group' | 'option', id: string, name: string) {
  pendingDelete.value = { kind, id, name }
  confirmOpen.value = true
}
async function onConfirmDelete() {
  const p = pendingDelete.value
  confirmOpen.value = false
  pendingDelete.value = null
  if (!p) return
  try {
    if (p.kind === 'sku') await storeApi.deleteSku(p.id)
    else if (p.kind === 'group') await storeApi.deleteOptionGroup(p.id)
    else await storeApi.deleteOption(p.id)
    await reload()
    toast.success('已删除')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '删除失败')
  }
}
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <div class="flex max-h-[88vh] w-[780px] flex-col rounded-xl border bg-card p-6 shadow-lg">
      <div class="flex items-center justify-between">
        <div>
          <h3 class="text-base font-semibold">规格与选项 · {{ goodsName }}</h3>
          <p class="mt-1 text-xs text-muted-foreground">规格差价与选项加价叠加在门店基准价上；门店只调基准价，不改这里的结构。</p>
        </div>
        <button class="rounded border px-2 py-1 text-xs" @click="emit('close')">关闭</button>
      </div>

      <p v-if="loading" class="py-16 text-center text-sm text-muted-foreground">加载中…</p>
      <div v-else class="mt-4 flex-1 space-y-5 overflow-y-auto pr-1">
        <!-- 规格 SKU -->
        <section class="rounded-lg border p-4">
          <h4 class="text-sm font-semibold">规格（大份 / 小份 / 杯型）</h4>
          <div class="mt-3 overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b text-xs text-muted-foreground">
                <tr><th class="py-1">编码</th><th>名称</th><th>差价</th><th>排序</th><th>状态</th><th>操作</th></tr>
              </thead>
              <tbody>
                <tr v-for="s in skus" :key="s.id" class="border-b last:border-b-0">
                  <td class="py-1.5 font-mono text-xs">{{ s.code }}</td>
                  <td>{{ s.name }}</td>
                  <td :class="s.priceAdjust >= 0 ? 'text-destructive' : 'text-green-600'">
                    {{ s.priceAdjust >= 0 ? '+' : '' }}{{ s.priceAdjust.toFixed(2) }}
                  </td>
                  <td class="text-xs text-muted-foreground">{{ s.sortOrder }}</td>
                  <td class="text-xs">{{ s.status === 'ENABLED' ? '启用' : '停用' }}</td>
                  <td>
                    <div class="flex gap-1">
                      <button class="rounded border px-1.5 py-0.5 text-xs" @click="editSku(s)">编辑</button>
                      <button class="rounded border px-1.5 py-0.5 text-xs" @click="toggleSku(s)">{{ s.status === 'ENABLED' ? '停用' : '启用' }}</button>
                      <button class="rounded border px-1.5 py-0.5 text-xs text-destructive" @click="askDelete('sku', s.id, s.name)">删</button>
                    </div>
                  </td>
                </tr>
                <tr v-if="skus.length === 0"><td colspan="6" class="py-6 text-center text-xs text-muted-foreground">暂无规格（无规格商品直接用基准价下单）</td></tr>
              </tbody>
            </table>
          </div>
          <div class="mt-3 flex flex-wrap items-end gap-2 border-t pt-3">
            <label class="text-xs">编码<input v-model="skuForm.code" class="ml-1 h-8 w-24 rounded border px-2" :disabled="!!skuEditingId" /></label>
            <label class="text-xs">名称<input v-model="skuForm.name" class="ml-1 h-8 w-28 rounded border px-2" /></label>
            <label class="text-xs">差价<input v-model.number="skuForm.priceAdjust" type="number" step="0.01" class="ml-1 h-8 w-20 rounded border px-2" /></label>
            <label class="text-xs">排序<input v-model.number="skuForm.sortOrder" type="number" class="ml-1 h-8 w-16 rounded border px-2" /></label>
            <button class="h-8 rounded bg-primary px-3 text-xs text-primary-foreground" @click="submitSku">{{ skuEditingId ? '保存' : '添加规格' }}</button>
            <button v-if="skuEditingId" class="h-8 rounded border px-2 text-xs" @click="resetSkuForm">取消编辑</button>
          </div>
          <p v-if="skuError" class="mt-1 text-xs text-destructive">{{ skuError }}</p>
        </section>

        <!-- 选项组 -->
        <section class="rounded-lg border p-4">
          <h4 class="text-sm font-semibold">选项组（辣度 / 加料 / 温度）</h4>
          <div class="mt-3 space-y-3">
            <div v-for="g in groups" :key="g.id" class="rounded-md border bg-muted/20 p-3">
              <div class="flex flex-wrap items-center gap-2 text-sm">
                <span class="font-medium">{{ g.name }}</span>
                <span class="rounded bg-muted px-1.5 py-0.5 text-xs">{{ SELECT_MODE_LABELS[g.selectMode] }}</span>
                <span v-if="g.required" class="rounded bg-destructive/10 px-1.5 py-0.5 text-xs text-destructive">必选</span>
                <span class="text-xs text-muted-foreground">{{ g.status === 'ENABLED' ? '启用' : '停用' }}</span>
                <div class="ml-auto flex gap-1">
                  <button class="rounded border px-1.5 py-0.5 text-xs" @click="toggleGroup(g)">{{ g.status === 'ENABLED' ? '停用' : '启用' }}</button>
                  <button class="rounded border px-1.5 py-0.5 text-xs text-destructive" @click="askDelete('group', g.id, g.name)">删组</button>
                </div>
              </div>
              <div class="mt-2 flex flex-wrap gap-2">
                <span
                  v-for="o in (g.options ?? [])"
                  :key="o.id"
                  class="inline-flex items-center gap-1 rounded border bg-card px-2 py-1 text-xs"
                  :class="o.status === 'DISABLED' ? 'opacity-50' : ''"
                >
                  {{ o.name }}
                  <span v-if="o.priceAdjust !== 0" class="text-muted-foreground">{{ o.priceAdjust > 0 ? '+' : '' }}{{ o.priceAdjust.toFixed(2) }}</span>
                  <button class="ml-1 text-muted-foreground hover:text-destructive" :title="o.status === 'ENABLED' ? '停用' : '启用'" @click="toggleOption(o)">{{ o.status === 'ENABLED' ? '×' : '↺' }}</button>
                  <button class="text-muted-foreground hover:text-destructive" title="删除" @click="askDelete('option', o.id, o.name)">删</button>
                </span>
                <button v-if="optionFormFor !== g.id" class="rounded border border-dashed px-2 py-1 text-xs text-muted-foreground" @click="beginOption(g.id)">+ 选项</button>
              </div>
              <div v-if="optionFormFor === g.id" class="mt-2 flex items-end gap-2">
                <label class="text-xs">名称<input v-model="optionForm.name" class="ml-1 h-8 w-28 rounded border px-2" /></label>
                <label class="text-xs">加价<input v-model.number="optionForm.priceAdjust" type="number" step="0.01" class="ml-1 h-8 w-20 rounded border px-2" /></label>
                <button class="h-8 rounded bg-primary px-3 text-xs text-primary-foreground" @click="submitOption(g.id)">添加</button>
                <button class="h-8 rounded border px-2 text-xs" @click="optionFormFor = null">取消</button>
              </div>
            </div>
            <p v-if="groups.length === 0" class="py-4 text-center text-xs text-muted-foreground">暂无选项组</p>
          </div>
          <div class="mt-3 flex flex-wrap items-end gap-2 border-t pt-3">
            <label class="text-xs">组名<input v-model="groupForm.name" class="ml-1 h-8 w-28 rounded border px-2" /></label>
            <label class="text-xs">选择方式
              <select v-model="groupForm.selectMode" class="ml-1 h-8 rounded border px-1">
                <option v-for="(label, val) in SELECT_MODE_LABELS" :key="val" :value="val">{{ label }}</option>
              </select>
            </label>
            <label class="flex items-center gap-1 text-xs"><input v-model="groupForm.required" type="checkbox" /> 必选</label>
            <button class="h-8 rounded bg-primary px-3 text-xs text-primary-foreground" @click="submitGroup">添加选项组</button>
          </div>
          <p v-if="groupError" class="mt-1 text-xs text-destructive">{{ groupError }}</p>
          <p v-if="optionError" class="mt-1 text-xs text-destructive">{{ optionError }}</p>
        </section>
      </div>
    </div>

    <ConfirmDialog
      v-model:open="confirmOpen"
      title="删除确认"
      :description="pendingDelete ? `确认删除「${pendingDelete.name}」？历史订单快照不受影响。` : ''"
      confirm-text="确认删除"
      danger
      @confirm="onConfirmDelete"
    />
  </div>
</template>

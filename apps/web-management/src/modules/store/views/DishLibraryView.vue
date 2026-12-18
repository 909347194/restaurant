<script setup lang="ts">
/** 品牌菜品库（总部维护）：全局一份菜品，定指导价与门店可改价范围。仅超管可见此页。 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import type { Dish, ListDishesQuery } from '@restaurant/shared'
import { storeApi } from '../api/store.api'

const queryClient = useQueryClient()
const page = ref(1)
const keyword = ref('')
const params = computed<Partial<ListDishesQuery>>(() => ({ page: page.value, pageSize: 20, keyword: keyword.value || undefined }))
const { data, isPending, isError } = useQuery({
  queryKey: computed(() => ['dishes', params.value]),
  queryFn: () => storeApi.dishes(params.value),
})
const rows = computed(() => data.value?.list ?? [])
const total = computed(() => data.value?.total ?? 0)

function invalidate() {
  return queryClient.invalidateQueries({ queryKey: ['dishes'] })
}

// 新建 / 编辑弹窗
const open = ref(false)
const editing = ref<Dish | null>(null)
const form = ref({ code: '', name: '', category: '', guidePrice: 0, minPrice: 0, maxPrice: 0 })
const error = ref('')
function openCreate() {
  editing.value = null
  form.value = { code: '', name: '', category: '', guidePrice: 0, minPrice: 0, maxPrice: 0 }
  error.value = ''
  open.value = true
}
function openEdit(d: Dish) {
  editing.value = d
  form.value = {
    code: d.code, name: d.name, category: d.category ?? '',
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
    category: form.value.category || null,
    guidePrice: form.value.guidePrice,
    minPrice: form.value.minPrice,
    maxPrice: form.value.maxPrice,
  }
  try {
    if (editing.value) await storeApi.updateDish(editing.value.id, {
      name: body.name, category: body.category, guidePrice: body.guidePrice,
      minPrice: body.minPrice, maxPrice: body.maxPrice,
    })
    else await storeApi.createDish(body)
    await invalidate()
    open.value = false
    toast.success(editing.value ? '菜品已更新' : '菜品已创建')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">品牌菜品库</h2>
        <p class="text-xs text-muted-foreground">总部统一维护菜品与价格范围；门店只能在此范围内定价。</p>
      </div>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate">新建菜品</button>
    </div>

    <div class="flex items-center gap-2 text-sm">
      <input v-model="keyword" class="h-9 w-56 rounded-md border px-3" placeholder="菜名 / 编码 / 分类" @keyup.enter="page = 1" />
      <button class="h-9 rounded-md border px-3" @click="page = 1">查询</button>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">编码</th><th class="px-3 py-2 font-medium">菜名</th>
            <th class="px-3 py-2 font-medium">分类</th><th class="px-3 py-2 font-medium">指导价</th>
            <th class="px-3 py-2 font-medium">价格范围</th><th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="isError"><td colspan="7" class="px-3 py-8 text-center text-destructive">加载失败</td></tr>
          <tr v-else-if="rows.length === 0"><td colspan="7" class="px-3 py-8 text-center text-muted-foreground">暂无菜品</td></tr>
          <tr v-for="d in rows" :key="d.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-mono text-xs">{{ d.code }}</td>
            <td class="px-3 py-2">{{ d.name }}</td>
            <td class="px-3 py-2 text-xs">{{ d.category ?? '—' }}</td>
            <td class="px-3 py-2">¥{{ d.guidePrice.toFixed(2) }}</td>
            <td class="px-3 py-2 text-xs">¥{{ d.minPrice.toFixed(2) }} ~ {{ d.maxPrice.toFixed(2) }}</td>
            <td class="px-3 py-2 text-xs">{{ d.status === 'ENABLED' ? '启用' : '停用' }}</td>
            <td class="px-3 py-2"><button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openEdit(d)">编辑</button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="flex items-center justify-end gap-3 text-xs text-muted-foreground">
      <span>共 {{ total }} 条 · 第 {{ page }} 页</span>
      <button class="rounded border px-2 py-1 disabled:opacity-40" :disabled="page <= 1" @click="page -= 1">上一页</button>
      <button class="rounded border px-2 py-1" @click="page += 1">下一页</button>
    </div>

    <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[440px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editing ? '编辑菜品' : '新建菜品' }}</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"><span>菜名 *</span><input v-model="form.name" class="h-9 rounded-md border px-3" /></label>
          <label class="flex flex-col gap-1"><span>编码 *（大写字母/数字）</span><input v-model="form.code" class="h-9 rounded-md border px-3" :disabled="!!editing" /></label>
          <label class="flex flex-col gap-1"><span>分类</span><input v-model="form.category" class="h-9 rounded-md border px-3" /></label>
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
  </section>
</template>

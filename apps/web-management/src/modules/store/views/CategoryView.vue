<script setup lang="ts">
/** 商品分类树（仅超管）：多级分类增删改，商品挂叶子节点。 */
import { computed, ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { toast } from 'vue-sonner'
import type { Category } from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'

const { data: categories, isPending, isError, error: loadError, refetch } = useQuery({
  queryKey: ['categories'],
  queryFn: () => storeApi.categories(),
})

/** 按父子关系展开成扁平序列，带层级缩进；无环（创建时父节点固定，编辑不改父）。 */
const flat = computed<Array<{ category: Category; depth: number }>>(() => {
  const list = categories.value ?? []
  const childrenOf = (parentId: string | null) =>
    list.filter((c) => (c.parentId ?? null) === parentId).sort((a, b) => a.sortOrder - b.sortOrder)
  const out: Array<{ category: Category; depth: number }> = []
  const walk = (parentId: string | null, depth: number, seen: Set<string>) => {
    for (const c of childrenOf(parentId)) {
      if (seen.has(c.id)) continue
      out.push({ category: c, depth })
      const next = new Set(seen).add(c.id)
      walk(c.id, depth + 1, next)
    }
  }
  walk(null, 0, new Set())
  return out
})

const open = ref(false)
const editing = ref<Category | null>(null)
const form = ref({ name: '', code: '', parentId: '', sortOrder: 0 })
const error = ref('')

function openCreate(parentId = '') {
  editing.value = null
  form.value = { name: '', code: '', parentId, sortOrder: 0 }
  error.value = ''
  open.value = true
}
function openEdit(c: Category) {
  editing.value = c
  form.value = { name: c.name, code: c.code, parentId: c.parentId ?? '', sortOrder: c.sortOrder }
  error.value = ''
  open.value = true
}
async function submit() {
  error.value = ''
  try {
    const body = {
      name: form.value.name,
      code: form.value.code,
      parentId: form.value.parentId || null,
      sortOrder: form.value.sortOrder,
    }
    if (editing.value) {
      // 编辑不改编码与父节点（树结构就地改写风险大），仅提交名称/排序
      await storeApi.updateCategory(editing.value.id, { name: body.name, sortOrder: body.sortOrder })
    } else {
      await storeApi.createCategory(body)
    }
    await refetch()
    open.value = false
    toast.success(editing.value ? '分类已更新' : '分类已创建')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  }
}
const confirmOpen = ref(false)
const pendingDelete = ref<Category | null>(null)
function askRemove(c: Category) {
  pendingDelete.value = c
  confirmOpen.value = true
}
async function onConfirmRemove() {
  const target = pendingDelete.value
  confirmOpen.value = false
  pendingDelete.value = null
  if (!target) return
  try {
    await storeApi.deleteCategory(target.id)
    await refetch()
    toast.success('分类已删除')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '删除失败')
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">商品分类</h2>
        <p class="text-xs text-muted-foreground">多级分类；商品挂叶子节点。删除分类前须先迁移其下商品与子分类。</p>
      </div>
      <button class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" @click="openCreate()">新建一级分类</button>
    </div>

    <div class="overflow-x-auto rounded-lg border bg-card">
      <ul class="divide-y text-sm">
        <li
          v-for="row in flat"
          :key="row.category.id"
          class="flex items-center gap-2 px-4 py-2"
          :style="{ paddingLeft: `${16 + row.depth * 20}px` }"
        >
          <span class="text-muted-foreground">{{ row.depth > 0 ? '└' : '•' }}</span>
          <span class="font-mono text-xs text-muted-foreground">{{ row.category.code }}</span>
          <span>{{ row.category.name }}</span>
          <span class="text-xs text-muted-foreground">{{ row.category.status === 'ACTIVE' ? '启用' : '停用' }}</span>
          <div class="ml-auto flex gap-1">
            <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openCreate(row.category.id)">加子分类</button>
            <button class="rounded border px-2 py-1 text-xs hover:bg-muted" @click="openEdit(row.category)">编辑</button>
            <button class="rounded border px-2 py-1 text-xs text-destructive hover:bg-muted" @click="askRemove(row.category)">删除</button>
          </div>
        </li>
        <li v-if="isPending" class="px-4 py-8 text-center text-muted-foreground">加载中…</li>
        <li v-else-if="isError" class="px-4 py-8 text-center text-destructive">
          读取失败：{{ loadError?.message ?? '请稍后重试' }}
          <button type="button" class="ml-2 underline" @click="refetch()">重试</button>
        </li>
        <li v-else-if="!flat.length" class="px-4 py-8 text-center text-muted-foreground">暂无分类，先新建一个一级分类</li>
      </ul>
    </div>

    <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[440px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editing ? '编辑分类' : '新建分类' }}</h3>
        <div class="flex flex-col gap-3 text-sm">
          <label class="flex flex-col gap-1"><span>分类名 *</span><input v-model="form.name" class="h-9 rounded-md border px-3" /></label>
          <label class="flex flex-col gap-1">
            <span>编码 *（大写字母/数字）</span>
            <input v-model="form.code" class="h-9 rounded-md border px-3" :disabled="!!editing" />
          </label>
          <label class="flex flex-col gap-1">
            <span>上级分类</span>
            <select v-model="form.parentId" class="h-9 rounded-md border px-2" :disabled="!!editing">
              <option value="">无（一级分类）</option>
              <option v-for="c in (categories ?? [])" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1"><span>排序值</span><input v-model.number="form.sortOrder" type="number" class="h-9 rounded-md border px-3" /></label>
          <p v-if="error" class="text-xs text-destructive">{{ error }}</p>
        </div>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="open = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground">保存</button>
        </div>
      </form>
    </div>

    <ConfirmDialog
      v-model:open="confirmOpen"
      title="删除分类"
      :description="pendingDelete ? `确认删除分类「${pendingDelete.name}」？该分类下须无商品与子分类。` : ''"
      confirm-text="确认删除"
      danger
      @confirm="onConfirmRemove"
    />
  </section>
</template>

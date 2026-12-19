<script setup lang="ts">
/**
 * 桌台档案配置（店外管理端）：选门店 → 建/改/启停/删除桌台。
 * 桌台档案由本页配置，店内收银台（desktop）只读消费；桌台占用态由会话派生，不在此维护。
 */
import { computed, ref } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'

const queryClient = useQueryClient()
import { toast } from 'vue-sonner'
import {
  DINING_TABLE_STATUS_LABELS,
  TABLE_SESSION_PARTY_SIZE_MAX,
  TABLE_SESSION_PARTY_SIZE_MIN,
  type DiningTable,
} from '@restaurant/shared'
import { storeApi } from '@/modules/store/api/store.api'
import ConfirmDialog from '@/shared/feedback/ConfirmDialog.vue'

const { data: stores } = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const storeList = computed(() => stores.value ?? [])
const storeId = ref<string>('')

const { data: tables, isPending } = useQuery({
  queryKey: computed(() => ['dining-tables', storeId.value]),
  queryFn: () => (storeId.value ? storeApi.diningTables(storeId.value) : Promise.resolve([])),
  enabled: computed(() => !!storeId.value),
})
const rows = computed<DiningTable[]>(() => tables.value ?? [])

const open = ref(false)
const editing = ref<DiningTable | null>(null)
const form = ref({ name: '', zone: '', capacity: 8, status: 'ENABLED' as DiningTable['status'], sortOrder: 0 })
const error = ref('')
const saving = ref(false)

function openCreate() {
  editing.value = null
  form.value = { name: '', zone: '', capacity: 8, status: 'ENABLED', sortOrder: rows.value.length }
  error.value = ''
  open.value = true
}
function openEdit(t: DiningTable) {
  editing.value = t
  form.value = {
    name: t.name,
    zone: t.zone ?? '',
    capacity: t.capacity,
    status: t.status,
    sortOrder: t.sortOrder,
  }
  error.value = ''
  open.value = true
}
async function submit() {
  if (!storeId.value) return
  if (!form.value.name.trim()) { error.value = '桌台名称必填'; return }
  if (form.value.capacity < TABLE_SESSION_PARTY_SIZE_MIN || form.value.capacity > TABLE_SESSION_PARTY_SIZE_MAX) {
    error.value = `容纳人数须在 ${TABLE_SESSION_PARTY_SIZE_MIN}–${TABLE_SESSION_PARTY_SIZE_MAX} 之间`
    return
  }
  saving.value = true
  error.value = ''
  try {
    const input = {
      name: form.value.name.trim(),
      zone: form.value.zone.trim() || null,
      capacity: form.value.capacity,
      status: form.value.status,
      sortOrder: form.value.sortOrder,
    }
    if (editing.value) {
      await storeApi.updateDiningTable(editing.value.id, input)
      toast.success('桌台已更新')
    } else {
      await storeApi.createDiningTable(storeId.value, input)
      toast.success('桌台已创建')
    }
    await queryClient.invalidateQueries({ queryKey: ['dining-tables', storeId.value] })
    open.value = false
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function toggleStatus(t: DiningTable) {
  const next = t.status === 'ENABLED' ? 'DISABLED' : 'ENABLED'
  try {
    await storeApi.updateDiningTable(t.id, { status: next })
    await queryClient.invalidateQueries({ queryKey: ['dining-tables', storeId.value] })
    toast.success(next === 'ENABLED' ? '桌台已启用' : '桌台已停用')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '操作失败')
  }
}

const deleteTarget = ref<DiningTable | null>(null)
const deleteOpen = ref(false)
async function confirmDelete() {
  const target = deleteTarget.value
  if (!target) return
  try {
    await storeApi.deleteDiningTable(target.id)
    await queryClient.invalidateQueries({ queryKey: ['dining-tables', storeId.value] })
    toast.success('桌台已删除')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '删除失败')
  } finally {
    deleteOpen.value = false
    deleteTarget.value = null
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-lg font-semibold">桌台档案</h2>
        <p class="text-xs text-muted-foreground">店外配置桌台，店内收银台只读消费；桌台占用态由用餐会话派生。</p>
      </div>
      <button
        class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
        :disabled="!storeId"
        @click="openCreate"
      >新建桌台</button>
    </div>

    <div class="flex items-center gap-2 text-sm">
      <select v-model="storeId" class="h-9 rounded-md border px-2">
        <option value="">请选择门店</option>
        <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <span v-if="storeId" class="text-xs text-muted-foreground">共 {{ rows.length }} 张桌台</span>
    </div>

    <p v-if="!storeId" class="py-16 text-center text-sm text-muted-foreground">请先选择门店</p>
    <div v-else class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">桌台名称</th>
            <th class="px-3 py-2 font-medium">区域</th>
            <th class="px-3 py-2 font-medium">容纳人数</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">排序</th>
            <th class="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isPending"><td colspan="6" class="px-3 py-8 text-center text-muted-foreground">加载中…</td></tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">暂无桌台，点「新建桌台」开始配置</td>
          </tr>
          <tr v-for="t in rows" :key="t.id" class="border-b last:border-b-0">
            <td class="px-3 py-2 font-medium">{{ t.name }}</td>
            <td class="px-3 py-2">{{ t.zone ?? '—' }}</td>
            <td class="px-3 py-2">{{ t.capacity }} 人</td>
            <td class="px-3 py-2">
              <span
                class="rounded px-2 py-0.5 text-xs"
                :class="t.status === 'ENABLED' ? 'bg-emerald-600/15 text-emerald-500' : 'bg-zinc-500/15 text-muted-foreground'"
              >{{ DINING_TABLE_STATUS_LABELS[t.status] }}</span>
            </td>
            <td class="px-3 py-2">{{ t.sortOrder }}</td>
            <td class="px-3 py-2">
              <div class="flex gap-1">
                <button class="rounded border px-2 py-1 text-xs" @click="openEdit(t)">编辑</button>
                <button class="rounded border px-2 py-1 text-xs" @click="toggleStatus(t)">
                  {{ t.status === 'ENABLED' ? '停用' : '启用' }}
                </button>
                <button class="rounded border px-2 py-1 text-xs text-destructive" @click="deleteTarget = t; deleteOpen = true">删除</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 新建/编辑弹窗 -->
    <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form class="w-[440px] rounded-xl border bg-card p-6 shadow-lg" @submit.prevent="submit">
        <h3 class="mb-4 text-base font-semibold">{{ editing ? '编辑桌台' : '新建桌台' }}</h3>
        <label class="flex flex-col gap-1 text-sm">
          <span>桌台名称</span>
          <input v-model="form.name" class="h-9 rounded-md border px-3" placeholder="如：A01 / 包间-牡丹" />
        </label>
        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>区域（可空）</span>
          <input v-model="form.zone" class="h-9 rounded-md border px-3" placeholder="如：大厅 / 包间 / 露台" />
        </label>
        <div class="mt-3 flex gap-3">
          <label class="flex flex-1 flex-col gap-1 text-sm">
            <span>容纳人数</span>
            <input v-model.number="form.capacity" type="number" :min="TABLE_SESSION_PARTY_SIZE_MIN" :max="TABLE_SESSION_PARTY_SIZE_MAX" class="h-9 rounded-md border px-3" />
          </label>
          <label class="flex flex-1 flex-col gap-1 text-sm">
            <span>排序</span>
            <input v-model.number="form.sortOrder" type="number" class="h-9 rounded-md border px-3" />
          </label>
        </div>
        <label class="mt-3 flex flex-col gap-1 text-sm">
          <span>状态</span>
          <select v-model="form.status" class="h-9 rounded-md border px-2">
            <option value="ENABLED">{{ DINING_TABLE_STATUS_LABELS.ENABLED }}</option>
            <option value="DISABLED">{{ DINING_TABLE_STATUS_LABELS.DISABLED }}</option>
          </select>
        </label>
        <p v-if="error" class="mt-2 text-xs text-destructive">{{ error }}</p>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="open = false">取消</button>
          <button type="submit" class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground" :disabled="saving">保存</button>
        </div>
      </form>
    </div>

    <ConfirmDialog
      :open="deleteOpen"
      title="删除桌台"
      :description="`确定删除桌台「${deleteTarget?.name ?? ''}」？正在使用该桌台的用餐会话不受影响。`"
      confirm-text="删除"
      danger
      @update:open="deleteOpen = $event"
      @confirm="confirmDelete"
    />
  </section>
</template>

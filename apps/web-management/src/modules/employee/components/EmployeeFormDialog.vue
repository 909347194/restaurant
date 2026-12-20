<script setup lang="ts">
/**
 * 员工建档 / 档案编辑弹窗。
 * 校验复用 @restaurant/shared 的 createEmployeeSchema / updateEmployeeSchema；
 * 弹窗只做「表单值 → 契约值」的 UI 适配（空串转 null、数字串转 number）。
 */
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryClient, useMutation } from '@tanstack/vue-query'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import { z } from 'zod'
import {
  GENDERS,
  HQ_ROLE_CODES,
  ROLE_LABELS,
  ROLE_CODES,
  STORE_ROLE_CODES,
  isHqRole,
  createEmployeeSchema,
  updateEmployeeSchema,
  type CreateEmployeeInput,
  type EmployeeProfile,
  type Gender,
  type RoleCode,
  type UpdateEmployeeInput,
} from '@restaurant/shared'
import { employeeApi } from '../api/employee.api'
import { storeApi } from '../../store/api/store.api'

const props = defineProps<{
  open: boolean
  /** 传入则为编辑模式，否则为新建 */
  employee?: EmployeeProfile | null
}>()
const emit = defineEmits<{ close: []; saved: [] }>()

const isEdit = computed(() => Boolean(props.employee))
const submitError = ref('')
/** 仅在用户点击保存后展示字段校验错误，避免切换角色时整表错误提前跳出 */
const attempted = ref(false)
const queryClient = useQueryClient()

/** 财务指定门店范围（独立于 vee-validate 表单，提交时合并进契约值） */
const scopeStoreIds = ref<string[]>([])
const storesQuery = useQuery({ queryKey: ['stores'], queryFn: () => storeApi.stores() })
const activeStores = computed(() => (storesQuery.data.value ?? []).filter((s) => s.status === 'ACTIVE'))
const isFinance = computed(() => (roles.value ?? []).includes(ROLE_CODES.FINANCE))
const isSuperAdmin = computed(() => (roles.value ?? []).includes(ROLE_CODES.SUPER_ADMIN))
/** 总部职能线（超管/财务）不绑定任何门店 */
const isHqSelected = computed(() => (roles.value ?? []).some((r) => isHqRole(r)))
function toggleScopeStore(id: string) {
  const cur = scopeStoreIds.value
  scopeStoreIds.value = cur.includes(id) ? cur.filter((s) => s !== id) : [...cur, id]
}

const GENDER_LABELS: Record<Gender, string> = { MALE: '男', FEMALE: '女', UNKNOWN: '未填写' }

/** 表单适配：空字符串转 null；月薪字符串转 number（业务规则仍由 shared schema 校验） */
function normalizeRaw(raw: Record<string, unknown>): Record<string, unknown> {
  const blankToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v)
  const numeric = (v: unknown) =>
    typeof v === 'string' ? (v.trim() === '' ? undefined : Number(v)) : v
  return {
    ...raw,
    storeId: blankToNull(raw.storeId),
    bankCardNo: blankToNull(raw.bankCardNo),
    bankName: blankToNull(raw.bankName),
    remark: blankToNull(raw.remark),
    monthlySalary: numeric(raw.monthlySalary),
  }
}

const formSchema = computed(() =>
  toTypedSchema(
    z.preprocess(
      (raw) => normalizeRaw((raw ?? {}) as Record<string, unknown>),
      isEdit.value ? updateEmployeeSchema : createEmployeeSchema,
    ),
  ),
)

interface FormValues {
  name: string
  phone: string
  gender: Gender
  roles: RoleCode[]
  storeId: string
  hireDate: string
  monthlySalary: string
  bankCardNo: string
  bankName: string
  remark: string
  initialPassword: string
}

const { handleSubmit, defineField, errors, resetForm, setValues } = useForm<FormValues>({
  validationSchema: formSchema,
})

const [name, nameAttrs] = defineField('name')
const [phone, phoneAttrs] = defineField('phone')
const [gender] = defineField('gender')
const [roles] = defineField('roles')
const [storeId, storeIdAttrs] = defineField('storeId')
const [hireDate, hireDateAttrs] = defineField('hireDate')
const [monthlySalary, salaryAttrs] = defineField('monthlySalary')
const [bankCardNo, bankCardAttrs] = defineField('bankCardNo')
const [bankName, bankNameAttrs] = defineField('bankName')
const [remark, remarkAttrs] = defineField('remark')
const [initialPassword, passwordAttrs] = defineField('initialPassword')

function fillForm() {
  const e = props.employee
  setValues({
    name: e?.name ?? '',
    phone: e?.phone ?? '',
    gender: e?.gender ?? 'UNKNOWN',
    roles: e?.roles ?? [ROLE_CODES.STAFF],
    storeId: e?.storeId ?? '',
    hireDate: e?.hireDate ?? new Date().toISOString().slice(0, 10),
    monthlySalary: e ? String(e.monthlySalary) : '',
    bankCardNo: e?.bankCardNo ?? '',
    bankName: e?.bankName ?? '',
    remark: e?.remark ?? '',
    initialPassword: '',
  })
  scopeStoreIds.value = e?.scopeStoreIds ?? []
  submitError.value = ''
  attempted.value = false
}

watch(
  () => props.open,
  (open) => {
    if (open) fillForm()
  },
  { immediate: true },
)

/**
 * 角色线与归属联动：
 * - 总部职能（超管/财务）与门店职能互斥，且超管与财务也不混配；
 * - 门店职能内部可多岗兼职（如店长兼厨师长）。
 */
function toggleRole(role: RoleCode) {
  const current = roles.value ?? []
  if (current.includes(role)) {
    roles.value = current.filter((r) => r !== role)
    return
  }
  if (isHqRole(role)) {
    roles.value = [role]
    storeId.value = ''
    scopeStoreIds.value = []
    return
  }
  const storeOnly = current.filter((r) => !isHqRole(r))
  roles.value = [...storeOnly, role]
}

const saveMutation = useMutation({
  mutationFn: (values: CreateEmployeeInput | UpdateEmployeeInput) => {
    if (isEdit.value && props.employee) {
      return employeeApi.update(props.employee.id, values as UpdateEmployeeInput)
    }
    return employeeApi.create(values as CreateEmployeeInput)
  },
  onSuccess: async () => {
    await queryClient.invalidateQueries({ queryKey: ['employees'] })
  },
})

const submitForm = handleSubmit(async (values) => {
  submitError.value = ''
  const roleList = values.roles ?? []
  const hqLine = roleList.some((r) => isHqRole(r))
  if (!hqLine && !values.storeId) {
    submitError.value = '门店职能员工必须选择所属门店；总部职能（超管/财务）无需选择门店'
    return
  }
  try {
    // 经 shared schema 预处理后，values 已是契约类型（空串已转 null、月薪已转 number）
    // 财务白名单仅财务角色可用；总部角色清空门店归属；门店角色清空组织挂点（统一归具体门店）
    const payload = {
      ...values,
      storeId: hqLine ? null : values.storeId || null,
      orgUnitId: null,
      scopeStoreIds: isFinance.value && !isSuperAdmin.value ? scopeStoreIds.value : [],
    }
    await saveMutation.mutateAsync(payload as unknown as CreateEmployeeInput | UpdateEmployeeInput)
    emit('saved')
    emit('close')
  } catch (err) {
    submitError.value = err instanceof Error ? err.message : '保存失败，请稍后重试'
  }
})

async function onSubmit(event?: Event): Promise<void> {
  attempted.value = true
  await submitForm(event)
}

function onCancel() {
  attempted.value = false
  resetForm()
  emit('close')
}
</script>

<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <form
      class="max-h-[90vh] w-[680px] overflow-y-auto rounded-xl border bg-card p-6 shadow-lg"
      @submit.prevent="onSubmit"
    >
      <h2 class="mb-1 text-lg font-semibold">{{ isEdit ? '编辑员工档案' : '员工建档' }}</h2>
      <p v-if="isEdit && employee" class="mb-3 text-xs text-muted-foreground">
        工号 {{ employee.employeeNo }}（系统生成，不可修改）
      </p>
      <p v-else class="mb-3 text-xs text-muted-foreground">
        工号由系统自动生成（11 位唯一数字），提交后即可查看。
      </p>

      <div class="grid grid-cols-2 gap-4 text-sm">
        <label class="flex flex-col gap-1">
          <span>姓名 *</span>
          <input v-model="name" v-bind="nameAttrs" class="h-9 rounded-md border px-3" />
          <span v-if="attempted && errors.name" class="text-xs text-destructive">{{ errors.name }}</span>
        </label>

        <label class="flex flex-col gap-1">
          <span>手机号 *</span>
          <input v-model="phone" v-bind="phoneAttrs" class="h-9 rounded-md border px-3" />
          <span v-if="attempted && errors.phone" class="text-xs text-destructive">{{ errors.phone }}</span>
        </label>

        <label class="flex flex-col gap-1">
          <span>性别</span>
          <select v-model="gender" class="h-9 rounded-md border px-2">
            <option v-for="g in GENDERS" :key="g" :value="g">{{ GENDER_LABELS[g] }}</option>
          </select>
        </label>

        <label class="flex flex-col gap-1">
          <span>入职日期 *</span>
          <input v-model="hireDate" v-bind="hireDateAttrs" type="date" class="h-9 rounded-md border px-3" />
          <span v-if="attempted && errors.hireDate" class="text-xs text-destructive">{{ errors.hireDate }}</span>
        </label>

        <label class="flex flex-col gap-1">
          <span>月薪（元）*</span>
          <input
            v-model="monthlySalary"
            v-bind="salaryAttrs"
            type="number"
            step="0.01"
            min="0"
            class="h-9 rounded-md border px-3"
          />
          <span v-if="attempted && errors.monthlySalary" class="text-xs text-destructive">{{ errors.monthlySalary }}</span>
        </label>

        <div v-if="isHqSelected" class="flex flex-col gap-1 rounded-md border border-dashed p-2.5">
          <span class="text-xs font-medium">归属：总部职能（不绑定门店）</span>
          <span class="text-xs text-muted-foreground">
            {{ isSuperAdmin ? '超级管理员：全局全店权限，不归属任何单一门店。' : '财务：总部职能不绑定门店；可在下方按需限定只读门店范围。' }}
          </span>
        </div>
        <label v-else class="flex flex-col gap-1">
          <span>所属门店 *</span>
          <select v-model="storeId" v-bind="storeIdAttrs" class="h-9 rounded-md border px-2">
            <option value="">请选择具体门店</option>
            <option v-for="store in activeStores" :key="store.id" :value="store.id">
              {{ store.name }}
            </option>
          </select>
          <span class="text-xs text-muted-foreground">
            门店职能员工必须归属具体门店；{{ employee?.orgUnitId && !employee?.storeId ? '当前按组织节点授权，保存后将收敛到所选门店。' : '数据范围随门店归属确定。' }}
          </span>
          <span v-if="storesQuery.isPending.value" class="text-xs text-muted-foreground">门店加载中…</span>
        </label>

        <label class="flex flex-col gap-1">
          <span>工资卡号</span>
          <input
            v-model="bankCardNo"
            v-bind="bankCardAttrs"
            class="h-9 rounded-md border px-3"
            placeholder="12-19 位数字"
          />
          <span v-if="attempted && errors.bankCardNo" class="text-xs text-destructive">{{ errors.bankCardNo }}</span>
        </label>

        <label class="flex flex-col gap-1">
          <span>开户行</span>
          <input v-model="bankName" v-bind="bankNameAttrs" class="h-9 rounded-md border px-3" />
        </label>

        <div class="col-span-2 flex flex-col gap-2">
          <span>角色 *（总部职能与门店职能互斥；门店内可多岗兼职）</span>
          <div class="space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="w-16 text-xs text-muted-foreground">总部职能</span>
              <button
                v-for="r in HQ_ROLE_CODES"
                :key="r"
                type="button"
                class="rounded-md border px-2 py-1 text-xs"
                :class="roles?.includes(r) ? 'border-primary text-primary' : 'text-muted-foreground'"
                @click="toggleRole(r)"
              >
                {{ ROLE_LABELS[r] }}
              </button>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="w-16 text-xs text-muted-foreground">门店职能</span>
              <button
                v-for="r in STORE_ROLE_CODES"
                :key="r"
                type="button"
                class="rounded-md border px-2 py-1 text-xs"
                :class="roles?.includes(r) ? 'border-primary text-primary' : 'text-muted-foreground'"
                @click="toggleRole(r)"
              >
                {{ ROLE_LABELS[r] }}
              </button>
            </div>
          </div>
          <span v-if="attempted && errors.roles" class="text-xs text-destructive">{{ errors.roles }}</span>
        </div>

        <!-- 财务专属：指定门店范围（白名单）。不勾 = 全店只读，勾选 = 仅这几家店 -->
        <div v-if="isFinance" class="col-span-2 flex flex-col gap-2 rounded-md border border-dashed p-3">
          <div>
            <span class="text-sm font-medium">指定门店范围（财务专属，只读）</span>
            <p class="text-xs text-muted-foreground">
              不勾选 = 全店只读；勾选后该财务账号仅能查看所选门店的报表与账务。与「所属门店」互斥。
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="store in storesQuery.data.value ?? []"
              :key="store.id"
              type="button"
              class="rounded-md border px-2 py-1 text-xs"
              :class="scopeStoreIds.includes(store.id) ? 'border-primary text-primary' : 'text-muted-foreground'"
              @click="toggleScopeStore(store.id)"
            >
              {{ store.name }}
            </button>
            <span v-if="storesQuery.isPending.value" class="text-xs text-muted-foreground">门店加载中…</span>
            <button
              v-if="scopeStoreIds.length"
              type="button"
              class="rounded-md border px-2 py-1 text-xs text-muted-foreground"
              @click="scopeStoreIds = []"
            >
              清除（回到全店）
            </button>
          </div>
        </div>

        <label v-if="!isEdit" class="flex flex-col gap-1">
          <span>初始密码 *（首次登录后强制修改）</span>
          <input
            v-model="initialPassword"
            v-bind="passwordAttrs"
            type="text"
            class="h-9 rounded-md border px-3"
            placeholder="至少 8 位，含字母和数字"
          />
          <span v-if="attempted && errors.initialPassword" class="text-xs text-destructive">{{ errors.initialPassword }}</span>
        </label>

        <label class="col-span-2 flex flex-col gap-1">
          <span>备注</span>
          <textarea v-model="remark" v-bind="remarkAttrs" rows="2" class="rounded-md border px-3 py-2" />
        </label>
      </div>

      <p v-if="submitError" class="mt-3 text-xs text-destructive">{{ submitError }}</p>

      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="onCancel">取消</button>
        <button
          type="submit"
          :disabled="saveMutation.isPending.value"
          class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-60"
        >
          {{ saveMutation.isPending.value ? '保存中…' : '保存' }}
        </button>
      </div>
    </form>
  </div>
</template>

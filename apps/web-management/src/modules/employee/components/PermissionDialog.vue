<script setup lang="ts">
/**
 * 员工权限弹窗：查看角色基线、按人调整例外，保存后服务端立即按新集合鉴权。
 *
 * 与建档弹窗共用 PermissionEditor：同一个三态语义、同一个合并函数，
 * 不会出现「建档页配的」和「权限页改的」口径不一致。
 */
import { computed, ref, watch } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  ROLE_CODES,
  ROLE_LABELS,
  type EmployeeListItem,
  type PermissionCode,
} from "@restaurant/shared";
import { employeeApi } from "../api/employee.api";
import { useAuthStore } from "../../auth/stores/auth.store";
import PermissionEditor from "./PermissionEditor.vue";

const props = defineProps<{
  open: boolean;
  employee: EmployeeListItem | null;
}>();
const emit = defineEmits<{ close: []; saved: [] }>();

const auth = useAuthStore();
const queryClient = useQueryClient();
const grants = ref<PermissionCode[]>([]);
const revokes = ref<PermissionCode[]>([]);
const submitError = ref("");

const employeeId = computed(() => props.employee?.id ?? "");
const permissionsQuery = useQuery({
  queryKey: computed(() => ["employee-permissions", employeeId.value]),
  queryFn: () => employeeApi.permissions(employeeId.value),
  enabled: computed(() => props.open && Boolean(employeeId.value)),
});

const detail = computed(() => permissionsQuery.data.value ?? null);
const isSuperAdmin = computed(() => (props.employee?.roles ?? []).includes(ROLE_CODES.SUPER_ADMIN));
const isSelf = computed(() => Boolean(props.employee && auth.user?.id === props.employee.id));
/** 超管账号不支持例外；自己改自己被后端拦（防自锁），这里提前说清 */
const readonlyReason = computed(() => {
  if (isSuperAdmin.value) return "超级管理员始终拥有全部权限，不支持账号级例外。";
  if (isSelf.value) return "不能修改自己账号的权限例外，请由其他超级管理员操作。";
  return "";
});

watch(
  () => [props.open, detail.value?.employeeId] as const,
  () => {
    if (!props.open) return;
    // 按当前基线剪掉已失效的例外（角色改过后可能残留），保存时会顺带清理落库
    const base = new Set(detail.value?.rolePermissions ?? []);
    grants.value = [...(detail.value?.grants ?? [])].filter((p) => !base.has(p));
    revokes.value = [...(detail.value?.revokes ?? [])].filter((p) => base.has(p));
    submitError.value = "";
  },
  { immediate: true },
);

const saveMutation = useMutation({
  mutationFn: () =>
    employeeApi.setPermissions(employeeId.value, { grants: grants.value, revokes: revokes.value }),
  onSuccess: async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["employees"] }),
      queryClient.invalidateQueries({ queryKey: ["employee-permissions", employeeId.value] }),
      queryClient.invalidateQueries({ queryKey: ["rbac-overrides"] }),
    ]);
  },
});

async function onSave(): Promise<void> {
  submitError.value = "";
  try {
    await saveMutation.mutateAsync();
    emit("saved");
    emit("close");
  } catch (err) {
    submitError.value = err instanceof Error ? err.message : "保存失败，请稍后重试";
  }
}
</script>

<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <div class="max-h-[90vh] w-[720px] overflow-y-auto rounded-xl border bg-card p-6 shadow-lg">
      <h2 class="mb-1 text-lg font-semibold">账号权限</h2>
      <p class="mb-3 text-xs text-muted-foreground">
        <span v-if="employee">{{ employee.name }} · {{ employee.employeeNo }} ·</span>
        角色：
        <span v-if="employee">{{ employee.roles.map((r) => ROLE_LABELS[r]).join(" / ") }}</span>
      </p>

      <p
        v-if="permissionsQuery.isPending.value"
        class="py-6 text-center text-sm text-muted-foreground"
      >
        加载权限明细…
      </p>
      <p
        v-else-if="permissionsQuery.isError.value"
        class="py-6 text-center text-sm text-destructive"
      >
        加载失败：{{
          permissionsQuery.error.value instanceof Error
            ? permissionsQuery.error.value.message
            : "请稍后重试"
        }}
      </p>
      <template v-else-if="detail">
        <p
          v-if="readonlyReason"
          class="mb-3 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground"
        >
          {{ readonlyReason }}
        </p>
        <PermissionEditor
          v-model:grants="grants"
          v-model:revokes="revokes"
          :roles="detail.roles"
          :role-permissions="detail.rolePermissions"
          :disabled="Boolean(readonlyReason)"
        />
        <p class="mt-2 text-xs text-muted-foreground">
          当前生效
          {{ detail.effective.length }} 项。保存后该账号的下一次请求即按新权限判定，无需重新登录。
        </p>
      </template>

      <p v-if="submitError" class="mt-3 text-xs text-destructive">{{ submitError }}</p>

      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="h-9 rounded-md border px-4 text-sm" @click="emit('close')">
          取消
        </button>
        <button
          type="button"
          class="h-9 rounded-md bg-primary px-4 text-sm text-primary-foreground disabled:opacity-60"
          :disabled="
            saveMutation.isPending.value ||
            Boolean(readonlyReason) ||
            permissionsQuery.isPending.value
          "
          @click="onSave"
        >
          {{ saveMutation.isPending.value ? "保存中…" : "保存权限" }}
        </button>
      </div>
    </div>
  </div>
</template>

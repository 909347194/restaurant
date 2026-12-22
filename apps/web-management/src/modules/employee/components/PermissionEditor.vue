<script setup lang="ts">
/**
 * 账号级权限编辑器（员工建档 / 编辑 / 独立「权限」弹窗共用）。
 *
 * 三态由「角色基线 + 例外」推出，不另存一份开关状态：
 * - 角色默认：基线里有、未收回；
 * - 额外授予：基线里没有，写进 grants；
 * - 已收回：基线里有，写进 revokes。
 *
 * 生效预览用 @restaurant/shared 的 applyPermissionOverrides 计算，与后端鉴权同一函数，
 * 保证「弹窗里看到的」就是「保存后真的能用/不能用的」。
 */
import { computed } from "vue";
import {
  ALL_PERMISSIONS,
  NON_DELEGABLE_PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_LABELS,
  ROLE_LABELS,
  applyPermissionOverrides,
  type PermissionCode,
} from "@restaurant/shared";

const props = defineProps<{
  /** 当前角色（用于提示「基线来自这些角色」） */
  roles: readonly string[];
  /** 角色基线并集（不含账号例外）；空数组表示还没加载到 */
  rolePermissions: readonly string[];
  grants: readonly string[];
  revokes: readonly string[];
  /** 只读展示（如超管账号不支持例外） */
  disabled?: boolean;
  /** 角色基线是否仍在加载（用于区分「加载中」与「该角色确实没有权限」） */
  loading?: boolean;
}>();

const emit = defineEmits<{
  "update:grants": [value: PermissionCode[]];
  "update:revokes": [value: PermissionCode[]];
}>();

const baseline = computed(() => new Set(props.rolePermissions));
const grantSet = computed(() => new Set(props.grants));
const revokeSet = computed(() => new Set(props.revokes));

/** 分组展示：未登记分组的权限码兜底进「其他」，不会被静默隐藏 */
const groups = computed(() => {
  const known = new Set<string>();
  const list: Array<{ key: string; label: string; permissions: PermissionCode[] }> =
    PERMISSION_GROUPS.map((group) => {
      for (const permission of group.permissions) known.add(permission);
      return {
        key: String(group.key),
        label: String(group.label),
        permissions: [...group.permissions] as PermissionCode[],
      };
    });
  const rest = ALL_PERMISSIONS.filter((permission) => !known.has(permission));
  if (rest.length > 0) list.push({ key: "other", label: "其他", permissions: [...rest] });
  return list;
});

/** 不可委派给个人的权限（如「员工管理」）：只能由角色提供，勾选会被后端拒绝，这里直接禁选 */
function isNonDelegable(permission: PermissionCode): boolean {
  return (NON_DELEGABLE_PERMISSIONS as readonly string[]).includes(permission);
}

const effective = computed(() =>
  applyPermissionOverrides(props.rolePermissions, props.grants, props.revokes),
);
const effectiveCount = computed(() => effective.value.size);

function isChecked(permission: PermissionCode): boolean {
  return baseline.value.has(permission)
    ? !revokeSet.value.has(permission)
    : grantSet.value.has(permission);
}

function stateOf(permission: PermissionCode): "base" | "granted" | "revoked" | "none" {
  if (baseline.value.has(permission)) return revokeSet.value.has(permission) ? "revoked" : "base";
  return grantSet.value.has(permission) ? "granted" : "none";
}

/** 勾选/取消：基线内的写 revokes（收回/恢复），基线外的写 grants（授予/撤销授予） */
function toggle(permission: PermissionCode): void {
  if (props.disabled || isNonDelegable(permission)) return;
  if (baseline.value.has(permission)) {
    const next = new Set(props.revokes);
    if (next.has(permission)) next.delete(permission);
    else next.add(permission);
    emit("update:revokes", [...next] as PermissionCode[]);
    return;
  }
  const next = new Set(props.grants);
  if (next.has(permission)) next.delete(permission);
  else next.add(permission);
  emit("update:grants", [...next] as PermissionCode[]);
}

/** 回到完全按角色：清空两类例外 */
function resetToRole(): void {
  if (props.disabled) return;
  emit("update:grants", []);
  emit("update:revokes", []);
}
</script>

<template>
  <div class="space-y-2">
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-muted-foreground">
          基于角色：{{
            roles.length
              ? roles.map((r) => ROLE_LABELS[r as keyof typeof ROLE_LABELS] ?? r).join(" / ")
              : "未选择角色"
          }}
        </span>
        <span class="rounded border border-primary/30 bg-primary/5 px-1.5 py-0.5 text-primary">
          生效 {{ effectiveCount }} 项
        </span>
        <span
          v-if="grants.length"
          class="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-emerald-700"
        >
          额外 +{{ grants.length }}
        </span>
        <span
          v-if="revokes.length"
          class="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-amber-700"
        >
          收回 −{{ revokes.length }}
        </span>
      </div>
      <button
        type="button"
        class="rounded border px-2 py-1 disabled:opacity-40"
        :disabled="disabled || (grants.length === 0 && revokes.length === 0)"
        @click="resetToRole"
      >
        恢复为按角色
      </button>
    </div>

    <p class="text-xs text-muted-foreground">
      ✓ 已勾选 =
      该账号最终拥有此权限。角色本来就有的取消勾选即「收回」，角色没有的勾选即「额外授予」。
    </p>

    <div class="max-h-64 space-y-2 overflow-y-auto rounded-md border p-2">
      <p v-if="loading" class="px-1 py-2 text-xs text-muted-foreground">角色基线加载中…</p>
      <p v-else-if="rolePermissions.length === 0" class="px-1 py-2 text-xs text-muted-foreground">
        当前角色没有任何默认权限，勾选的都会成为额外授予。
      </p>
      <div v-for="group in groups" :key="group.key" class="space-y-1">
        <p class="px-1 text-[11px] font-medium text-muted-foreground">{{ group.label }}</p>
        <div class="grid grid-cols-2 gap-x-2">
          <label
            v-for="permission in group.permissions"
            :key="permission"
            class="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-muted"
            :class="disabled ? 'cursor-not-allowed opacity-60' : ''"
          >
            <input
              type="checkbox"
              class="h-3.5 w-3.5"
              :checked="isChecked(permission)"
              :disabled="disabled || isNonDelegable(permission)"
              :title="
                isNonDelegable(permission)
                  ? '该权限只能由超级管理员角色提供，不可作为账号例外'
                  : undefined
              "
              @change="toggle(permission)"
            />
            <span class="truncate">{{ PERMISSION_LABELS[permission] }}</span>
            <span
              v-if="isNonDelegable(permission)"
              class="rounded bg-muted px-1 text-[10px] text-muted-foreground"
              >限角色</span
            >
            <span
              v-if="stateOf(permission) === 'granted'"
              class="rounded bg-emerald-50 px-1 text-[10px] text-emerald-700"
              >额外</span
            >
            <span
              v-if="stateOf(permission) === 'revoked'"
              class="rounded bg-amber-50 px-1 text-[10px] text-amber-700"
              >已收回</span
            >
          </label>
        </div>
      </div>
    </div>
  </div>
</template>

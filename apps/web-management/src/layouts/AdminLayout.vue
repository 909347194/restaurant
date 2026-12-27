<script setup lang="ts">
/**
 * 管理后台主布局：侧边分组菜单 + 顶栏（面包屑 / 当前门店 / 账户操作）。
 *
 * 菜单按路由 meta.group 分组，但分组顺序与组内顺序都不依赖路由表顺序：
 * MENU_GROUP_ORDER 给出面向管理者的阅读顺序（未登记分组排最后），MENU_ITEM_ORDER 让高频页排在组内前面。
 * 条目准入与路由守卫、工作台快捷入口同一套判定（canAccessRoute），不另维护白名单。
 *
 * 侧边栏交互（2026-12-27）：
 * - 分组可折叠（点击分组标题切换，折叠状态记 localStorage）；路由切换时自动展开当前分组并把当前项滚入视野；
 * - 顶部「搜索菜单」按标题/分组名即时筛选（有输入时忽略折叠态，展示全部命中项）；
 * - 当前分组标题高亮，折叠时在标题旁显示小圆点，避免「当前页藏在折叠组里」看不出位置。
 */
import { computed, nextTick, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/modules/auth/stores/auth.store";
import { canAccessRoute } from "@/router/access";
import { adminChildrenRoutes } from "@/router/routes";
import { useStoreContext } from "@/modules/store/store-context";

const authStore = useAuthStore();
const router = useRouter();
const route = useRoute();
/** 顶栏「当前门店」：全站门店运营页共用的作业门店；经营统计/报表页仍按数据范围全部门店汇总 */
const { storeList, isCrossStore, storeId } = useStoreContext();

/** 侧边菜单分组顺序（面向管理者视角；未登记的 group 自动排最后） */
const MENU_GROUP_ORDER = [
  "工作台",
  "门店运营",
  "商品与库存",
  "财务与薪资",
  "数据分析",
  "打印管理",
  "组织与人员",
  "公告与审计",
  "个人中心",
];

/** 分组内条目顺序（高频/主流程在前；未登记的条目按路由表顺序排在本组最后） */
const MENU_ITEM_ORDER: Record<string, string[]> = {
  工作台: ["dashboard"],
  门店运营: ["orders", "finance-adjustments", "store-menu", "store-tables", "store-consumer-brand"],
  商品与库存: [
    "store-categories",
    "store-goods",
    "stock-inventories",
    "stock-purchases",
    "stock-inventory-counts",
  ],
  财务与薪资: [
    "finance-settlements",
    "finance-shifts",
    "finance-expenses",
    "finance-suppliers",
    "finance-payables",
    "finance-payroll",
    "finance-payroll-roster",
  ],
  数据分析: ["report-sales", "funds-daily", "report-cost", "report-overview"],
  打印管理: ["print-printers", "print-template", "print-routing", "print-tasks"],
  组织与人员: ["store-org", "employees", "permission-matrix", "attendance-records"],
  公告与审计: ["announcements", "finance-operation-logs"],
  个人中心: ["my-profile"],
};

/** 菜单按 group 分组：未隐藏 + 与路由守卫同一套准入判定（canAccessRoute） */
const menuGroups = computed(() => {
  const groups: Array<{ name: string; items: Array<{ name: string; title: string }> }> = [];
  for (const r of adminChildrenRoutes) {
    if (!r.meta?.title || r.meta.hidden) continue;
    if (!canAccessRoute(r.meta, authStore)) continue;
    const groupName = String(r.meta.group ?? "其他");
    let group = groups.find((g) => g.name === groupName);
    if (!group) {
      group = { name: groupName, items: [] };
      groups.push(group);
    }
    group.items.push({ name: String(r.name), title: String(r.meta.title) });
  }
  const rank = (name: string) => {
    const i = MENU_GROUP_ORDER.indexOf(name);
    return i === -1 ? MENU_GROUP_ORDER.length : i;
  };
  return [...groups]
    .sort((a, b) => rank(a.name) - rank(b.name))
    .map((g) => {
      const order = MENU_ITEM_ORDER[g.name] ?? [];
      const pos = (name: string) => {
        const i = order.indexOf(name);
        return i === -1 ? order.length : i;
      };
      // Array.prototype.sort 稳定：未登记条目保持路由表相对顺序
      return { ...g, items: [...g.items].sort((a, b) => pos(a.name) - pos(b.name)) };
    });
});

// ---------- 分组折叠（localStorage 记忆；默认全展开） ----------
const COLLAPSE_KEY = "restaurant:web-management:sidebar-collapsed";

function readCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [],
    );
  } catch {
    return new Set();
  }
}

const collapsed = ref<Set<string>>(readCollapsed());

function persistCollapsed() {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed.value]));
  } catch {
    // 写不进去不影响本会话使用
  }
}

function setGroupCollapsed(name: string, value: boolean) {
  if (collapsed.value.has(name) === value) return;
  const next = new Set(collapsed.value);
  if (value) next.add(name);
  else next.delete(name);
  collapsed.value = next;
  persistCollapsed();
}

function toggleGroup(name: string) {
  setGroupCollapsed(name, !collapsed.value.has(name));
}

// ---------- 侧边栏搜索 ----------
const keyword = ref("");
const normalizedKeyword = computed(() => keyword.value.trim().toLowerCase());
/** 有搜索词时忽略折叠态：分组名命中展示整组，条目名命中只展示命中项 */
const visibleGroups = computed(() => {
  const kw = normalizedKeyword.value;
  if (!kw) return menuGroups.value;
  return menuGroups.value
    .map((g) =>
      g.name.toLowerCase().includes(kw)
        ? g
        : { ...g, items: g.items.filter((m) => m.title.toLowerCase().includes(kw)) },
    )
    .filter((g) => g.items.length > 0);
});

function isGroupOpen(name: string): boolean {
  return Boolean(normalizedKeyword.value) || !collapsed.value.has(name);
}

/** 当前路由所在分组（用于高亮分组标题 / 折叠时显示圆点） */
const activeGroupName = computed(() => {
  const name = String(route.name ?? "");
  for (const g of menuGroups.value) {
    if (g.items.some((m) => m.name === name)) return g.name;
  }
  return "";
});

// 路由变化：自动展开当前分组 + 把当前项滚进可视区
watch(
  () => route.name,
  async () => {
    const g = activeGroupName.value;
    if (g && collapsed.value.has(g)) setGroupCollapsed(g, false);
    await nextTick();
    const name = String(route.name ?? "");
    if (!name) return;
    document
      .querySelector(`[data-menu-item="${CSS.escape(name)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  },
  { immediate: true },
);

/** 面包屑：分组 / 页面标题（如「财务与薪资 / 薪资核算」），让人随时知道自己在哪个板块 */
const breadcrumbs = computed(() => {
  const items: string[] = [];
  const group = route.meta.group ? String(route.meta.group) : "";
  if (group) items.push(group);
  for (const m of route.matched) {
    const title = m.meta?.title ? String(m.meta.title) : "";
    if (title && !items.includes(title)) items.push(title);
  }
  return items;
});

async function onLogout() {
  await authStore.logout();
  await router.replace({ name: "login" });
}

/** 主动改密：带上当前页作为回跳目标（改密页确认后回到原页面） */
function onChangePassword() {
  void router.push({ name: "change-password", query: { redirect: route.fullPath } });
}
</script>

<template>
  <div class="flex min-h-screen bg-muted/30">
    <aside class="sticky top-0 flex h-screen w-56 shrink-0 flex-col border-r bg-card">
      <router-link
        :to="{ name: 'dashboard' }"
        class="flex h-14 shrink-0 items-center border-b px-4 font-semibold"
      >
        餐饮管理系统
      </router-link>

      <div class="relative shrink-0 px-3 pb-2 pt-3">
        <svg
          class="pointer-events-none absolute left-5.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          v-model="keyword"
          type="search"
          placeholder="搜索菜单"
          aria-label="搜索菜单"
          class="h-8 w-full rounded-md border bg-background pl-8 pr-2 text-xs outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/50 focus:ring-2 focus:ring-primary/15 [&::-webkit-search-cancel-button]:cursor-pointer"
          @keydown.esc="keyword = ''"
        />
      </div>

      <nav class="flex-1 overflow-y-auto px-2 pb-3" aria-label="主菜单">
        <p
          v-if="visibleGroups.length === 0"
          class="px-3 py-6 text-center text-xs text-muted-foreground"
        >
          没有匹配「{{ keyword.trim() }}」的菜单
        </p>
        <div v-for="group in visibleGroups" :key="group.name" class="mb-0.5">
          <button
            type="button"
            class="flex w-full items-center justify-between gap-1 rounded-md px-3 py-1.5 text-[11px] font-semibold tracking-wide transition-colors"
            :class="
              activeGroupName === group.name
                ? 'text-primary'
                : 'text-muted-foreground/70 hover:bg-muted/60 hover:text-foreground'
            "
            :aria-expanded="isGroupOpen(group.name)"
            :aria-controls="`menu-group-${group.name}`"
            :disabled="Boolean(normalizedKeyword)"
            @click="toggleGroup(group.name)"
          >
            <span class="flex items-center gap-1.5">
              {{ group.name }}
              <span
                v-if="activeGroupName === group.name && !isGroupOpen(group.name)"
                class="h-1.5 w-1.5 rounded-full bg-primary"
                aria-hidden="true"
              />
            </span>
            <svg
              v-if="!normalizedKeyword"
              class="h-3 w-3 shrink-0 transition-transform duration-150"
              :class="isGroupOpen(group.name) ? '' : '-rotate-90'"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <div
            v-show="isGroupOpen(group.name)"
            :id="`menu-group-${group.name}`"
            class="flex flex-col gap-0.5"
          >
            <router-link
              v-for="m in group.items"
              :key="m.name"
              :to="{ name: m.name }"
              :data-menu-item="m.name"
              class="relative rounded-md py-2 pl-3 pr-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              active-class="bg-primary/10 font-medium text-primary before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary"
              >{{ m.title }}</router-link
            >
          </div>
        </div>
      </nav>
    </aside>

    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex h-14 items-center justify-between border-b bg-card px-6">
        <nav class="flex items-center gap-1.5 text-sm" aria-label="面包屑">
          <template v-for="(crumb, i) in breadcrumbs" :key="i">
            <span v-if="i > 0" class="text-muted-foreground/50">/</span>
            <span :class="i === breadcrumbs.length - 1 ? 'font-medium' : 'text-muted-foreground'">{{
              crumb
            }}</span>
          </template>
        </nav>
        <div class="flex items-center gap-3 text-sm">
          <label
            v-if="isCrossStore"
            class="flex items-center gap-1.5 text-muted-foreground"
            title="当前门店：作用于门店运营页（订单、库存、采购、日结、打印、售后调整、门店菜品、桌台、交班）；经营报表默认全部门店汇总"
          >
            <span class="text-xs">当前门店</span>
            <select
              v-model="storeId"
              class="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
              aria-label="切换当前门店"
            >
              <option v-if="!route.meta.requireStore" value="">全部门店</option>
              <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <span
            v-else-if="storeList.length === 1"
            class="rounded-md border px-2 py-1 text-xs text-muted-foreground"
            title="当前账号的数据范围仅此一家门店"
            >{{ storeList[0]?.name }}</span
          >
          <router-link
            :to="{ name: 'my-profile' }"
            class="text-muted-foreground hover:text-foreground hover:underline"
            title="查看我的档案"
            >{{ authStore.user?.name }}</router-link
          >
          <button
            class="rounded-md border px-3 py-1 text-xs hover:bg-muted"
            @click="onChangePassword"
          >
            修改密码
          </button>
          <button class="rounded-md border px-3 py-1 text-xs hover:bg-muted" @click="onLogout">
            退出登录
          </button>
        </div>
      </header>
      <main class="flex-1 p-6">
        <router-view />
      </main>
    </div>
  </div>
</template>
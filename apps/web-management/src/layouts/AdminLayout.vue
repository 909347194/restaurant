<script setup lang="ts">
/**
 * 管理后台主布局：侧边分组菜单 + 顶栏（面包屑 / 当前门店 / 账户操作）。
 *
 * 菜单按路由 meta.group 分组，但分组顺序不依赖路由表顺序：由 MENU_GROUP_ORDER 显式给出
 * 面向管理者的阅读顺序（先看经营 → 门店运营 → 商品与库存 → 财务 → 数据 → 组织 → 公告审计 → 个人），
 * 路由表里新增的分组未登记时排到最后，不会被吞掉。
 * 菜单条目与路由守卫、工作台快捷入口同一套准入判定（canAccessRoute），不另维护白名单。
 */
import { computed } from "vue";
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
  "组织与人员",
  "公告与审计",
  "个人中心",
];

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
  return [...groups].sort((a, b) => rank(a.name) - rank(b.name));
});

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
    <aside class="flex w-56 shrink-0 flex-col border-r bg-card">
      <router-link
        :to="{ name: 'dashboard' }"
        class="flex h-14 items-center border-b px-4 font-semibold"
      >
        餐饮管理系统
      </router-link>
      <nav class="flex-1 space-y-4 overflow-y-auto p-2" aria-label="主菜单">
        <div v-for="group in menuGroups" :key="group.name">
          <div class="px-3 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground/70">
            {{ group.name }}
          </div>
          <div class="flex flex-col gap-0.5">
            <router-link
              v-for="m in group.items"
              :key="m.name"
              :to="{ name: m.name }"
              class="rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
              active-class="bg-primary/10 font-medium text-primary"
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

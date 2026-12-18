<script setup lang="ts">
// 基础布局骨架：侧边导航 + 顶栏 + 内容区。
// UI 框架与菜单权限（按角色过滤导航）后续接入，这里先立结构。
const menus = [
  { name: 'home', label: '首页' },
]
</script>

<template>
  <div class="layout">
    <aside class="sidebar">
      <div class="logo">餐饮管理系统</div>
      <nav>
        <router-link
          v-for="m in menus"
          :key="m.name"
          :to="{ name: m.name }"
          class="menu-item"
        >{{ m.label }}</router-link>
      </nav>
    </aside>
    <div class="main">
      <header class="topbar">管理后台</header>
      <main class="content">
        <router-view />
      </main>
    </div>
  </div>
</template>

<style scoped>
.layout {
  display: flex;
  min-height: 100vh;
}
.sidebar {
  width: 220px;
  background: var(--card-bg);
  border-right: 1px solid var(--border);
  padding: 16px;
}
.logo {
  font-weight: 700;
  margin-bottom: 24px;
}
.menu-item {
  display: block;
  padding: 10px 12px;
  border-radius: 6px;
  color: var(--text-muted);
  text-decoration: none;
}
.menu-item.router-link-active {
  color: var(--primary);
  background: #eff6ff;
}
.main {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.topbar {
  height: 56px;
  background: var(--card-bg);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  padding: 0 24px;
  font-weight: 600;
}
.content {
  flex: 1;
  padding: 24px;
}
</style>

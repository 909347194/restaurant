<script setup lang="ts">
// 根组件：页面与布局由 router 决定；Toaster 承载全局提示（错误 / 操作反馈）。
</script>

<template>
  <Toaster position="top-right" rich-colors close-button />
  <router-view />
</template>

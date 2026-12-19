<script setup lang="ts">
import { useRouter } from "vue-router";

const router = useRouter();
</script>

<template>
  <section class="flex h-full flex-col items-center justify-center gap-3">
    <h1 class="text-2xl font-semibold">403 · 无权限</h1>
    <p class="text-sm text-muted-foreground">当前账号角色无权执行该操作（收款/结账需店长或经理）。</p>
    <button class="rounded-md border px-4 py-2 text-sm hover:bg-muted" @click="router.replace({ name: 'home' })">
      返回首页
    </button>
  </section>
</template>

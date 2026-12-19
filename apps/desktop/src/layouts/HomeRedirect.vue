<script setup lang="ts">
import { onBeforeMount } from "vue";
import { useRouter } from "vue-router";

// 兜底重定向：正常由全局守卫按角色分流，此处只处理极端情况
const router = useRouter();
onBeforeMount(() => {
  void router.replace({ name: "tables" });
});
</script>

<template>
  <div />
</template>

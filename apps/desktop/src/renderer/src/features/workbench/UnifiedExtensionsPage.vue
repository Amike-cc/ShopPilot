<template>
  <section class="extensions-page" data-test="unified-extensions-page">
    <AppCenterExtensions standalone />
  </section>
</template>

<script setup lang="ts">
import AppCenterExtensions from './AppCenterExtensions.vue'
</script>

<style scoped>
.extensions-page {
  min-width: 0;
  height: 100%;
  overflow: auto;
  padding: 22px 24px 32px;
  background: #fff;
}
.extensions-page :deep(.ace) {
  max-width: 980px;
  margin: 0 auto;
}
</style>

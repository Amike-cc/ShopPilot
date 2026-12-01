<template>
  <fieldset class="env-fields" data-test="store-env-section">
    <legend>浏览器环境 <button type="button" class="env-random-btn" data-test="store-env-random" :disabled="locked" title="随机生成一套独立设备指纹；语言/时区保持不变" @click="emit('randomize')">随机生成</button></legend>
    <p class="env-hint">
      {{ mode === 'create' ? '留空 = 自动生成；创建后可在店铺管理中继续修改。' : '留空 = 保持当前值；修改后对下次打开/刷新的页面生效。' }}
      <span v-if="locked">环境已锁定，需先在店铺工作台解锁后再改指纹。</span>
      <span v-else-if="!modelValue.proxyId">当前为直连：所有店铺共用本机公网出口。严格隔离建议每家店绑定独立代理。</span>
    </p>
    <label>User-Agent
      <input :value="modelValue.userAgent" :disabled="locked" maxlength="512" spellcheck="false" data-test="store-env-user-agent" placeholder="留空自动生成" @input="set('userAgent', $event)" />
    </label>
    <div class="env-grid">
      <label>语言
        <input :value="modelValue.language" :disabled="locked" maxlength="32" spellcheck="false" data-test="store-env-language" placeholder="zh-CN" @input="set('language', $event)" />
      </label>
      <label>时区
        <input :value="modelValue.timezone" :disabled="locked" maxlength="100" spellcheck="false" list="store-env-timezones" data-test="store-env-timezone" placeholder="Asia/Shanghai" @input="set('timezone', $event)" />
      </label>
    </div>
    <div class="env-grid env-grid-four">
      <label>屏幕宽
        <input :value="modelValue.screenWidth" :disabled="locked" type="number" min="1" max="16384" data-test="store-env-screen-width" placeholder="自动" @input="set('screenWidth', $event)" />
      </label>
      <label>屏幕高
        <input :value="modelValue.screenHeight" :disabled="locked" type="number" min="1" max="16384" data-test="store-env-screen-height" placeholder="自动" @input="set('screenHeight', $event)" />
      </label>
      <label>色深
        <input :value="modelValue.colorDepth" :disabled="locked" type="number" min="1" max="64" data-test="store-env-color-depth" placeholder="24" @input="set('colorDepth', $event)" />
      </label>
      <label>CPU 核数
        <input :value="modelValue.hardwareConcurrency" :disabled="locked" type="number" min="1" max="256" data-test="store-env-hardware" placeholder="自动" @input="set('hardwareConcurrency', $event)" />
      </label>
    </div>
    <details class="env-advanced">
      <summary>高级指纹（WebGL）</summary>
      <div class="env-grid">
        <label>WebGL Vendor
          <input :value="modelValue.webglVendor" :disabled="locked" maxlength="256" spellcheck="false" data-test="store-env-webgl-vendor" placeholder="留空自动生成" @input="set('webglVendor', $event)" />
        </label>
        <label>WebGL Renderer
          <input :value="modelValue.webglRenderer" :disabled="locked" maxlength="512" spellcheck="false" data-test="store-env-webgl-renderer" placeholder="留空自动生成" @input="set('webglRenderer', $event)" />
        </label>
      </div>
    </details>
    <label>网络出口
      <select :value="modelValue.proxyId" data-test="store-env-proxy" @change="set('proxyId', $event)">
        <option value="">直连（不使用代理）</option>
        <option v-for="proxy in proxies" :key="proxy.id" :value="proxy.id">{{ proxy.label || `${proxy.host}:${proxy.port}` }}</option>
      </select>
    </label>
    <datalist id="store-env-timezones">
      <option value="Asia/Shanghai"></option>
      <option value="Asia/Hong_Kong"></option>
      <option value="Asia/Taipei"></option>
      <option value="Asia/Tokyo"></option>
      <option value="America/New_York"></option>
      <option value="America/Los_Angeles"></option>
      <option value="Europe/London"></option>
      <option value="UTC"></option>
    </datalist>
  </fieldset>
</template>

<script setup lang="ts">
import type { ProxyOption, StoreEnvironmentDraft } from '../stores/store-environment'

const props = withDefaults(defineProps<{
  modelValue: StoreEnvironmentDraft
  proxies: ProxyOption[]
  mode: 'create' | 'edit'
  locked?: boolean
}>(), { locked: false })
const emit = defineEmits<{ 'update:modelValue': [value: StoreEnvironmentDraft]; randomize: [] }>()

function set(key: keyof StoreEnvironmentDraft, event: Event): void {
  const value = (event.target as HTMLInputElement | HTMLSelectElement).value
  emit('update:modelValue', { ...props.modelValue, [key]: value })
}
</script>

<style scoped>
.env-fields {
  margin: 14px 0 4px;
  padding: 10px 12px 4px;
  border: 1px solid var(--dash-border);
  border-radius: 10px;
}
.env-fields legend { padding: 0 6px; color: var(--dash-text-soft); font-size: 12px; font-weight: 600; }
.env-random-btn { margin-left: 8px; padding: 2px 8px; border: 1px solid var(--dash-border); border-radius: 6px; background: #ffffff; color: #5b3df5; font: inherit; font-weight: 500; cursor: pointer; }
.env-random-btn:disabled { opacity: .55; cursor: not-allowed; }
.env-hint { margin: 0 0 4px; color: var(--dash-text-muted); font-size: 10.5px; line-height: 1.5; }
.env-hint span { display: block; color: #b54708; }
.env-fields label { display: flex; flex-direction: column; gap: 5px; margin: 8px 0; color: var(--dash-text-soft); font-size: 11.5px; }
.env-fields input,
.env-fields select {
  width: 100%;
  min-height: 32px;
  padding: 0 9px;
  border: 1px solid var(--dash-border);
  border-radius: 8px;
  background: #f7f9fd;
  color: var(--dash-text-soft);
  font: inherit;
}
.env-fields input:focus,
.env-fields select:focus {
  border-color: rgba(145, 113, 255, .78);
  box-shadow: 0 0 0 2px rgba(145, 113, 255, .14);
  outline: none;
}
.env-fields input:disabled { opacity: .6; cursor: not-allowed; }
.env-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 10px; }
.env-grid-four { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.env-advanced { margin: 8px 0 4px; }
.env-advanced summary { color: var(--dash-text-muted); font-size: 11px; cursor: pointer; }
@media (max-width: 720px) {
  .env-grid-four { grid-template-columns: 1fr 1fr; }
}
</style>

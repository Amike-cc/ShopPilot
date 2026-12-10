<script setup lang="ts">
/**
 * 站点权限确认弹窗（2026-12-10）。
 *
 * 只负责渲染：询问与答复状态都在 workspace store（`permissionQueue` / `respondPermission`），
 * 因为主进程事件必须在 app 启动时挂一次且可卸载，组件重挂不该影响监听。
 *
 * 两条产品约定：
 *   · 同时来多个请求时排队，一次只问一个（主进程侧还会按 store+origin+permission 去重）；
 *   · 主进程超时收口时会把 requestId 广播回来，卡片随之消失（不会留下点不动的弹窗）。
 */
import { computed, ref } from 'vue'
import { useWorkspaceStore } from '../../stores/workspace'

const ws = useWorkspaceStore()
const remember = ref(true)

const current = computed(() => ws.permissionQueue[0] || null)
const storeName = computed(() => {
  const id = current.value?.storeId
  return ws.stores.find(store => store.id === id)?.name || "当前店铺"
})

function respond(allow: boolean): void {
  const request = current.value
  if (!request) return
  void ws.respondPermission(request.requestId, allow, remember.value)
  remember.value = true
}
</script>

<template>
  <!-- 常驻挂载标记：即使没有请求也存在，验收据此确认弹窗层已挂载（不影响布局） -->
  <span class="perm-host" data-test="permission-host" hidden></span>
  <div v-if="current" class="perm-mask" data-test="permission-prompt" role="dialog" aria-modal="true" aria-labelledby="perm-title">
    <div class="perm-card">
      <h3 id="perm-title" data-test="permission-title">{{ storeName }} 请求使用{{ current.label }}</h3>
      <p class="perm-origin" :title="current.origin">{{ current.origin }}</p>
      <p class="perm-note">只对这家店铺的这个站点生效；拒绝后页面拿不到该权限，其它功能不受影响。</p>
      <label class="perm-remember">
        <input v-model="remember" type="checkbox" data-test="permission-remember" />
        <span>记住我的选择</span>
      </label>
      <div class="perm-actions">
        <button type="button" class="perm-btn" data-test="permission-block" @click="respond(false)">阻止</button>
        <button type="button" class="perm-btn primary" data-test="permission-allow" @click="respond(true)">允许</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.perm-mask { position: fixed; inset: 0; z-index: 2400; display: grid; place-items: center; background: rgba(17, 24, 39, .32); }
.perm-card { width: min(420px, calc(100vw - 48px)); padding: 18px 20px; border: 1px solid var(--dash-border, #dadce0); border-radius: 14px; background: #fff; box-shadow: 0 18px 48px rgba(17, 24, 39, .22); }
.perm-card h3 { margin: 0 0 6px; font-size: 14px; color: var(--dash-text, #202124); }
.perm-origin { margin: 0 0 8px; font-size: 12px; color: #5f6368; word-break: break-all; }
.perm-note { margin: 0 0 12px; font-size: 11px; line-height: 1.6; color: #5f6368; }
.perm-remember { display: flex; align-items: center; gap: 6px; margin-bottom: 14px; font-size: 12px; color: var(--dash-text, #202124); }
.perm-actions { display: flex; justify-content: flex-end; gap: 8px; }
.perm-btn { padding: 0 14px; height: 30px; border: 1px solid var(--dash-border, #dadce0); border-radius: 8px; background: #fff; color: var(--dash-text, #202124); font-size: 12px; cursor: pointer; }
.perm-btn:hover { background: #f2f4f8; }
.perm-btn.primary { border-color: #6d4aff; background: #6d4aff; color: #fff; }
.perm-btn.primary:hover { background: #5b3be0; }
</style>

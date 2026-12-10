<template>
  <section class="agent-drawer" role="dialog" aria-modal="false" :aria-label="props.title">
    <header class="agent-header">
      <div class="agent-title-mark"><img :src="assistantIcon" alt="" /></div>
      <div class="agent-title">
        <strong>{{ props.title }}</strong>
        <span :class="['agent-presence', { working: agent.busy, failed: agent.status === 'failed' }]">{{ presenceLabel }}</span>
      </div>
      <div class="agent-header-actions">
        <button
          v-if="agent.messages.length"
          class="agent-clear"
          type="button"
          data-test="agent-clear"
          title="清空当前对话"
          :disabled="agent.busy"
          @click="clearConversation"
        >新对话</button>
        <button v-if="!props.embedded" class="agent-close" type="button" aria-label="关闭对话面板" title="关闭" @click="emit('close')"><img :src="closeIcon" alt="" /></button>
      </div>
    </header>

    <div class="agent-mode-note" data-test="agent-chat-only">
      <span>可只读体检 · {{ currentMode.label }}</span>
      <span v-if="selectedStore"> · 参考 {{ selectedStore.name }}</span>
      <span> · 不读平台页面、不执行写操作</span>
      <div class="agent-health-actions">
        <button
          type="button"
          class="agent-health-run"
          data-test="agent-health-latest"
          :disabled="agent.busy"
          title="查看本机留档的上次体检报告（不重新执行）"
          @click="agent.showLatestHealthReport()"
        >上次报告</button>
        <button
          type="button"
          class="agent-health-run primary"
          data-test="agent-health-run"
          :disabled="agent.busy"
          title="只读本机数据库，生成带证据的全店体检报告"
          @click="agent.runHealthCheck()"
        >全店体检</button>
        <button
          v-if="selectedStore?.platform === '快手小店'"
          type="button"
          class="agent-health-run collect"
          data-test="agent-collect-kuaishou"
          :disabled="agent.busy"
          title="只读采集快手经营数据并写入本机快照（不写平台、不写店铺配置）"
          @click="runCollectKuaishou"
        >采集经营数据</button>
      </div>
    </div>

    <div ref="scrollArea" class="agent-scroll-area" @scroll.passive="onScroll">
      <AgentMessageList
        :messages="agent.messages"
        :busy="agent.busy"
        :status-label="agent.stateLabel"
        :starters="starters"
        @pick="sendStarter"
      />
      <div v-if="agent.error" class="agent-error" role="alert">
        <strong>{{ agent.error.code }}</strong><span>{{ agent.error.message }}</span>
        <em v-if="agent.errorSuggestion">{{ agent.errorSuggestion }}</em>
        <div class="agent-error-actions">
          <button v-if="agent.canRetry" type="button" data-test="agent-retry" @click="agent.retryLast()">重试上一条</button>
        </div>
      </div>
    </div>

    <button v-if="showJumpLatest" type="button" class="agent-jump-latest" data-test="agent-jump-latest" @click="jumpToLatest">有新消息 ↓</button>
    <AgentComposer
      :disabled="agent.busy"
      :mode="mode"
      :store-id="storeId"
      :stores="contextStores"
      @update:mode="setMode"
      @update:store-id="setStoreId"
      @send="sendMessage"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AgentChatMode } from '@shared/schemas/agent'
import { useAgentStore, type AgentChatOptions } from '../../stores/agent'
import { useWorkspaceStore } from '../../stores/workspace'
import AgentComposer from './AgentComposer.vue'
import AgentMessageList from './AgentMessageList.vue'
import { ASSISTANT_MODES, assistantModeOption, assistantModeStarterPrompts } from './assistant-modes'
import assistantIcon from '../../assets/generated/ai-assistant-generated.png'
import closeIcon from '../../assets/generated/ui-icons/close.png'

const props = withDefaults(defineProps<{ embedded?: boolean; title?: string }>(), { embedded: false, title: 'AI 对话' })
const emit = defineEmits<{ close: [] }>()
const agent = useAgentStore()
const ws = useWorkspaceStore()
const MODE_KEY = 'shopilot.assistant.mode.v1'
/**
 * 参考店铺要跨挂载保留：采集过程会把视图切到店铺浏览器，回到助手页时组件是重新挂载的，
 * 组件内 ref 一旦丢失，「采集经营数据」按钮（只在选中快手店铺时出现）就跟着消失，用户每次都得重选。
 * 只存店铺 id；店铺被删/归档后 compute 找不到它，自然会回到"不附带"。
 */
const STORE_KEY = 'shopilot.assistant.store.v1'
const scrollArea = ref<HTMLElement | null>(null)
const stickToBottom = ref(true)
const hasNewWhileAway = ref(false)
const mode = ref<AgentChatMode>('general')
const storeId = ref<string | null>((() => {
  try { return window.localStorage.getItem(STORE_KEY) || null } catch { return null }
})())
const currentMode = computed(() => assistantModeOption(mode.value))
const starters = computed(() => assistantModeStarterPrompts(mode.value))
const contextStores = computed(() => ws.stores.map(item => ({ id: item.id, name: item.name, platform: item.platform || '' })))
const selectedStore = computed(() => storeId.value ? contextStores.value.find(item => item.id === storeId.value) || null : null)
const presenceLabel = computed(() => agent.busy ? '正在回复' : agent.status === 'failed' ? '暂时失败' : agent.aiConfigured === false ? '待配置 AI（体检可用）' : '在线')
const showJumpLatest = computed(() => !stickToBottom.value && hasNewWhileAway.value)
const scrollSignature = computed(() => {
  const last = agent.messages[agent.messages.length - 1]
  return `${agent.messages.length}|${last?.id || ''}|${agent.busy ? 1 : 0}|${agent.error?.code || ''}`
})

function setMode(next: AgentChatMode) {
  mode.value = next
  try { window.localStorage.setItem(MODE_KEY, next) } catch { /* ignore */ }
}

function setStoreId(next: string | null) {
  storeId.value = next
  try {
    if (next) window.localStorage.setItem(STORE_KEY, next)
    else window.localStorage.removeItem(STORE_KEY)
  } catch { /* 隐私模式/配额满：只影响下次是否预选，不影响本次采集 */ }
}

function runCollectKuaishou() {
  const store = selectedStore.value
  if (!store) return
  void agent.collectKuaishou({ id: store.id, name: store.name })
}

function chatOptions(): AgentChatOptions {
  const store = selectedStore.value
  return {
    mode: mode.value,
    ...(store ? { store: { name: store.name, ...(store.platform ? { platform: store.platform } : {}) } } : {})
  }
}

function sendMessage(text: string, options: AgentChatOptions) {
  if (stickToBottom.value === false) stickToBottom.value = true
  void agent.sendMessage(text, options)
}

function sendStarter(prompt: string) {
  sendMessage(prompt, chatOptions())
}

function clearConversation() {
  if (!agent.messages.length || agent.busy) return
  if (!window.confirm('清空当前对话？历史记录会从本机移除。')) return
  agent.clearConversation()
  stickToBottom.value = true
  hasNewWhileAway.value = false
}

function scrollToLatest() {
  void nextTick(() => {
    const area = scrollArea.value
    if (!area) return
    area.scrollTop = area.scrollHeight
    requestAnimationFrame(() => {
      if (scrollArea.value && stickToBottom.value) scrollArea.value.scrollTop = scrollArea.value.scrollHeight
    })
  })
}

function onScroll() {
  const area = scrollArea.value
  if (!area) return
  stickToBottom.value = area.scrollHeight - area.scrollTop - area.clientHeight < 40
  if (stickToBottom.value) hasNewWhileAway.value = false
}

function jumpToLatest() {
  stickToBottom.value = true
  hasNewWhileAway.value = false
  scrollToLatest()
}

function onEscape(event: KeyboardEvent) {
  if (props.embedded) return
  if (event.key !== 'Escape' || event.defaultPrevented) return
  event.preventDefault()
  emit('close')
}

watch(scrollSignature, () => {
  const last = agent.messages[agent.messages.length - 1]
  if (stickToBottom.value || last?.role === 'user') {
    stickToBottom.value = true
    hasNewWhileAway.value = false
    scrollToLatest()
  } else hasNewWhileAway.value = true
}, { flush: 'post' })

onMounted(() => {
  try {
    const saved = window.localStorage.getItem(MODE_KEY)
    if (saved && ASSISTANT_MODES.some(item => item.key === saved)) mode.value = saved as AgentChatMode
  } catch { /* ignore */ }
  window.addEventListener('keydown', onEscape)
  stickToBottom.value = true
  scrollToLatest()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onEscape))
</script>

<style scoped>
.agent-drawer { position:relative;display:flex;flex-direction:column;min-width:0;width:100%;height:100%;overflow:hidden;color:var(--color-text-primary);background:var(--color-bg-secondary);--color-text-muted:#5b6472; }
.agent-header { display:flex;align-items:center;gap:9px;flex:0 0 auto;padding:9px 12px;border-bottom:1px solid var(--color-border); }
.agent-title-mark { display:grid;place-items:center;width:30px;height:30px;overflow:hidden;border-radius:10px;background:linear-gradient(145deg,#2e86e9,#8150d9); }
.agent-title-mark img { width:32px;height:32px;object-fit:contain; }
.agent-title { display:flex;flex-direction:column;gap:2px; }.agent-title strong { font-size:13px; }.agent-presence { color:#067647;font-size:10.5px; }.agent-presence.working { color:#b54708; }.agent-presence.failed { color:#b42318; }
.agent-header-actions { display:flex;align-items:center;gap:6px;margin-left:auto; }
.agent-clear { border:1px solid rgba(130,119,201,.28);border-radius:6px;padding:3px 8px;background:#fff;color:#5b6472;font-size:10px;cursor:pointer; }.agent-clear:hover:not(:disabled) { border-color:rgba(130,119,201,.6);color:#3f3a8f; }.agent-clear:disabled { opacity:.5;cursor:default; }
.agent-close { display:grid;place-items:center;width:26px;height:26px;border:0;border-radius:7px;background:transparent;color:var(--color-text-secondary);cursor:pointer; }.agent-close img { width:16px;height:16px;object-fit:contain; }
.agent-mode-note { display:flex;align-items:center;gap:5px;flex-wrap:wrap;flex:0 0 auto;padding:8px 12px;border-bottom:1px solid var(--color-border);color:var(--color-text-muted);font-size:11px;line-height:1.5; }
.agent-health-actions { margin-left:auto;display:flex;align-items:center;gap:4px;flex:0 0 auto; }
.agent-health-run { flex:0 0 auto;border:1px solid rgba(109,91,208,.35);border-radius:99px;padding:3px 9px;background:#fff;color:#5b54a8;font-size:10px;cursor:pointer; }
.agent-health-run.primary { border-color:rgba(109,91,208,.55);background:rgba(109,91,208,.12);color:#4c3fb5;font-weight:700; }
.agent-health-run.collect { border-color:rgba(255,106,0,.45);background:rgba(255,106,0,.08);color:#a34a00; }
.agent-health-run:hover:not(:disabled) { border-color:#6d5bd0;background:rgba(109,91,208,.18); }
.agent-health-run:disabled { opacity:.55;cursor:default; }
.agent-scroll-area { flex:1 1 auto;min-height:80px;overflow:auto;padding-bottom:8px;scroll-behavior:smooth; }
.agent-error { display:flex;flex-direction:column;gap:3px;margin:4px 14px 12px;padding:8px 10px;border:1px solid rgba(224,116,116,.42);border-radius:8px;background:rgba(164,65,65,.08);color:var(--color-text-primary);font-size:10px; }.agent-error strong { color:#b42318; }.agent-error span { line-height:1.45; }.agent-error em { color:#7a4b16;font-style:normal;line-height:1.45; }.agent-error-actions { display:flex;gap:6px;margin-top:3px; }.agent-error-actions button { border:1px solid rgba(224,116,116,.5);border-radius:6px;padding:3px 8px;background:#fff;color:#a33;font-size:10px;cursor:pointer; }
.agent-jump-latest { position:absolute;left:50%;bottom:105px;z-index:6;transform:translateX(-50%);border:1px solid rgba(126,110,226,.65);border-radius:99px;padding:5px 12px;background:rgba(58,48,120,.92);color:#efeaff;font-size:10px;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.2); }
</style>

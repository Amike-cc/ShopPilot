<template>
  <div class="agent-composer">
    <div class="composer-modes" role="group" aria-label="回答场景">
      <button
        v-for="item in ASSISTANT_MODES"
        :key="item.key"
        type="button"
        :class="['mode-chip', { active: item.key === mode }]"
        :title="item.hint"
        :data-test="`agent-mode-${item.key}`"
        :disabled="disabled"
        @click="emit('update:mode', item.key)"
      >{{ item.label }}</button>
    </div>
    <div class="composer-mode">
      <span class="context-pulse"></span>
      <span>{{ currentMode.hint }}</span>
      <span>可只读体检 · 不执行写操作</span>
    </div>
    <textarea
      ref="textareaRef"
      v-model="draft"
      :disabled="disabled"
      maxlength="500"
      rows="2"
      :placeholder="currentMode.placeholder"
      @input="resize"
      @keydown="onKeydown"
    />
    <div class="composer-foot">
      <label class="composer-context" title="只把店铺名称与平台作为背景发送，不读取经营数据">
        <span>参考店铺</span>
        <select :value="storeId || ''" :disabled="disabled" @change="onStoreChange">
          <option value="">不附带</option>
          <option v-for="item in stores" :key="item.id" :value="item.id">{{ item.name }}{{ item.platform ? ` · ${item.platform}` : '' }}</option>
        </select>
      </label>
      <span class="context-note">仅名称/平台</span>
      <span class="char-count">{{ draft.length }}/500</span>
      <button class="agent-send" type="button" :disabled="disabled || !draft.trim()" @click="send(draft)">{{ disabled ? '回复中…' : '发送' }}<img v-if="!disabled" :src="sendIcon" alt="" /></button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { AgentChatMode } from '@shared/schemas/agent'
import { ASSISTANT_MODES, assistantModeOption } from './assistant-modes'
import type { AgentChatOptions } from '../../stores/agent'
import sendIcon from '../../assets/generated/ui-icons/send.png'

const props = defineProps<{
  disabled?: boolean
  mode: AgentChatMode
  storeId: string | null
  stores: Array<{ id: string; name: string; platform: string }>
}>()
const emit = defineEmits<{
  send: [text: string, options: AgentChatOptions]
  'update:mode': [mode: AgentChatMode]
  'update:storeId': [storeId: string | null]
}>()

const DRAFT_KEY = 'shopilot.assistant.draft.v1'
const draft = ref('')
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const currentMode = computed(() => assistantModeOption(props.mode))

function resize() {
  void nextTick(() => {
    const el = textareaRef.value
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(128, Math.max(44, el.scrollHeight))}px`
  })
}

watch(draft, value => {
  try {
    if (value.trim()) window.localStorage.setItem(DRAFT_KEY, value)
    else window.localStorage.removeItem(DRAFT_KEY)
  } catch { /* 本地存储不可用时不影响输入 */ }
  resize()
})

function currentOptions(): AgentChatOptions {
  const store = props.storeId ? props.stores.find(item => item.id === props.storeId) : null
  return {
    mode: props.mode,
    ...(store ? { store: { name: store.name, ...(store.platform ? { platform: store.platform } : {}) } } : {})
  }
}

function send(input: string) {
  const value = input.trim()
  if (props.disabled || !value) return
  draft.value = ''
  emit('send', value, currentOptions())
}

function onStoreChange(event: Event) {
  const value = String((event.target as HTMLSelectElement).value || '')
  emit('update:storeId', value || null)
}

function onKeydown(event: KeyboardEvent) {
  // 中文输入法组词时的回车不能发送（keyCode 229 是部分输入法的兜底）。
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    send(draft.value)
  }
}

onMounted(() => {
  try { draft.value = window.localStorage.getItem(DRAFT_KEY) || '' } catch { /* ignore */ }
  resize()
})
</script>

<style scoped>
.agent-composer { flex:0 0 auto;border:1px solid rgba(130,119,201,.42);border-radius:13px;background:#f7f9fd;padding:9px 10px 7px;box-shadow:0 -8px 24px rgba(16,24,40,.06); }
.composer-modes { display:flex;gap:4px;overflow-x:auto;padding-bottom:6px;scrollbar-width:none; }.composer-modes::-webkit-scrollbar { display:none; }
.mode-chip { flex:0 0 auto;border:1px solid rgba(113,127,220,.26);border-radius:99px;padding:4px 9px;background:#fff;color:#5b6472;font-size:11px;line-height:1.2;cursor:pointer;white-space:nowrap; }
.mode-chip:hover:not(:disabled) { border-color:rgba(113,127,220,.55);color:#3f3a8f; }
.mode-chip.active { border-color:#6d5bd0;background:rgba(109,91,208,.12);color:#4c3fb5;font-weight:700; }
.mode-chip:disabled { opacity:.5;cursor:default; }
.composer-mode { display:flex;align-items:center;gap:6px;margin-bottom:5px;color:var(--color-text-muted);font-size:10.5px;overflow:hidden; }.composer-mode span:nth-child(2) { overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }.composer-mode span:last-child { margin-left:auto;flex:0 0 auto; }
.context-pulse { flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:#70c9a7;box-shadow:0 0 0 3px rgba(112,201,167,.12); }
textarea { display:block;width:100%;min-height:44px;max-height:128px;resize:none;border:0;outline:0;background:transparent;color:var(--color-text-primary);font:inherit;font-size:13px;line-height:1.55; }
.composer-foot { display:flex;align-items:center;gap:7px;margin-top:5px;color:var(--color-text-muted);font-size:10px;flex-wrap:wrap; }
.composer-context { display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:200px; }
.composer-context select { min-width:0;max-width:150px;height:23px;border:1px solid rgba(130,119,201,.3);border-radius:6px;background:#fff;color:#5b6472;font:inherit;font-size:10px;outline:none; }
.composer-context select:focus { border-color:rgba(121,92,222,.7);box-shadow:0 0 0 2px rgba(121,92,222,.12); }
.context-note { color:#8a94a6;white-space:nowrap; }
.char-count { margin-left:auto;flex:0 0 auto; }
.agent-send { display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;border:0;border-radius:7px;padding:6px 10px;background:linear-gradient(120deg,#3985ea,#7954d9);color:#fff;font-size:12px;font-weight:700;cursor:pointer; }.agent-send img { width:14px;height:14px;object-fit:contain; }.agent-send:disabled { opacity:.5;cursor:default; }
</style>

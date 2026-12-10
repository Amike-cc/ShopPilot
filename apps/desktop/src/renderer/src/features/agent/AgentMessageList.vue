<template>
  <div class="agent-message-list" aria-live="polite">
    <div v-if="!messages.length" class="agent-empty">
      <span class="agent-empty-mark"><img :src="assistantIcon" alt="" /></span>
      <strong>开始一段电商对话</strong>
      <p>可以让我做一次只读全店体检，或直接描述你遇到的问题。除体检外只给文字建议，不读取平台数据、不执行操作。</p>
      <div v-if="starters?.length" class="agent-starters">
        <button
          v-for="starter in starters"
          :key="starter.label"
          type="button"
          class="agent-starter"
          data-test="agent-starter"
          :title="starter.prompt"
          @click="emit('pick', starter.prompt)"
        >
          <strong>{{ starter.label }}</strong>
          <small>{{ starter.detail }}</small>
        </button>
      </div>
    </div>
    <template v-for="(item, index) in timeline" :key="'thoughtGroup' in item ? `thought-${index}` : item.id">
      <section v-if="'thoughtGroup' in item" class="thought-group">
        <button type="button" class="thought-toggle" :aria-expanded="expandedThoughts[index]" @click="toggleThought(index)">
          <span class="timeline-dot"><img :src="timelineIcon" alt="" /></span>
          <span><strong>已分析 {{ item.thoughtGroup.length }} 步</strong><small>{{ expandedThoughts[index] ? '收起分析过程' : '展开查看' }}</small></span>
          <span class="chevron">{{ expandedThoughts[index] ? '⌃' : '⌄' }}</span>
        </button>
        <div v-if="expandedThoughts[index]" class="thought-items"><p v-for="thought in item.thoughtGroup" :key="thought.id || thought.text" class="thought-item">{{ thought.text }}</p></div>
      </section>
      <article v-else class="timeline-item" :class="[item.role, messageTone(item), { 'has-report': !!item.report }]">
        <div class="timeline-rail"><span class="timeline-dot"><span v-if="item.role === 'user'">你</span><img v-else :src="assistantIcon" alt="" /></span></div>
        <div class="message-card" :class="{ 'has-report': !!item.report }">
          <div class="message-head">
            <strong>{{ messageRoleLabel(item) }}</strong>
            <time>{{ formatTime(item.at || 0) }}</time>
            <button
              v-if="item.role === 'assistant'"
              type="button"
              class="message-copy"
              data-test="agent-copy-message"
              :title="copiedId === item.id ? '已复制' : '复制回复'"
              @click="copyMessage(item)"
            >{{ copiedId === item.id ? '已复制' : '复制' }}</button>
          </div>
          <div v-if="item.role === 'assistant' && !item.report" class="message-rich" v-html="formatAssistantHtml(displayMessageText(item))"></div>
          <div v-else-if="item.role === 'user'" class="message-text">{{ displayMessageText(item) }}</div>
          <StoreHealthReport v-if="item.report" :report="item.report" />
          <div v-if="item.meta" class="message-meta">{{ item.meta }}</div>
        </div>
      </article>
    </template>
    <div v-if="busy" class="running-card" role="status"><span class="running-icon"><i></i><i></i><i></i></span><span><strong>{{ statusLabel }}</strong><small>正在处理，请稍候</small></span></div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { formatAssistantHtml, groupThoughtMessages, displayMessageText, messageRoleLabel, messageTone, type ConversationMessage } from './conversation-state'
import type { AssistantStarter } from './assistant-modes'
import StoreHealthReport from './StoreHealthReport.vue'
import assistantIcon from '../../assets/generated/ai-assistant-generated.png'
import timelineIcon from '../../assets/generated/ui-icons/timeline.png'
type Message = ConversationMessage & { id: string; at: number }
const props = defineProps<{ messages: Message[]; busy: boolean; statusLabel: string; starters?: AssistantStarter[] }>()
const emit = defineEmits<{ pick: [prompt: string] }>()
const expandedThoughts = reactive<Record<number, boolean>>({})
const copiedId = ref('')
let copiedTimer: ReturnType<typeof setTimeout> | null = null
const timeline = computed(() => groupThoughtMessages(props.messages))
function toggleThought(index: number) { expandedThoughts[index] = !expandedThoughts[index] }
function formatTime(at: number) { return at ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(at)) : '' }

async function copyMessage(item: ConversationMessage) {
  const text = displayMessageText(item)
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    copiedId.value = item.id || ''
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copiedId.value = '' }, 1600)
  } catch {
    copiedId.value = ''
  }
}
</script>

<style scoped>
.agent-message-list { display:flex;flex-direction:column;gap:10px;min-height:100%;padding:16px 14px 10px; }
.agent-empty { margin:auto 4px;max-width:460px;width:100%;text-align:center;color:var(--color-text-secondary); }.agent-empty-mark { display:grid;place-items:center;margin:0 auto 12px;width:46px;height:46px;overflow:hidden;border-radius:15px;background:linear-gradient(145deg,rgba(38,137,245,.28),rgba(154,75,232,.3));box-shadow:0 8px 30px rgba(77,62,172,.2); }.agent-empty-mark img { width:46px;height:46px;object-fit:contain; }.agent-empty strong { color:var(--color-text-primary);font-size:14px; }.agent-empty p { margin:6px auto 0;max-width:360px;font-size:12px;line-height:1.65; }
.agent-starters { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:14px;text-align:left; }.agent-starter { display:flex;flex-direction:column;gap:3px;padding:10px 11px;border:1px solid rgba(113,127,220,.24);border-radius:11px;background:#fff;color:var(--color-text-primary);cursor:pointer;transition:border-color .12s,transform .12s,box-shadow .12s; }.agent-starter:hover { border-color:rgba(113,127,220,.6);box-shadow:0 6px 18px rgba(77,62,172,.1);transform:translateY(-1px); }.agent-starter strong { font-size:12px; }.agent-starter small { color:var(--color-text-muted);font-size:10px;line-height:1.45; }
.timeline-item { display:flex;align-items:flex-start;gap:9px;max-width:100%; }
.timeline-item.has-report { width:100%; }
.message-card.has-report { flex:1 1 auto;width:calc(100% - 34px);max-width:calc(100% - 34px); }.timeline-item.user { flex-direction:row-reverse; }.timeline-item.user .message-card { background:rgba(82,99,205,.16);border-color:rgba(113,127,220,.35); }.timeline-rail { flex:0 0 26px;position:relative;display:flex;justify-content:center;padding-top:2px; }.timeline-rail::after { content:'';position:absolute;top:29px;bottom:-12px;width:1px;background:#e9edf5; }.timeline-dot { display:grid;place-items:center;width:25px;height:25px;overflow:hidden;border-radius:9px;background:#3b3f60;color:#e7e8f2;font-size:10px;font-weight:700; }.timeline-dot img { width:25px;height:25px;object-fit:contain; }.assistant .timeline-dot { background:linear-gradient(145deg,#287de0,#8052d8);color:#fff;font-size:14px; }.message-card { min-width:0;max-width:calc(100% - 34px);padding:9px 11px;border:1px solid var(--color-border);border-radius:5px 12px 12px;background:#f7f9fd;overflow-wrap:anywhere; }.user .message-card { border-radius:12px 5px 12px 12px; }.message-head { display:flex;align-items:center;gap:7px;margin-bottom:4px;color:var(--color-text-secondary);font-size:11px; }.message-head time { margin-left:auto;color:var(--color-text-muted);font-size:10px;font-weight:400; }.message-copy { border:1px solid rgba(130,119,201,.28);border-radius:5px;padding:1px 6px;background:#fff;color:#5b6472;font-size:9px;cursor:pointer; }.message-copy:hover { border-color:rgba(130,119,201,.6);color:#3f3a8f; }.message-text { white-space:pre-wrap;color:var(--color-text-primary);font-size:13px;line-height:1.6; }.message-rich { color:var(--color-text-primary);font-size:13px;line-height:1.65; }
.message-rich :deep(p) { margin:0 0 6px; }.message-rich :deep(p:last-child) { margin-bottom:0; }.message-rich :deep(strong) { color:#2f2a63; }.message-rich :deep(ul),.message-rich :deep(ol) { margin:2px 0 6px;padding-left:18px; }.message-rich :deep(li) { margin:2px 0; }.message-rich :deep(code) { padding:1px 4px;border-radius:4px;background:rgba(113,127,220,.12);color:#4c3fb5;font-family:Consolas,monospace;font-size:12px; }.message-rich :deep(.md-heading) { margin:4px 0 5px;color:#2f2a63;font-size:13.5px;font-weight:800; }.message-rich :deep(.md-gap) { height:4px; }
.message-meta { margin-top:5px;color:var(--color-text-muted);font-size:10px;letter-spacing:.02em; }
.timeline-item.success .message-card { border-color:rgba(91,195,149,.34); }.timeline-item.danger .message-card { border-color:rgba(224,116,116,.42);background:rgba(164,65,65,.08); }.timeline-item.pending .message-card { border-color:rgba(224,184,88,.42);background:rgba(171,129,40,.08); }
.thought-group { margin:1px 0 2px 35px;border:1px dashed rgba(150,136,255,.3);border-radius:10px;background:rgba(150,136,255,.04); }.thought-toggle { display:flex;align-items:center;gap:8px;width:100%;padding:7px 9px;border:0;background:transparent;color:var(--color-text-secondary);text-align:left;cursor:pointer; }.thought-toggle strong { display:block;color:#5b3df5;font-size:11px; }.thought-toggle small { display:block;margin-top:2px;color:var(--color-text-muted);font-size:10px; }.thought-toggle .chevron { margin-left:auto;color:#5b3df5;font-size:14px; }.thought-group .timeline-dot { background:rgba(150,136,255,.15);color:#4c1d95;font-size:13px; }.thought-items { padding:0 10px 8px 42px; }.thought-item { margin:5px 0;color:var(--color-text-muted);font-size:11px;line-height:1.55; }
.running-card { display:flex;align-items:center;gap:9px;margin:3px 0 0 35px;padding:8px 10px;border:1px solid rgba(126,110,226,.28);border-radius:9px;background:rgba(126,110,226,.07);color:var(--color-text-secondary); }.running-card strong { display:block;color:#5b3df5;font-size:11px; }.running-card small { display:block;margin-top:2px;color:var(--color-text-muted);font-size:9px; }.running-icon { display:flex;align-items:center;gap:3px; }.running-icon i { width:4px;height:4px;border-radius:50%;background:#9688ff;animation:dot 1s infinite alternate; }.running-icon i:nth-child(2) { animation-delay:.2s }.running-icon i:nth-child(3) { animation-delay:.4s } @keyframes dot { to { opacity:.3;transform:translateY(-3px) } }
@media(max-width:520px){.agent-starters{grid-template-columns:1fr}}
</style>

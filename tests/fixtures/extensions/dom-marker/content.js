document.documentElement.setAttribute('data-shopilot-fixture', '1')

// 验收探针：证明 chrome.storage.local 按店铺 Session 隔离。
// 页面主世界通过自定义 DOM 事件驱动，content script 在隔离世界读写 storage。
const STORAGE_PROBE_KEY = 'shopilotAcceptanceProbe'
function paintStorageProbe(value) {
  document.documentElement.setAttribute('data-shopilot-storage', value ? String(value) : 'empty')
}
chrome.storage.local.get(STORAGE_PROBE_KEY)
  .then(result => paintStorageProbe(result ? result[STORAGE_PROBE_KEY] : null))
  .catch(() => paintStorageProbe(null))
document.addEventListener('shopilot-fixture-storage-set', () => {
  const value = `probe-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  chrome.storage.local.set({ [STORAGE_PROBE_KEY]: value })
    .then(() => paintStorageProbe(value))
    .catch(() => paintStorageProbe(null))
})
document.addEventListener('shopilot-fixture-storage-get', () => {
  chrome.storage.local.get(STORAGE_PROBE_KEY)
    .then(result => paintStorageProbe(result ? result[STORAGE_PROBE_KEY] : null))
    .catch(() => paintStorageProbe(null))
})

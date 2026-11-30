// 抖店达人邀约助手 - 后台 Service Worker（ShopPilot 兼容版）
// 职责:扩展图标徽标(今日邀约计数)。
// ShopPilot 安全边界禁用 chrome.debugger；可信输入改由内容脚本的 DOM 事件兜底，
// 这里对旧消息显式返回失败，避免调用方等待超时。
const BADGE_KEY = 'dy_daily';

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function updateBadge() {
  try {
    const o = await chrome.storage.local.get(BADGE_KEY);
    const daily = o[BADGE_KEY] || {};
    const count = daily.date === todayStr() ? daily.count || 0 : 0;
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#e02020' });
  } catch (e) {
    // 徽标失败不影响主流程
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'DY_BADGE_REFRESH') {
    updateBadge().finally(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg && msg.type === 'DY_BRIDGE_FALLBACK') {
    const tabId = sender.tab && sender.tab.id;
    if (!tabId) { sendResponse({ ok: false, error: 'no tab' }); return false; }
    (async () => {
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: ['content/bridge.js'], world: 'MAIN' });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e.message || e) });
      }
    })();
    return true;
  }
  if (msg && (msg.type === 'DY_TRUSTED_TYPE' || msg.type === 'DY_TRUSTED_CLICK' || msg.type === 'DY_TRUSTED_SCROLL')) {
    // ShopPilot 兼容版不加载 debugger；内容脚本会立即改用 DOM 事件兜底。
    sendResponse({ ok: false, error: 'debugger-disabled' });
    return false;
  }
  return false;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[BADGE_KEY]) updateBadge();
});

chrome.runtime.onInstalled.addListener(() => updateBadge());
chrome.runtime.onStartup.addListener(() => updateBadge());
updateBadge();

// ShopPilot 兼容层：把 MAIN 世界桥接脚本注入页面。
// 原版使用 content_scripts.world = "MAIN"；ShopPilot 为保护指纹注入明确拒绝 MAIN world。
// 首选 <script src=chrome-extension://...>；页面 CSP 阻止时退回 chrome.scripting.executeScript(world:"MAIN")。
(() => {
  if (window.__DY_BRIDGE_LOADER_INSTALLED__) return;
  window.__DY_BRIDGE_LOADER_INSTALLED__ = true;

  const injectViaScripting = () => {
    try {
      chrome.runtime.sendMessage({ type: 'DY_BRIDGE_FALLBACK' }, res => {
        if (!res || !res.ok) {
          try { console.warn('[达人邀约助手] bridge.js 注入失败：', (res && res.error) || 'scripting 不可用'); } catch (e) { /* ignore */ }
        }
      });
    } catch (e) {
      try { console.warn('[达人邀约助手] bridge.js 注入失败：', String(e.message || e)); } catch (e2) { /* ignore */ }
    }
  };

  const url = chrome.runtime.getURL('content/bridge.js');
  const script = document.createElement('script');
  let loaded = false;
  script.src = url;
  script.async = false;
  script.onload = () => { loaded = true; script.remove(); };
  script.onerror = () => { script.remove(); injectViaScripting(); };
  (document.head || document.documentElement).appendChild(script);
  // 有些页面会静默拦截扩展资源脚本（不触发 onerror）；超时后走 scripting 兜底。
  setTimeout(() => { if (!loaded) injectViaScripting(); }, 1500);
})();

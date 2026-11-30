// 抖店达人邀约助手 - popup
const SQUARE_URL = 'https://buyin.jinritemai.com/dashboard/servicehall/daren-square';

function todayStr() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function render() {
  const o = await chrome.storage.local.get(['dy_daily', 'dy_settings']);
  const daily = o.dy_daily || {};
  const count = daily.date === todayStr() ? daily.count || 0 : 0;
  const limit = (o.dy_settings && o.dy_settings.dailyLimit) || 300;
  document.getElementById('today').textContent = count;
  document.getElementById('limit').textContent = limit;
}

document.getElementById('openSquare').addEventListener('click', async () => {
  // 优先激活用户最近访问过的平台广场(抖音/快手),都没有则打开抖音广场
  const [dyTabs, ksTabs] = await Promise.all([
    chrome.tabs.query({ url: 'https://buyin.jinritemai.com/*' }),
    chrome.tabs.query({ url: 'https://*.kwaixiaodian.com/*' })
  ]);
  const dyTarget = dyTabs.find(t => t.url && t.url.includes('daren-square'));
  const ksTarget = ksTabs.find(t => t.url && /daren-square|daren-match/.test(t.url));
  let target = null;
  if (dyTarget && ksTarget) {
    target = (ksTarget.lastAccessed || 0) > (dyTarget.lastAccessed || 0) ? ksTarget : dyTarget;
  } else {
    target = dyTarget || ksTarget;
  }
  if (target) {
    await chrome.tabs.update(target.id, { active: true });
    await chrome.tabs.reload(target.id);
  } else {
    await chrome.tabs.create({ url: SQUARE_URL });
  }
  window.close();
});

document.getElementById('reset').addEventListener('click', async () => {
  await chrome.storage.local.set({ dy_daily: { date: todayStr(), count: 0 } });
  render();
});

render();
try {
  document.getElementById('ver').textContent = 'v' + chrome.runtime.getManifest().version;
} catch (e) { /* ignore */ }

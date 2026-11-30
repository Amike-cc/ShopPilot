// 抖店达人邀约助手 - 存储(chrome.storage.local)
window.DY = window.DY || {};

(() => {
  const K_SETTINGS = 'dy_settings';
  const K_INVITED = 'dy_invited';
  const K_DAILY = 'dy_daily';
  const K_RUNNING = 'dy_running';
  const K_BLOCKED = 'dy_blocked';
  const K_PEER = 'dy_peer_authors';
  const K_PEER_QUEUE = 'dy_peer_queues';
  const K_PEER_FLOW = 'dy_peer_flow';
  const K_PEER_SKIP = 'dy_peer_skip';
  const K_PEER_LOG = 'dy_peer_log';
  const K_PEER_LAST_SHOP = 'dy_peer_last_shop';
  const INVITED_MAX = 10000;
  const BLOCKED_MAX = 3000;
  const PEER_MAX = 5000;

  function todayStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  const DEFAULT_SETTINGS = Object.assign({}, (DY.config && DY.config.defaults) || {}, {
    panelVisible: true
  });

  async function get(key, fallback) {
    const o = await chrome.storage.local.get(key);
    return o[key] !== undefined ? o[key] : fallback;
  }

  // 设置写入串行化:面板(防抖)/引擎/IM 面板可能并发保存不同字段,
  // 读-改-写若并发会互相覆盖导致设置丢失,这里用 Promise 队列保证顺序
  let settingsQueue = Promise.resolve();

  DY.store = {
    todayStr,

    async getSettings() {
      const s = await get(K_SETTINGS, {});
      return Object.assign({}, DEFAULT_SETTINGS, s);
    },
    saveSettings(patch) {
      const run = async () => {
        const cur = await DY.store.getSettings();
        const next = Object.assign({}, cur, patch);
        await chrome.storage.local.set({ [K_SETTINGS]: next });
        return next;
      };
      settingsQueue = settingsQueue.then(run, run);
      return settingsQueue;
    },

    // 邀约记录:{ uid: {n:昵称, d:日期, ts, msg} }
    async getInvited() {
      return await get(K_INVITED, {});
    },
    async isInvited(uid) {
      const m = await DY.store.getInvited();
      return !!m[uid];
    },
    async markInvited(entries) {
      // entries: [{uid, nickname, msg}]
      const m = await DY.store.getInvited();
      const d = todayStr();
      const now = Date.now();
      for (const e of entries || []) {
        m[e.uid] = { n: e.nickname || '', d, ts: now, msg: (e.msg || '').slice(0, 200) };
      }
      // 容量裁剪:超过上限时按时间删除最旧记录
      const keys = Object.keys(m);
      if (keys.length > INVITED_MAX) {
        keys.sort((a, b) => (m[a].ts || 0) - (m[b].ts || 0));
        const drop = keys.slice(0, keys.length - INVITED_MAX);
        for (const k of drop) delete m[k];
      }
      await chrome.storage.local.set({ [K_INVITED]: m });
    },
    async clearInvited() {
      await chrome.storage.local.set({ [K_INVITED]: {} });
    },

    // 今日计数
    async todayCount() {
      const o = await get(K_DAILY, {});
      return o.date === todayStr() ? o.count || 0 : 0;
    },
    async incrToday(n) {
      const o = await get(K_DAILY, {});
      const base = o.date === todayStr() ? o.count || 0 : 0;
      const next = { date: todayStr(), count: base + (n || 0) };
      await chrome.storage.local.set({ [K_DAILY]: next });
      try { chrome.runtime.sendMessage({ type: 'DY_BADGE_REFRESH' }); } catch (e) { /* ignore */ }
      return next.count;
    },
    async resetToday() {
      await chrome.storage.local.set({ [K_DAILY]: { date: todayStr(), count: 0 } });
      try { chrome.runtime.sendMessage({ type: 'DY_BADGE_REFRESH' }); } catch (e) { /* ignore */ }
      return 0;
    },

    // 运行标记(页面跳转/刷新后自动恢复任务)
    async getRunning() {
      const o = await get(K_RUNNING, null);
      return !!(o && o.on);
    },
    async setRunning(on) {
      await chrome.storage.local.set({ [K_RUNNING]: { on: !!on, ts: Date.now() } });
    },

    // 7天规则黑名单(本会话+跨页面跳转持久;按时间过期7天)
    async getBlocked() {
      return await get(K_BLOCKED, {});
    },
    async addBlocked(uids) {
      if (!uids || !uids.length) return;
      const m = await get(K_BLOCKED, {});
      const now = Date.now();
      for (const uid of uids) m[uid] = now;
      // 裁剪:超过上限或过期(7天)的条目删除
      const keys = Object.keys(m);
      for (const k of keys) {
        if (now - (m[k] || 0) > 7 * 24 * 3600 * 1000) delete m[k];
      }
      const rest = Object.keys(m);
      if (rest.length > BLOCKED_MAX) {
        rest.sort((a, b) => (m[a] || 0) - (m[b] || 0));
        for (const k of rest.slice(0, rest.length - BLOCKED_MAX)) delete m[k];
      }
      await chrome.storage.local.set({ [K_BLOCKED]: m });
    },

    // 同行合作达人池:{ secId: {n:昵称, fans, lv, cates, ts} }
    async getPeerAuthors() {
      return await get(K_PEER, {});
    },
    // 按店铺保存「当前排序」的达人队列(按 page_no 顺序拼接:第一页在前,保证与页面排序一致)
    async getPeerQueue(shopId) {
      const q = await get(K_PEER_QUEUE, {});
      const rec = q[shopId];
      if (!rec) return [];
      if (Array.isArray(rec.ids)) return rec.ids; // 兼容旧结构
      const pages = rec.pages || {};
      const pageNos = Object.keys(pages).map(Number).sort((a, b) => a - b);
      const out = [];
      const seen = new Set();
      for (const p of pageNos) {
        for (const id of (pages[p] || [])) {
          if (seen.has(id)) continue;
          seen.add(id);
          out.push(id);
        }
      }
      return out;
    },
    async mergePeerAuthors(items, shopId, pageNo) {
      if (!items || !items.length) return 0;
      const m = await get(K_PEER, {});
      const now = Date.now();
      let added = 0;
      for (const it of items) {
        if (!it || !it.secId) continue;
        const prev = m[it.secId];
        if (!prev) added++;
        m[it.secId] = {
          n: it.nickname || (prev && prev.n) || '',
          fans: it.fans != null ? it.fans : (prev && prev.fans) || 0,
          lv: it.level != null ? it.level : (prev && prev.lv) || 0,
          cates: it.cates || (prev && prev.cates) || [],
          ts: now
        };
      }
      // 容量裁剪:超上限删除最旧
      const keys = Object.keys(m);
      if (keys.length > PEER_MAX) {
        keys.sort((a, b) => (m[a].ts || 0) - (m[b].ts || 0));
        for (const k of keys.slice(0, keys.length - PEER_MAX)) delete m[k];
      }
      // 队列:按 page_no 分页保存,拼接顺序=页面排序;同一页重新捕获(切换排序)则覆盖该页
      const qAll = await get(K_PEER_QUEUE, {});
      const rec = qAll[shopId] && qAll[shopId].pages ? qAll[shopId] : { pages: {} };
      const page = parseInt(pageNo || 1, 10) || 1;
      const newIds = items.map(x => x.secId).filter(Boolean);
      rec.pages[page] = newIds;
      rec.ts = now;
      qAll[shopId] = rec;
      await chrome.storage.local.set({ [K_PEER]: m, [K_PEER_QUEUE]: qAll });
      return added;
    },
    async clearPeerAuthors() {
      await chrome.storage.local.set({ [K_PEER]: {}, [K_PEER_QUEUE]: {} });
    },

    // 同行逐个邀约流程状态(跨页面导航持久化)
    async getPeerFlow() {
      return await get(K_PEER_FLOW, null);
    },
    async setPeerFlow(flow) {
      await chrome.storage.local.set({ [K_PEER_FLOW]: flow });
    },
    async clearPeerFlow() {
      await chrome.storage.local.remove(K_PEER_FLOW);
    },

    // 同行邀约跳过名单:{ids: {secId: ts}, names: {昵称: ts}}
    async getPeerSkip() {
      const m = await get(K_PEER_SKIP, {});
      return { ids: m.ids || {}, names: m.names || {} };
    },
    async addPeerSkip(entry) {
      const m = await get(K_PEER_SKIP, {});
      m.ids = m.ids || {};
      m.names = m.names || {};
      const now = Date.now();
      for (const id of (entry && entry.ids) || []) if (id) m.ids[id] = now;
      for (const n of (entry && entry.names) || []) if (n) m.names[n] = now;
      await chrome.storage.local.set({ [K_PEER_SKIP]: m });
      return { ids: Object.keys(m.ids).length, names: Object.keys(m.names).length };
    },
    async removePeerSkip(entry) {
      const m = await get(K_PEER_SKIP, {});
      m.ids = m.ids || {};
      m.names = m.names || {};
      for (const id of (entry && entry.ids) || []) delete m.ids[id];
      for (const n of (entry && entry.names) || []) delete m.names[n];
      await chrome.storage.local.set({ [K_PEER_SKIP]: m });
      return { ids: Object.keys(m.ids).length, names: Object.keys(m.names).length };
    },
    async clearPeerSkip() {
      await chrome.storage.local.set({ [K_PEER_SKIP]: { ids: {}, names: {} } });
    },

    // 同行邀约运行日志:[{ts, type: ok/skip/fail/info, name, note}] 新→旧
    async getPeerLogs() {
      return await get(K_PEER_LOG, []);
    },
    async addPeerLog(entry) {
      const arr = await get(K_PEER_LOG, []);
      arr.unshift(Object.assign({ ts: Date.now() }, entry || {}));
      if (arr.length > 500) arr.length = 500;
      await chrome.storage.local.set({ [K_PEER_LOG]: arr });
      return arr.length;
    },
    async clearPeerLogs() {
      await chrome.storage.local.set({ [K_PEER_LOG]: [] });
    },

    // 上次的有效店铺ID(流程完成返回店铺页时URL可能带会话参数,用于兜底)
    async getPeerLastShop() {
      return await get(K_PEER_LAST_SHOP, '');
    },
    async setPeerLastShop(id) {
      if (!id) return;
      await chrome.storage.local.set({ [K_PEER_LAST_SHOP]: id });
    }
  };
})();

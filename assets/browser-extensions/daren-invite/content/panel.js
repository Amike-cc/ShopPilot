// 抖店达人邀约助手 - 浮动面板 UI
window.DY = window.DY || {};

(() => {
  const CFG = DY.config;

  // 仅在达人广场页面挂载
  if (!/daren-square/.test(location.pathname)) return;
  if (window.__DY_PANEL_MOUNTED__) return;
  window.__DY_PANEL_MOUNTED__ = true;

  const $ = sel => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const fmtTime = ts => {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ============ 构建 DOM ============
  const root = el('div', 'dy-panel');
  root.id = 'dy-invite-panel';
  root.innerHTML = `
    <div class="dy-head" id="dyHead">
      <span class="dy-head-title">🚀 达人邀约助手</span>
      <span class="dy-head-badge" id="dyTodayBadge">今日 0</span>
      <span class="dy-head-btn" id="dyCollapseBtn">—</span>
    </div>
    <div class="dy-body" id="dyBody">

      <div class="dy-status">
        <div class="dy-row"><span>状态</span><b id="dyState">待机</b></div>
        <div class="dy-row"><span>已捕获达人</span><b id="dyCaptured">0</b></div>
        <div class="dy-row"><span>符合条件候选</span><b id="dyCandidates">0</b></div>
        <div class="dy-row dy-quota" id="dyQuotaRow" style="display:none"><span>建联权益</span><b id="dyQuota"></b></div>
        <div class="dy-row"><span>本批统计</span><b id="dyStats">批次0 · 发送0</b></div>
      </div>

      <div class="dy-sec-title">筛选与节奏</div>
      <div class="dy-grid">
        <div class="dy-wide dy-lvrow"><span class="dy-lvlabel">达人等级</span><span id="dyLevelChips" class="dy-chips"></span><span class="dy-link" id="dyLvClear">清空</span></div>
        <label class="dy-wide">类目关键词(数据筛选)<input type="text" id="dyCate" placeholder="如:服饰内衣"></label>
        <label>粉丝数下限<input type="number" id="dyMinFans" placeholder="不限"></label>
        <label>粉丝数上限<input type="number" id="dyMaxFans" placeholder="不限"></label>
        <label>单批数量<input type="number" id="dyRowsPerBatch"></label>
        <label>每日上限<input type="number" id="dyDailyLimit"></label>
        <label>间隔(秒)<input type="number" id="dyMinInterval" style="width:52px">~<input type="number" id="dyMaxInterval" style="width:52px"></label>
        <label>每N批长歇<input type="number" id="dyRestEvery"></label>
        <label>长歇(秒)<input type="number" id="dyRestSec"></label>
        <label class="dy-wide dy-ks-only" style="display:none">发送方式(快手)<select id="dyKsSendMode"><option value="batch">批量邀约(一次一批,效率高)</option><option value="single">逐个快捷邀约(单发,颗粒度细)</option></select></label>
      </div>
      <label class="dy-check"><input type="checkbox" id="dyOnlyContact"> 勾选「有联系方式」标签的达人</label>

      <details class="dy-advanced">
        <summary>页面原生筛选（高级）</summary>
        <div class="dy-advanced-body dy-grid">
          <label class="dy-wide">主推类目(页面筛选)<select id="dyNativeCate"></select></label>
          <label class="dy-wide">达人类型(页面筛选)<select id="dyNativeType"></select></label>
        </div>
      </details>

      <div class="dy-sec-title dy-ks-only" style="display:none">带货描述(快手,≤500字)</div>
      <textarea id="dyKsDesc" rows="3" spellcheck="false" class="dy-ks-only" style="display:none"></textarea>
      <label class="dy-wide dy-dy-only">发送商品(抖音)<select id="dyProductMode"><option value="default">平台推荐商品(默认)</option><option value="all">全选可加商品</option><option value="names">指定商品名称</option></select></label>
      <label class="dy-wide dy-dy-only" id="dyProductNamesWrap" style="display:none">商品名称(逗号分隔,支持部分匹配)<input type="text" id="dyProductNames" placeholder="如:福字中国结挂饰,植绒小灯笼"></label>
      <label class="dy-wide dy-ks-only" style="display:none">发送商品(快手)<select id="dyKsProductMode"><option value="first">自动选第一个商品</option><option value="all">全选商品</option><option value="ids">指定商品ID</option></select></label>
      <label class="dy-wide dy-ks-only" id="dyKsIdsWrap" style="display:none">商品ID(多个用逗号分隔,需已开通分销)<input type="text" id="dyKsProductIds" placeholder="如:22700440170243,25596059662243"></label>

      <label class="dy-check"><input type="checkbox" id="dyHumanize"> 启用拟人节奏(随机间隔 + 偶发停顿,接近真人操作)</label>
      <details class="dy-advanced">
        <summary>拟人节奏参数（高级）</summary>
        <div class="dy-advanced-body dy-grid">
          <label class="dy-wide">操作间隔(秒)<input type="number" step="0.1" id="dyHumanMin" style="width:46px">~<input type="number" step="0.1" id="dyHumanMax" style="width:46px"></label>
          <label class="dy-wide">每N次停顿<input type="number" id="dyHumanPauseEvery" placeholder="0=不停" style="width:60px"></label>
          <label class="dy-wide">停顿时长(秒)<input type="number" step="0.5" id="dyHumanPauseMin" style="width:46px">~<input type="number" step="0.5" id="dyHumanPauseMax" style="width:46px"></label>
          <label class="dy-wide">IM回复等待(秒)<input type="number" step="0.5" id="dyImReplyMin" style="width:46px">~<input type="number" step="0.5" id="dyImReplyMax" style="width:46px"></label>
          <label class="dy-wide">商品发送间隔(秒)<input type="number" step="0.5" id="dyProdGapMin" style="width:46px">~<input type="number" step="0.5" id="dyProdGapMax" style="width:46px"></label>
        </div>
      </details>

      <div class="dy-btns">
        <button id="dyStart" class="dy-btn dy-primary">▶ 开始邀约</button>
        <button id="dyPause" class="dy-btn">⏸ 暂停</button>
        <button id="dyStop" class="dy-btn">⏹ 停止</button>
      </div>
      <button id="dyManualSend" class="dy-btn dy-warn" style="display:none">✉ 补全联系方式后继续发送</button>

      <details class="dy-advanced" id="dyRecordsSection">
        <summary>今日邀约记录 <span id="dyRecordCount">0</span></summary>
        <div class="dy-advanced-body">
          <div id="dyRecords" class="dy-records"></div>
          <div class="dy-mini-row">
            <span class="dy-link" id="dyExport">导出CSV</span>
            <span class="dy-link dy-danger" id="dyClear">清空邀约记录</span>
            <span class="dy-link" id="dyResetToday">今日计数清零</span>
          </div>
        </div>
      </details>

      <details class="dy-advanced">
        <summary>调试信息</summary>
        <div class="dy-advanced-body">
          <div class="dy-mini-row"><span class="dy-tip">最近接口</span></div>
          <div id="dyApiLog" class="dy-apilog"></div>
          <div class="dy-mini-row"><span class="dy-tip">运行日志</span><span class="dy-link" id="dyCopyDiag">复制诊断信息</span></div>
          <div id="dyLogs" class="dy-logs"></div>
        </div>
      </details>
    </div>
    <div class="dy-foot" title="ShopPilot 兼容模式：不使用 debugger；按钮无反应时请手动确认一次">数据仅存本地浏览器 · 遇验证码请人工处理 · 兼容模式 v1.7.2.8</div>
  `;
  document.documentElement.appendChild(root);

  // 拖拽
  (() => {
    const head = root.querySelector('#dyHead');
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    head.addEventListener('mousedown', e => {
      if (e.target.id === 'dyCollapseBtn') return;
      dragging = true;
      sx = e.clientX; sy = e.clientY;
      const r = root.getBoundingClientRect();
      ox = r.left; oy = r.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
      if (!dragging) return;
      const nx = Math.min(Math.max(0, ox + e.clientX - sx), Math.max(0, window.innerWidth - 60));
      const ny = Math.min(Math.max(0, oy + e.clientY - sy), Math.max(0, window.innerHeight - 44));
      root.style.left = nx + 'px';
      root.style.top = ny + 'px';
      root.style.right = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
  })();

  // 折叠
  const body = root.querySelector('#dyBody');
  const foot = root.querySelector('.dy-foot');
  root.querySelector('#dyCollapseBtn').addEventListener('click', () => {
    const collapsed = root.classList.toggle('dy-collapsed');
    body.style.display = collapsed ? 'none' : '';
    foot.style.display = collapsed ? 'none' : '';
    root.querySelector('#dyCollapseBtn').textContent = collapsed ? '□' : '—';
  });

  // ============ 状态渲染 ============
  const stateText = { idle: '待机', running: '执行中', paused: '已暂停', stopping: '停止中' };
  function refreshState() {
    const s = DY.engine.state;
    const reason = DY.engine.pauseReason || '';
    const manual = s === 'paused' && /人工确认|手动|请回到/.test(reason);
    root.querySelector('#dyState').textContent = manual
      ? `${stateText[s] || s} · 需人工确认`
      : (stateText[s] || s);
    root.querySelector('#dyState').className = s === 'running' ? 'dy-green' : (s === 'paused' ? 'dy-orange' : '');
    root.querySelector('#dyStart').disabled = s === 'running';
    root.querySelector('#dyStart').textContent = s === 'paused' ? '▶ 继续' : '▶ 开始邀约';
    root.querySelector('#dyPause').style.display = s === 'running' ? '' : 'none';
    root.querySelector('#dyStop').disabled = s === 'idle';
    const pr = root.querySelector('#dyState');
    pr.title = reason;
  }
  function refreshCounters() {
    const cands = DY.engine.candidates ? DY.engine.candidates().length : 0;
    root.querySelector('#dyCaptured').textContent = DY.data.count();
    root.querySelector('#dyCandidates').textContent = cands;
    root.querySelector('#dyStats').textContent = `批次${DY.engine.stats.batches} · 发送${DY.engine.stats.sent}`;
  }
  async function refreshToday() {
    const c = await DY.store.todayCount();
    // 与引擎 parseDailyLimit 同口径：0/空/非法显示 0（已达上限），只有从未配置时才显示默认值
    const rawLimit = DY.engine.settings && DY.engine.settings.dailyLimit;
    const parsedLimit = Number(rawLimit);
    const limit = rawLimit == null
      ? CFG.defaults.dailyLimit
      : (Number.isFinite(parsedLimit) ? Math.max(0, Math.floor(parsedLimit)) : 0);
    const badge = root.querySelector('#dyTodayBadge');
    if (badge) {
      badge.textContent = `今日 ${c}/${limit}`;
      badge.title = `今日已邀 ${c} / 每日上限 ${limit}`;
    }
  }
  function refreshQuota() {
    const row = root.querySelector('#dyQuotaRow');
    const val = root.querySelector('#dyQuota');
    const all = DY.data.quotaAll();
    if (!all.length) { row.style.display = 'none'; return; }
    row.style.display = '';
    val.innerHTML = '';
    for (const q of all) {
      const line = el('span', 'dy-quota-line' + (q.remaining <= 50 ? ' dy-warn-text' : ''));
      line.textContent = `${q.bucket} 剩 ${q.remaining}(${q.used}/${q.total})`;
      line.title = q.text;
      val.appendChild(line);
    }
  }
  async function refreshRecords() {
    const m = await DY.store.getInvited();
    const today = DY.store.todayStr();
    const all = Object.entries(m)
      .filter(([, v]) => v && v.d === today)
      .sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));
    const list = all.slice(0, 30);
    const count = root.querySelector('#dyRecordCount');
    if (count) count.textContent = String(all.length);
    const section = root.querySelector('#dyRecordsSection');
    if (section) {
      if (all.length > 0 && (section.dataset.lastCount === undefined || section.dataset.lastCount === '0')) section.open = true;
      section.dataset.lastCount = String(all.length);
    }
    const box = root.querySelector('#dyRecords');
    if (!list.length) { box.innerHTML = ''; return; }
    box.innerHTML = list.map(([uid, v]) =>
      `<div class="dy-rec"><span class="dy-rec-name" title="${esc(uid)}">${esc(v.n || '未知')} </span><span class="dy-tip">${fmtTime(v.ts)}</span></div>`
    ).join('');
    if (all.length > 30) box.insertAdjacentHTML('beforeend', `<div class="dy-tip">...共 ${all.length} 条</div>`);
  }
  function refreshApiLog() {
    const box = root.querySelector('#dyApiLog');
    const items = DY.data.apiLog.slice(0, 8);
    box.innerHTML = items.map(a => `<div class="dy-api">${esc((a.url || '').replace(/^https?:\/\/[^/]+/, '').slice(0, 70))} <b>${esc(a.status || '')}</b></div>`).join('') || '<div class="dy-empty">暂无</div>';
  }
  const logs = [];
  function renderLogs() {
    const box = root.querySelector('#dyLogs');
    box.innerHTML = logs.slice(-50).map(l => `<div class="dy-log dy-log-${l.level}">[${fmtTime(l.ts)}] ${esc(l.text)}</div>`).join('');
    box.scrollTop = box.scrollHeight;
  }

  // ============ 事件绑定 ============
  DY.events.on('state', () => { refreshState(); refreshCounters(); });
  DY.events.on('data', () => { refreshCounters(); refreshQuota(); });
  DY.events.on('log', l => { logs.push(l); renderLogs(); });
  DY.events.on('sent', () => {
    refreshToday(); refreshRecords(); refreshCounters(); refreshQuota();
    // 发送后延迟拉取一次权益接口(平台计数更新后对齐)
    clearTimeout(window.__dyRightsTimer);
    window.__dyRightsTimer = setTimeout(() => DY.data.fetchRights(), 6000);
  });
  DY.events.on('manual-send-needed', () => {
    root.querySelector('#dyManualSend').style.display = '';
  });
  DY.events.on('manual-sent', () => {
    root.querySelector('#dyManualSend').style.display = 'none';
    refreshToday(); refreshRecords();
  });

  root.querySelector('#dyStart').addEventListener('click', async () => {
    await DY.engine.reloadSettings();
    DY.engine.start();
  });
  root.querySelector('#dyPause').addEventListener('click', () => DY.engine.pause());
  root.querySelector('#dyStop').addEventListener('click', () => DY.engine.stop());
  root.querySelector('#dyManualSend').addEventListener('click', () => DY.engine.completeManualSend());

  // 设置项
  const setBindings = [
    ['#dyCate', 'cateKeyword'],
    ['#dyMinFans', 'minFans'], ['#dyMaxFans', 'maxFans'],
    ['#dyRowsPerBatch', 'rowsPerBatch'], ['#dyDailyLimit', 'dailyLimit'],
    ['#dyMinInterval', 'minIntervalMs'], ['#dyMaxInterval', 'maxIntervalMs'],
    ['#dyRestEvery', 'restEveryBatches'], ['#dyRestSec', 'restSeconds'],
    ['#dyKsSendMode', 'ksSendMode'], ['#dyKsProductIds', 'ksProductIds'],
    ['#dyKsProductMode', 'ksProductMode'],
    ['#dyProductMode', 'dyProductMode'], ['#dyProductNames', 'dyProductNames'],
    ['#dyHumanMin', 'humanMinMs'], ['#dyHumanMax', 'humanMaxMs'],
    ['#dyHumanPauseEvery', 'humanPauseEvery'],
    ['#dyHumanPauseMin', 'humanPauseMinMs'], ['#dyHumanPauseMax', 'humanPauseMaxMs'],
    ['#dyImReplyMin', 'imReplyMinMs'], ['#dyImReplyMax', 'imReplyMaxMs'],
    ['#dyProdGapMin', 'prodGapMinMs'], ['#dyProdGapMax', 'prodGapMaxMs']
  ];

  // 填充下拉选项
  function fillSelect(id, options) {
    const sel = root.querySelector(id);
    sel.innerHTML = '';
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.v;
      opt.textContent = o.t;
      sel.appendChild(opt);
    }
    return sel;
  }
  function setupNativeSelects() {
    const N = CFG.native;
    fillSelect('#dyNativeCate', [{ v: '', t: '不限' }].concat(N.categories.filter(c => c !== '全部').map(c => ({ v: c, t: c }))));
    fillSelect('#dyNativeType', [{ v: '', t: '不改(用页面当前)' }].concat(N.types.map(t => ({ v: t, t }))));
    buildLevelChips();
  }

  // 等级多选 chips(同步 pending 状态,避免快速连点竞态;防抖持久化)
  let lvPending = null;
  let lvSaveTimer = null;
  function getLevels() {
    if (lvPending) return lvPending.slice();
    return (DY.engine.settings && Array.isArray(DY.engine.settings.levels)) ? DY.engine.settings.levels.map(Number) : [];
  }
  function renderLevelChips() {
    const cur = getLevels();
    const box = root.querySelector('#dyLevelChips');
    box.innerHTML = '';
    for (let i = 0; i <= CFG.native.maxLevel; i++) {
      const chip = el('span', 'dy-chip' + (cur.includes(i) ? ' on' : ''), 'LV' + i);
      chip.dataset.lv = i;
      box.appendChild(chip);
    }
    if (!cur.length) box.appendChild(el('span', 'dy-tip', ' 不限'));
  }
  function buildLevelChips() { renderLevelChips(); }
  function scheduleLevelSave() {
    clearTimeout(lvSaveTimer);
    lvSaveTimer = setTimeout(async () => {
      const lv = lvPending ? lvPending.slice() : [];
      await DY.store.saveSettings({ levels: lv });
      await DY.engine.reloadSettings();
      lvPending = null;
      renderLevelChips();
      DY.events.emit('data', { count: DY.data.count() });
    }, 250);
  }
  function bindLevelChips() {
    root.querySelector('#dyLevelChips').addEventListener('click', e => {
      const chip = e.target.closest('.dy-chip');
      if (!chip) return;
      const lv = parseInt(chip.dataset.lv, 10);
      const cur = getLevels();
      const idx = cur.indexOf(lv);
      if (idx >= 0) cur.splice(idx, 1); else cur.push(lv);
      cur.sort((a, b) => a - b);
      lvPending = cur;
      renderLevelChips();
      scheduleLevelSave();
    });
    root.querySelector('#dyLvClear').addEventListener('click', () => {
      lvPending = [];
      renderLevelChips();
      scheduleLevelSave();
    });
  }
  function bindNativeSelects() {
    // 主推类目 = 驱动页面搜索框(服务端过滤) + 数据侧精确匹配双保险
    root.querySelector('#dyNativeCate').addEventListener('change', async e => {
      const v = e.target.value;
      await DY.store.saveSettings({ nativeCate: v });
      await DY.engine.reloadSettings();
      const res = await DY.engine.applyNativeFilters({ cate: v });
      if (res.cate === false) {
        alert('未找到页面搜索框,已回退为数据侧精确筛选(效果依赖推荐流中该类目的数量)');
      }
      DY.events.emit('data', { count: DY.data.count() });
    });
    // 达人类型 = 页面子标签筛选(服务端过滤)
    root.querySelector('#dyNativeType').addEventListener('change', async e => {
      const v = e.target.value;
      await DY.store.saveSettings({ nativeType: v });
      await DY.engine.reloadSettings();
      const res = await DY.engine.applyNativeFilters({ type: v });
      if (res.type === false) alert('未在页面找到「' + v + '」标签,请确认页面可见');
    });
  }
  // 发送商品模式:仅「指定商品ID」时显示ID输入框(面板级,供初始化/storage同步共用)
  function syncProductModeUI() {
    const sel = root.querySelector('#dyKsProductMode');
    const wrap = root.querySelector('#dyKsIdsWrap');
    if (sel && wrap) wrap.style.display = sel.value === 'ids' ? '' : 'none';
    const dsel = root.querySelector('#dyProductMode');
    const dwrap = root.querySelector('#dyProductNamesWrap');
    if (dsel && dwrap) dwrap.style.display = dsel.value === 'names' ? '' : 'none';
  }
  function bindSettings() {
    let timer = null;
    const pendingSels = new Set(); // 防抖窗口内改动过的字段(快速连改多个字段时全部保存)
    // patch 语义:只写真正变化的字段,避免其他输入框的旧值覆盖外部(引擎/API)刚写入的设置
    const save = (changedSel) => {
      if (changedSel) pendingSels.add(changedSel);
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const selSet = new Set(pendingSels);
        pendingSels.clear();
        const patch = {};
        for (const [sel, key] of setBindings) {
          if (selSet.size && !selSet.has(sel)) continue;
          const node = root.querySelector(sel);
          if (!node) continue;
          let v = node.value;
          if (key.endsWith('Ms') && v !== '') v = Math.round(parseFloat(v) * 1000);
          else if (['rowsPerBatch', 'dailyLimit', 'restEveryBatches', 'restSeconds', 'humanPauseEvery'].includes(key) && v !== '') v = parseInt(v, 10) || 0;
          patch[key] = v;
        }
        if (selSet.has('#dyOnlyContact')) patch.onlyWithContact = root.querySelector('#dyOnlyContact').checked;
        if (selSet.has('#dyHumanize')) patch.humanize = root.querySelector('#dyHumanize').checked;
        await DY.store.saveSettings(patch);
        await DY.engine.reloadSettings();
        refreshToday();
        // 设置落库并重载后必须立刻刷新候选数：否则 storage.onChanged 会先用旧设置
        // 刷一次计数，界面停在“上一次筛选”的结果（实测 onlyContact/粉丝数会差一步）。
        DY.events.emit('data', { count: DY.data.count() });
      }, 400);
    };
    for (const [sel] of setBindings) root.querySelector(sel).addEventListener('input', () => save(sel));
    root.querySelector('#dyOnlyContact').addEventListener('change', () => save('#dyOnlyContact'));
    root.querySelector('#dyHumanize').addEventListener('change', () => save('#dyHumanize'));
    // 外部修改设置(引擎/另一页面)时同步到面板输入框(未聚焦的才同步,避免打架)
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.dy_settings) return;
      const next = changes.dy_settings.newValue || {};
      for (const [sel, key] of setBindings) {
        const node = root.querySelector(sel);
        if (!node || next[key] === undefined) continue;
        // 防抖窗口内还没落库的本地点击/输入优先：否则上一次 save 的回声会把刚清空的
        // 关键词/刚改的粉丝数写回去（实测清空关键词后又被旧值覆盖）。
        if (pendingSels.has(sel)) continue;
        if (document.activeElement === node) continue;
        let v = next[key];
        if (key.endsWith('Ms') && v !== '' && v != null) v = (v / 1000).toFixed(v < 1000 ? 1 : 0);
        if (String(node.value) !== String(v)) node.value = v;
      }
      const oc = root.querySelector('#dyOnlyContact');
      if (oc && next.onlyWithContact !== undefined && !pendingSels.has('#dyOnlyContact') && document.activeElement !== oc) oc.checked = next.onlyWithContact !== false;
      const hz = root.querySelector('#dyHumanize');
      if (hz && next.humanize !== undefined && !pendingSels.has('#dyHumanize') && document.activeElement !== hz) hz.checked = next.humanize !== false;
      // 外部修改后同步拟人节奏配置到引擎；等重载完成再刷新，避免旧 settings 抢先算候选数。
      void DY.engine.reloadSettings()
        .then(() => DY.events.emit('data', { count: DY.data.count() }))
        .catch(() => {})
      syncProductModeUI();
    });
  }

  // 记录操作
  root.querySelector('#dyClear').addEventListener('click', async () => {
    if (!confirm('确定清空全部邀约记录(去重也会失效)?')) return;
    await DY.store.clearInvited();
    await DY.engine.reloadInvited();
    refreshRecords();
  });
  root.querySelector('#dyResetToday').addEventListener('click', async () => {
    if (!confirm('确定将今日计数清零?')) return;
    await DY.store.resetToday();
    refreshToday();
  });
  root.querySelector('#dyExport').addEventListener('click', async () => {
    const m = await DY.store.getInvited();
    const today = DY.store.todayStr();
    const rows = [['达人昵称', '达人UID', '粉丝数', '类目', '城市', '合作等级', '邀约日期', '使用话术']];
    for (const [uid, v] of Object.entries(m)) {
      if (!v || v.d !== today) continue;
      // 同行邀约记录:从同行达人池补全数据
      const peer = uid.indexOf('peer:') === 0 && DY.data.peerAuthors ? DY.data.peerAuthors.get(uid.slice(5)) : null;
      const it = DY.data.items.get(uid) || {};
      rows.push([
        v.n || '',
        uid,
        it.fans || (peer && peer.fans) || '',
        (it.cates && it.cates.length ? it.cates : (peer && peer.cates) || []).join('/'),
        it.city || '',
        it.cooperation || '',
        v.d,
        v.msg || ''
      ]);
    }
    const csv = '\uFEFF' + rows.map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `达人邀约记录_${today}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });
  root.querySelector('#dyCopyDiag').addEventListener('click', () => {
    const diag = {
      url: location.href,
      captured: DY.data.count(),
      hasMore: DY.data.hasMore,
      state: DY.engine.state,
      pauseReason: DY.engine.pauseReason,
      stats: DY.engine.stats,
      apis: DY.data.apiLog.slice(0, 10),
      logs: logs.slice(-30)
    };
    navigator.clipboard.writeText(JSON.stringify(diag, null, 2)).then(() => {
      root.querySelector('#dyCopyDiag').textContent = '已复制✓';
      setTimeout(() => { root.querySelector('#dyCopyDiag').textContent = '复制诊断信息'; }, 1500);
    });
  });

  // ============ 初始化 ============
  setupNativeSelects();
  bindNativeSelects();
  bindLevelChips();
  bindSettings();
  (async () => {
    const s = await DY.store.getSettings();
    const map = {
      '#dyCate': 'cateKeyword',
      '#dyMinFans': 'minFans', '#dyMaxFans': 'maxFans',
      '#dyRowsPerBatch': 'rowsPerBatch', '#dyDailyLimit': 'dailyLimit',
      '#dyRestEvery': 'restEveryBatches', '#dyRestSec': 'restSeconds',
      '#dyNativeCate': 'nativeCate', '#dyNativeType': 'nativeType',
      '#dyKsSendMode': 'ksSendMode', '#dyKsProductIds': 'ksProductIds',
      '#dyKsProductMode': 'ksProductMode',
      '#dyProductMode': 'dyProductMode', '#dyProductNames': 'dyProductNames'
    };
    for (const [sel, key] of Object.entries(map)) {
      const node = root.querySelector(sel);
      if (node && s[key] !== undefined && s[key] !== '') node.value = s[key];
    }
    root.querySelector('#dyMinInterval').value = Math.round((s.minIntervalMs || 5000) / 1000);
    root.querySelector('#dyMaxInterval').value = Math.round((s.maxIntervalMs || 10000) / 1000);
    root.querySelector('#dyOnlyContact').checked = s.onlyWithContact !== false;
    // 拟人节奏(秒→展示,保留一位小数)
    const secVal = ms => (ms / 1000).toFixed(ms < 1000 ? 1 : 0);
    const setSecPair = (a, b, min, max) => {
      const na = root.querySelector(a), nb = root.querySelector(b);
      if (na) na.value = secVal(min);
      if (nb) nb.value = secVal(max);
    };
    setSecPair('#dyHumanMin', '#dyHumanMax', s.humanMinMs != null ? s.humanMinMs : 250, s.humanMaxMs != null ? s.humanMaxMs : 800);
    const pe = root.querySelector('#dyHumanPauseEvery');
    if (pe) pe.value = s.humanPauseEvery != null ? s.humanPauseEvery : 8;
    setSecPair('#dyHumanPauseMin', '#dyHumanPauseMax', s.humanPauseMinMs != null ? s.humanPauseMinMs : 2000, s.humanPauseMaxMs != null ? s.humanPauseMaxMs : 6000);
    setSecPair('#dyImReplyMin', '#dyImReplyMax', s.imReplyMinMs != null ? s.imReplyMinMs : 4000, s.imReplyMaxMs != null ? s.imReplyMaxMs : 10000);
    setSecPair('#dyProdGapMin', '#dyProdGapMax', s.prodGapMinMs != null ? s.prodGapMinMs : 3000, s.prodGapMaxMs != null ? s.prodGapMaxMs : 8000);
    const hzInit = root.querySelector('#dyHumanize');
    if (hzInit) hzInit.checked = s.humanize !== false;
    DY.engine.settings = s;
    buildLevelChips();
    refreshState();
    // 快手平台:隐藏抖音专属筛选控件(类目/类型),等级chips保留(快手L0~L7数据侧过滤),显示带货描述模板
    if (DY.config.platform === 'kuaishou') {
      const hide = el => { if (el) el.style.display = 'none'; };
      const nc = document.getElementById('dyNativeCate');
      if (nc) hide(nc.closest('label'));
      const nt = document.getElementById('dyNativeType');
      if (nt) hide(nt.closest('label'));
      hide(document.querySelector('label.dy-check')); // 「有联系方式」仅抖音有此标签
      document.querySelectorAll('.dy-dy-only').forEach(e => { e.style.display = 'none'; }); // 抖音专属项(指定商品ID)
      const lvLabel = document.querySelector('.dy-lvlabel');
      if (lvLabel) lvLabel.textContent = '达人等级(快手)';
      const t = document.querySelector('.dy-head-title');
      if (t) t.textContent = '🚀 快手达人邀约助手';
      document.querySelectorAll('.dy-ks-only').forEach(e => { e.style.display = ''; });
      const ksBox = document.getElementById('dyKsDesc');
      ksBox.value = s.ksDesc || '';
      ksBox.addEventListener('change', async () => {
        await DY.store.saveSettings({ ksDesc: ksBox.value.trim().slice(0, 500) });
        await DY.engine.reloadSettings();
      });
      // 发送商品模式:仅「指定商品ID」时显示ID输入框
      const pmSel = document.getElementById('dyKsProductMode');
      if (pmSel) pmSel.addEventListener('change', syncProductModeUI);
      syncProductModeUI();
    } else {
      // 抖音:发送商品模式切换监听(指定商品名称时显示名称输入框)
      const dmSel = document.getElementById('dyProductMode');
      if (dmSel) dmSel.addEventListener('change', syncProductModeUI);
      syncProductModeUI();
    }
    // 建联权益:立即拉取 + 每分钟自动刷新(全档位)
    DY.data.fetchRights();
    setInterval(() => DY.data.fetchRights(), 60000);
    refreshCounters();
    refreshToday();
    refreshRecords();
    refreshQuota();
  })();

  // 定时兜底刷新(捕获数等)
  setInterval(() => { refreshCounters(); refreshApiLog(); }, 2000);
})();

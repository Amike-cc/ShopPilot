// 抖店达人邀约助手 - 数据存储与批量邀约执行引擎
window.DY = window.DY || {};

(() => {
  const CFG = DY.config;
  const sleepRaw = ms => new Promise(r => setTimeout(r, ms));

  // ---- 拟人化节奏(风控):随机间隔 + 偶发停顿,所有自动操作共用 ----
  const human = {
    cfg: {
      enabled: true,
      minMs: 250, maxMs: 800,
      pauseEvery: 8, pauseMinMs: 2000, pauseMaxMs: 6000,
      imReplyMinMs: 4000, imReplyMaxMs: 10000,
      prodGapMinMs: 3000, prodGapMaxMs: 8000
    },
    count: 0,
    apply(s) {
      if (!s) return;
      const c = human.cfg;
      c.enabled = s.humanize !== false;
      const n = (v, d) => { const x = parseInt(v, 10); return isNaN(x) ? d : x; };
      c.minMs = n(s.humanMinMs, c.minMs);
      c.maxMs = Math.max(c.minMs, n(s.humanMaxMs, c.maxMs));
      c.pauseEvery = n(s.humanPauseEvery, c.pauseEvery);
      c.pauseMinMs = n(s.humanPauseMinMs, c.pauseMinMs);
      c.pauseMaxMs = Math.max(c.pauseMinMs, n(s.humanPauseMaxMs, c.pauseMaxMs));
      c.imReplyMinMs = n(s.imReplyMinMs, c.imReplyMinMs);
      c.imReplyMaxMs = Math.max(c.imReplyMinMs, n(s.imReplyMaxMs, c.imReplyMaxMs));
      c.prodGapMinMs = n(s.prodGapMinMs, c.prodGapMinMs);
      c.prodGapMaxMs = Math.max(c.prodGapMinMs, n(s.prodGapMaxMs, c.prodGapMaxMs));
    },
    // 引擎上下文:走 engine.pSleep(尊重暂停/停止)
    async tickEngine() {
      const c = human.cfg;
      if (!c.enabled) { await engine.pSleep(120); return; }
      await engine.pSleep(rand(c.minMs, c.maxMs));
      human.count++;
      if (c.pauseEvery > 0 && human.count % c.pauseEvery === 0) {
        const p = rand(c.pauseMinMs, c.pauseMaxMs);
        log(`拟人节奏:停顿 ${(p / 1000).toFixed(1)} 秒`, 'info');
        await engine.pSleep(p);
      }
    },
    // IM 上下文:普通 sleep
    async tick() {
      const c = human.cfg;
      if (!c.enabled) { await sleepRaw(120); return; }
      await sleepRaw(rand(c.minMs, c.maxMs));
      human.count++;
      if (c.pauseEvery > 0 && human.count % c.pauseEvery === 0) {
        await sleepRaw(rand(c.pauseMinMs, c.pauseMaxMs));
      }
    },
    // IM 回复前的阅读/思考延迟
    async replyDelay() {
      const c = human.cfg;
      if (!c.enabled) return;
      const ms = rand(c.imReplyMinMs, c.imReplyMaxMs);
      try { imSetStatus(`拟人节奏:${Math.round(ms / 1000)} 秒后回复…`); } catch (e) { /* ignore */ }
      await sleepRaw(ms);
    },
    // IM 商品之间的间隔
    async productGap() {
      const c = human.cfg;
      await sleepRaw(c.enabled ? rand(c.prodGapMinMs, c.prodGapMaxMs) : 1200);
    },
    // 同行流程:点击/发送/翻页前的思考停顿(与全局拟人节奏共用计数,会触发偶发长停顿)
    async think(minMs, maxMs) {
      const c = human.cfg;
      if (!c.enabled) { await sleepRaw(300); return; }
      await sleepRaw(rand(minMs || 800, maxMs || 2000));
      human.count++;
      if (c.pauseEvery > 0 && human.count % c.pauseEvery === 0) {
        await sleepRaw(rand(c.pauseMinMs, c.pauseMaxMs));
      }
    },
    // 同行流程:浏览达人主页的随机停留
    async readProfile() {
      const c = human.cfg;
      await sleepRaw(c.enabled ? rand(1200, 3200) : 500);
    }
  };
  DY.human = human;

  // ============ 事件 ============
  const listeners = {};
  DY.events = {
    on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    emit(type, payload) { (listeners[type] || []).forEach(fn => { try { fn(payload); } catch (e) { /* ignore */ } }); }
  };

  // ============ 捕获数据仓库 ============
  DY.data = {
    items: new Map(),   // uid -> item(保持插入顺序)
    total: null,
    hasMore: null,
    apiLog: [],
    quotas: new Map(),      // 档位(如 LV0-LV1) -> { used, total, text, ts }
    quotaLocalMap: {},      // 档位 -> 本地未对齐的发送增量
    peerAuthors: new Map(), // secId -> {secId, nickname, fans, level, cates} 同行合作达人池(捕获顺序=页面排序)

    add(list) {
      for (const it of list || []) {
        if (!it || !it.uid) continue;
        if (!DY.data.items.has(it.uid)) DY.data.items.set(it.uid, it);
        else {
          // 保留已存在顺序,更新字段
          Object.assign(DY.data.items.get(it.uid), it);
        }
        if (it.imHoverText) DY.data.updateQuota(it.imHoverText);
      }
    },
    // 同行合作参考:合并捕获到的同行合作达人(按 page_no 保序持久化)
    addPeerAuthors(items, shopId, pageNo) {
      if (!items || !items.length) return;
      for (const it of items) {
        if (!it || !it.secId) continue;
        DY.data.peerAuthors.set(it.secId, {
          secId: it.secId,
          nickname: it.nickname || '',
          fans: it.fans || 0,
          level: it.level || 0,
          cates: it.cates || []
        });
      }
      try { DY.store.mergePeerAuthors(items, shopId || '', pageNo || 1); } catch (e) { /* ignore */ }
      DY.events.emit('peer-data', { count: DY.data.peerAuthors.size, shopId: shopId || '' });
      dyPeerBadgeUpdate();
    },
    // 解析建联权益文本,如「本周向 LV0-LV1 的达人发起邀约带货次数上限为 12/1600」,按档位分别记录
    updateQuota(text) {
      const m = (text || '').match(/(\d+)\s*\/\s*(\d+)/);
      if (!m) return;
      const used = parseInt(m[1], 10);
      const total = parseInt(m[2], 10);
      if (isNaN(used) || isNaN(total)) return;
      const bucketM = (text || '').match(/向\s*((?:LV|lv)[\d\-LVlv]+)\s*的达人/);
      const bucket = bucketM ? bucketM[1].toUpperCase() : '其他';
      // 服务器计数追上本地增量时,对齐该档位(处理平台统计延迟)
      const prev = DY.data.quotas.get(bucket);
      if (prev && prev.used != null) {
        const inc = used - prev.used;
        if (inc > 0) {
          const cur = DY.data.quotaLocalMap[bucket] || 0;
          DY.data.quotaLocalMap[bucket] = Math.max(0, cur - inc);
        }
      }
      DY.data.quotas.set(bucket, { used, total, text, ts: Date.now() });
    },
    bucketForLevel(lvl) {
      const base = Math.max(0, Math.floor((lvl || 0) / 2)) * 2;
      return 'LV' + base + '-LV' + (base + 1);
    },
    quotaForBucket(bucket) {
      const q = DY.data.quotas.get(bucket);
      if (!q) return null;
      // 已用尽的档位保留(remaining=0),供「配额用完自动暂停」判断;抖音 total<=0 的档位在 applyRights 处已删除
      if (q.total <= 0) return { bucket, used: q.total, total: q.total, remaining: 0, text: q.text };
      const local = DY.data.quotaLocalMap[bucket] || 0;
      const used = Math.min(q.total, q.used + local);
      return { bucket, used, total: q.total, remaining: Math.max(0, q.total - used), text: q.text };
    },
    // 所有已知档位的实时用量(按档位名排序)
    quotaAll() {
      const out = [];
      for (const bucket of DY.data.quotas.keys()) {
        const q = DY.data.quotaForBucket(bucket);
        if (q) out.push(q);
      }
      return out.sort((a, b) => (a.bucket < b.bucket ? -1 : 1));
    },
    // 从建联权益接口数据更新全部档位(权威来源)
    applyRights(data) {
      const d = data && data.data;
      if (!d || !Array.isArray(d.online_rights) || !d.online_rights.length) return false;
      let row = d.online_rights[(d.shop_gmv_type || 1) - 1];
      if (!row || (row.total_l01 === undefined && row.total_l23 === undefined)) {
        row = d.online_rights.find(r => r.used_l01 > 0 || r.used_l23 > 0 || r.used_l45 > 0 || r.used_l67 > 0);
      }
      if (!row) return false;
      const pairs = [['LV0-LV1', 'l01'], ['LV2-LV3', 'l23'], ['LV4-LV5', 'l45'], ['LV6-LV7', 'l67']];
      let updated = 0;
      for (const [bucket, suf] of pairs) {
        const total = row['total_' + suf] || 0;
        const used = row['used_' + suf] || 0;
        if (total <= 0) { DY.data.quotas.delete(bucket); continue; }
        const prev = DY.data.quotas.get(bucket);
        if (prev && prev.used != null) {
          const inc = used - prev.used;
          if (inc > 0) {
            const cur = DY.data.quotaLocalMap[bucket] || 0;
            DY.data.quotaLocalMap[bucket] = Math.max(0, cur - inc);
          }
        }
        DY.data.quotas.set(bucket, { used, total, text: '权益接口 · ' + (row.shop_type_name || '') + ' · ' + bucket, ts: Date.now() });
        updated++;
      }
      return updated > 0;
    },
    // 拉取建联权益接口(内容脚本同源请求,自动带登录态)
    async fetchRights() {
      if (CFG.platform === 'kuaishou') return false; // 快手无建联权益接口,档位配额不展示
      try {
        const params = [];
        if (DY.data.ewid) params.push('ewid=' + encodeURIComponent(DY.data.ewid));
        if (DY.data.seraphDid) params.push('seraph_did=' + encodeURIComponent(DY.data.seraphDid));
        if (DY.data.verifyFp) params.push('verifyFp=' + encodeURIComponent(DY.data.verifyFp));
        const url = 'https://buyin.jinritemai.com/connection/pc/im/shop_contact_rights_info' + (params.length ? '?' + params.join('&') : '');
        const res = await fetch(url, { credentials: 'include' });
        const j = await res.json();
        if (j && j.code === 0) {
          const ok = DY.data.applyRights(j);
          if (ok) DY.events.emit('data', { count: DY.data.count() });
          return ok;
        }
        return false;
      } catch (e) {
        return false;
      }
    },
    all() { return [...DY.data.items.values()]; },
    count() { return DY.data.items.size; },
    clear() {
      DY.data.items.clear();
      DY.data.total = null;
      DY.data.hasMore = null;
    }
  };

  window.addEventListener('message', e => {
    const m = e.data;
    // 只认本窗口主世界 bridge 的消息:bridge 与本脚本同窗,来源必是 window 自己。
    // 不校验来源的话,页面里任意 iframe 都能伪造达人列表/日志(2026-12-05 审查)。
    if (e.source !== window || !m || m.source !== 'DY_DAREN_BRIDGE') return;
    if (m.kind === 'list') {
      DY.data.add(m.items);
      DY.data.total = m.total;
      DY.data.hasMore = m.hasMore;
      // 提取权益接口所需参数
      try {
        const u = new URL(m.url, location.origin);
        if (u.searchParams.get('ewid')) DY.data.ewid = u.searchParams.get('ewid');
        if (u.searchParams.get('seraph_did')) DY.data.seraphDid = u.searchParams.get('seraph_did');
        if (u.searchParams.get('verifyFp')) DY.data.verifyFp = u.searchParams.get('verifyFp');
      } catch (e2) { /* ignore */ }
      DY.events.emit('data', { count: DY.data.count() });
    } else if (m.kind === 'api') {
      DY.data.apiLog.unshift({ url: m.url, status: m.status, ts: m.ts });
      if (DY.data.apiLog.length > 30) DY.data.apiLog.pop();
      try {
        const u = new URL(m.url, location.origin);
        if (u.searchParams.get('verifyFp')) DY.data.verifyFp = u.searchParams.get('verifyFp');
      } catch (e2) { /* ignore */ }
    } else if (m.kind === 'peer-authors') {
      // 同行合作参考:店铺主页合作达人列表(顺序=页面当前排序)
      DY.data.addPeerAuthors(m.items, m.shopId || '', m.pageNo || 1);
    } else if (m.kind === 'im-profile') {
      // IM页面:达人资料(昵称→等级),供自动回复按等级匹配回复词(键做归一化,避免空格/大小写差异匹配失败)
      if (m.nickname) imLevels.set(imNormName(m.nickname), m.level);
    }
  });

  // ============ 工具 ============
  const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

  function log(text, level) {
    const entry = { ts: Date.now(), text, level: level || 'info' };
    DY.events.emit('log', entry);
  }

  // ============ DOM 定位 ============
  function visible(el) { return el && el.offsetParent !== null; }
  const IS_KS = CFG.platform === 'kuaishou';

  // 快手:向上找到「行卡片」(含操作按钮且高度合理,避免把整个页面当作一行;限深12层)
  function ksRowOf(el) {
    let row = el.parentElement;
    for (let depth = 0; row && row !== document.body && depth < 12; depth++) {
      const r = row.getBoundingClientRect();
      if (/快捷邀约|在线沟通/.test(row.textContent || '') && r.height > 0 && r.height < 400) return row;
      row = row.parentElement;
    }
    return null;
  }

  function getRowCheckboxes() {
    if (IS_KS) {
      // 快手:行内勾选框(所在行卡片含操作按钮;排除表头全选)
      return [...document.querySelectorAll(CFG.sel.rowCheckbox)].filter(c => {
        if (c.disabled) return false;
        return !!ksRowOf(c);
      });
    }
    return [...document.querySelectorAll('input[type="checkbox"]')].filter(c => {
      if (c.disabled) return false;
      if (!c.closest('td, [role="td"], .semi-table-row-cell')) return false;
      if (c.closest('thead, th')) return false;
      return true;
    });
  }

  async function uncheckAllRows() {
    let n = 0;
    const tick = () => sleepRaw(rand(60, 160)); // 拟人节奏:取消勾选也带随机小间隔
    if (IS_KS) {
      // 快手:连全选框一起取消(全选残留会导致所有行被视为已勾选)。
      // 只动平台页面的勾选框:插件自己的面板/挂件也在同一份 DOM 里,连它们一起点会把
      // 「拟人节奏」「仅邀有联系方式」甚至 IM 的「演练」开关关掉并落库(2026-12-05 审查)。
      const OWN_UI = '#dy-invite-panel, [id^="dy-peer"], [id^="dy-im"], [id^="dy-badge"]';
      for (const cbox of document.querySelectorAll('input[type="checkbox"]')) {
        if (cbox.closest(OWN_UI)) continue;
        if (cbox.checked && !cbox.disabled) { try { cbox.click(); n++; } catch (e) { /* ignore */ } await tick(); }
      }
      return n;
    }
    for (const cbox of getRowCheckboxes()) {
      if (cbox.checked) { try { cbox.click(); n++; } catch (e) { /* ignore */ } await tick(); }
    }
    return n;
  }

  function findBatchInviteBtn() {
    const cands = [...document.querySelectorAll('button, a, [role="button"]')];
    for (const el of cands) {
      const t = (el.textContent || '').trim();
      if (t.includes(CFG.text.batchInviteBtn) && visible(el)) return el;
    }
    return null;
  }

  function findInviteTextarea() {
    if (IS_KS) {
      const tas = [...document.querySelectorAll(CFG.sel.inviteTextarea)].filter(t => visible(t));
      return tas[0] || null;
    }
    const tas = [...document.querySelectorAll(CFG.sel.inviteTextarea)]
      .filter(t => visible(t) && (t.placeholder || '').startsWith(CFG.text.textareaPlaceholderPrefix));
    return tas[0] || null;
  }

  function findSendBtn() {
    const btns = [...document.querySelectorAll('button')];
    if (IS_KS) {
      return btns.find(b => (b.textContent || '').replace(/\s/g, '').includes(CFG.text.sendBtn) && !b.disabled && visible(b)) || null;
    }
    // 抖音:按钮文案有「确认发送」与「确定发送」两种变体,均兼容
    return btns.find(b => /确[认定]发送/.test((b.textContent || '').replace(/\s/g, '')) && !b.disabled && visible(b)) || null;
  }

  function findCancelBtn() {
    const btns = [...document.querySelectorAll('button')];
    return btns.find(b => (b.textContent || '').replace(/\s/g, '') === CFG.text.cancelBtn && visible(b)) || null;
  }

  /**
   * 平台「部分邀约发送失败」只点名失败者，不保证未点名的已经发送；抽屉关闭只是操作结束的信号。
   * 这里让用户对照平台结果做一次确认：确认后才记入已邀/今日计数，避免把"未发送"误记成功；
   * 选“未确认”时不记入，只在本会话跳过这批人（平台会对已邀约的达人再次拦截，不会重复发）。
   * @returns {Promise<boolean|null>} true=确认已发送；false=暂不记入；null=页面已卸载
   */
  function askPartialSentConfirmation(sentCount, failedCount) {
    return new Promise(resolve => {
      if (!document.body) { resolve(false); return; }
      let settled = false;
      const done = value => {
        if (settled) return;
        settled = true;
        try { wrap.remove(); } catch (e) { /* ignore */ }
        resolve(value);
      };
      const wrap = document.createElement('div');
      wrap.setAttribute('data-dy-partial-confirm', '1');
      wrap.style.cssText = 'position:fixed;z-index:2147483647;top:16px;left:50%;transform:translateX(-50%);max-width:560px;width:calc(100vw - 32px);background:#fff;border:1px solid #e5b04a;border-radius:10px;box-shadow:0 10px 32px rgba(0,0,0,.22);padding:14px 16px;font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#222;';
      const title = document.createElement('div');
      title.textContent = '平台提示「部分邀约发送失败」';
      title.style.cssText = 'font-weight:600;margin-bottom:4px;';
      const body = document.createElement('div');
      body.textContent = `弹窗点名 ${failedCount} 位失败；其余 ${sentCount} 位是否已经发送？确认后才记入今日计数，避免误记或重复邀约。`;
      body.style.cssText = 'margin-bottom:10px;color:#444;';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;';
      const no = document.createElement('button');
      no.type = 'button';
      no.textContent = '未确认，暂不记入';
      no.style.cssText = 'padding:6px 12px;border:1px solid #ccc;border-radius:6px;background:#fff;color:#333;cursor:pointer;';
      no.onclick = () => done(false);
      const yes = document.createElement('button');
      yes.type = 'button';
      yes.textContent = '已发送，记入今日';
      yes.style.cssText = 'padding:6px 12px;border:1px solid #ff6a00;border-radius:6px;background:#ff6a00;color:#fff;cursor:pointer;';
      yes.onclick = () => done(true);
      row.append(no, yes);
      wrap.append(title, body, row);
      document.body.appendChild(wrap);
      window.addEventListener('pagehide', () => done(null), { once: true });
    });
  }

  // 平台风控/额度提示会以居中弹窗出现（例如「本周向 LV0-LV1 的达人发起邀约带货
  // 次数上限为 400，当前已达到上限」+「知道啦」），弹窗存在时页面点击会被遮挡。
  // 这里主动识别并关闭，同时把对应档位标记为已用尽，避免引擎继续空转。
  function visibleBox(el, minW = 40, minH = 20) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < minW || r.height < minH) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
  }

  function dismissBlockingNotice() {
    const nodes = [...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [class*="modal"], [class*="Modal"], [class*="dialog"], [class*="Dialog"], [class*="notice"], [class*="Notice"]'
    )].filter(el => {
      if (el.closest('#dy-invite-panel') || el.closest('#dy-im-widget')) return false;
      if (!visibleBox(el)) return false;
      const text = (el.textContent || '').trim();
      return text.length > 8 && /达到上限|上限为\s*\d+|知道啦|我知道了/.test(text);
    }).sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return ra.width * ra.height - rb.width * rb.height;
    });
    const modal = nodes[0];
    if (!modal) return false;
    const text = (modal.textContent || '').trim().slice(0, 500);
    // 从提示文案里认出档位（LV0-LV1 / LV2-LV3 ...），直接按已用尽处理。
    const bucketM = text.match(/向\s*((?:LV|lv)\d+\s*-\s*(?:LV|lv)\d+)\s*的达人/);
    const totalM = text.match(/上限为\s*(\d+)/);
    if (bucketM) {
      const bucket = bucketM[1].replace(/\s/g, '').toUpperCase();
      const total = totalM ? parseInt(totalM[1], 10) : 0;
      const prev = DY.data.quotas.get(bucket);
      if (prev && prev.total > 0) {
        DY.data.quotas.set(bucket, { ...prev, used: prev.total, text: prev.text + ' · 平台提示已达上限', ts: Date.now() });
      } else if (total > 0) {
        DY.data.quotas.set(bucket, { used: total, total, text: '平台提示 · ' + bucket + ' 已达上限', ts: Date.now() });
      }
      log(`平台提示 ${bucket} 本周邀约已达上限，已跳过该档位`, 'warn');
    }
    const btn = [...modal.querySelectorAll('button, [role="button"]')].find(b => {
      if (!visibleBox(b, 10, 10)) return false;
      const t = (b.textContent || '').replace(/\s/g, '');
      return /^(知道啦|我知道了|知道了|确定)$/.test(t);
    });
    if (btn) {
      try { btn.click(); } catch (e) { /* ignore */ }
      log('已关闭平台额度提示弹窗', 'warn');
      return true;
    }
    // 有些提示只有遮罩没有可点按钮：标记出来，交给上层暂停，避免整批卡死。
    if (/达到上限/.test(text)) {
      log('检测到平台额度提示弹窗（未找到关闭按钮），请人工关闭后继续', 'error');
      return false;
    }
    return false;
  }

  function contactInputs() {
    if (IS_KS) return []; // 快手邀约抽屉无联系方式字段
    // 限定在邀约弹窗容器内,避免匹配到页面其他区域的输入框
    const ta = findInviteTextarea();
    if (!ta) return [];
    let node = ta;
    for (let i = 0; i < 12 && node; i++) {
      node = node.parentElement;
      if (!node) break;
      const cls = String(node.className || '');
      if (/modal|dialog|drawer/i.test(cls)) break;
      // 通用兜底:足够大的容器且同时包含输入框和按钮
      const box = node.getBoundingClientRect();
      if (box.height > 300 && node.querySelectorAll('input, textarea, button').length >= 5) break;
    }
    const scope = node || document;
    return [...scope.querySelectorAll(CFG.sel.contactInput)]
      .filter(i => (i.placeholder || '').includes('请输入'));
  }

  function lastToastText() {
    let t = '';
    document.querySelectorAll('[class*="toast"], [class*="message-show"], .auxo-toast').forEach(n => {
      const s = (n.textContent || '').trim();
      if (s && s.length < 120) t = s;
    });
    return t;
  }

  // 可信点击/输入期间临时隐藏插件面板(含IM助手),避免遮挡页面按钮或抽屉坐标
  // (面板是 fixed 覆盖层,隐藏不影响页面布局,坐标保持有效)
  async function withPanelHidden(fn) {
    const els = [document.querySelector('#dy-invite-panel'), document.getElementById('dy-im-widget')].filter(Boolean);
    const prev = els.map(el => el.style.display);
    els.forEach(el => { el.style.display = 'none'; });
    try { return await fn(); }
    finally { els.forEach((el, i) => { el.style.display = prev[i]; }); }
  }

  // ShopPilot 兼容版：debugger 不可用时的 DOM 事件兜底。
  function elementAtPoint(x, y) {
    const hits = typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(x, y)
      : [document.elementFromPoint(x, y)];
    return hits.find(node => node instanceof Element &&
      !node.closest('#dy-invite-panel, [id^="dy-peer"], [id^="dy-im"], [id^="dy-badge"]')) || null;
  }

  function domClickAt(x, y) {
    const hit = elementAtPoint(x, y);
    if (!hit) return false;
    const target = hit.closest('button,a,[role="button"],input,label,[onclick]') || hit;
    try { target.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
    try { target.click(); return true; } catch (e) { return false; }
  }

  function domTypeAt(x, y, text, enter) {
    const hit = elementAtPoint(x, y);
    if (!hit) return false;
    const labelField = hit.closest('label')?.querySelector('input,textarea,[contenteditable="true"],[contenteditable=""]');
    const el = hit.closest('input,textarea,[contenteditable="true"],[contenteditable=""]') || labelField || hit;
    try { el.focus({ preventScroll: false }); } catch (e) { /* ignore */ }
    const value = String(text == null ? '' : text);
    try {
      try {
        el.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true, cancelable: true, inputType: 'insertText', data: value
        }));
      } catch (e) { /* 旧环境没有 InputEvent */ }
      if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, value); else el.value = value;
        try { el.setSelectionRange(value.length, value.length); } catch (e) { /* number 类型等 */ }
      } else if (el.isContentEditable) {
        el.textContent = value;
        try {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } catch (e) { /* ignore */ }
      } else {
        return false;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (enter) {
        for (const type of ['keydown', 'keypress', 'keyup']) {
          el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        }
      }
      return true;
    } catch (e) { return false; }
  }

  // 优先通过后台 debugger 注入可信点击；ShopPilot 拒绝 debugger 时改用 DOM 点击。
  function trustedClick(x, y, timeoutMs) {
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (!done) { done = true; resolve(v); } };
      const fallback = () => finish(domClickAt(x, y) ? { ok: true, fallback: true } : { ok: false, err: 'DOM 兜底点击失败' });
      const to = setTimeout(() => { if (!done) fallback(); }, timeoutMs || 10000);
      try {
        chrome.runtime.sendMessage({ type: 'DY_TRUSTED_CLICK', x, y }, res => {
          clearTimeout(to);
          if (done) return;
          if (chrome.runtime.lastError) fallback();
          else if (res && res.ok) finish({ ok: true });
          else fallback();
        });
      } catch (e) { clearTimeout(to); fallback(); }
    });
  }

  // 优先通过后台 debugger 注入可信键盘输入；ShopPilot 拒绝 debugger 时改用 DOM 事件。
  function trustedType(x, y, text, timeoutMs, enter) {
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (!done) { done = true; resolve(v); } };
      const fallback = () => finish(domTypeAt(x, y, text, !!enter));
      const to = setTimeout(() => { if (!done) fallback(); }, timeoutMs || 12000);
      try {
        chrome.runtime.sendMessage({ type: 'DY_TRUSTED_TYPE', x, y, text, enter: !!enter }, res => {
          clearTimeout(to);
          if (done) return;
          if (chrome.runtime.lastError) fallback();
          else if (res && res.ok) finish(true);
          else fallback();
        });
      } catch (e) { clearTimeout(to); fallback(); }
    });
  }

  function findScrollContainer() {
    let best = null, bestArea = 0;
    for (const d of document.querySelectorAll('div')) {
      if (d.closest && d.closest('#dy-invite-panel')) continue; // 排除插件面板自身
      if (d.scrollHeight > d.clientHeight + 100 && d.clientHeight > 300) {
        const oy = getComputedStyle(d).overflowY;
        if (oy === 'auto' || oy === 'scroll') {
          const area = d.clientHeight * d.clientWidth;
          if (area > bestArea) { bestArea = area; best = d; }
        }
      }
    }
    return best;
  }

  function listWheelTarget() {
    const cont = document.querySelector('.aurora-table-body');
    if (cont) {
      const r = cont.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }
    return { x: 700, y: 450 };
  }

  // 兜底:合成滚动(对普通容器有效)
  function scrollBottom() {
    const divs = [...document.querySelectorAll('div')].filter(d => {
      if (d.closest && d.closest('#dy-invite-panel')) return false;
      const cs = getComputedStyle(d);
      if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') return false;
      return d.scrollHeight > d.clientHeight + 30 && d.clientHeight > 200;
    });
    for (const d of divs) {
      if (d.scrollTop + d.clientHeight >= d.scrollHeight - 8) d.scrollTop = Math.max(0, d.scrollTop - 700);
      d.scrollTop = d.scrollHeight;
    }
    window.scrollTo(0, document.body.scrollHeight);
  }

  // ============ 引擎 ============
  // 停止指令发出后,任何"点发送"之前都必须再确认一次运行态:等待类调用在 stopping 时照样往下走
  // (pSleep 的返回值没人看),用户点了停止、抽屉里的这一批仍然会被发出去(2026-12-05 审查)。
  const engineStopped = () => engine.state === 'stopping';
  const SEND_ABORTED = { ok: false, reason: 'stopped' };
  /**
   * 每日上限的唯一解析口径：空值、0、负数、非数字一律视为 0（已达上限）。
   * 主循环与同行流程必须共用，否则会出现"主循环暂停、同行流程按默认 300 继续发"（2026-12-06 审查 P1-4）。
   */
  function parseDailyLimit(value) {
    const n = typeof value === 'number' ? value : Number(String(value == null ? '' : value).trim());
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.floor(n);
  }
  const engine = {
    state: 'idle',        // idle | running | paused | stopping
    pauseReason: '',
    settings: null,
    invitedSet: new Set(),
    blockedSet: new Set(),   // 本会话内命中「近7天有未处理邀约」的达人,跳过
    uncertainSet: new Set(), // 部分失败弹窗里"未点名但用户未确认已发送"的达人,本会话跳过
    sessionFailed: new Set(),// 本会话内发送失败的达人(如超时),跳过避免反复重试
    pendingSelected: [],
    stats: { batches: 0, sent: 0, errors: 0, startedAt: 0 },
    consecutiveErrors: 0,
    /** start() 进行中:挡住连点/并发启动 */
    starting: false,
    /** 停止代次:start 在 await 期间遇到 stop（哪怕 stop 已把 state 复位 idle）也不能再启动 */
    stopEpoch: 0,

    log,

    async init() {
      engine.settings = await DY.store.getSettings();
      human.apply(engine.settings);
      const m = await DY.store.getInvited();
      engine.invitedSet = new Set(Object.keys(m));
      // 7天规则黑名单(持久化,页面跳转后不丢)
      const bm = await DY.store.getBlocked();
      engine.blockedSet = new Set(Object.keys(bm));
    },

    async reloadSettings() {
      engine.settings = await DY.store.getSettings();
      human.apply(engine.settings);
    },
    async reloadInvited() {
      const m = await DY.store.getInvited();
      engine.invitedSet = new Set(Object.keys(m));
    },

    // ---- 状态控制 ----
    async start() {
      if (engine.state === 'running') return;
      // 连点保护:start 在 await 期间会让出事件循环,两次快速点击会一齐穿过上面的检查、
      // 各自拉起一条主循环(双倍发送、互相抢弹窗)(2026-12-05 审查)。
      if (engine.starting) return;
      // 人工暂停时主循环还活着(停在 pSleep 里等恢复):直接恢复原循环,保留统计与勾选进度。
      // 此前会走到下面的「正在退出」判断被拒,「继续」按钮点了没反应(2026-12-05 审查)。
      if (engine.state === 'paused' && engine.loopAlive) { engine.resume(); return; }
      // 上一次任务(尤其停止后)仍在收尾时不允许并发启动,避免双主循环抢弹窗
      if (engine.loopAlive) { log('上一次任务正在退出,请稍候再开始', 'warn'); return; }
      // 人工补全场景:弹窗仍开着且因信息/联系方式为空暂停 → 直接完成本次发送
      if (engine.state === 'paused' && /为空/.test(engine.pauseReason || '') && findInviteTextarea()) {
        if (!engine.settings) { try { await engine.init(); } catch (e) { /* ignore */ } }
        log('检测到待补全的邀约弹窗,执行补全发送');
        await engine.completeManualSend();
        return;
      }
      engine.starting = true;
      const stopEpoch = engine.stopEpoch || 0;
      try {
        await engine.init();
        // init 期间用户可能点了停止；stop 的 300ms 复位可能已把 state 改回 idle，
        // 所以必须看代次，不能只看 state（2026-12-06 审查 P3-10）。
        if ((engine.stopEpoch || 0) !== stopEpoch || engineStopped()) {
          log('启动期间已停止,不再开始', 'warn');
          return;
        }
        // 从暂停继续 = 同一任务的中途恢复:统计、连错计数与快手翻页计数都沿用,不归零
        const resumed = engine.state === 'paused';
        if (!resumed) {
          engine.stats = { batches: 0, sent: 0, errors: 0, startedAt: Date.now() };
          engine.consecutiveErrors = 0;
          engine._ksPageFlips = 0; // 快手单发翻页计数:新任务重置
          engine._ksSentSinceRest = 0; // 快手单发长休息计数:新任务重置
        }
        engine._ksStalledRounds = 0;
        engine.state = 'running';
        engine.pauseReason = '';
        DY.store.setRunning(true); // 运行标记:页面刷新/应用重启后只用于提示“上次任务已中断”
        DY.events.emit('state', engine.state);
        // 启动时应用已保存的页面原生筛选(主推类目搜索 / 达人类型)
        try {
          if (engine.settings.nativeCate || engine.settings.nativeType) {
            log('应用页面筛选: ' + [engine.settings.nativeCate, engine.settings.nativeType].filter(Boolean).join(' / '));
            await engine.applyNativeFilters({ cate: engine.settings.nativeCate || '', type: engine.settings.nativeType || undefined });
            await engine.pSleep(2500);
          }
        } catch (e) { /* 原生筛选失败不阻塞 */ }
        if ((engine.stopEpoch || 0) !== stopEpoch) { log('启动期间已停止,不再开始', 'warn'); return; }
        log(resumed ? '继续执行' : '开始自动邀约');
        engine.loop().catch(err => {
          log('引擎异常: ' + (err && err.message || err), 'error');
          engine.state = 'idle';
          DY.events.emit('state', engine.state);
        });
      } finally { engine.starting = false; }
    },
    pause(reason) {
      if (engine.state !== 'running') return;
      engine.state = 'paused';
      engine.pauseReason = reason || '';
      // 暂停即清掉持久化运行标记:刷新/重启后只提示人工确认,不会自行续发。
      DY.store.setRunning(false);
      log('已暂停' + (reason ? ':' + reason : ''), 'warn');
      DY.events.emit('state', engine.state);
    },
    resume() {
      if (engine.state !== 'paused') return;
      engine.state = 'running';
      engine.pauseReason = '';
      DY.store.setRunning(true);
      log('继续执行');
      DY.events.emit('state', engine.state);
      // 主循环可能已因 pause+break 退出,重新拉起
      if (!engine.loopAlive) {
        engine.loop().catch(err => {
          log('引擎异常: ' + (err && err.message || err), 'error');
          engine.state = 'idle';
          DY.events.emit('state', engine.state);
        });
      }
    },
    stop() {
      engine.stopEpoch = (engine.stopEpoch || 0) + 1;
      engine.state = 'stopping';
      log('停止指令已发出');
      DY.events.emit('state', engine.state);
      DY.store.setRunning(false);
      // 等主循环真正退出后再置 idle(避免循环还在收尾时被误判为空闲而重新启动)
      const t0 = Date.now();
      const iv = setInterval(() => {
        if (!engine.loopAlive || Date.now() - t0 > 8000) {
          clearInterval(iv);
          if (engine.state === 'stopping') {
            engine.state = 'idle';
            engine.pauseReason = '';
            DY.events.emit('state', engine.state);
          }
        }
      }, 300);
    },

    // 暂停等待恢复(在 sleep 中检查)
    async pSleep(ms) {
      let waited = 0;
      while (waited < ms) {
        // 停止后仍然真等一小会儿再返回:调用方多数不看返回值,立即返回会让
        // 「等按钮就绪」这类轮询在停止后变成空转(页面卡死几秒)(2026-12-05 审查)。
        if (engine.state === 'stopping') { await sleepRaw(60); return false; }
        if (engine.state === 'paused') {
          while (engine.state === 'paused' && engine.state !== 'stopping') await sleepRaw(200);
          if (engine.state === 'stopping') return false;
        }
        await sleepRaw(Math.min(200, ms - waited));
        waited += 200;
      }
      return engine.state === 'running';
    },

    // ---- 候选筛选 ----
    candidates() {
      const s = engine.settings || {};
      const cate = (s.cateKeyword || '').trim();
      const onlyContact = s.onlyWithContact !== false && !IS_KS; // 快手无联系方式标签,由 imStatus 控制可邀约
      // 等级多选过滤器(随设置刷新;快手等级为字符串,不适用数值过滤)
      engine.levelFilter = (!IS_KS && Array.isArray(s.levels))
        ? s.levels.map(x => parseInt(x, 10)).filter(x => !isNaN(x))
        : [];
      const out = [];
      for (const it of DY.data.all()) {
        if (engine.invitedSet.has(it.uid)) continue;
        if (engine.blockedSet.has(it.uid)) continue;     // 本会话内命中未处理邀约规则
        if (engine.uncertainSet.has(it.uid)) continue;   // 部分失败后未确认已发送,本会话不重复勾选
        if (engine.sessionFailed.has(it.uid)) continue;  // 本会话内发送失败,跳过
        if (IS_KS && it.hasInvited) continue;            // 快手:已邀约过的达人跳过
        if (IS_KS && !it.isAllowedInvite) continue;      // 快手:仅允许邀约
        if (it.imStatus !== 1) continue;                 // 仅可在线沟通
        if (onlyContact && !it.hasContact) continue;     // 仅有联系方式(可关闭)
        if (cate && !(it.cates || []).join('/').includes(cate)) continue;
        // 粉丝数区间(两平台通用;空 = 不限)
        const minFans = parseInt(s.minFans, 10);
        if (!isNaN(minFans) && (it.fans || 0) < minFans) continue;
        const maxFans = parseInt(s.maxFans, 10);
        if (!isNaN(maxFans) && (it.fans || 0) > maxFans) continue;
        // 快手达人等级多选(L0~L7,与抖音共用 levels 字段;等级未知的达人不过滤)
        if (IS_KS && Array.isArray(s.levels) && s.levels.length) {
          const lvlNum = parseInt(String(it.level || '').replace(/[^0-9]/g, ''), 10);
          if (!isNaN(lvlNum) && !s.levels.map(Number).includes(lvlNum)) continue;
        }
        // 主推类目精确匹配(数据侧筛选)
        const nativeCate = (s.nativeCate || '').trim();
        if (nativeCate && !(it.cates || []).includes(nativeCate)) continue;
        // 达人等级多选(空数组 = 不限)
        const lvl = it.level || 0;
        if (engine.levelFilter.length && !engine.levelFilter.includes(lvl)) continue;
        // 建联权益:所属档位已用完的达人跳过(配额已知时)
        const qbBucket = DY.data.bucketForLevel(it.level);
        const qb = DY.data.quotas.get(qbBucket);
        if (qb && qb.total > 0) {
          const qLocal = DY.data.quotaLocalMap[qbBucket] || 0;
          if (qb.used + qLocal >= qb.total) continue;
        }
        out.push(it);
      }
      return out;
    },

    // ---- 页面原生筛选 ----
    async clickNativeType(label) {
      const wanted = (label || '').trim() || '\u5168\u90e8\u8fbe\u4eba';
      const all = [...document.querySelectorAll('[role="tab"], button')].filter(t =>
        visible(t) && !t.closest('#dy-invite-panel') && (t.textContent || '').trim() === wanted
      );
      if (!all.length) return false;
      await human.tickEngine(); // 拟人节奏:切换筛选标签前停顿
      (all.find(t => t.getAttribute('role') === 'tab') || all[0]).click();
      return true;
    },
    /**
     * 主推类目 = 页面 quick-filter 里的原生类目按钮。
     * 旧实现往搜索框输入类目再点下拉建议；当前达人广场的下拉会把创作者
     * 「智能家居-沐心」当成搜索词写进输入框，导致捕获为 0、清空也清不掉。
     */
    async clickNativeCate(label) {
      const wanted = (label || '').trim();
      const norm = s => String(s || '').replace(/\s/g, '');
      const labelNode = [...document.querySelectorAll('*')].find(e =>
        e.childElementCount === 0 && (e.textContent || '').trim() === '\u4e3b\u63a8\u7c7b\u76ee' && !e.closest('#dy-invite-panel')
      );
      const scope = labelNode?.closest('.square-filter-item, .aurora-form-item') || document;
      const buttons = [...scope.querySelectorAll('button')].filter(b =>
        visible(b) && !b.closest('#dy-invite-panel') && norm(b.textContent) === norm(wanted || '\u5168\u90e8')
      );
      if (!buttons.length) return false;
      // 先清掉搜索框里可能残留的旧 query（旧版点击建议会写入“智能家居-沐心”）。
      // 不清的话，类目按钮 + 搜索会把旧创作者名一起带上。
      const input = [...document.querySelectorAll('input')].find(i => visible(i) && (i.placeholder || '').includes('\u4e3b\u63a8\u7c7b\u76ee'));
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await human.tickEngine();
      buttons[0].click();
      // 类目按钮只改表单状态，必须再点「搜索」才会发起列表请求。
      await engine.pSleep(350);
      const searchBtn = [...document.querySelectorAll('button')].find(b =>
        visible(b) && (b.textContent || '').replace(/\s/g, '') === '\u641c\u7d22'
      );
      if (searchBtn) searchBtn.click();
      return true;
    },
    // 主推类目:保留搜索框建议作为没有 quick-filter 按钮时的兜底
    async searchCategory(cate) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await engine.searchCategoryOnce(cate);
        if (r) return true;
        await engine.pSleep(600);
      }
      return false;
    },
    async searchCategoryOnce(cate) {
      const name = (cate || '').trim();
      const input = [...document.querySelectorAll('input')].find(i => visible(i) && (i.placeholder || '').includes('主推类目'));
      if (!input) return false;
      const ir = input.getBoundingClientRect();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      if (human.cfg.enabled && name.length > 1) {
        // 拟人节奏:分 2~3 段输入类目关键词
        const chunks = name.length > 3 ? 3 : 2;
        for (let i = 1; i <= chunks; i++) {
          setter.call(input, name.slice(0, Math.ceil(name.length * i / chunks)));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await engine.pSleep(rand(80, 180));
        }
      } else {
        setter.call(input, name);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (!name) {
        // 清空:点「搜索」恢复推荐流
        await human.tickEngine();
        const btn = [...document.querySelectorAll('button')].find(b => visible(b) && (b.textContent || '').replace(/\s/g, '') === '搜索');
        if (btn) btn.click();
        return true;
      }
      // 轮询等待建议下拉出现(建议接口有延迟)
      // 只认“选项文本恰好等于类目”的 aurora-select 项；创作者建议项通常带
      // 粉丝数/类目后缀（如“智能家居-沐心 7,104 粉丝”），不能拿来当类目。
      const findSug = () => [...document.querySelectorAll('.aurora-select-item-option')].filter(option => {
        if (option.closest && option.closest('#dy-invite-panel')) return false;
        if ((option.textContent || '').trim() !== name) return false;
        const r = option.getBoundingClientRect();
        return r.width > 0 && r.y > ir.y && r.y < ir.y + 320;
      });
      let sug = [];
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        sug = findSug();
        if (sug.length) break;
        await engine.pSleep(rand(250, 500));
      }
      if (!sug.length) return false;
      await human.tickEngine(); // 拟人节奏:点击建议项前停顿
      const el = sug[0];
      const r = el.getBoundingClientRect();
      const opts = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0 };
      el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, opts)));
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      el.dispatchEvent(new MouseEvent('click', opts));
      el.dispatchEvent(new MouseEvent('mouseup', opts));
      return true;
    },
    async applyNativeFilters(opts) {
      opts = opts || {};
      const result = {};
      const typeValue = opts.type === undefined || opts.type === null ? undefined : String(opts.type || '').trim();
      // 只对“达人类型”清数据：类目可以靠数据侧 exact match 过滤旧数据，清了反而
      // 在页面不重新请求时变成 0。类型切换前把全量备份下来，切回「全部达人」时恢复，
      // 避免当前版本点“全部达人”不触发新请求导致已捕获数据直接归零。
      if (typeValue) {
        if (!DY.data.filterBackup || !DY.data.filterBackup.length) DY.data.filterBackup = DY.data.all();
        DY.data.clear();
      } else if (typeValue === '') {
        const backup = DY.data.filterBackup || [];
        if (backup.length) DY.data.add(backup);
      }
      if (opts.cate !== undefined && opts.cate !== null) {
        result.cate = await engine.clickNativeCate(opts.cate);
        if (!result.cate && opts.cate) result.cate = await engine.searchCategory(opts.cate);
      }
      if (typeValue !== undefined) {
        result.type = await engine.clickNativeType(typeValue);
      }
      DY.events.emit('data', { count: DY.data.count() });
      return result;
    },

    // 优先通过后台 debugger 注入可信滚轮；ShopPilot 拒绝 debugger 时在滚动容器上派发 wheel。
    async trustedScroll() {
      const pos = listWheelTarget();
      // 分多帧派发 wheel：虚拟列表通常要等滚动事件被处理后才渲染下一批，
      // 同步连发 8 次会被浏览器合并成一次。
      const fallback = () => new Promise(resolve => {
        try {
          const cont = findScrollContainer();
          if (!cont) {
            window.scrollBy(0, 900);
            resolve(true);
            return;
          }
          let count = 0;
          const timer = setInterval(() => {
            cont.dispatchEvent(new WheelEvent('wheel', { deltaY: 900, bubbles: true, cancelable: true }));
            cont.scrollBy(0, 900);
            count++;
            if (count >= 8) {
              clearInterval(timer);
              setTimeout(() => resolve(true), 150);
            }
          }, 80);
        } catch (e) { resolve(false); }
      });
      return new Promise(resolve => {
        let done = false;
        const finish = v => { if (!done) { done = true; resolve(v); } };
        const to = setTimeout(() => { if (!done) finish(fallback()); }, 12000);
        try {
          chrome.runtime.sendMessage({ type: 'DY_TRUSTED_SCROLL', count: 8, deltaY: 900, x: pos.x, y: pos.y }, res => {
            clearTimeout(to);
            if (chrome.runtime.lastError) { finish(fallback()); return; }
            finish(res && res.ok ? true : fallback());
          });
        } catch (e) { clearTimeout(to); finish(fallback()); }
      });
    },

    // ---- 加载更多:抖音=滚动,快手=直连API分页拉取 ----
    async collectMore(target) {
      if (IS_KS) return engine.fetchKsPages(target);
      return engine.scrollCollect(target);
    },

    // 快手:直接 POST 列表接口分页拉取(内容脚本同源请求,带登录态;绕过页面传输层)
    async fetchKsPages(target) {
      const limit = 20;
      const known = new Set(DY.data.items.keys());
      let offset = 0;
      let stagnant = 0;
      for (let page = 0; page < 25 && engine.state !== 'stopping'; page++) {
        if (engine.candidates().length >= target) return true;
        let arr = null;
        let total = null;
        try {
          const res = await fetch('https://cps.kwaixiaodian.com/distribute/pc/seller/promoter/list', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderField: 0, orderType: 1, limit, offset, type: 0 })
          });
          const j = await res.json();
          arr = (j.data && j.data.promoterList) || [];
          total = j.data && j.data.total != null ? j.data.total : null;
        } catch (e) {
          log('快手列表接口请求失败: ' + String(e.message || e).slice(0, 80), 'warn');
          await engine.pSleep(1500);
          continue;
        }
        let fresh = 0;
        for (const it of arr) {
          const v = it.viewInfo || {};
          const uid = 'ks' + (it.promoterId != null ? it.promoterId : it.nickname);
          if (known.has(uid)) continue;
          known.add(uid);
          fresh++;
          DY.data.add([{
            uid,
            nickname: it.nickname || '',
            avatar: it.headUrl || '',
            fans: it.fansNum || 0,
            city: it.promoterCity || '',
            level: it.level || '',
            cates: (v.hotSaleChannel || '').split('/').filter(Boolean),
            cooperation: '',
            tags: [],
            hasContact: false,
            isAllowedInvite: !!it.isAllowedInvite,
            hasInvited: !!it.hasInvited,
            isJoin: !!it.addCollect,
            imStatus: it.isAllowedInvite ? 1 : 0,
            imHoverText: '',
            settleLow: null,
            settleHigh: null,
            mainSaleType: '',
            page: page + 1,
            type: null,
            capturedAt: Date.now()
          }]);
        }
        DY.events.emit('data', { count: DY.data.count() });
        if (fresh === 0) stagnant++;
        else stagnant = 0;
        if (total != null && offset + limit >= total) break; // 已拉完全部
        if (stagnant >= 3) break; // 接口连续返回重复数据
        offset += limit;
        await engine.pSleep(rand(400, 900)); // 拟人节奏:分页请求间隔随机
      }
      return engine.candidates().length >= target;
    },

    // ---- 滚动加载(直到候选够数;连续无新数据或数据耗尽才停) ----
    async scrollCollect(target) {
      let stagnant = 0;        // 捕获量停滞轮数
      let candsStagnant = 0;   // 候选量停滞轮数
      let lastCount = DY.data.count();
      let lastCands = engine.candidates().length;
      let rounds = 0;
      while (engine.state !== 'stopping') {
        if (engine.candidates().length >= target) return true;
        if (DY.data.hasMore === false) return engine.candidates().length >= target;
        // 优先用后台注入的可信滚轮(虚拟滚动容器只认真实输入),失败则合成滚动兜底
        try { await engine.trustedScroll(); } catch (e) { /* ignore */ }
        scrollBottom();
        // 拟人节奏:每次滚动后的等待时间随机浮动(85%~135%)
        await engine.pSleep(Math.round((engine.settings.scrollWaitMs || 1500) * (0.85 + Math.random() * 0.5)));
        rounds++;
        const now = DY.data.count();
        const nowCands = engine.candidates().length;
        if (now === lastCount) stagnant++; else stagnant = 0;
        if (nowCands === lastCands) candsStagnant++; else candsStagnant = 0;
        lastCount = now;
        lastCands = nowCands;
        if (rounds % 8 === 0) log(`滚动加载中:已捕获 ${now} 位,候选 ${nowCands}/${target}`, 'info');
        if (stagnant >= 10) break;      // 连续10轮无新数据:数据耗尽或加载失败
        if (candsStagnant >= 12) break; // 候选连续12轮不增长:feed在重复供给已筛选掉/已邀约的达人
        if (rounds >= 150) break;       // 绝对安全上限
      }
      return engine.candidates().length >= target;
    },

    // ---- 累积勾选:滚动加载达人,直到凑满单批数量(候选耗尽则按实际数量) ----
    async selectBatchAccumulate(need) {
      const s = engine.settings;
      // 先清掉残留勾选,保证本批从零开始
      await uncheckAllRows();
      const picked = [];
      let idleRounds = 0;
      let pageFlips = 0; // 快手翻页次数上限,防止候选耗尽时无限翻页
      const deadline = Date.now() + 120000; // 单批勾选硬超时:弹窗遮挡/列表不刷新时不能无限等
      for (let round = 0; round < 200 && Date.now() < deadline && engine.state !== 'stopping'; round++) {
        // 平台额度提示会盖住列表,导致勾选/滚动全部失效;先识别并关掉。
        if (dismissBlockingNotice()) {
          await engine.pSleep(600);
          idleRounds = 0;
          continue;
        }
        // 数据侧候选不够时,滚动/翻页加载
        if (engine.candidates().length < need - picked.length) {
          await engine.collectMore(need - picked.length);
          if (engine.state !== 'running') break;
        }
        const cands = engine.candidates();
        if (!cands.length && DY.data.hasMore === false) break;
        const before = picked.length;
        const newSel = await engine.selectVisibleCandidates(need - picked.length);
        for (const it of newSel) picked.push(it);
        if (picked.length >= need) break;
        if (picked.length > before) log(`已勾选 ${picked.length}/${need} 位,继续滚动加载`);
        if (picked.length === before) {
          idleRounds++;
          // 快手:连续多轮无可勾选行时,尝试翻到下一页(上限10次,防止候选耗尽后无限翻页)
          if (IS_KS && idleRounds >= 3 && pageFlips < 10) {
            const hasNext = await engine.gotoNextPage();
            if (hasNext) {
              pageFlips++;
              log(`当前页候选不足,已翻页加载更多达人(${pageFlips}/10)`);
              await engine.pSleep(2000);
              idleRounds = 0;
              continue;
            }
          }
          // 连续多轮没有新勾选:若数据已耗尽则结束,否则继续滚动
          if (idleRounds >= 6 && DY.data.hasMore === false) break;
          if (idleRounds >= 10) break; // 长时间无可勾选行,放弃本批
        } else {
          idleRounds = 0;
        }
        // 快手:一页 20 行,候选不足走翻页,不滚动页面(避免把「批量邀约」按钮滚出视口)
        if (!IS_KS) scrollBottom();
        await engine.pSleep(Math.round((s.scrollWaitMs || 1500) * (0.85 + Math.random() * 0.5)));
      }
      if (Date.now() >= deadline) log('单批勾选超时(页面弹窗/列表未继续加载),停止本批等待', 'warn');
      return picked;
    },

    // ---- 勾选 ----
    // 注意:列表是推荐流,页面显示的达人与捕获顺序可能不同,
    // 因此反向匹配:遍历当前可见行,用行内昵称回查候选档案
    async selectVisibleCandidates(limit) {
      const cands = engine.candidates();
      const byNick = new Map();
      for (const c of cands) {
        if (c.nickname && !byNick.has(c.nickname)) byNick.set(c.nickname, c);
      }
      const selected = [];
      for (const cb of getRowCheckboxes()) {
        if (selected.length >= limit) break;
        if (engine.state === 'stopping') break;
        if (cb.checked || cb.disabled) continue;
        // 快手:行卡片;抖音:tr
        let tr;
        if (IS_KS) {
          tr = ksRowOf(cb);
        } else {
          tr = cb.closest('tr') || cb.closest('[class*="row"]');
        }
        if (!tr) continue;
        const text = tr.textContent || '';
        // 平台已提示本周上限的达人不可再选;即使数据侧档位还没刷新也先跳过。
        if (/达到上限|上限为\s*\d+|本周向.*上限/.test(text)) continue;
        let hit = null;
        for (const [nick, cand] of byNick) {
          if (text.includes(nick)) { hit = cand; break; }
        }
        if (!hit) continue;
        try { cb.click(); selected.push(hit); } catch (e) { /* ignore */ }
        await human.tickEngine(); // 拟人节奏:勾选之间随机间隔 + 偶发停顿
      }
      return selected;
    },

    // ---- 快手翻页:点击分页控件加载下一页达人(antd 分页,合成点击有效) ----
    async gotoNextPage() {
      // 策略1:antd 分页「下一页」(li[title=下一页],aria-disabled=true 表示已在最后一页)
      const next = [...document.querySelectorAll('li[class*="pagination-next"]')].find(li => {
        if (!li.offsetParent) return false;
        if (li.getAttribute('aria-disabled') === 'true') return false;
        if (/disabled/i.test(String(li.className))) return false;
        return true;
      });
      if (next) {
        // 记录翻页前首行昵称,点击后验证翻页真的生效
        const firstCb = getRowCheckboxes()[0];
        const before = firstCb ? (ksRowOf(firstCb)?.textContent || '').slice(0, 60) : '';
        const prevActive = (document.querySelector('[class*="pagination-item-active"]') || {}).textContent || '';
        const r = next.getBoundingClientRect();
        await human.tickEngine(); // 拟人节奏:翻页前停顿
        const opts = { bubbles: true, cancelable: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0 };
        next.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, opts)));
        next.dispatchEvent(new MouseEvent('mousedown', opts));
        next.dispatchEvent(new MouseEvent('mouseup', opts));
        next.dispatchEvent(new MouseEvent('click', opts));
        // 轮询验证:页码变化或行内容变化
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          await engine.pSleep(400);
          const nowActive = (document.querySelector('[class*="pagination-item-active"]') || {}).textContent || '';
          const cb = getRowCheckboxes()[0];
          const now = cb ? (ksRowOf(cb)?.textContent || '').slice(0, 60) : '';
          if ((nowActive && nowActive !== prevActive) || (before && now && now !== before)) return true;
        }
        return false;
      }
      // 策略2:兜底,滚动列表到底部触发加载更多
      scrollBottom();
      return false;
    },

    // ---- 邀约弹窗流程 ----
    // startBtn 可选:传入「快捷邀约」按钮则打开单达人抽屉,否则点「批量邀约」
    async openDialog(timeoutMs, startBtn) {
      const btn = startBtn || findBatchInviteBtn();
      if (!btn) {
        if (!IS_KS && !startBtn) log('未找到「批量邀约带货」按钮(新版达人广场可能已改版;可改用同行合作参考逐个邀约或意向带货达人页)', 'warn');
        else log(startBtn ? '未找到快捷邀约按钮' : '未找到「批量邀约带货」按钮', 'error');
        return null;
      }
      if (IS_KS) {
        // 快手:优先合成点击(实测有效);3秒内抽屉未出现再回退后台可信点击
        const drawerOpen = () => !!findInviteTextarea();
        const opts = { bubbles: true, cancelable: true, view: window, button: 0 };
        await human.tickEngine(); // 拟人节奏:打开弹窗前随机停顿
        btn.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, opts)));
        btn.dispatchEvent(new MouseEvent('mousedown', opts));
        btn.dispatchEvent(new MouseEvent('mouseup', opts));
        btn.dispatchEvent(new MouseEvent('click', opts));
        let opened = false;
        const t0 = Date.now();
        while (Date.now() - t0 < 3000) {
          if (drawerOpen()) { opened = true; break; }
          await engine.pSleep(300);
        }
        if (!opened) {
          log('合成点击未打开抽屉,改用可信点击');
          const ok = await withPanelHidden(async () => {
            btn.scrollIntoView({ block: 'center' });
            // 等滚动位置稳定(页面平滑滚动时坐标会漂移,固定延时可能测到中途坐标)
            let last = null, stable = 0;
            for (let i = 0; i < 12 && stable < 2 && engine.state === 'running'; i++) {
              await engine.pSleep(200);
              const r0 = btn.getBoundingClientRect();
              const key = Math.round(r0.x) + ',' + Math.round(r0.y);
              if (last === key) stable++; else stable = 0;
              last = key;
            }
            const r = btn.getBoundingClientRect();
            return (await trustedClick(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2))).ok;
          });
          if (!ok) { log('可信点击批量邀约按钮失败', 'error'); }
        }
      } else {
        await human.tickEngine(); // 拟人节奏:打开弹窗前随机停顿
        btn.click();
      }
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const ta = findInviteTextarea();
        if (ta) {
          if (IS_KS) engine.parseKsDailyQuota();
          return ta;
        }
        // 额度提示/平台通知会代替邀约抽屉出现;关掉后立即结束本批等待,
        // 由上层暂停并提示人工确认,避免在遮罩下空等完整超时。
        if (dismissBlockingNotice()) {
          log('页面出现平台额度提示,已关闭弹窗;本批不再继续,请人工确认后重试', 'warn');
          return null;
        }
        await engine.pSleep(300);
      }
      return null;
    },

    // 快手:解析抽屉底部的「今日剩余N条发送邀请机会」,写入档位显示
    parseKsDailyQuota() {
      const m = (document.body.textContent || '').match(/今日剩余(\d+)条/);
      if (!m) return;
      const rem = parseInt(m[1], 10);
      const prev = DY.data.quotas.get('快手今日');
      if (prev && prev.total === rem) return;
      DY.data.quotas.set('快手今日', { used: 0, total: rem, text: '快手平台今日剩余邀约次数(打开抽屉时实时读取)', ts: Date.now() });
      DY.events.emit('data', { count: DY.data.count() });
    },

    // 抖音:按设置选择推广商品(邀约抽屉「专属推荐商品」区)
    // 实测弹窗结构:商品名称列表 + 勾选框(无商品ID/无搜索),确认按钮为「添加」
    // mode: default=平台推荐 | all=全选可加商品 | names=按商品名称(部分匹配)指定
    async ensureDyProducts() {
      const s = engine.settings || {};
      const mode = s.dyProductMode || 'default';
      if (mode === 'default') return true;
      const names = String(s.dyProductNames || '').split(/[\s,，、;；]+/).map(x => x.trim()).filter(Boolean);
      if (mode === 'names' && !names.length) return true;
      const drawer = document.querySelector('[class*="drawer-content-wrapper"]');
      if (!drawer) return false;
      // 抽屉已包含全部指定商品 → 无需再开弹窗(平台商品模板记忆,加速后续邀约)
      if (mode === 'names') {
        const dt0 = drawer.textContent || '';
        if (names.every(n => dt0.includes(n))) return true;
      }
      const findModal = () => [...document.querySelectorAll('div')].filter(d => {
        if (d.offsetParent === null) return false;
        const cs = getComputedStyle(d);
        const r = d.getBoundingClientRect();
        return (cs.position === 'fixed' || /modal|dialog/i.test(String(d.className))) && r.width > 500 && r.height > 300;
      }).pop();
      // 关闭商品弹窗(优先弹窗内的关闭按钮,避免误点抽屉的取消)
      const closeModal = async () => {
        const m = findModal();
        if (m) {
          const x = [...m.querySelectorAll('[class*="close"]')].filter(e => e.offsetParent !== null).pop();
          if (x) { await human.think(150, 500); try { x.click(); } catch (e) { /* ignore */ } await engine.pSleep(500); return; }
          const cancel = [...m.querySelectorAll('button')]
            .filter(b => b.offsetParent !== null && /^(取消|关闭)$/.test((b.textContent || '').replace(/\s/g, ''))).pop();
          if (cancel) { await human.think(150, 500); try { cancel.click(); } catch (e) { /* ignore */ } await engine.pSleep(500); }
        }
      };
      // 打开商品选择弹窗(「添加商品」按钮;抽屉商品区渲染有延迟,轮询最多5秒)
      let addBtn = null;
      const dl0 = Date.now() + 5000;
      while (Date.now() < dl0 && engine.state !== 'stopping') {
        addBtn = [...drawer.querySelectorAll('button, span, div')]
          .filter(e => /^添加商品$/.test((e.textContent || '').replace(/\s/g, '')) && e.offsetParent !== null).pop();
        if (addBtn) break;
        await engine.pSleep(400);
      }
      if (!addBtn) { log('未找到「添加商品」按钮,保持平台推荐商品', 'warn'); return false; }
      try { window.__dyPeerStage = 'dy-product-modal'; } catch (e) { /* ignore */ }
      await human.tickEngine(); // 拟人节奏:打开商品弹窗前停顿
      addBtn.click();
      // 等弹窗出现(现查浮层)
      let modal = null;
      const dl = Date.now() + 10000;
      while (Date.now() < dl && engine.state !== 'stopping') {
        await engine.pSleep(500);
        modal = findModal();
        if (modal && /商品信息|达人佣金|到手价/.test(modal.textContent || '')) break; // 确认是商品弹窗
        modal = null;
      }
      if (!modal) { log('商品选择弹窗未出现,保持平台推荐商品', 'warn'); return false; }
      // 等商品行渲染
      let rows = [];
      const dl2 = Date.now() + 8000;
      while (Date.now() < dl2 && engine.state !== 'stopping') {
        modal = findModal() || modal;
        rows = [...modal.querySelectorAll('tr')].filter(tr => tr.getBoundingClientRect().height > 30
          && /到手价|佣金/.test(tr.textContent || ''));
        if (rows.length) break;
        await engine.pSleep(500);
      }
      if (!rows.length) { log('商品列表为空,保持平台推荐商品', 'warn'); await closeModal(); return false; }
      // 勾选/取消勾选(现查现用)
      let matched = 0;
      for (const tr of rows) {
        const text = tr.textContent || '';
        let want;
        if (mode === 'all') want = true;
        else want = names.some(n => text.includes(n)); // 指定名称:命中则勾选,未命中则取消
        if (want) matched++;
        let cb = tr.querySelector('input[type="checkbox"]');
        if (!cb) continue;
        if (want && !cb.checked) {
          cb.click();
          await human.tickEngine();
          if (!(tr.querySelector('input[type="checkbox"]') || {}).checked) {
            const wrap = cb.closest('label') || cb.parentElement;
            if (wrap) { wrap.click(); await human.tickEngine(); }
          }
        } else if (!want && cb.checked) {
          cb.click();
          await human.tickEngine();
        }
      }
      if (mode === 'names' && !matched) {
        log('未匹配到指定商品名称,保持平台推荐商品', 'warn');
        await closeModal();
        return false;
      }
      // 确认:实测按钮文案为「添加」
      const okBtn = [...document.querySelectorAll('button')]
        .filter(b => b.offsetParent !== null && /^(添加|确定|确认|完成)$/.test((b.textContent || '').replace(/\s/g, ''))).pop();
      if (!okBtn) { log('商品弹窗未找到「添加」按钮', 'warn'); await closeModal(); return false; }
      await human.tickEngine(); // 拟人节奏:确认添加商品前停顿
      okBtn.click();
      await engine.pSleep(1800);
      if (findModal()) { // 保险:添加后弹窗未自动关闭时手动关闭,避免挡住发送按钮
        await closeModal();
      }
      // 验证:抽屉商品数/名称变化
      const dt = (document.querySelector('[class*="drawer-content-wrapper"]') || { textContent: '' }).textContent || '';
      if (mode === 'names') {
        const miss = names.filter(n => !dt.includes(n));
        if (miss.length) log('部分商品未加入:' + miss.join(', '), 'warn');
        else log('已按指定商品添加: ' + names.join(', '));
      } else {
        log('已全选可加商品');
      }
      return true;
    },

    // 等待邀约弹窗出现(抖音;单达人邀约与同行邀约共用)
    async waitForInviteDialog(timeoutMs) {
      const deadline = Date.now() + (timeoutMs || 8000);
      while (Date.now() < deadline && engine.state !== 'stopping') {
        const ta = findInviteTextarea();
        if (ta) return ta;
        await engine.pSleep(300);
      }
      return null;
    },

    // ---- 快手逐个快捷邀约:找一行可见候选 → 点该行「快捷邀约」→ 单达人抽屉 → 发送弹窗链 ----
    // 返回 { hit: 达人 | null, res: doSend结果 | null }
    async ksSingleSend() {
      const s = engine.settings;
      // 候选池不足时先补数据
      if (!engine.candidates().length) await engine.collectMore(3);
      const cands = engine.candidates();
      const byNick = new Map();
      for (const c of cands) { if (c.nickname && !byNick.has(c.nickname)) byNick.set(c.nickname, c); }
      for (const cb of getRowCheckboxes()) {
        if (engine.state !== 'running') return { hit: null, res: null };
        const row = ksRowOf(cb);
        if (!row) continue;
        const text = row.textContent || '';
        if (/已邀约|已申请/.test(text)) continue;
        let hit = null;
        for (const [nick, cand] of byNick) { if (text.includes(nick)) { hit = cand; break; } }
        if (!hit) continue;
        const btn = [...row.querySelectorAll('button, a, span, div')]
          .filter(e => (e.textContent || '').replace(/\s/g, '') === '快捷邀约' && e.offsetParent !== null)
          .pop();
        if (!btn) continue;
        const ta = await engine.openDialog(s.dialogWaitMs, btn);
        if (engine.state !== 'running') return { hit, res: null };
        if (!ta) { log('「' + hit.nickname + '」的快捷邀约抽屉未出现,跳过', 'warn'); continue; }
        engine.pendingSelected = [hit];
        const res = await engine.doSend(ta);
        engine.pendingSelected = [];
        return { hit, res };
      }
      return { hit: null, res: null };
    },

    // 快手:确保抽屉内商品符合设置(全选 / 指定商品ID / 自动选第一个)
    // 注意:批量抽屉与快捷邀约(单发)抽屉的商品模板相互独立,单发抽屉首次为空,需逐次确保
    // 关键:勾选商品后 React 会重渲染弹窗,所有元素引用必须现查现用,不能缓存
    async ensureKsProducts() {
      const s = engine.settings;
      const drawerNow = () => document.querySelector('[class*="drawer-content-wrapper"]');
      // 成功判定只看抽屉区域:无「暂无商品」且商品数≥1(杜绝弹窗残留文本误判)
      const drawerHasProduct = () => {
        const d = drawerNow();
        if (!d) return false;
        const t = d.textContent || '';
        if (/请添加商品|暂无商品/.test(t)) return false;
        return /已选择商品数[:：]\s*[1-9]/.test(t) || (t.includes('¥') && !/暂无商品/.test(t));
      };
      const mode = s.ksProductMode || 'first';
      const wantIds = mode === 'ids'
        ? String(s.ksProductIds || '').split(/[\s,，、;；]+/).map(x => x.trim()).filter(x => /^\d+$/.test(x))
        : [];
      // 指定ID:抽屉商品里已包含全部期望ID则无需操作
      if (wantIds.length) {
        const t = drawerNow()?.textContent || '';
        if (wantIds.every(id => t.includes(id))) return true;
      }
      // 全选:抽屉商品数与上次全选结果一致则无需操作(平台记忆模板)
      if (mode === 'all' && engine._ksAllCount) {
        const m = (drawerNow()?.textContent || '').match(/已选择商品数[:：]\s*(\d+)\s*\//);
        if (m && parseInt(m[1], 10) === engine._ksAllCount) return true;
      }
      if (mode === 'first' && drawerHasProduct()) return true;
      // 打开商品弹窗
      const opened = await engine.ksOpenProductModal();
      if (!opened) { log('未打开商品选择弹窗', 'warn'); return false; }
      let result = false;
      if (mode === 'all') {
        // 全选商品(含弹窗内翻页)
        const ok = await engine.ksCheckAllProducts();
        if (ok) {
          result = true;
          log('已全选商品');
        } else if (drawerHasProduct()) {
          // 未能勾选(可能已全部选中)且抽屉已有商品:关闭弹窗保留
          const cancel = [...document.querySelectorAll('button')].filter(b => b.offsetParent && (b.textContent || '').replace(/\s/g, '') === '取消').pop();
          if (cancel) { await human.think(200, 600); cancel.click(); }
          await engine.pSleep(800);
          return true;
        } else {
          // 兜底:自动勾选第一个商品
          result = await engine.ksCheckFirstProduct();
        }
      } else if (wantIds.length) {
        // 逐个ID搜索并勾选
        const matched = [];
        for (const id of wantIds) {
          const ok = await engine.ksSearchAndCheckProduct(id);
          if (ok) matched.push(id);
          else log(`商品列表中未找到指定ID ${id}`, 'warn');
        }
        if (matched.length) {
          // 取消勾选不在期望集合内的商品(精确按ID选择)
          await engine.ksUncheckOtherProducts(wantIds);
          result = true;
          log('已按指定商品ID勾选: ' + matched.join(', '));
        } else if (drawerHasProduct()) {
          // 指定ID都没找到但抽屉已有商品:关闭弹窗保留现有商品
          const cancel = [...document.querySelectorAll('button')].filter(b => b.offsetParent && (b.textContent || '').replace(/\s/g, '') === '取消').pop();
          if (cancel) { await human.think(200, 600); cancel.click(); }
          await engine.pSleep(800);
          return true;
        } else {
          // 兜底:自动勾选第一个商品
          const ok = await engine.ksCheckFirstProduct();
          result = ok;
        }
      } else {
        result = await engine.ksCheckFirstProduct();
      }
      if (!result) return false;
      // 确认并验证
      const ok2 = await engine.ksConfirmProductModal();
      // 全选:记录勾选数量,后续抽屉直接比对跳过
      if (ok2 && mode === 'all') {
        const m = (drawerNow()?.textContent || '').match(/已选择商品数[:：]\s*(\d+)\s*\//);
        if (m) engine._ksAllCount = parseInt(m[1], 10);
      }
      return ok2;
    },

    // 快手:打开商品选择弹窗(「添加商品」空状态 / 「选择商品」已有条目区)
    async ksOpenProductModal() {
      const drawerNow = () => document.querySelector('[class*="drawer-content-wrapper"]');
      const openBtn = [...(drawerNow()?.querySelectorAll('button, span, div') || [])]
        .filter(e => /^(添加商品|去添加|选择商品)$/.test((e.textContent || '').replace(/\s/g, '')) && e.offsetParent !== null).pop()
        || [...document.querySelectorAll('button, span, div')]
          .filter(e => /^(添加商品|去添加|选择商品)$/.test((e.textContent || '').replace(/\s/g, '')) && e.offsetParent !== null).pop();
      if (!openBtn) return false;
      await human.tickEngine(); // 拟人节奏:打开商品弹窗前停顿
      openBtn.click();
      // 等弹窗出现(全页可见「确认」按钮 = 弹窗已开;最多10秒)
      const dl = Date.now() + 10000;
      while (Date.now() < dl && engine.state !== 'stopping') {
        await engine.pSleep(500);
        if (engine.ksFindConfirmBtn()) return true;
      }
      return false;
    },

    // 快手商品弹窗:全局定位「确认」按钮(抽屉/面板均无「确认」按钮,唯一性可靠)
    ksFindConfirmBtn() {
      return [...document.querySelectorAll('button')]
        .filter(b => b.offsetParent && (b.textContent || '').replace(/\s/g, '') === '确认' && !b.closest('#dy-invite-panel')).pop() || null;
    },
    // 快手商品弹窗:全部商品行(现查;按商品ID去重,每个商品取最内层一行)
    ksModalRows() {
      const rows = [...document.querySelectorAll('tr, [class*="row"], [class*="item"]')]
        .filter(r => /商品ID[:：]\s*\d+/.test(r.textContent || '') && (r.textContent || '').includes('¥') && r.offsetParent !== null
          && !r.closest('#dy-invite-panel'));
      const byId = new Map();
      for (const r of rows) {
        const m = (r.textContent || '').match(/商品ID[:：]\s*(\d+)/);
        if (!m) continue;
        const prev = byId.get(m[1]);
        if (!prev || (r.textContent || '').length < (prev.textContent || '').length) byId.set(m[1], r);
      }
      return [...byId.values()];
    },
    // 快手商品弹窗:弹窗根容器(从「确认」按钮向上找足够大的容器;找不到返回 null)
    ksModalRoot() {
      const confirm = engine.ksFindConfirmBtn();
      if (!confirm) return null;
      let m = confirm;
      for (let i = 0; i < 15 && m; i++) {
        m = m.parentElement;
        if (!m) break;
        const r = m.getBoundingClientRect();
        if (r.height > 400 && r.width > 500) return m;
      }
      return null;
    },
    // 快手:全选商品(当前页全部勾选 + 弹窗内翻页逐页勾选,最多10页)
    async ksCheckAllProducts() {
      let touched = false;
      for (let page = 0; page < 10; page++) {
        // 等当前页商品行出现
        let rows = [];
        const dl = Date.now() + 5000;
        while (Date.now() < dl && engine.state !== 'stopping') {
          rows = engine.ksModalRows();
          if (rows.length) break;
          await engine.pSleep(400);
        }
        if (!rows.length) break;
        // 勾选本页所有未选中的商品
        for (const row of rows) {
          const cb = row.querySelector('input[type="checkbox"]');
          if (!cb) continue;
          if (!cb.checked) {
            cb.click();
            await engine.pSleep(rand(180, 420));
            const cb2 = row.querySelector('input[type="checkbox"]');
            if (cb2 && !cb2.checked) {
              const wrap = cb.closest('label') || cb.parentElement;
              if (wrap) { wrap.click(); await engine.pSleep(rand(150, 350)); }
            }
            touched = true;
          }
        }
        // 弹窗内翻页(只认弹窗容器内的分页,排除主列表分页)
        const root = engine.ksModalRoot();
        const next = root ? [...root.querySelectorAll('li[class*="pagination-next"]')].find(li => {
          if (!li.offsetParent) return false;
          if (li.getAttribute('aria-disabled') === 'true') return false;
          if (/disabled/i.test(String(li.className))) return false;
          return true;
        }) : null;
        if (!next) break;
        await human.tickEngine(); // 拟人节奏:弹窗内翻页前停顿
        const opts = { bubbles: true, cancelable: true, view: window };
        next.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, opts)));
        next.dispatchEvent(new MouseEvent('mousedown', opts));
        next.dispatchEvent(new MouseEvent('mouseup', opts));
        next.dispatchEvent(new MouseEvent('click', opts));
        await engine.pSleep(rand(1000, 1600));
      }
      return touched;
    },
    // 快手商品弹窗:商品ID搜索框 + 查询按钮
    ksModalSearch() {
      const confirm = engine.ksFindConfirmBtn();
      const scope = confirm ? (confirm.closest('[class*="modal"], [class*="Modal"], [class*="dialog"], [class*="Dialog"]') || document) : document;
      const input = [...scope.querySelectorAll('input')].filter(i => i.offsetParent !== null && /商品ID|请输入/.test(i.placeholder || '')).pop() || null;
      const searchBtn = [...scope.querySelectorAll('button')].filter(b => b.offsetParent && (b.textContent || '').replace(/\s/g, '') === '查询').pop() || null;
      return { input, searchBtn };
    },
    // 快手:勾选一行商品(checkbox 无效时点外层 label;返回最终勾选状态,现查现用)
    async ksCheckRow(row) {
      const m = (row.textContent || '').match(/商品ID[:：]\s*(\d+)/);
      const id = m ? m[1] : null;
      let cb = row.querySelector('input[type="checkbox"]');
      if (!cb) return false;
      if (!cb.checked) {
        cb.click();
        await engine.pSleep(400);
        cb = row.querySelector('input[type="checkbox"]') || cb;
        if (!cb.checked) {
          const wrap = cb.closest('label') || cb.parentElement;
          if (wrap) { wrap.click(); await engine.pSleep(rand(150, 350)); }
        }
      }
      // 重渲染后重新查询该ID行的勾选状态
      const rowNow = id ? engine.ksModalRows().find(r => new RegExp('商品ID[:：]\\s*' + id).test(r.textContent || '')) : null;
      const cbNow = (rowNow || row).querySelector('input[type="checkbox"]');
      return !!(cbNow && cbNow.checked);
    },
    // 快手:按商品ID在弹窗内搜索并勾选
    async ksSearchAndCheckProduct(id) {
      const { input, searchBtn } = engine.ksModalSearch();
      if (input && searchBtn) {
        // 通过弹窗自带的商品ID搜索精确定位(分段输入+停顿,模拟真人)
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        if (human.cfg.enabled && id.length > 6) {
          const chunks = 3;
          for (let i = 1; i <= chunks; i++) {
            setter.call(input, id.slice(0, Math.ceil(id.length * i / chunks)));
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await engine.pSleep(rand(80, 180));
          }
        } else {
          setter.call(input, id);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await human.tickEngine();
        searchBtn.click();
        await engine.pSleep(rand(1200, 1800));
      }
      // 现查包含该ID的商品行
      const dl = Date.now() + 5000;
      while (Date.now() < dl && engine.state !== 'stopping') {
        const row = engine.ksModalRows().find(r => new RegExp('商品ID[:：]\\s*' + id).test(r.textContent || ''));
        if (row) {
          const ok = await engine.ksCheckRow(row);
          if (ok) return true;
        }
        await engine.pSleep(500);
      }
      return false;
    },
    // 快手:取消勾选不在期望ID集合内的已选商品
    async ksUncheckOtherProducts(wantIds) {
      const rows = engine.ksModalRows();
      for (const row of rows) {
        const m = (row.textContent || '').match(/商品ID[:：]\s*(\d+)/);
        if (!m) continue;
        if (wantIds.includes(m[1])) continue;
        const cb = row.querySelector('input[type="checkbox"]');
        if (cb && cb.checked) {
          cb.click();
          await engine.pSleep(rand(150, 350));
          const cb2 = row.querySelector('input[type="checkbox"]');
          if (cb2 && cb2.checked) {
            const wrap = cb.closest('label') || cb.parentElement;
            if (wrap) { wrap.click(); await engine.pSleep(rand(150, 350)); }
          }
        }
      }
    },
    // 快手:兜底自动勾选第一个商品行
    async ksCheckFirstProduct() {
      const dl = Date.now() + 8000;
      while (Date.now() < dl && engine.state !== 'stopping') {
        const row = engine.ksModalRows()[0];
        if (row) {
          const ok = await engine.ksCheckRow(row);
          if (ok) return true;
        }
        await engine.pSleep(500);
      }
      return false;
    },
    // 快手:点击弹窗「确认」并验证抽屉内商品就位(合成点击无效自动升级可信点击)
    async ksConfirmProductModal() {
      const drawerNow = () => document.querySelector('[class*="drawer-content-wrapper"]');
      const drawerHasProduct = () => {
        const d = drawerNow();
        if (!d) return false;
        const t = d.textContent || '';
        if (/请添加商品|暂无商品/.test(t)) return false;
        return /已选择商品数[:：]\s*[1-9]/.test(t) || (t.includes('¥') && !/暂无商品/.test(t));
      };
      const tryConfirm = async (useTrusted) => {
        const btn = engine.ksFindConfirmBtn();
        if (!btn) return;
        if (!useTrusted) { btn.click(); return; }
        const r = btn.getBoundingClientRect();
        await trustedClick(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2));
      };
      await human.tickEngine(); // 拟人节奏:确认商品前停顿
      await tryConfirm(false);
      const dl = Date.now() + 6000;
      let upgraded = false;
      while (Date.now() < dl && engine.state !== 'stopping') {
        await engine.pSleep(600);
        if (!engine.ksFindConfirmBtn() && drawerHasProduct()) return true;
        if (!upgraded && engine.ksFindConfirmBtn()) {
          upgraded = true;
          await tryConfirm(true);
        }
      }
      return drawerHasProduct();
    },

    // 快手:发送后的弹窗链处理(25秒内逐层应对,抽屉关闭即视为发送完成)
    // ①「邀约提示」校验弹窗 → 点「继续发送邀约」
    // ②「部分邀约发送失败」弹窗 → 提取达人ID → 点「知道了」→ 关闭抽屉
    async handleKsPostSend() {
      const deadline = Date.now() + 25000;
      let failedIds = [];
      while (Date.now() < deadline && engine.state !== 'stopping') {
        const body = document.body.textContent || '';
        // 部分邀约发送失败:命中7天规则的达人ID全部记入黑名单
        if (/部分邀约发送失败/.test(body)) {
          failedIds = [...body.matchAll(/达人ID[:：]\s*(\d+)/g)].map(m => 'ks' + m[1]);
          const okBtn = [...document.querySelectorAll('button')].find(b => b.offsetParent && (b.textContent || '').replace(/\s/g, '') === '知道了');
          if (okBtn) { await human.think(200, 600); try { okBtn.click(); } catch (e) { /* ignore */ } await engine.pSleep(800); }
          // 抽屉仍开着 → 取消本批
          const drawerOpen = !!findInviteTextarea();
          if (drawerOpen) {
            const cb = findCancelBtn();
            if (cb) { try { cb.click(); } catch (e) { /* ignore */ } await engine.pSleep(800); }
          }
          // 抽屉是自己关掉的 = 没被点名的达人已经发出去;还开着就被取消 = 这一批到底发没发说不准,调用方不能记成功
          return { outcome: 'partial-failed', failedIds, sentRest: !drawerOpen, toast: '部分邀约发送失败(近7天有未处理邀约单)' };
        }
        // 邀约提示校验弹窗 → 继续发送邀约
        const contBtn = [...document.querySelectorAll('button')].find(b => b.offsetParent && (b.textContent || '').replace(/\s/g, '') === '继续发送邀约');
        if (contBtn) {
          await human.think(300, 900);
          // 停顿期间可能点了停止：「继续发送邀约」会完成一次真实发送，必须再确认一次（2026-12-06 审查 P1-2）
          if (engine.state === 'stopping') return { outcome: 'unknown', toast: '已停止，发送结果未知' };
          try { contBtn.click(); } catch (e) { /* ignore */ }
          await engine.pSleep(1500);
          continue;
        }
        // 抽屉已关闭 = 发送完成
        if (!findInviteTextarea() && !document.querySelector('[class*="drawer-content-wrapper"]')) {
          return { outcome: 'sent', toast: lastToastText() };
        }
        await engine.pSleep(500);
      }
      // 发送点击已经发生，随后才收到停止：不能当成超时/失败，调用方按"结果未知"处理（P1-5）
      if (engine.state === 'stopping') return { outcome: 'unknown', toast: '已停止，发送结果未知' };
      return { outcome: 'timeout', toast: lastToastText() };
    },

    async doSend(ta) {
      const s = engine.settings;

      // ---- 快手流程:商品自动添加 → 描述模板 → 可信点击发送(失败转人工) ----
      if (IS_KS) {
        const prodOk = await engine.ensureKsProducts();
        if (engineStopped()) return SEND_ABORTED;
        if (!prodOk) log('商品自动添加未成功,如发送失败请检查抽屉内商品', 'warn');
        // 商品操作会重绘抽屉,重新获取描述输入框引用
        const ta2 = findInviteTextarea() || ta;
        const ksDesc = (s.ksDesc || '').trim();
        if (ksDesc && !(ta2.value || '').trim()) {
          // 先试 DOM 填充(若平台已放开受控限制则免注入)
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta2, ksDesc.slice(0, 500));
          ta2.dispatchEvent(new Event('input', { bubbles: true }));
          await engine.pSleep(600);
          if (!(ta2.value || '').trim()) {
            // 值被 React 受控组件重置 → 回退后台可信键盘输入
            // (面板可能遮挡抽屉内的输入框,输入期间临时隐藏)
            const typed = await withPanelHidden(async () => {
              const tr = ta2.getBoundingClientRect();
              return await trustedType(Math.round(tr.x + tr.width / 2), Math.round(tr.y + tr.height / 2), ksDesc.slice(0, 500));
            });
            if (typed) {
              await engine.pSleep(600);
              log('带货描述已通过可信输入填充');
            }
          } else {
            log('带货描述已填充');
          }
          await engine.pSleep(400);
        }
        const msg = (ta2.value || '').trim();
        if (!msg) {
          engine.pause('带货描述为空,请在抽屉中手动填写后继续');
          DY.events.emit('manual-send-needed', {});
          return { ok: false, reason: 'no-template' };
        }
        if (engineStopped()) return SEND_ABORTED;
        // 抽屉仍开着:解析今日剩余邀约次数(打开瞬间可能尚未渲染)
        engine.parseKsDailyQuota();
        // 平台今日配额用完:发送按钮会禁用,立即暂停并明示原因(避免反复「未找到按钮」)
        const ksQ = DY.data.quotas.get('快手今日');
        if (ksQ && ksQ.total <= 0) {
          engine.pause('快手平台今日邀约配额已用完(今日剩余0条),请明日再试');
          DY.events.emit('quota-exhausted', { platform: 'kuaishou' });
          return { ok: false, reason: 'quota-exhausted' };
        }
        // 等待发送按钮就绪
        let sendBtn = null;
        const btnDeadline = Date.now() + 2500;
        while (Date.now() < btnDeadline) {
          sendBtn = findSendBtn();
          if (sendBtn) break;
          await engine.pSleep(300);
        }
        if (!sendBtn) {
          // 按钮存在但禁用(配额不足/表单未就绪):读取抽屉配额明示原因
          const disabledBtn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').includes(CFG.text.sendBtn) && b.offsetParent);
          if (disabledBtn && disabledBtn.disabled) {
            const qm = (document.body.textContent || '').match(/今日剩余(\d+)条/);
            const left = qm ? parseInt(qm[1], 10) : null;
            engine.pause('「发送邀请」按钮不可用' + (left != null ? '(今日剩余' + left + '条)' : '') + ',已达平台今日配额上限,请明日再试');
            DY.events.emit('quota-exhausted', { platform: 'kuaishou', remaining: left });
            return { ok: false, reason: 'quota-exhausted' };
          }
          log('未找到「发送邀请」按钮', 'error');
          return { ok: false, reason: 'no-send-btn' };
        }
        if (engineStopped()) return SEND_ABORTED;
        // 优先合成点击(实测有效);出现校验弹窗/抽屉关闭即认为生效,否则回退可信点击
        const sendEffective = () => /继续发送邀约|部分邀约发送失败/.test(document.body.textContent || '')
          || (!findInviteTextarea() && !document.querySelector('[class*="drawer-content-wrapper"]'));
        await human.tickEngine(); // 拟人节奏:发送前随机停顿
        if (engineStopped()) return SEND_ABORTED; // 拟人停顿期间用户可能点了停止
        try { sendBtn.click(); } catch (e) { /* ignore */ }
        await engine.pSleep(1500);
        let effective = sendEffective();
        const effT0 = Date.now();
        while (!effective && Date.now() - effT0 < 2500) {
          await engine.pSleep(400);
          effective = sendEffective();
        }
        let trusted = { ok: true };
        if (!effective) {
          if (engineStopped()) return SEND_ABORTED; // 已经点了停止,不再补第二次(可信)点击
          log('合成点击发送无反应,改用可信点击');
          // 可信点击(后台注入;ShopPilot 下自动退回 DOM 点击)
          // (面板可能遮挡抽屉内的发送按钮,点击期间临时隐藏)
          trusted = await withPanelHidden(async () => {
            const rr = sendBtn.getBoundingClientRect();
            if (rr.y < 0 || rr.y > window.innerHeight - 10) sendBtn.scrollIntoView({ block: 'center' });
            await engine.pSleep(300);
            if (engineStopped()) return { ok: false, err: 'stopped' };
            const r2 = sendBtn.getBoundingClientRect();
            return await trustedClick(Math.round(r2.x + r2.width / 2), Math.round(r2.y + r2.height / 2));
          });
        }
        if (engineStopped()) return SEND_ABORTED;
        if (!trusted.ok) {
          log('可信点击失败(' + (trusted.err || '未知') + '),请手动点击「发送邀请」(2分钟内完成)', 'warn');
          engine.pause('请在抽屉中点击「发送邀请」完成本批发送');
          DY.events.emit('manual-send-needed', { msg });
          return { ok: false, reason: 'ks-manual-send', msg };
        }
        await engine.pSleep(1200);
        // 发送后弹窗链:邀约提示校验(继续发送邀约)→ 创建成功/部分邀约发送失败(知道了)
        const post = await engine.handleKsPostSend();
        if (post.outcome === 'sent') return { ok: true, toast: post.toast, msg };
        if (post.outcome === 'unknown') return { ok: false, reason: 'unknown', toast: post.toast, msg };
        if (post.outcome === 'partial-failed') return { ok: false, reason: 'has-pending-invite', failedIds: post.failedIds, sentRest: post.sentRest === true, toast: post.toast, msg };
        return { ok: false, reason: 'send-timeout', toast: post.toast, msg };
      }

      // ---- 抖音流程 ----
      // 指定推广商品(设置了商品ID时,在发送前加入专属推荐商品区;失败不阻塞)
      try { await engine.ensureDyProducts(); } catch (e) { /* 保持平台推荐商品 */ }
      if (engineStopped()) return SEND_ABORTED;
      // 话术以弹窗中平台记忆的邀约信息为准,为空则交人工填写
      try { window.__dyPeerStage = 'dy-msg'; } catch (e) { /* ignore */ }
      const msg = (ta.value || '').trim();
      if (!msg) {
        engine.pause('邀约信息为空,请在弹窗中手动填写话术');
        DY.events.emit('manual-send-needed', {});
        return { ok: false, reason: 'no-template' };
      }
      // 检查联系方式是否为空(联系方式预填是异步的,最多等 3 秒)
      try { window.__dyPeerStage = 'dy-contact'; } catch (e) { /* ignore */ }
      let contactOk = false;
      const cDeadline = Date.now() + 3000;
      while (Date.now() < cDeadline && !engineStopped()) {
        const cins = contactInputs();
        if (!cins.length || cins.some(i => (i.value || '').trim())) { contactOk = true; break; }
        await engine.pSleep(300);
      }
      if (engineStopped()) return SEND_ABORTED;
      if (!contactOk) {
        engine.pause('联系方式为空,请在弹窗中手动补全手机号或微信号');
        DY.events.emit('manual-send-needed', {});
        return { ok: false, reason: 'contact-missing' };
      }
      try { window.__dyPeerStage = 'dy-findbtn'; } catch (e) { /* ignore */ }

      // 等待发送按钮就绪(描述输入后 UI 需要短暂更新,轮询重试)
      let sendBtn = null;
      const btnDeadline = Date.now() + 2500;
      while (Date.now() < btnDeadline && !engineStopped()) {
        sendBtn = findSendBtn();
        if (sendBtn) break;
        await engine.pSleep(300);
      }
      if (engineStopped()) return SEND_ABORTED;
      if (!sendBtn) { log('未找到「确认发送」按钮', 'error'); return { ok: false, reason: 'no-send-btn' }; }
      try { window.__dyPeerStage = 'dy-click'; } catch (e) { /* ignore */ }
      await human.tickEngine(); // 拟人节奏:发送前随机停顿
      if (engineStopped()) return SEND_ABORTED; // 拟人停顿期间用户可能点了停止
      sendBtn.click();

      // 短等检测平台规则错误(如「近7天有未处理/被拒绝的邀约单」,抽屉不会关闭)
      await engine.pSleep(1800);
      const earlyToast = lastToastText();
      if (/未处理|被拒绝的邀约单/.test(earlyToast)) {
        return { ok: false, reason: 'has-pending-invite', toast: earlyToast, msg };
      }
      try { window.__dyPeerStage = 'dy-wait'; } catch (e) { /* ignore */ }

      // 等待发送完成:弹窗内话术输入框消失即视为完成
      // 合成点击 3.5 秒未生效时升级可信点击(平台按钮可能需要真实点击)
      const t0 = Date.now();
      let upgraded = false;
      const deadline = Date.now() + s.sendWaitMs;
      while (Date.now() < deadline) {
        await engine.pSleep(s.pollMs);
        if (!findInviteTextarea()) {
          return { ok: true, toast: lastToastText(), msg };
        }
        // 已经点了停止就不再补第二次(可信)点击;这一次点击之后的结果仍照常等待并记录
        if (!upgraded && !engineStopped() && Date.now() - t0 > 3500) {
          upgraded = true;
          const btn2 = findSendBtn();
          if (btn2) {
            const rr = btn2.getBoundingClientRect();
            if (rr.y < 0 || rr.y > window.innerHeight - 10) btn2.scrollIntoView({ block: 'center' });
            await engine.pSleep(300);
            const r2 = btn2.getBoundingClientRect();
            log('合成点击发送无反应,改用可信点击');
            await withPanelHidden(() => trustedClick(Math.round(r2.x + r2.width / 2), Math.round(r2.y + r2.height / 2)));
          }
        }
      }
      return { ok: false, reason: 'send-timeout', toast: lastToastText(), msg };
    },

    async recordSuccess(batch, msg) {
      const entries = batch.map(it => ({ uid: it.uid, nickname: it.nickname, msg }));
      await DY.store.markInvited(entries);
      for (const it of batch) {
        engine.invitedSet.add(it.uid);
        // 建联权益:按达人所属档位实时累加(仅抖音;快手等级为字符串)
        if (!IS_KS) {
          const b = DY.data.bucketForLevel(it.level);
          DY.data.quotaLocalMap[b] = (DY.data.quotaLocalMap[b] || 0) + 1;
        }
      }
      // 快手:今日剩余邀约次数实时递减(打开抽屉时读到的剩余数)
      if (IS_KS) {
        const kq = DY.data.quotas.get('快手今日');
        if (kq && kq.total > 0) {
          kq.total = Math.max(0, kq.total - batch.length);
          DY.events.emit('data', { count: DY.data.count() });
        }
      }
      const cnt = await DY.store.incrToday(batch.length);
      engine.stats.sent += batch.length;
      DY.events.emit('sent', { batch, msg, todayCount: cnt });
    },

    // ---- 人工补全后发送(邀约信息/联系方式为空时) ----
    async completeManualSend() {
      // 人工补全发送同样受「停止」约束：入口、拟人停顿后、点击前都要重查（2026-12-06 审查 P1-1）
      if (engineStopped()) { log('已停止,不再发送', 'warn'); return; }
      const ta = findInviteTextarea();
      if (!ta) { log('弹窗已不在,无法继续发送', 'warn'); return; }
      const msg = (ta.value || '').trim();
      if (!msg) { log('邀约信息仍为空,请填写后再试', 'warn'); return; }
      const cins = contactInputs();
      if (cins.length && cins.every(i => !(i.value || '').trim())) {
        log('联系方式仍为空,请填写后再试', 'warn');
        return;
      }
      const sendBtn = findSendBtn();
      if (!sendBtn) { log('未找到「确认发送」按钮', 'error'); return; }
      await human.think(300, 900); // 拟人节奏:人工补全后发送前的停顿
      if (engineStopped()) { log('已停止,不再发送', 'warn'); return; }
      sendBtn.click();
      const deadline = Date.now() + (engine.settings.sendWaitMs || 20000);
      while (Date.now() < deadline) {
        await sleepRaw(300);
        if (!findInviteTextarea()) {
          // 记录本批勾选的达人
          if (engine.pendingSelected && engine.pendingSelected.length) {
            await engine.recordSuccess(engine.pendingSelected, msg);
          }
          engine.pendingSelected = [];
          log('人工确认发送完成');
          DY.events.emit('manual-sent');
          // 点击已经发生、平台确认已关闭抽屉：即使这期间点了停止，也要如实记录这次发送；
          // 但绝不再把停止态覆盖成 running，也不重新拉起主循环（2026-12-06 审查 P1-1）。
          if (engine.state !== 'stopping') {
            engine.state = 'running';
            engine.pauseReason = '';
            DY.events.emit('state', engine.state);
            // 补齐人工操作后继续自动化(原循环已退出时重新拉起,否则会卡在「执行中」无循环)
            if (!engine.loopAlive) {
              engine.loop().catch(err => {
                log('引擎异常: ' + (err && err.message || err), 'error');
                engine.state = 'idle';
                DY.events.emit('state', engine.state);
              });
            }
          }
          return;
        }
      }
      log('人工发送等待超时,请检查页面', 'error');
    },

    // ---- 主循环 ----
    loopAlive: false,
    async loop() {
      // 同一页面只允许一条主循环(连点保护之外的兜底:两条循环会双倍发送、互相抢弹窗)
      if (engine.loopAlive) { log('主循环已在运行,忽略重复启动', 'warn'); return; }
      const s = engine.settings;
      engine.loopAlive = true;
      try {
        await engine.loopBody();
      } catch (err) {
        log('引擎异常: ' + (err && err.message || err), 'error');
        engine.state = 'idle';
        engine.pauseReason = '';
      } finally {
        engine.loopAlive = false;
      }
      // 正常结束或停止收尾:running/stopping 都归位 idle(paused 保留,等待继续)
      if (engine.state !== 'paused') {
        engine.state = 'idle';
        engine.pauseReason = '';
        // 主循环已退出,清掉持久化标记。
        DY.store.setRunning(false);
        DY.events.emit('state', engine.state);
      }
    },

    async loopBody() {
      let s = engine.settings;
      let consecutiveEmpty = 0; // 连续无可勾选批数(候选耗尽/配额不足时避免无限循环)
      while (engine.state === 'running') {
        // 每一轮都读最新设置:运行中调低「每日上限」要立刻生效。
        // 此前这里是开跑时的快照,改了设置对正在跑的任务不起作用(2026-12-05 审查)。
        s = engine.settings || s;
        // 平台额度/风控提示可能在任何一批之间弹出;先关掉再判断配额。
        if (dismissBlockingNotice()) await engine.pSleep(600);
        // 每日限额
        const today = await DY.store.todayCount();
        const dailyLimit = parseDailyLimit(s.dailyLimit);
        const remainingToday = Math.max(0, dailyLimit - today);
        if (remainingToday <= 0) {
          engine.pause(`已达今日上限 ${today}/${dailyLimit}`);
          break;
        }

        // 建联权益剩余检查:所有已知档位全部用完才暂停;单档用完的达人在候选筛选中自动跳过
        const allQ = DY.data.quotaAll();
        if (allQ.length && allQ.every(q => q.remaining <= 0)) {
          engine.pause(`本周建联权益已用完: ${allQ.map(q => `${q.bucket} ${q.used}/${q.total}`).join(', ')}`);
          break;
        }

        // 快手:已知今日配额用完(打开过抽屉后即有数据)→ 立即暂停
        if (IS_KS) {
          const ksQ = DY.data.quotas.get('快手今日');
          if (ksQ && ksQ.total <= 0) {
            engine.pause('快手平台今日邀约配额已用完(今日剩余0条),请明日再试');
            break;
          }
        }

        // ---- 快手逐个快捷邀约模式:一次一位,颗粒度细,单个失败不影响其他 ----
        if (IS_KS && s.ksSendMode === 'single') {
          try {
            // 清理上次中断遗留的抽屉
            if (document.querySelector('[class*="drawer-content-wrapper"]')) {
              const cb0 = findCancelBtn();
              if (cb0) { try { cb0.click(); } catch (e) { /* ignore */ } }
              await engine.pSleep(800);
            }
            const r = await engine.ksSingleSend();
            // ksSingleSend 在"发送点击后才收到停止"时会返回 reason=unknown；这个结果必须先于
            // running 守卫处理，否则会被当成普通中断直接 break，永远走不到下面的分支（2026-12-06 审查 P3-14）。
            if (r && r.res && (r.res.reason === 'unknown' || r.res.reason === 'stopped')) {
              if (r.res.reason === 'unknown') {
                engine.uncertainSet.add(r.hit.uid);
                log(`「${r.hit.nickname}」停止后发送结果未知，已跳过（请到平台核对）`, 'warn');
              }
              break;
            }
            if (engine.state !== 'running') break;
            if (!r.hit) {
              // 当前页无可发候选行:翻页继续(上限10次,防止候选耗尽后无限翻页)
              if (!engine._ksPageFlips) engine._ksPageFlips = 0;
              let advanced = false;
              let advanced2 = false;
              if (engine._ksPageFlips < 10) {
                advanced = await engine.gotoNextPage();
                if (advanced) engine._ksPageFlips++;
              }
              if (!advanced) {
                await engine.collectMore(s.rowsPerBatch);
                if (engine._ksPageFlips < 10) {
                  advanced2 = await engine.gotoNextPage();
                  if (advanced2) engine._ksPageFlips++;
                }
                if (!advanced2) {
                  // 翻页到顶也找不到可发送的行:候选为空直接暂停;候选还有(页面与捕获数据对不上)
                  // 同样不能每 1.5 秒空转下去——此前这种情况下会无限循环且不打任何日志
                  // (2026-12-05 审查)。连续 3 轮没有任何进展就暂停并说明原因。
                  engine._ksStalledRounds = (engine._ksStalledRounds || 0) + 1;
                  if (!engine.candidates().length || engine._ksStalledRounds >= 3) {
                    engine._ksPageFlips = 0;
                    engine.pause(engine.candidates().length
                      ? `连续 ${engine._ksStalledRounds} 轮都找不到可发送的候选行(页面与数据不一致),已暂停`
                      : '没有更多符合条件的候选达人(候选耗尽或当日配额不足),已暂停');
                    break;
                  }
                }
              }
              if (advanced || advanced2) engine._ksStalledRounds = 0;
              await engine.pSleep(1500);
              continue;
            }
            engine._ksPageFlips = 0;
            engine._ksStalledRounds = 0;
            const res = r.res || {};
            let sentOk = false;
            if (res.ok) {
              await engine.recordSuccess([r.hit], res.msg);
              engine.stats.batches++;
              engine.consecutiveErrors = 0;
              sentOk = true;
              log(`✅ 已邀约「${r.hit.nickname}」` + (res.toast ? ` (${res.toast})` : ''), 'success');
            } else if (res.reason === 'has-pending-invite') {
              // 抽屉里只有这一位达人:「部分失败」即这位失败,弹窗里解析到的 ID 与本行一起拉黑
              const ids = [...new Set([...(Array.isArray(res.failedIds) ? res.failedIds : []), r.hit.uid])];
              for (const id of ids) engine.blockedSet.add(id);
              DY.store.addBlocked(ids);
              log(`「${r.hit.nickname}」近7天有未处理邀约单,已跳过`, 'warn');
            } else if (res.reason === 'ks-manual-send') {
              log('等待人工点击「发送邀请」…(2分钟内完成即可)');
              const t0 = Date.now();
              let manualDone = false;
              while (Date.now() - t0 < 120000 && engine.state !== 'stopping') {
                await sleepRaw(1000);
                if (!findInviteTextarea()) { manualDone = true; break; }
              }
              if (manualDone) {
                await engine.recordSuccess([r.hit], res.msg || '');
                engine.stats.batches++;
                sentOk = true;
                log(`✅ 人工发送完成:「${r.hit.nickname}」`);
              } else {
                log('等待超时,取消本条', 'warn');
                const cb3 = findCancelBtn();
                if (cb3) { try { cb3.click(); } catch (e) { /* ignore */ } }
                await uncheckAllRows();
                engine.pendingSelected = [];
              }
            } else if (res.reason === 'no-template' || res.reason === 'contact-missing') {
              // 引擎已暂停等人工补全,由面板「继续发送」接管
              break;
            } else if (res.reason === 'quota-exhausted') {
              // 平台今日配额用完:doSend 内已暂停并明示原因,不算错误,退出本轮
              const cbq = findCancelBtn();
              if (cbq) { try { cbq.click(); } catch (e) { /* ignore */ } }
              await uncheckAllRows();
              break;
            } else {
              engine.consecutiveErrors++;
              engine.stats.errors++;
              engine.sessionFailed.add(r.hit.uid); // 跳过该达人,避免反复重试同一人
              log(`「${r.hit.nickname}」发送失败(${res.reason})${res.toast ? ' ' + res.toast : ''},本会话内跳过`, 'error');
              if (engine.consecutiveErrors >= 3) { log('连续失败 3 次,自动停止', 'error'); engine.stop(); break; }
              const cb = findCancelBtn();
              if (cb) { try { cb.click(); } catch (e) { /* ignore */ } }
              await engine.pSleep(1000);
            }
            if (engine.state !== 'running') break;
            // 逐发模式也应用长休息节奏(每 N 条成功)
            if (sentOk) {
              engine._ksSentSinceRest = (engine._ksSentSinceRest || 0) + 1;
              if (s.restEveryBatches > 0 && engine._ksSentSinceRest >= s.restEveryBatches) {
                engine._ksSentSinceRest = 0;
                log(`已连续发送 ${s.restEveryBatches} 条,长休息 ${s.restSeconds} 秒`, 'info');
                await engine.pSleep(s.restSeconds * 1000);
              }
            }
            // 逐发间隔:尊重用户设置的区间(原来被硬性压到 3~6 秒,过快)
            const lo = Math.max(2000, Math.min(s.minIntervalMs, s.maxIntervalMs));
            const hi = Math.max(lo + 800, s.maxIntervalMs);
            const waitMs = rand(lo, hi);
            await engine.pSleep(waitMs);
          } catch (err) {
            engine.consecutiveErrors++;
            engine.stats.errors++;
            log('逐发异常: ' + (err && err.message || err), 'error');
            if (engine.consecutiveErrors >= 3) { engine.stop(); break; }
            await engine.pSleep(2000);
          }
          continue;
        }

        try {
          // 清理上次中断遗留的抽屉
          if (document.querySelector('[class*="drawer-content-wrapper"]')) {
            const cb0 = findCancelBtn();
            if (cb0) { try { cb0.click(); } catch (e) { /* ignore */ } }
            await engine.pSleep(800);
          }
          // 1+2. 累积勾选:滚动加载达人,直到凑满单批数量(候选耗尽则按实际数量)
          // 剩余额度不足一批时按剩余额度截断,避免 300 上限却发出 320 的按批超额。
          const need = Math.max(1, Math.min(s.rowsPerBatch, remainingToday));
          log(`开始第 ${engine.stats.batches + 1} 批勾选,目标 ${need} 位` + (need < s.rowsPerBatch ? `(今日仅剩 ${remainingToday} 条)` : ''));
          const selected = await engine.selectBatchAccumulate(need);
          if (engine.state !== 'running') break;
          if (!selected.length) {
            consecutiveEmpty++;
            if (consecutiveEmpty >= 3) {
              engine.pause('连续3批没有可勾选的候选达人,已暂停(候选耗尽或当日配额不足,可明日再试)');
              break;
            }
            if (DY.data.hasMore === false) {
              log('没有更多符合条件的候选达人,执行结束');
              engine.stop();
              break;
            }
            log('暂无可勾选的候选行,继续加载', 'warn');
            await engine.pSleep(2000);
            continue;
          }
          consecutiveEmpty = 0;
          engine.pendingSelected = selected;
          if (selected.length < need) {
            log(`候选已耗尽,本批实际勾选 ${selected.length}/${need} 位`, 'warn');
          } else {
            log(`已勾选 ${selected.length} 位达人`);
          }

          // 3. 打开弹窗
          const ta = await engine.openDialog(s.dialogWaitMs);
          if (engine.state !== 'running') break;
          if (!ta) {
            engine.consecutiveErrors++;
            engine.stats.errors++;
            log('邀约弹窗未出现(可能触发验证或页面变化),已暂停,请人工检查', 'error');
            engine.pause('弹窗未出现,请人工检查页面(验证码/网络/页面改版)');
            break;
          }

          // 4. 填写并发送
          const res = await engine.doSend(ta);
          if (res.ok) {
            await engine.recordSuccess(selected, res.msg);
            engine.stats.batches++;
            engine.consecutiveErrors = 0;
            log(`✅ 第 ${engine.stats.batches} 批发送成功:${selected.length} 位达人` + (res.toast ? ` (${res.toast})` : ''), 'success');
          } else {
            if (res.reason === 'ks-manual-send') {
              // 快手:等待用户在抽屉中点击「发送邀请」(抽屉关闭即视为已发送)
              // 注意:此时引擎为 paused,等待期间不看 running 状态,否则会立即超时
              log('等待人工点击「发送邀请」…(2分钟内完成即可)');
              const t0 = Date.now();
              let manualDone = false;
              while (Date.now() - t0 < 120000 && engine.state !== 'stopping') {
                await sleepRaw(1000);
                if (!findInviteTextarea()) { manualDone = true; break; }
              }
              if (manualDone) {
                // 若「继续发送」按钮已记录过(pendingSelected 已清空),避免重复记录
                if (engine.pendingSelected && engine.pendingSelected.length) {
                  await engine.recordSuccess(engine.pendingSelected, res.msg || '');
                  engine.pendingSelected = [];
                }
                log(`✅ 人工发送完成:${selected.length} 位达人`);
              } else {
                log('等待超时,取消本批', 'warn');
                const cb3 = findCancelBtn();
                if (cb3) { try { cb3.click(); } catch (e) { /* ignore */ } }
                await uncheckAllRows();
                engine.pendingSelected = [];
              }
              // 等待期间为 paused,结束后恢复运行态继续下一批
              if (engine.state !== 'stopping') {
                engine.state = 'running';
                engine.pauseReason = '';
                DY.events.emit('state', engine.state);
              }
              continue;
            }
            if (res.reason === 'stopped') {
              // 用户已点停止:这一批没有发出,不算错误(弹窗留着,下次开始时会清理)
              break;
            }
            if (res.reason === 'unknown') {
              // 发送点击后才收到停止：结果未知，本会话跳过这批，不记失败也不记成功（2026-12-06 审查 P1-5）
              for (const it of selected) engine.uncertainSet.add(it.uid);
              log('停止后本批发送结果未知，已跳过（请到平台核对今日计数）', 'warn');
              engine.pendingSelected = [];
              break;
            }
            if (res.reason === 'has-pending-invite') {
              // 平台规则:近7天有未处理/被拒绝的邀约单 → 命中者记入本会话黑名单,换下一批候选(不算错误)
              const ids = Array.isArray(res.failedIds) && res.failedIds.length ? res.failedIds : selected.map(it => it.uid);
              for (const id of ids) engine.blockedSet.add(id);
              DY.store.addBlocked(ids); // 持久化,页面跳转后仍然跳过
              log(`本批 ${ids.length} 位达人近7天有未处理/被拒绝的邀约单,已跳过并换下一批候选`, 'warn');
              // 快手「部分邀约发送失败」= 弹窗点名的那几位失败；未点名的达人平台不再逐条确认。
              // 抽屉关闭只说明弹窗链走完，不能据此自动记成功：让用户对照平台结果确认，
              // 确认后才记入已邀/今日计数；选“未确认”则不记入、本会话跳过这批（2026-12-06 审查）。
              if (res.sentRest === true && Array.isArray(res.failedIds) && res.failedIds.length) {
                const failedSet = new Set(res.failedIds);
                const sentRows = selected.filter(it => !failedSet.has(it.uid));
                if (sentRows.length) {
                  engine.pause('平台提示部分邀约发送失败,等待确认其余达人是否已发送');
                  const confirmed = await askPartialSentConfirmation(sentRows.length, res.failedIds.length);
                  if (engine.state === 'stopping' || confirmed === null) {
                    engine.pendingSelected = [];
                    break;
                  }
                  if (confirmed === true) {
                    await engine.recordSuccess(sentRows, res.msg || '');
                    engine.stats.batches++;
                    engine.consecutiveErrors = 0;
                    log(`本批 ${sentRows.length} 位达人已确认发送，已记入今日`, 'success');
                  } else {
                    // 不记入今日，但本会话跳过这批：否则下一批会立刻重复勾选；
                    // 平台对已邀约的达人仍会拦截，不会因此重复发送。
                    for (const it of sentRows) engine.uncertainSet.add(it.uid);
                    log(`本批 ${sentRows.length} 位达人未确认已发送，未记入今日，本会话跳过该批`, 'warn');
                  }
                  // 确认框期间用户可能点了暂停/停止：停止就交给外层收尾，否则回到运行态继续
                  if (engine.state !== 'stopping') {
                    engine.state = 'running';
                    engine.pauseReason = '';
                    DY.store.setRunning(true);
                    DY.events.emit('state', engine.state);
                  }
                }
                // 这一批已结算(确认/未确认/全失败),清掉待发送快照:
                // 否则残留的 pendingSelected 可能被「补全后继续发送」再次记账
                engine.pendingSelected = [];
              }
              // 抽屉被取消的 partial-failed 也走这里：同样不能在内存里留下本批快照
              engine.pendingSelected = [];
              const cb2 = findCancelBtn();
              if (cb2) { try { cb2.click(); } catch (e) { /* ignore */ } }
              await engine.pSleep(1200);
              // 取消残留勾选
              await uncheckAllRows();
              continue;
            }
            if (res.reason === 'quota-exhausted') {
              // 平台今日配额用完:doSend 内已暂停并明示原因,不算错误,退出本轮
              const cb5 = findCancelBtn();
              if (cb5) { try { cb5.click(); } catch (e) { /* ignore */ } }
              await uncheckAllRows();
              break;
            }
            if (res.reason === 'no-template' || res.reason === 'contact-missing') {
              // 引擎已暂停等待人工补全:保留弹窗,由面板「继续发送」接管
              break;
            }
            engine.consecutiveErrors++;
            engine.stats.errors++;
            log(`发送失败(${res.reason})${res.toast ? ' ' + res.toast : ''}`, 'error');
            if (engine.consecutiveErrors >= 3) {
              log('连续失败 3 次,自动停止', 'error');
              engine.stop();
              break;
            }
            // 清理:取消弹窗
            const cb = findCancelBtn();
            if (cb) { try { cb.click(); } catch (e) { /* ignore */ } }
            await engine.pSleep(1000);
          }
          if (engine.state !== 'running') break;

          // 5. 批间冷却
          const waitMs = rand(s.minIntervalMs, s.maxIntervalMs);
          log(`休息 ${(waitMs / 1000).toFixed(1)} 秒后继续`);
          await engine.pSleep(waitMs);
          if (engine.state !== 'running') break;

          // 6. 长休息
          if (engine.stats.batches > 0 && engine.stats.batches % s.restEveryBatches === 0) {
            log(`已连续执行 ${s.restEveryBatches} 批,长休息 ${s.restSeconds} 秒`, 'info');
            await engine.pSleep(s.restSeconds * 1000);
          }
        } catch (err) {
          engine.consecutiveErrors++;
          engine.stats.errors++;
          log('执行异常: ' + (err && err.message || err), 'error');
          if (engine.consecutiveErrors >= 3) {
            engine.stop();
            break;
          }
          await engine.pSleep(2000);
        }
      }
      if (engine.state === 'running') {
        engine.state = 'idle';
        DY.events.emit('state', engine.state);
      }
    }
  };

  DY.engine = engine;

  // ============ 同行合作参考:店铺主页按排序逐个邀约 ============
  // 流程:店铺主页(控制条) → 按当前排序的达人队列逐个打开达人主页 → 点「在线沟通」→ 发送邀约 → 自动返回下一位
  // 状态存 chrome.storage,页面跳转不丢失
  const IS_BUYIN = /buyin\.jinritemai\.com/.test(location.hostname);
  const IS_PEER_SHOP_PAGE = IS_BUYIN && /business-homepage/.test(location.pathname);
  const IS_DAREN_PROFILE = IS_BUYIN && /daren-profile/.test(location.pathname);
  const PROFILE_URL = uid => 'https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=' + encodeURIComponent(uid);

  // 同行捕获计数徽标(非达人广场、非店铺主页、非消息页、非达人主页的 buyin 页面显示;
  // 店铺主页由控制条展示,达人主页由进度徽标展示,避免两个徽标左下角重叠)
  function dyPeerBadgeUpdate() {
    try {
      if (!IS_BUYIN || /daren-square/.test(location.pathname)) return;
      if (/pigeonIM/.test(location.pathname) || IS_DAREN_PROFILE) {
        const old = document.getElementById('dy-peer-badge');
        if (old) old.remove();
        return;
      }
      if (IS_PEER_SHOP_PAGE) {
        const old = document.getElementById('dy-peer-badge');
        if (old) old.remove();
        return;
      }
      let el = document.getElementById('dy-peer-badge');
      const n = DY.data.peerAuthors ? DY.data.peerAuthors.size : 0;
      if (n <= 0 && !el) return;
      if (!el) {
        el = document.createElement('div');
        el.id = 'dy-peer-badge';
        el.className = 'dy-peer-badge';
        document.documentElement.appendChild(el);
      }
      el.innerHTML = '<span class="dot"></span>已捕获同行合作达人 <b>' + n + '</b> 位';
    } catch (e) { /* ignore */ }
  }

  // 达人主页:进度徽标(含暂停后的继续按钮)
  function dyPeerProgressBadge() {
    let el = document.getElementById('dy-peer-progress');
    if (!el) {
      el = document.createElement('div');
      el.id = 'dy-peer-progress';
      el.className = 'dy-peer-progress';
      document.documentElement.appendChild(el);
    }
    return el;
  }
  function setPeerProgress(text, withContinue, uid) {
    try {
      if (!IS_DAREN_PROFILE) return;
      const el = dyPeerProgressBadge();
      el.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'pp-title';
      head.textContent = '🚀 同行邀约进行中';
      el.appendChild(head);
      const sub = document.createElement('div');
      sub.className = 'pp-sub';
      sub.textContent = text;
      el.appendChild(sub);
      const btnRow = document.createElement('div');
      btnRow.className = 'pp-btns';
      if (withContinue) {
        const btn = document.createElement('button');
        btn.className = 'pp-btn primary';
        btn.textContent = '▶ 继续(补全后点此)';
        btn.onclick = () => { el.remove(); runPeerProfileStep(true).catch(() => {}); };
        btnRow.appendChild(btn);
      }
      // 停止流程:同行流程在达人主页之间自动跳转,用户根本回不到店铺页的控制条,
      // 此前一旦开始就只能等它跑完(或关页面——而关掉后流程仍是激活状态)。2026-12-05 审查补上。
      {
        const stopBtn = document.createElement('button');
        stopBtn.className = 'pp-btn ghost';
        stopBtn.textContent = '⏹ 停止流程';
        stopBtn.title = '停止后不再邀约剩余达人;本页若正在发送,会在点「发送」之前中止';
        stopBtn.onclick = async () => {
          try {
            await DY.store.clearPeerFlow();
            engine.state = 'stopping'; // 本页正在进行的发送步骤会在下一个「点发送」之前中止
            try { await DY.store.addPeerLog({ type: 'info', name: '', note: '流程已被用户停止' }); } catch (e) { /* ignore */ }
          } catch (e) { /* ignore */ }
          setPeerProgress('流程已停止');
        };
        btnRow.appendChild(stopBtn);
      }
      // 跳过此达人:加入跳过名单(当前流程中立即生效)
      const curUid = uid || new URLSearchParams(location.search).get('uid') || '';
      if (curUid) {
        const skipBtn = document.createElement('button');
        skipBtn.className = 'pp-btn ghost';
        skipBtn.textContent = '⏭ 跳过此达人';
        skipBtn.onclick = async () => {
          try {
            await DY.store.addPeerSkip({ ids: [curUid] });
            skipBtn.textContent = '已加入跳过名单';
            skipBtn.disabled = true;
          } catch (e) { /* ignore */ }
        };
        btnRow.appendChild(skipBtn);
      }
      if (btnRow.childElementCount) el.appendChild(btnRow);
      // 最近日志(3条)
      const logWrap = document.createElement('div');
      logWrap.className = 'pp-logs';
      el.appendChild(logWrap);
      (async () => {
        try {
          const arr = await DY.store.getPeerLogs();
          const ICONS = { ok: '✅', skip: '⏭', fail: '❌', info: 'ℹ️' };
          const fmtT = ts => { const d = new Date(ts); const p = n => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}`; };
          logWrap.innerHTML = '';
          for (const e of arr.slice(0, 3)) {
            const line = document.createElement('div');
            line.textContent = `${fmtT(e.ts)} ${ICONS[e.type] || '·'} ${e.name || ''}${e.note ? ' · ' + e.note : ''}`;
            logWrap.appendChild(line);
          }
        } catch (e) { /* ignore */ }
      })();
    } catch (e) { /* ignore */ }
  }

  // 店铺主页:注入控制条
  function injectPeerWidget() {
    if (!IS_PEER_SHOP_PAGE) return;
    if (document.getElementById('dy-peer-widget')) return;
    const w = document.createElement('div');
    w.id = 'dy-peer-widget';
    w.className = 'dy-pw';
    w.innerHTML = '<div class="dy-pw-head" id="dyPeerHead">'
      + '<span class="dy-pw-title">🚀 同行合作参考邀约</span>'
      + '<span class="dy-pw-head-btn" id="dyPeerCollapse">—</span>'
      + '</div>'
      + '<div class="dy-pw-body" id="dyPeerBody">'
      + '<div class="dy-pw-stat"><span>当前排序已捕获</span><b><span id="dyPeerCnt">0</span> 位</b></div>'
      + '<div class="dy-pw-hint">切换页面排序(粉丝数/结算额/推广商品数)后队列顺序随之更新</div>'
      + '<div class="dy-pw-actions">'
      + '<button id="dyPeerStart" class="dy-pw-btn primary">按当前排序逐个邀约</button>'
      + '<button id="dyPeerStop" class="dy-pw-btn ghost" style="display:none;">停止</button>'
      + '</div>'
      + '<div class="dy-pw-sec">'
      + '<span class="dy-pw-sec-title">跳过名单 <span id="dyPeerSkipCount">(0)</span></span>'
      + '<span id="dyPeerSkipClear" class="dy-link dy-danger">清空全部</span>'
      + '</div>'
      + '<div class="dy-pw-row">'
      + '<input id="dyPeerSkipInput" class="dy-pw-input" placeholder="输入达人昵称或ID,逗号分隔">'
      + '<button id="dyPeerSkipAdd" class="dy-pw-btn dark">加入跳过</button>'
      + '</div>'
      + '<div id="dyPeerSkipList" class="dy-pw-chips"></div>'
      + '<div id="dyPeerMsg" class="dy-pw-msg"></div>'
      + '<div class="dy-pw-sec">'
      + '<span class="dy-pw-sec-title">运行日志</span>'
      + '<span id="dyPeerLogClear" class="dy-link">清空</span>'
      + '</div>'
      + '<div id="dyPeerLog" class="dy-pw-logbox"></div>'
      + '</div>';
    document.documentElement.appendChild(w);
    // 拖拽(头部) + 折叠
    (() => {
      const head = w.querySelector('#dyPeerHead');
      let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
      head.addEventListener('mousedown', e => {
        if (e.target.id === 'dyPeerCollapse') return;
        dragging = true;
        sx = e.clientX; sy = e.clientY;
        const r = w.getBoundingClientRect();
        ox = r.left; oy = r.top;
        e.preventDefault();
      });
      document.addEventListener('mousemove', e => {
        if (!dragging) return;
        const nx = Math.min(Math.max(0, ox + e.clientX - sx), Math.max(0, window.innerWidth - 80));
        const ny = Math.min(Math.max(0, oy + e.clientY - sy), Math.max(0, window.innerHeight - 44));
        w.style.left = nx + 'px';
        w.style.top = ny + 'px';
        w.style.bottom = 'auto';
      });
      document.addEventListener('mouseup', () => { dragging = false; });
      w.querySelector('#dyPeerCollapse').addEventListener('click', () => {
        const col = w.classList.toggle('collapsed');
        w.querySelector('#dyPeerCollapse').textContent = col ? '+' : '—';
      });
    })();
    const cnt = w.querySelector('#dyPeerCnt');
    const msg = w.querySelector('#dyPeerMsg');
    const startBtn = w.querySelector('#dyPeerStart');
    const stopBtn = w.querySelector('#dyPeerStop');
    let shopId = new URLSearchParams(location.search).get('sec_shop_id') || '';
    // shopId 兜底:流程完成返回店铺页时URL可能带会话参数而不含sec_shop_id,用上次有效店铺ID
    const ensureShopId = async () => {
      if (shopId) { try { await DY.store.setPeerLastShop(shopId); } catch (e) { /* ignore */ } return shopId; }
      try { shopId = await DY.store.getPeerLastShop() || ''; } catch (e) { /* ignore */ }
      return shopId;
    };
    ensureShopId();
    const refreshCnt = () => { cnt.textContent = String(DY.data.peerAuthors.size); };
    refreshCnt();
    DY.events.on('peer-data', refreshCnt);
    // 跳过名单(显示具体达人 chips,可单个移除)
    const skipInput = w.querySelector('#dyPeerSkipInput');
    const skipAdd = w.querySelector('#dyPeerSkipAdd');
    const skipCount = w.querySelector('#dyPeerSkipCount');
    const skipList = w.querySelector('#dyPeerSkipList');
    const skipClear = w.querySelector('#dyPeerSkipClear');
    const refreshSkip = async () => {
      const sk = await DY.store.getPeerSkip();
      const pool = await DY.store.getPeerAuthors();
      const idEntries = Object.keys(sk.ids).map(id => ({ id, name: (pool[id] || {}).n || id.slice(0, 10) }));
      const nameEntries = Object.keys(sk.names).map(n => ({ name: n }));
      const total = idEntries.length + nameEntries.length;
      skipCount.textContent = '(' + total + ')';
      skipList.innerHTML = '';
      if (!total) {
        skipList.innerHTML = '<span class="dy-pw-empty">暂无跳过达人</span>';
        return;
      }
      const mkChip = (label, onRemove) => {
        const chip = document.createElement('span');
        chip.className = 'dy-pw-chip';
        const t = document.createElement('span');
        t.className = 'dy-pw-chip-t';
        t.textContent = label;
        t.title = label;
        const x = document.createElement('span');
        x.className = 'dy-pw-chip-x';
        x.textContent = '×';
        x.onclick = onRemove;
        chip.appendChild(t);
        chip.appendChild(x);
        return chip;
      };
      for (const e of idEntries) {
        skipList.appendChild(mkChip(e.name, async () => {
          await DY.store.removePeerSkip({ ids: [e.id] });
          refreshSkip();
        }));
      }
      for (const e of nameEntries) {
        skipList.appendChild(mkChip(e.name, async () => {
          await DY.store.removePeerSkip({ names: [e.name] });
          refreshSkip();
        }));
      }
    };
    refreshSkip();
    skipClear.onclick = async () => {
      await DY.store.clearPeerSkip();
      refreshSkip();
    };
    skipAdd.onclick = async () => {
      const raw = (skipInput.value || '').trim();
      if (!raw) return;
      const parts = raw.split(/[\s,，、;；]+/).filter(Boolean);
      const pool = await DY.store.getPeerAuthors();
      const ids = [], names = [];
      for (const p of parts) {
        // 优先按昵称匹配出ID(更可靠);纯ID直接加入;否则按昵称记录
        const hit = Object.keys(pool).find(k => (pool[k] || {}).n === p);
        if (hit) ids.push(hit);
        else if (/^v2_/.test(p)) ids.push(p);
        else names.push(p);
      }
      const cnts = await DY.store.addPeerSkip({ ids, names });
      skipInput.value = '';
      refreshSkip();
      msg.textContent = '已加入跳过名单(共 ' + (cnts.ids + cnts.names) + ' 项)';
      const q = await loadQueue();
      if (q.length) msg.textContent = '已加入跳过名单,可邀约队列:' + q.length + ' 位';
    };
    const loadQueue = async () => {
      await ensureShopId();
      const ids = await DY.store.getPeerQueue(shopId);
      const pool = await DY.store.getPeerAuthors();
      const invited = await DY.store.getInvited();
      const sk = await DY.store.getPeerSkip();
      return ids.filter(id => pool[id] && pool[id].n && !invited['peer:' + id]
        && !(sk.ids && sk.ids[id]) && !(sk.names && sk.names[pool[id].n]));
    };
    (async () => { const q = await loadQueue(); if (q.length) msg.textContent = '可邀约队列:' + q.length + ' 位'; })();
    // 运行日志:渲染最近30条(新→旧),每2秒刷新 + 清空按钮
    const logBox = w.querySelector('#dyPeerLog');
    const logClear = w.querySelector('#dyPeerLogClear');
    const ICONS = { ok: '✅', skip: '⏭', fail: '❌', info: 'ℹ️' };
    const fmtT = ts => { const d = new Date(ts); const p = n => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
    let logLastLen = -1;
    const refreshLog = async () => {
      try {
        const arr = await DY.store.getPeerLogs();
        const top = arr.slice(0, 30);
        if (top.length === logLastLen && logBox.childElementCount === top.length) return;
        logLastLen = top.length;
        logBox.innerHTML = '';
        for (const e of top) {
          const line = document.createElement('div');
          line.className = 'dy-pw-log ' + (e.type || 'info');
          const t = document.createElement('span');
          t.className = 't';
          t.textContent = fmtT(e.ts);
          const n = document.createElement('span');
          n.className = 'n';
          n.textContent = `${ICONS[e.type] || '·'} ${e.name || ''}${e.note ? ' · ' + e.note : ''}`;
          line.title = t.textContent + ' ' + n.textContent;
          line.appendChild(t);
          line.appendChild(n);
          logBox.appendChild(line);
        }
        if (!top.length) logBox.innerHTML = '<div class="dy-pw-empty">暂无日志</div>';
      } catch (e) { /* ignore */ }
    };
    refreshLog();
    logClear.onclick = async () => { await DY.store.clearPeerLogs(); logLastLen = -1; refreshLog(); };
    setInterval(refreshLog, 2000);
    // 邀约前加载全部合作达人:复用页面自身接口模板(含登录态参数),按当前排序逐页拉取
    const fetchAllPeerAuthors = async (onProgress) => {
      let ent = null;
      try { ent = performance.getEntriesByType('resource').filter(e => /shopProfileAuthorList/.test(e.name)).pop(); } catch (e) { /* ignore */ }
      if (!ent) return { ok: false, reason: '未能获取列表接口模板(请先等列表加载一次)' };
      let fetched = 0, total = null, stagnant = 0;
      for (let page = 1; page <= 50; page++) {
        let j = null;
        try {
          const u = new URL(ent.name);
          u.searchParams.set('page_no', String(page));
          u.searchParams.set('page_size', '20');
          const res = await fetch(u.toString(), { credentials: 'include' });
          j = await res.json();
        } catch (e) { j = null; }
        if (!j || j.code !== 0) {
          stagnant++;
          if (stagnant >= 3) break; // 连续3次失败(含限流)则放弃,回退已捕获列表
          await sleepRaw(stagnant === 1 ? 1500 : 3000);
          page--; // 同页重试
          continue;
        }
        stagnant = 0;
        const d = j.data || {};
        const list = d.author_list || [];
        if (d.total_count != null) total = d.total_count;
        if (!list.length) break;
        const items = list.map(it => ({
          secId: String(it.sec_author_id || ''),
          nickname: it.name || '',
          avatar: it.avatar || '',
          fans: it.fans_num || 0,
          level: it.level || 0,
          cates: Array.isArray(it.main_cate) ? it.main_cate : []
        })).filter(x => x.secId);
        if (items.length) {
          DY.data.addPeerAuthors(items, shopId, page);
          fetched += items.length;
        }
        if (onProgress) { try { onProgress(fetched, total); } catch (e) { /* ignore */ } }
        if (total != null && fetched >= total) break;
        if (d.has_more === false) break;
        if (list.length < 20) break;
        await sleepRaw(rand(500, 900)); // 限速+抖动,避免接口触发"服务打瞌睡"、更像真人翻页
      }
      return { ok: true, fetched, total };
    };
    try { window.__dyFetchAllPeerAuthors = fetchAllPeerAuthors; } catch (e) { /* ignore */ }
    startBtn.onclick = async () => {
      if (startBtn.disabled) return;
      startBtn.disabled = true;
      startBtn.textContent = '加载中…';
      try {
        await ensureShopId();
        // 邀约前:先加载该店铺当前排序下的全部合作达人
        msg.textContent = '正在加载全部合作达人…';
        const r = await fetchAllPeerAuthors((n, t) => { msg.textContent = `正在加载全部合作达人 ${n}/${t != null ? t : '?'}…`; });
        if (!r.ok) msg.textContent = '加载全部达人失败(' + r.reason + '),使用已捕获列表';
        else if (r.fetched === 0) msg.textContent = '全量加载未取到数据(接口限流?),使用已捕获列表';
        const queue = await loadQueue();
        if (!queue.length) { msg.textContent = '未捕获到达人列表:请等列表加载完成,或切换一次排序再试'; return; }
        // 返回地址用干净URL(不带会话参数),流程完成后控制条仍能匹配队列
        const cleanShopUrl = shopId
          ? 'https://buyin.jinritemai.com/dashboard/servicehall/business-homepage?sec_shop_id=' + encodeURIComponent(shopId)
          : location.href;
        const flow = { active: true, shopUrl: cleanShopUrl, shopId, queue, index: 0, ok: 0, skip: 0, fail: 0, done: {}, startedAt: Date.now() };
        await DY.store.setPeerFlow(flow);
        try {
          await DY.store.addPeerLog({ type: 'info', name: '', note: '开始逐个邀约,共 ' + queue.length + ' 位' });
          if (r.ok) await DY.store.addPeerLog({ type: 'info', name: '', note: `已加载全部合作达人 ${r.fetched} 位${r.total != null ? '(店铺共' + r.total + '位)' : ''}` });
        } catch (e) { /* ignore */ }
        msg.textContent = '开始逐个邀约…共 ' + queue.length + ' 位';
        await human.think(1200, 3000); // 拟人节奏:跳转第一位达人前的停顿
        await peerHop(flow, queue[0]);
      } finally {
        startBtn.disabled = false;
        startBtn.textContent = '按当前排序逐个邀约';
      }
    };
    stopBtn.onclick = async () => {
      // 先置停止，再清存储：在途 peerStepDone/peerHop 的「读-判-写」看到 stopping 就不会把 flow 写回去
      engine.state = 'stopping';
      await DY.store.clearPeerFlow();
      msg.textContent = '已停止';
      stopBtn.style.display = 'none';
      startBtn.style.display = '';
    };
    (async () => {
      const flow = await DY.store.getPeerFlow();
      if (flow && flow.active) {
        startBtn.style.display = 'none';
        stopBtn.style.display = '';
        msg.textContent = `已处理 ${flow.index}/${flow.queue.length} ✅${flow.ok} ⏭${flow.skip} ❌${flow.fail}`;
      }
    })();
    setInterval(async () => {
      try {
        const flow = await DY.store.getPeerFlow();
        if (flow && flow.active) { msg.textContent = `已处理 ${flow.index}/${flow.queue.length} ✅${flow.ok} ⏭${flow.skip} ❌${flow.fail}`; return; }
        const q = await loadQueue();
        if (q.length) msg.textContent = '可邀约队列:' + q.length + ' 位';
      } catch (e) { /* ignore */ }
    }, 5000);
  }

  // 达人主页:执行一步(邀约当前达人 → 跳到下一位/返回店铺主页)
  // manual=true 只来自用户亲手点的「继续」按钮(补全发送 / 中断后恢复)
  const peerStage = s => { try { window.__dyPeerStage = s; } catch (e) { /* ignore */ } };
  /** 流程跳到某位达人的主页:记下目标与跳转时刻,下个页面据此判断"该不该自动接着发" */
  async function peerHop(flow, uid) {
    // 跳转前再确认流程仍处于激活态,且仍是这一次流程:启动后的拟人停顿里用户可能点了「停止」
    // 并立刻重新开始,只校验 active 会把旧流程写回去、劫持新流程并跳到旧队列的第一位
    // (2026-12-05 审查)。
    const current = await DY.store.getPeerFlow();
    if (!current || !current.active || current.startedAt !== flow.startedAt || engineStopped()) {
      // 不跳转时页面不会重载：必须自己放开本页的步骤锁，否则同一页再也接不了新流程
      window.__dyPeerStepRunning = false;
      return false;
    }
    flow.hopAt = Date.now();
    // 一次性令牌：只有真正由 peerHop 触发的那次整页导航能自动继续；
    // 页面刷新/后退/重启后令牌已被消费或导航类型不是 navigate，必须人工点继续（2026-12-06 审查 P1-3）。
    flow.hopToken = Date.now() + ':' + Math.random().toString(36).slice(2);
    await DY.store.setPeerFlow(flow);
    location.href = PROFILE_URL(uid);
    return true;
  }
  /** 跳转后多久之内算"流程正常接续":超过就按中断处理,必须人工点继续 */
  const PEER_HOP_FRESH_MS = 10 * 60 * 1000;
  /** 当前这次文档加载是不是用户刷新/后退恢复的（这类加载绝不能自动续跑） */
  function peerNavigationType() {
    try {
      const [entry] = performance.getEntriesByType('navigation');
      return String(entry && entry.type || '');
    } catch (e) { return ''; }
  }
  async function runPeerProfileStep(manual) {
    if (!IS_DAREN_PROFILE) return;
    peerStage('start');
    const flow = await DY.store.getPeerFlow();
    if (!flow || !flow.active) { peerStage('no-flow'); return; }
    const uid = new URLSearchParams(location.search).get('uid') || '';
    // 只自动处理"流程正等着的那一位"(队列里 index 指向的达人),且必须是刚跳过来的。
    // 此前只要流程处于激活状态,打开任意达人主页都会给他发邀约并继续跑完剩余队列——
    // 中途关掉页面/应用,几天后随手点开一位达人,邀约就发出去了。这与主引擎
    // 「页面加载后不自动续发、必须人工点继续」的安全策略相悖(2026-12-05 审查)。
    const expected = (flow.queue && flow.queue[flow.index]) || '';
    if (manual) {
      if (uid !== expected || !expected) {
        // 人工点的「继续」落在别的页面:回到流程正等着的那一位,而不是给当前这位发
        if (expected) await peerHop(flow, expected);
        return;
      }
      flow.hopAt = Date.now();
      flow.hopToken = '';
      await DY.store.setPeerFlow(flow);
    } else {
      const navType = peerNavigationType();
      const tokenFresh = typeof flow.hopToken === 'string' && flow.hopToken
        && Date.now() - (flow.hopAt || 0) <= PEER_HOP_FRESH_MS;
      // 只认"peerHop 刚触发的一次正常导航"：刷新、前进后退、令牌缺失/过期都不自动
      const autoAllowed = tokenFresh && navType === 'navigate' && uid === expected;
      if (!autoAllowed) {
        // 消费掉旧令牌：即使这次是刷新导致的拒绝，后续再刷新也不能自动
        if (flow.hopToken) {
          flow.hopToken = '';
          try { await DY.store.setPeerFlow(flow); } catch (e) { /* ignore */ }
        }
        peerStage('not-expected');
        const reason = navType === 'reload' || navType === 'back_forward'
          ? '页面刷新/后退后不会自动继续，需人工点「继续」'
          : uid !== expected
            ? '同行邀约流程并不在当前这位达人上等待，未自动发送;确认后点继续'
            : '同行邀约流程已中断(上次跳转距今较久),未自动发送;确认后点继续';
        setPeerProgress(reason, true, uid);
        return;
      }
      // 先消费令牌再发送：发送过程中刷新页面也不会再自动发一次
      flow.hopToken = '';
      try { await DY.store.setPeerFlow(flow); } catch (e) { /* ignore */ }
    }
    // 防止同一页面重复执行(同页二次触发)
    if (window.__dyPeerStepRunning) { peerStage('guard'); return; }
    window.__dyPeerStepRunning = true;
    // 任何 await 抛错都必须释放本页步骤锁，否则「继续」在本页永久失效（2026-12-06 审查 P2-4）
    try {
    // 关键:达人主页不启动引擎,engine.settings 为 null,doSend 会因读取设置而异常 —— 先初始化
    if (!engine.settings) {
      try { await engine.init(); } catch (e) { /* 初始化失败按默认设置继续 */ }
    }
    // 每日上限对同行流程同样生效:此前只计数不设限,队列有多长就发多少(2026-12-05 审查)。
    // 口径与主循环一致:剩余额度 <= 0 就停。
    {
      const limit = parseDailyLimit(engine.settings && engine.settings.dailyLimit);
      const todayCount = await DY.store.todayCount();
      if (Math.max(0, limit - todayCount) <= 0) {
        await DY.store.clearPeerFlow();
        try { await DY.store.addPeerLog({ type: 'info', name: '', note: `已达今日上限 ${todayCount}/${limit},流程已停止` }); } catch (e) { /* ignore */ }
        setPeerProgress(`已达今日上限 ${todayCount}/${limit},流程已停止`);
        window.__dyPeerStepRunning = false;
        return;
      }
    }
    // 上次步骤因人工补全而暂停:恢复运行态,否则 doSend 内部的 pSleep 会无限等待
    if (engine.state === 'paused') {
      engine.state = 'running';
      engine.pauseReason = '';
    }
    const pool = await DY.store.getPeerAuthors();
    const name = (pool[uid] && pool[uid].n) || '';
    const base = `${flow.index + 1}/${flow.queue.length} ✅${flow.ok} ⏭${flow.skip} ❌${flow.fail}`;
    setPeerProgress(base + (name ? ' · ' + name : ''), false, uid);
    peerStage('badge-set');
    // 已经邀约过的不再发(页面中途刷新会重跑本步;此前只看跳过名单)
    {
      const invitedNow = await DY.store.getInvited();
      if (invitedNow['peer:' + uid]) { await peerStepDone(flow, uid, 'skip', '此前已邀约过'); return; }
    }
    // 跳过名单检查(流程进行中手动加入的也立即生效)
    const skNow = await DY.store.getPeerSkip();
    if ((skNow.ids && skNow.ids[uid]) || (skNow.names && skNow.names[String(name)])) {
      await peerStepDone(flow, uid, 'skip', '在跳过名单中');
      return;
    }
    await sleepRaw(2500); // 等页面渲染
    // 拟人节奏:先像真人一样浏览一下达人主页,再开始操作
    await human.readProfile();
    // 邀约时的页面滚动:先回到顶部,让当前达人的头像/昵称/沟通按钮处于可见位置
    try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch (e) {
      try { window.scrollTo(0, 0); } catch (e2) { /* ignore */ }
    }
    let ta = findInviteTextarea(); // 上一步暂停遗留的抽屉 → 直接发送
    if (!ta) {
      let btn = null;
      const dl = Date.now() + 20000;
      while (Date.now() < dl && !btn) {
        btn = [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null)
          .find(b => /^(在线沟通|继续沟通)$/.test((b.textContent || '').replace(/\s/g, '')));
        if (!btn) await sleepRaw(500);
      }
      if (!btn) { peerStage('no-btn'); await peerStepDone(flow, uid, 'fail', '未找到沟通按钮'); return; }
      // 等页面事件绑定完成再点击(刚渲染的按钮可能尚未挂载点击逻辑)
      await sleepRaw(1500);
      // 达人资质检测:未开通电商权限的达人平台不允许邀约(点了也没反应)
      if (/尚未完成电商权限|未开通电商权限|暂不支持邀约/.test(document.body.textContent || '')) {
        await peerStepDone(flow, uid, 'skip', '达人未开通电商权限,无法邀约');
        return;
      }
      const txt = (btn.textContent || '').replace(/\s/g, '');
      peerStage('btn:' + txt);
      if (txt === '继续沟通') { await peerStepDone(flow, uid, 'skip', '已有沟通记录(已建联过)'); return; }
      // 「在线沟通」= 邀约按钮:详情页按钮对合成点击无响应,直接走可信点击打开邀约弹窗
      // 邀约滚动:把按钮滚到视口中央(页面可能在别的滚动位置),等坐标稳定后再点击
      try { btn.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
      peerStage('scroll-btn');
      await sleepRaw(500);
      let lastKey = '', stable = 0;
      for (let i = 0; i < 8 && stable < 2; i++) {
        await sleepRaw(200);
        const rr = btn.getBoundingClientRect();
        const key = Math.round(rr.x) + ',' + Math.round(rr.y);
        if (key === lastKey) stable++; else stable = 0;
        lastKey = key;
      }
      const r0 = btn.getBoundingClientRect();
      peerStage('trusted-click');
      await human.think(1200, 3000); // 拟人节奏:点击「在线沟通」前的思考停顿
      // 停顿期间用户可能点了「停止流程」
      if (engineStopped()) { peerStage('stopped-before-open'); window.__dyPeerStepRunning = false; return; }
      const hit = await withPanelHidden(() => trustedClick(Math.round(r0.x + r0.width / 2), Math.round(r0.y + r0.height / 2)));
      peerStage('trusted-done:' + JSON.stringify(hit).slice(0, 60));
      if (hit.ok) ta = await engine.waitForInviteDialog(12000);
      if (!ta) {
        await human.think(400, 900); // 拟人节奏:可信点击失败后改用合成点击前停顿
        try { btn.click(); } catch (e) { /* ignore */ }
        ta = await engine.waitForInviteDialog(8000);
      }
      peerStage('dialog:' + !!ta);
      if (!ta) {
        // 直发判定:按钮翻转(继续沟通/待回复)或出现成功提示
        const flipped = [...document.querySelectorAll('button')].some(b => b.offsetParent !== null && /^(继续沟通|待回复)$/.test((b.textContent || '').replace(/\s/g, '')));
        const toast = lastToastText();
        if (flipped || /发送成功|邀约成功|已发送|待回复/.test(toast)) {
          await peerStepDone(flow, uid, 'ok', '已发送');
          return;
        }
        await peerStepDone(flow, uid, 'fail', '邀约弹窗未出现');
        return;
      }
    }
    // 复用抖音发送流程(邀约信息/联系方式检查 + 确认发送 + 等待关闭)
    peerStage('send-start');
    await human.think(800, 2200); // 拟人节奏:发送前的停顿
    let res;
    try {
      res = await engine.doSend(ta);
    } catch (e) {
      peerStage('send-throw:' + String(e && e.message || e).slice(0, 60));
      await peerStepDone(flow, uid, 'fail', '发送异常:' + String(e && e.message || e).slice(0, 40));
      return;
    }
    peerStage('send-done:' + (res && res.reason || 'ok'));
    // 记录发送详情(存 flow,跨页可查)
    flow.lastSend = { reason: (res && res.reason) || 'ok', toast: (res && res.toast) || '', ok: !!(res && res.ok) };
    if (res.ok) {
      await DY.store.markInvited([{ uid: 'peer:' + uid, nickname: name, msg: res.msg || '' }]);
      await DY.store.incrToday(1);
      await peerStepDone(flow, uid, 'ok', '邀约成功');
    } else if (res.reason === 'stopped') {
      // 用户点了「停止流程」:这一位没有发出,不算失败;peerStepDone 的停止保护会收尾
      peerStage('peer-stopped');
      window.__dyPeerStepRunning = false;
    } else if (res.reason === 'has-pending-invite') {
      await DY.store.addBlocked(['peer:' + uid]);
      await peerStepDone(flow, uid, 'skip', '近7天有未处理邀约单');
    } else if (res.reason === 'no-template' || res.reason === 'contact-missing') {
      setPeerProgress(base + ' · 已暂停:' + (res.reason === 'no-template' ? '邀约信息为空' : '联系方式为空') + ',请在弹窗中手动补全后点继续', true);
      window.__dyPeerStepRunning = false;
      return;
    } else if (res.reason === 'quota-exhausted') {
      await DY.store.clearPeerFlow();
      setPeerProgress('平台建联权益已用完,流程已停止');
      window.__dyPeerStepRunning = false;
      return;
    } else {
      await peerStepDone(flow, uid, 'fail', '发送失败:' + (res.reason || '未知'));
    }
    } finally {
      window.__dyPeerStepRunning = false;
    }
  }

  // 达人主页:记录本步结果并跳转下一位(或返回店铺主页)
  async function peerStepDone(flow, uid, type, note) {
    flow.done[uid] = type;
    flow.lastNote = type + ':' + (note || '');
    flow.lastStage = window.__dyPeerStage || '';
    if (type === 'ok') flow.ok++;
    else if (type === 'skip') flow.skip++;
    else flow.fail++;
    // 写入运行日志(全局持久,控制条/徽标可见)
    try {
      const nm = ((DY.data.peerAuthors && DY.data.peerAuthors.get(uid)) || {}).nickname || '';
      await DY.store.addPeerLog({ type, name: nm || uid.slice(0, 10), note: note || '' });
    } catch (e) { /* ignore */ }
    log(`同行邀约[${type}]:${uid.slice(0, 12)}… ${note || ''}`, type === 'ok' ? 'success' : (type === 'fail' ? 'error' : 'warn'));
    let next = null;
    for (let i = flow.index + 1; i < flow.queue.length; i++) {
      if (!flow.done[flow.queue[i]]) { flow.index = i; next = flow.queue[i]; break; }
    }
    await sleepRaw(600);
    // 停止/替换保护:流程被清空、或被「停止后重新开始」换成了新流程,都不再写回旧对象
    const cur = await DY.store.getPeerFlow();
    if (!cur || !cur.active || cur.startedAt !== flow.startedAt || engineStopped()) {
      try { await DY.store.addPeerLog({ type: 'info', name: '', note: '流程已被停止' }); } catch (e) { /* ignore */ }
      setPeerProgress('流程已停止');
      window.__dyPeerStepRunning = false;
      return;
    }
    if (next) {
      await DY.store.setPeerFlow(flow);
      await human.think(1200, 3000); // 拟人节奏:跳转下一位前的停顿
      // 停顿期间用户可能点了「停止流程」:停止后不再跳向下一位
      const cur2 = await DY.store.getPeerFlow();
      if (!cur2 || !cur2.active || cur2.startedAt !== flow.startedAt || engineStopped()) {
        try { await DY.store.addPeerLog({ type: 'info', name: '', note: '流程已被停止' }); } catch (e) { /* ignore */ }
        setPeerProgress('流程已停止');
        window.__dyPeerStepRunning = false;
        return;
      }
      await peerHop(flow, next);
    } else {
      flow.active = false;
      await DY.store.setPeerFlow(flow);
      try { await DY.store.addPeerLog({ type: 'info', name: '', note: `流程完成:共 ${flow.index + 1} 位 ✅${flow.ok} ⏭${flow.skip} ❌${flow.fail}` }); } catch (e) { /* ignore */ }
      setPeerProgress(`完成:共 ${flow.index + 1} 位 ✅${flow.ok} ⏭${flow.skip} ❌${flow.fail},即将返回店铺主页`);
      await human.think(1500, 3000); // 拟人节奏:返回店铺主页前的停顿
      location.href = flow.shopUrl;
    }
  }

  // 初始化:加载同行达人池 + 注入控制条/执行流程
  (async () => {
    // 扩展重载后旧页面内容脚本会失效(chrome.* 抛 Extension context invalidated):
    // 自动刷新页面加载新脚本(同行流程激活时尤其重要)
    const ctxAlive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };
    if (!ctxAlive()) {
      setTimeout(() => { try { location.reload(); } catch (e) { /* ignore */ } }, 800);
      return;
    }
    try {
      const m = await DY.store.getPeerAuthors();
      for (const [k, v] of Object.entries(m)) {
        DY.data.peerAuthors.set(k, { secId: k, nickname: v.n || '', fans: v.fans || 0, level: v.lv || 0, cates: v.cates || [] });
      }
    } catch (e) { /* ignore */ }
    // 应用拟人节奏配置(店铺页/达人主页可能未初始化引擎,这里主动同步一次)
    try { human.apply(await DY.store.getSettings()); } catch (e) { /* ignore */ }
    dyPeerBadgeUpdate();
    injectPeerWidget();
    runPeerProfileStep().catch(() => {});
    // SPA导航兜底:从同行合作参考等页面软跳转到店铺主页时,内容脚本不会重载,
    // 控制条/捕获逻辑需要完整刷新一次才能生效(仅触发一次)
    let peerSpaReloaded = false;
    setInterval(() => {
      try {
        if (!IS_BUYIN || peerSpaReloaded) return;
        if (/business-homepage/.test(location.pathname) && !document.getElementById('dy-peer-widget')) {
          peerSpaReloaded = true;
          setTimeout(() => { try { location.reload(); } catch (e) { /* ignore */ } }, 600);
        }
      } catch (e) { /* ignore */ }
    }, 3000);
  })();

  // 安全策略:ShopPilot 版绝不自动续跑。
  // 原版会在页面刷新/跳转后按持久化标记直接启动引擎,多个达人页或应用重启后
  // 可能在没有人工确认的情况下继续批量发送真实邀约。这里只提示并暂停,必须由用户点「继续」。
  (async () => {
    try {
      const running = await DY.store.getRunning();
      if (!running) return;
      await DY.store.setRunning(false);
      engine.state = 'paused';
      engine.pauseReason = '上次任务已中断,请人工确认后点击「继续」';
      log('检测到上次未完成的邀约任务,未自动恢复;请人工确认后点击「继续」', 'warn');
      DY.events.emit('state', engine.state);
    } catch (e) { /* ignore */ }
  })();

  // ============ IM 自动回复(巨量百应 pigeonIM) ============
  // 规则:监控未读会话 → 打开会话 → 从 kol/profile 捕获达人等级 → 若最后一条来自达人 → 发送该等级回复词
  const IS_PEER_IM = IS_BUYIN && /pigeonIM/.test(location.pathname);
  const imLevels = new Map();   // nickname -> level(由 bridge 捕获)
  const imReplied = new Map();  // nickname -> ts(回复冷却/去重)
  const imAttempts = new Map(); // nickname -> 连续未处理次数(拒绝/等级未知时跳过,防卡死)
  try { window.__dyImDebug = { levels: imLevels, replied: imReplied, attempts: imAttempts }; } catch (e) { /* ignore */ }
  let imCfg = { enabled: false, dryRun: true, replies: {}, unknownReply: '', products: [], ids: '', autoSendOnReply: false };
  const imProdSent = new Set();   // 已自动发送过商品卡的达人(回复时自动发送,避免重复)
  let imBusy = false;
  let imManualBusy = false;        // 手动操作(商品发送/读取)期间暂停自动回复循环
  // 手动操作互斥:避免自动回复在商品发送过程中切换会话
  async function imBusyRun(fn) {
    if (imManualBusy) { imSetStatus('请稍候:上一个操作进行中…'); return false; }
    imManualBusy = true;
    try {
      // 等自动回复当前一步结束,避免中途切换会话(最多约20秒)
      if (imBusy) imSetStatus('等待自动回复完成…');
      for (let i = 0; i < 80 && imBusy; i++) await sleepRaw(250);
      if (imBusy) {
        // 自动回复可能正在批量发商品,持续较久:此时不允许并发手动发送,避免互相抢面板/发错
        imSetStatus('自动回复正在处理,请稍后再试');
        return false;
      }
      return await fn();
    } finally { imManualBusy = false; }
  }
  let imLogs = [];              // {ts,type,nick,level,text}

  async function imLoadCfg() {
    try {
      const s = await DY.store.getSettings();
      human.apply(s);
      imCfg.enabled = !!s.imAutoReply;
      imCfg.dryRun = s.imDryRun !== false;
      imCfg.replies = s.imLevelReplies || {};
      imCfg.unknownReply = typeof s.imUnknownReply === 'string' ? s.imUnknownReply : '';
      imCfg.products = Array.isArray(s.imProducts)
        ? s.imProducts.filter((p, i, arr) => arr.findIndex(x => imNormName(x.n) === imNormName(p.n)) === i)
        : [];
      imCfg.ids = typeof s.imProductIds === 'string' ? s.imProductIds : '';
      imCfg.autoSendOnReply = !!s.imAutoSendOnReply;
    } catch (e) { /* ignore */ }
  }
  async function imSaveCfg(patch) {
    try {
      await DY.store.saveSettings(patch);
      await imLoadCfg();
    } catch (e) { /* ignore */ }
  }

  function imSetStatus(t) {
    try {
      const el = document.getElementById('dyImStatus');
      if (el) el.textContent = t;
    } catch (e) { /* ignore */ }
  }
  function imAddLog(type, nick, level, text) {
    imLogs.unshift({ ts: Date.now(), type, nick, level, text });
    if (imLogs.length > 50) imLogs.pop();
    try { imRenderLog(); } catch (e) { /* ignore */ }
  }
  function imRenderLog() {
    const box = document.getElementById('dyImLog');
    if (!box) return;
    const ICONS = { ok: '✅', dry: '🧪', fail: '❌', info: 'ℹ️' };
    const p = n => String(n).padStart(2, '0');
    box.innerHTML = '';
    if (!imLogs.length) { box.innerHTML = '<div class="dy-pw-empty">暂无记录</div>'; return; }
    for (const e of imLogs.slice(0, 20)) {
      const d = new Date(e.ts);
      const row = document.createElement('div');
      row.className = 'dy-pw-log ' + (e.type === 'ok' ? 'ok' : (e.type === 'fail' ? 'fail' : (e.type === 'dry' ? 'skip' : 'info')));
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = `${ICONS[e.type] || '·'} ${e.nick || ''}${e.level != null ? ' LV' + e.level : ''} · ${(e.text || '').slice(0, 30)}`;
      row.appendChild(t);
      row.appendChild(n);
      box.appendChild(row);
    }
  }

  // ---- IM页面DOM工具(实测选择器,带类名变体兜底) ----
  function imSelectedCard() {
    return document.querySelector('[class*="ContactCard_selected"]')
      || document.querySelector('[class*="ContactCard"][class*="selected"]')
      || document.querySelector('[class*="contactCard"][class*="selected"]');
  }
  function imCardName(card) {
    if (!card) return '';
    const el = card.querySelector('[class*="unameAndType"] .chatd-text');
    return (el ? el.textContent : '').trim();
  }
  function imCardUnread(card) {
    const b = card.querySelector('[class*="badge-count"]');
    if (!b) return 0;
    const n = parseInt((b.textContent || '').replace(/\D/g, ''), 10);
    return isNaN(n) ? 0 : n;
  }
  // 消息元素(兼容 class 以 chatd-message 开头或中间含 " chatd-message " 两种写法)
  function imMsgEls() {
    return [...document.querySelectorAll('[class^="chatd-message "], [class*=" chatd-message "]')]
      .filter(m => m.offsetParent !== null);
  }
  function imLastMessageDir() {
    const msgs = imMsgEls();
    const last = msgs[msgs.length - 1];
    if (!last) return '';
    return /--left/.test(last.className) ? 'incoming' : 'outgoing';
  }
  function imInputEl() {
    const ta = document.querySelector('textarea[class*="ChatInput_textarea"]')
      || document.querySelector('textarea[placeholder*="发送消息"]');
    return (ta && ta.offsetParent !== null) ? ta : null;
  }
  // 聊天输入区的发送按钮(右侧商品行也有「发送」,必须显式区分,不能取最后一个)
  function imChatSendBtn() {
    return [...document.querySelectorAll('button')].filter(b =>
      b.offsetParent !== null &&
      (b.textContent || '').replace(/\s/g, '') === '发送' &&
      !b.closest('#dy-im-widget') && !b.closest('#dy-invite-panel') &&
      (/ChatInput/.test(String(b.className || '')) || b.closest('[class*="ChatInput"]'))
    ).pop() || null;
  }
  async function imSendText(text) {
    const ta = imInputEl();
    if (!ta) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    if (human.cfg.enabled && text.length > 8) {
      // 拟人节奏:分段输入,模拟真人打字速度
      const chunks = Math.min(6, Math.max(2, Math.ceil(text.length / 14)));
      for (let i = 1; i <= chunks; i++) {
        setter.call(ta, text.slice(0, Math.ceil(text.length * i / chunks)));
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        await sleepRaw(rand(80, 220));
      }
    } else {
      setter.call(ta, text);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await sleepRaw(rand(300, 900)); // 输入完成后停顿再点发送
    // 优先聊天输入区按钮;兜底才用通用「发送」按钮
    const btn = imChatSendBtn() || [...document.querySelectorAll('button')]
      .filter(b => b.offsetParent !== null && (b.textContent || '').replace(/\s/g, '') === '发送'
        && !b.closest('#dy-im-widget') && !b.closest('#dy-invite-panel')).pop();
    if (btn) { btn.click(); return true; }
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    return true;
  }

  // 回复成功后按配置自动发送商品卡(每位达人一次)
  async function imMaybeAutoSendProducts(nick, level) {
    if (!imCfg.autoSendOnReply || imProdSent.has(nick)) return;
    const ids = imParseIdList(imCfg.ids);
    if (!ids.length) return;
    imProdSent.add(nick);
    imAddLog('info', nick, level, '回复后自动发送商品 ' + ids.length + ' 个');
    const rs = await imAutoSendIds(ids, nick);
    imAddLog('info', nick, level, `商品发送完成 ✅${rs.ok} ❌${rs.fail}`);
  }
  // ---- 处理当前打开的会话 ----
  async function imProcessCurrent() {
    const ta = imInputEl();
    if (!ta) return false; // 输入框不可用(如达人已拒绝)
    if (imLastMessageDir() !== 'incoming') return false; // 最后一条是自己发的 → 无需回复
    const nick = imCardName(imSelectedCard());
    if (!nick) return false;
    const lastTs = imReplied.get(nick) || 0;
    if (Date.now() - lastTs < 90000) return false; // 冷却
    const level = imLevels.get(imNormName(nick));
    if (level == null) {
      // 平台资料请求有缓存,部分会话拿不到等级:给一次重试机会后使用「未知等级兜底回复」
      const unknownReply = String(imCfg.unknownReply || '').trim();
      const attempts = imAttempts.get(nick) || 0;
      if (unknownReply && attempts >= 1) {
        imReplied.set(nick, Date.now());
        if (imCfg.dryRun) {
          imAddLog('dry', nick, null, '[演练] LV未知兜底: ' + unknownReply);
          imSetStatus('[演练] ' + nick + ' 等级未知,使用兜底回复');
          return true;
        }
        await human.replyDelay(); // 拟人节奏:回复前随机等待
        const okU = await imSendText(unknownReply);
        if (okU) {
          await sleepRaw(1500);
          if (imLastMessageDir() === 'outgoing') {
            imAddLog('ok', nick, null, 'LV未知兜底:' + unknownReply);
            imSetStatus(`已回复 ${nick}(等级未知兜底)`);
            await imMaybeAutoSendProducts(nick, null);
            return true;
          }
          imAddLog('fail', nick, null, '兜底回复发送未确认');
          imSetStatus(`回复 ${nick} 未确认`);
          return false;
        }
        imAddLog('fail', nick, null, '输入框不可用');
        return false;
      }
      imSetStatus(`等待「${nick}」等级数据…`);
      return false;
    }
    const reply = String((imCfg.replies || {})[String(level)] || '').trim();
    if (!reply) {
      imReplied.set(nick, Date.now());
      imAddLog('info', nick, level, '该等级未配置回复词,跳过');
      imSetStatus(`${nick} LV${level}: 未配置回复词`);
      return false;
    }
    imReplied.set(nick, Date.now());
    if (imCfg.dryRun) {
      imAddLog('dry', nick, level, '[演练] ' + reply);
      imSetStatus(`[演练] 将回复 ${nick} LV${level}`);
      return true;
    }
    await human.replyDelay(); // 拟人节奏:回复前随机等待
    const ok = await imSendText(reply);
    if (ok) {
      await sleepRaw(1500);
      const sent = imLastMessageDir() === 'outgoing';
      if (sent) {
        imAddLog('ok', nick, level, reply);
        imSetStatus(`已回复 ${nick} LV${level}`);
        await imMaybeAutoSendProducts(nick, level);
        return true;
      }
      imAddLog('fail', nick, level, '发送未确认(请检查输入框)');
      imSetStatus(`回复 ${nick} 未确认`);
      return false;
    }
    imAddLog('fail', nick, level, '输入框不可用');
    return false;
  }

  // ---- 主循环:先处理当前会话,再找未读会话打开处理 ----
  async function imTick() {
    if (!IS_PEER_IM || !imCfg.enabled || imBusy || imManualBusy) return;
    if (document.hidden) imSetStatus('监控中(窗口在后台,定时器被节流,处理变慢)');
    imBusy = true;
    try {
      if (await imProcessCurrent()) return;
      const cards = [...document.querySelectorAll('[class*="ContactCard_contactCard"]')].filter(c => c.offsetParent !== null);
      let target = null;
      for (const card of cards) {
        if (imCardUnread(card) <= 0) continue;
        const name = imCardName(card);
        if (!name) continue;
        const lastTs = imReplied.get(name) || 0;
        if (Date.now() - lastTs < 90000) continue; // 已处理过
        target = card;
        break;
      }
      if (!target) { imSetStatus(imCfg.dryRun ? '监控中(演练模式)' : '监控中'); return; }
      const name = imCardName(target);
      imSetStatus(`打开未读会话:${name}`);
      await human.think(800, 1600); // 拟人节奏:发现未读后稍作停留再打开
      target.click();
      await sleepRaw(2500); // 等会话加载 + kol/profile 捕获
      imScrollChatToBottom(); // 确保最新消息可见,避免虚拟列表下误判最后一条
      const processed = await imProcessCurrent();
      if (processed) {
        imAttempts.delete(name);
      } else {
        // 连续2次未处理(已拒绝/等级未知/无待回消息)→ 冷却跳过,避免卡在同一会话
        const n = (imAttempts.get(name) || 0) + 1;
        imAttempts.set(name, n);
        if (n >= 2) {
          imReplied.set(name, Date.now());
          imAttempts.delete(name);
          imAddLog('info', name, null, '未处理(拒绝/等级未知),已跳过');
        }
      }
    } catch (e) {
      imSetStatus('异常:' + String(e && e.message || e).slice(0, 40));
    } finally {
      imBusy = false;
    }
  }

  // ---- 商品发送(点击右侧商品面板的「发送」,发出平台原生商品卡) ----
  function imFormatProduct(p) {
    let s = '【商品推荐】' + (p.n || '');
    const bits = [];
    if (p.p) bits.push('到手价 ￥' + p.p);
    if (p.c) bits.push('佣金 ' + p.c + '%');
    if (bits.length) s += '\n' + bits.join(' · ');
    if (p.l) s += '\n' + p.l;
    return s;
  }
  function imParseCardProducts() {
    const out = [];
    const seen = new Set();
    const cards = [...document.querySelectorAll('[class*="PromotionCard"], [class*="kol-material-card"]')].filter(e => e.offsetParent !== null);
    for (const c of cards) {
      // 归一化全角￥/半角¥,取第一个价格(到手价),名称取首个价格之前的文本
      const t = (c.textContent || '').replace(/[\uFFE5\u00A5]/g, '¥').replace(/\s+/g, ' ').trim();
      const idx = t.indexOf('¥');
      if (idx < 3) continue;
      const mPrice = t.slice(idx).match(/¥\s*([\d.]+)/);
      if (!mPrice) continue;
      const name = t.slice(0, idx).trim();
      if (!name || name.length < 3 || name.length > 80) continue;
      // 佣金:价格之后的第一个百分比
      const mComm = t.slice(idx + 1).match(/(\d+)%/);
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ n: name, p: mPrice[1], c: mComm ? mComm[1] : '', l: '' });
    }
    return out;
  }
  // 右侧商品面板:side tab / 商品行 / 行内「发送」按钮
  function imProductSideTab() {
    return [...document.querySelectorAll('[class*="SideTabs_item"]')]
      .filter(e => e.offsetParent !== null && /商品/.test((e.textContent || '').replace(/\s+/g, '')))[0] || null;
  }
  // 右侧工作台容器(类名大小写变体兜底)
  function imWorkStation() {
    return document.querySelector('[class*="WorkStation"]') || document.querySelector('[class*="workstation"]');
  }
  function imPanelProductRows() {
    // 限定在工作台/聊天区域内查找商品行,避免误匹配聊天中的商品卡片
    const root = imWorkStation() || document;
    return [...root.querySelectorAll('.content')].filter(r =>
      r.offsetParent !== null && r.querySelector('.goods-title') && r.querySelector('.title-content')
    );
  }
  function imNormName(s) {
    return String(s || '').replace(/[\s\u3000]/g, '').toLowerCase();
  }
  function imRowProductName(row) {
    const el = row.querySelector('.title-content');
    return (el ? el.textContent : '').replace(/\s+/g, '').trim();
  }
  function imFindPanelRow(name) {
    const q = imNormName(name);
    if (q.length < 2) return null;
    const rows = imPanelProductRows();
    // 1) 双向包含匹配(全名/截断名)
    for (const r of rows) {
      const t = imNormName(imRowProductName(r));
      if (t && (t.includes(q) || (q.length >= 8 && q.includes(t)))) return r;
    }
    // 2) 连续8字符片段匹配(容错版本/后缀差异);多行同时命中则放弃,避免发错商品
    const frag = [];
    for (const r of rows) {
      const t = imNormName(imRowProductName(r));
      for (let i = 0; i + 8 <= q.length; i += 4) {
        if (t.includes(q.slice(i, i + 8))) { frag.push(r); break; }
      }
    }
    return frag.length === 1 ? frag[0] : null;
  }
  async function imEnsureProductPanel() {
    if (imPanelProductRows().length) return true;
    const tab = imProductSideTab();
    if (!tab) return false;
    // 点击可能因页面忙碌被吞:最多重试3轮,每轮等约3秒
    for (let attempt = 0; attempt < 3; attempt++) {
      await human.think(300, 800); // 拟人节奏:切换商品页签前停顿
      tab.click();
      for (let i = 0; i < 8; i++) {
        await sleepRaw(400);
        if (imPanelProductRows().length) return true;
        if (i >= 3 && imProductPanelEmpty()) return false; // 面板明确为空,提前返回
      }
    }
    return imPanelProductRows().length > 0;
  }
  async function imFindPanelRowDeep(name) {
    let row = imFindPanelRow(name);
    if (row) return row;
    // 面板可能停在「推广商品/全部商品」另一个子tab:逐个切换再找
    const subs = [...document.querySelectorAll('[class*="ecom-tabs-tab-btn"]')]
      .filter(e => e.offsetParent !== null && /商品/.test(e.textContent || ''));
    for (const sub of subs) {
      if (/active/i.test(String(sub.className))) continue;
      await human.think(400, 900); // 拟人节奏:切换商品子页签前停顿
      sub.click();
      await sleepRaw(rand(1000, 1600));
      row = imFindPanelRow(name);
      if (row) return row;
    }
    return null;
  }
  function imPanelSendBtn(row) {
    return [...row.querySelectorAll('button')].filter(b => {
      if (b.offsetParent === null) return false;
      if (b.closest('#dy-im-widget') || b.closest('#dy-invite-panel')) return false;
      return (b.textContent || '').replace(/\s/g, '') === '发送';
    })[0] || null;
  }
  // 读取右侧商品面板全部商品(名称+到手价),用于批量加入发送列表
  function imReadPanelProducts() {
    const out = [];
    const seen = new Set();
    for (const r of imPanelProductRows()) {
      const name = imRowProductName(r);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      let price = '';
      const details = [...r.querySelectorAll('.goods-detail')].map(d => (d.textContent || '').trim());
      for (const d of details) {
        const m = d.match(/到手价\s*[¥￥]\s*([\d.]+)/);
        if (m) { price = m[1]; break; }
      }
      out.push({ n: name, p: price, c: '', l: '' });
    }
    return out;
  }
  function imProductPanelEmpty() {
    const pane = [...document.querySelectorAll('[class*="ecom-tabs-tabpane"]')].filter(p => p.offsetParent !== null)[0];
    if (pane && /暂无|没有相关|empty/i.test(pane.textContent || '')) return true;
    return false;
  }
  // (已移除单行名称输入:商品发送改为「商品ID列表自动发送」+ 列表行内发送)
  // 右侧商品搜索框(名称/ID + Enter);不依赖窗口宽度坐标,按占位文案匹配
  function imProductSearchBox() {
    const root = imWorkStation() || document;
    return [...root.querySelectorAll('input')].filter(i => {
      if (i.offsetParent === null) return false;
      const ph = i.placeholder || '';
      return /商品/.test(ph) && /ID|搜索|名称/i.test(ph);
    })[0] || null;
  }
  function imSetInputValue(el, v) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function imPressEnter(el) {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    }
  }
  // 填写搜索框并回车:该搜索框是 React 受控输入,insertText 无效;
  // 实测「原生 setter + input 事件 + 合成 Enter」可触发搜索
  async function imFillSearchBox(box, text) {
    if (human.cfg.enabled && text && text.length > 6) {
      // 拟人节奏:分段输入(商品ID/名称),模拟逐字键入
      const chunks = Math.min(4, Math.max(2, Math.ceil(text.length / 8)));
      for (let i = 1; i <= chunks; i++) {
        imSetInputValue(box, text.slice(0, Math.ceil(text.length * i / chunks)));
        await sleepRaw(rand(70, 160));
      }
    } else {
      imSetInputValue(box, text);
    }
    box.focus();
    await sleepRaw(rand(200, 500));
    imPressEnter(box);
    await sleepRaw(rand(500, 900));
    // 兜底:值未生效时改用可信键盘输入
    if (box.value !== text) {
      const rb = box.getBoundingClientRect();
      await withPanelHidden(() => trustedType(Math.round(rb.x + rb.width / 2), Math.round(rb.y + rb.height / 2), text, 12000, true));
      await sleepRaw(600);
    }
  }
  // 在右侧搜索框输入关键词(商品ID/名称)并回车
  async function imSearchPanel(query) {
    const box = imProductSearchBox();
    if (!box) return false;
    try { box.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
    await sleepRaw(200);
    await imFillSearchBox(box, String(query));
    return true;
  }
  // 清空右侧搜索(恢复完整商品列表)
  async function imClearPanelSearch() {
    const box = imProductSearchBox();
    if (!box) return;
    await imFillSearchBox(box, '');
    await sleepRaw(400);
  }
  // 聊天区滚到底部(避免用户上翻时虚拟列表不渲染新消息,导致发送确认误报)
  function imScrollChatToBottom() {
    const sc = document.querySelector('[class*="MessageList_scrollView"]') || document.querySelector('.chatd-scrollView');
    if (!sc) return;
    try { sc.scrollTop = sc.scrollHeight; } catch (e) { /* ignore */ }
  }
  // 点击商品行「发送」并确认聊天区出现新发出消息
  async function imSendRowProduct(row, nick, label) {
    const btn = imPanelSendBtn(row);
    if (!btn) {
      imAddLog('fail', nick, null, '商品行无发送按钮');
      imSetStatus('该商品行没有发送按钮');
      return false;
    }
    imScrollChatToBottom();
    imSetStatus('正在发送商品:' + String(label || '').slice(0, 14) + '…');
    btn.scrollIntoView({ block: 'center' });
    await sleepRaw(350);
    const rb = btn.getBoundingClientRect();
    const x = Math.round(rb.x + rb.width / 2);
    const y = Math.round(rb.y + rb.height / 2);
    const n0 = imMsgEls().length;
    const q = imNormName(label).slice(0, 6);
    // 虚拟列表下消息数量可能不变:记录最后一条消息与会话预览的特征作为兜底判断
    const msgSig = el => el ? ((/--right/.test(el.className) ? 'o' : 'i') + '|' + (el.textContent || '').replace(/\s+/g, ' ').slice(0, 120)) : '';
    const lastMsg = () => { const ms = imMsgEls(); return ms[ms.length - 1] || null; };
    const sigBefore = msgSig(lastMsg());
    const cardSig = () => { const c = imSelectedCard(); return c ? imNormName(c.textContent || '') : ''; };
    const cardSigBefore = cardSig();
    let hit = await withPanelHidden(() => trustedClick(x, y, 8000));
    if (!hit.ok) {
      // 注入偶发失败(如调试器被占用):短暂等待后按最新坐标重试一次
      await sleepRaw(700);
      const rb2 = btn.getBoundingClientRect();
      hit = await withPanelHidden(() => trustedClick(Math.round(rb2.x + rb2.width / 2), Math.round(rb2.y + rb2.height / 2), 8000));
    }
    if (!hit.ok) {
      try { btn.click(); } catch (e) { /* ignore */ }
    }
    // 确认:聊天区出现新的发出消息即视为成功(本次操作只发此商品卡);
    // 平台卡片渲染可能有延迟,窗口放宽到约20秒
    for (let i = 0; i < 40; i++) {
      await sleepRaw(500);
      if (i < 3) imScrollChatToBottom();
      const msgs = imMsgEls();
      const grew = msgs.length > n0 && msgs.slice(n0).some(m => /--right/.test(m.className));
      const last = msgs[msgs.length - 1];
      const lastChanged = last && /--right/.test(last.className) && msgSig(last) !== sigBefore
        && (!q || imNormName(last.textContent || '').includes(q));
      // 会话列表预览变化(聊天区虚拟化未渲染时也能确认)
      const cardNow = cardSig();
      const previewChanged = !!q && cardNow !== cardSigBefore && cardNow.includes(q);
      if (grew || lastChanged || previewChanged) {
        imAddLog('ok', nick, null, '商品卡:' + String(label || '').slice(0, 16));
        imSetStatus('已发送商品给 ' + (nick || '当前会话'));
        return true;
      }
    }
    imAddLog('fail', nick, null, '商品发送未确认:' + String(label || '').slice(0, 14));
    imSetStatus('商品发送未确认(请检查会话)');
    return false;
  }
  // 按商品ID:右侧搜索框输入ID并回车 → 结果首行即为该商品 → 发送 → 清空搜索
  async function imSendProductById(id, progressLabel) {
    const nick = imCardName(imSelectedCard());
    if (!(await imEnsureProductPanel())) {
      imAddLog('fail', nick, null, '未找到右侧商品面板');
      imSetStatus('请先在右侧打开「商品」面板');
      return false;
    }
    if (!imProductSearchBox()) {
      imAddLog('fail', nick, null, '右侧无商品搜索框');
      imSetStatus('右侧商品面板没有搜索框,请用商品名发送');
      return false;
    }
    let ok = false;
    try {
      imSetStatus((progressLabel ? progressLabel + ' · ' : '') + '正在搜索 ' + String(id).slice(0, 14) + '…');
      await imSearchPanel(String(id));
      // 安全校验:搜索框必须真的接受了该ID,否则会把未过滤列表的第一个商品发出去
      const boxAfter = imProductSearchBox();
      if (!boxAfter || boxAfter.value !== String(id)) {
        imAddLog('fail', nick, null, '商品ID未输入到搜索框');
        imSetStatus('商品ID搜索失败(输入框未接受)');
        return false;
      }
      let row = null;
      for (let i = 0; i < 20; i++) {
        await sleepRaw(400);
        const rows = imPanelProductRows();
        if (rows.length) { row = rows[0]; break; }
        if (i >= 4 && imProductPanelEmpty()) break;
      }
      if (row) {
        ok = await imSendRowProduct(row, nick, imRowProductName(row) || ('ID:' + id));
      } else {
        imAddLog('fail', nick, null, '未搜到商品ID:' + String(id).slice(0, 12));
        imSetStatus('未搜到该商品ID,请确认后重试');
      }
    } finally {
      // 无论成功失败都恢复完整商品列表
      await imClearPanelSearch();
    }
    return ok;
  }
  // 解析商品ID列表(一行一个,兼容逗号/空格等分隔)
  function imParseIdList(text) {
    return String(text || '').split(/[^\d]+/).map(s => s.trim()).filter(s => /^\d{6,}$/.test(s));
  }
  function imCurrentConvName() {
    return imCardName(imSelectedCard()) || '';
  }
  // 依次自动发送多个商品ID(会话被切换时立即中止,避免发错人)
  async function imAutoSendIds(ids, convName) {
    const res = { ok: 0, fail: 0, aborted: false };
    // 会话无商品时直接跳过,避免每个ID都失败刷屏
    if (await imEnsureProductPanel()) {
      if (!imPanelProductRows().length && imProductPanelEmpty()) {
        imAddLog('info', convName, null, '该会话商品面板为空,跳过发送');
        imSetStatus('该会话商品面板为空(暂无相关商品)');
        res.aborted = true;
        return res;
      }
    }
    for (let i = 0; i < ids.length; i++) {
      const cur = imCurrentConvName();
      if (convName && cur && cur !== convName) {
        res.aborted = true;
        imAddLog('fail', convName, null, `会话已切换,中止(剩${ids.length - i}个)`);
        imSetStatus('会话已切换,已中止自动发送');
        break;
      }
      imSetStatus(`自动发送 ${i + 1}/${ids.length}:${ids[i]}`);
      const ok = await imSendProductById(ids[i], `自动发送 ${i + 1}/${ids.length}`);
      if (ok) res.ok++; else res.fail++;
      // 失败且面板仍为空 → 后续ID无需再试
      if (!ok && !imPanelProductRows().length && imProductPanelEmpty()) {
        imAddLog('info', convName, null, '会话无商品,停止剩余发送');
        res.aborted = true;
        break;
      }
      if (i < ids.length - 1) await human.productGap(); // 拟人节奏:商品之间随机间隔
    }
    return res;
  }
  // 核心:按商品名称在右侧面板找到商品行,可信点击其「发送」按钮,并确认聊天区出现新发出消息
  async function imSendProductViaPanel(p) {
    const nick = imCardName(imSelectedCard());
    if (!(await imEnsureProductPanel())) {
      imAddLog('fail', nick, null, '未找到右侧商品面板');
      imSetStatus('请先在右侧打开「商品」面板');
      return false;
    }
    let row = await imFindPanelRowDeep(p.n);
    let searched = false;
    if (!row && imProductSearchBox()) {
      // 名称在面板中找不到时,用搜索框再试一次(名称/别名)
      searched = true;
      imSetStatus('正在搜索商品名称…');
      await imSearchPanel(String(p.n || ''));
      for (let i = 0; i < 12; i++) {
        await sleepRaw(400);
        row = imFindPanelRow(p.n);
        if (row) break;
      }
    }
    if (!row) {
      if (searched) await imClearPanelSearch();
      if (!imPanelProductRows().length && imProductPanelEmpty()) {
        imAddLog('fail', nick, null, '该会话右侧商品为空');
        imSetStatus('该会话商品面板为空(暂无相关商品)');
        return false;
      }
      imAddLog('fail', nick, null, '面板无此商品:' + String(p.n || '').slice(0, 16));
      imSetStatus('右侧商品中未找到:' + String(p.n || '').slice(0, 20));
      return false;
    }
    const ok = await imSendRowProduct(row, nick, imRowProductName(row) || p.n);
    if (searched) await imClearPanelSearch();
    return ok;
  }

  function imRenderProducts() {
    const box = document.getElementById('dyImProdList');
    if (!box) return;
    box.innerHTML = '';
    const seen = new Set();
    const list = (imCfg.products || []).filter(p => {
      const k = imNormName(p.n);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (!list.length) {
      const titleEl = document.getElementById('dyImProdListTitle');
      if (titleEl) titleEl.textContent = '商品列表';
      box.innerHTML = '<div class="dy-pw-empty">暂无商品,可直接在上方输入商品名/ID发送,或点「读取右侧商品」</div>';
      return;
    }
    const titleEl0 = document.getElementById('dyImProdListTitle');
    if (titleEl0) titleEl0.textContent = '商品列表 (' + list.length + ')';
    list.forEach(p => {
      const row = document.createElement('div');
      row.className = 'dy-im-prod';
      const t = document.createElement('span');
      t.className = 'dy-im-prod-n';
      t.textContent = (p.n || '') + (p.p ? '  ￥' + p.p : '') + (p.c ? ' · ' + p.c + '%' : '');
      t.title = imFormatProduct(p);
      const send = document.createElement('button');
      send.className = 'dy-pw-btn dark dy-im-prod-send';
      send.textContent = '发送';
      send.onclick = () => imBusyRun(async () => {
        const btnEl = send;
        if (btnEl.disabled) return false;
        btnEl.disabled = true;
        btnEl.textContent = '...';
        try {
          await imSendProductViaPanel(p);
        } finally {
          btnEl.disabled = false;
          btnEl.textContent = '发送';
        }
        return true;
      });
      const del = document.createElement('span');
      del.className = 'dy-pw-chip-x';
      del.textContent = '×';
      del.onclick = async () => {
        // 按名称删除(列表经过去重渲染,不能用渲染下标直接删原数组)
        imCfg.products = (imCfg.products || []).filter(x => imNormName(x.n) !== imNormName(p.n));
        await imSaveCfg({ imProducts: imCfg.products });
        imRenderProducts();
      };
      row.appendChild(t);
      row.appendChild(send);
      row.appendChild(del);
      box.appendChild(row);
    });
  }

  // ---- IM 控制面板 ----
  function imInjectWidget() {
    if (!IS_PEER_IM) return;
    if (document.getElementById('dy-im-widget')) return;
    const w = document.createElement('div');
    w.id = 'dy-im-widget';
    w.className = 'dy-pw';
    w.style.bottom = '16px';
    let lvRows = '';
    for (let i = 0; i <= 7; i++) {
      lvRows += `<label class="dy-im-lv"><b>LV${i}</b><input class="dy-pw-input" id="dyImReply${i}" data-lv="${i}" placeholder="LV${i} 回复词"></label>`;
    }
    w.innerHTML = '<div class="dy-pw-head" id="dyImHead">'
      + '<span class="dy-pw-title">💬 IM 助手</span>'
      + '<span class="dy-pw-head-btn" id="dyImCollapse">—</span>'
      + '</div>'
      + '<div class="dy-pw-body" id="dyImBody">'
      + '<div class="dy-pw-row" style="align-items:center;">'
      + '<button id="dyImToggle" class="dy-pw-btn ghost" style="flex:1;">已关闭 · 点击开启</button>'
      + '<label class="dy-im-dry"><input type="checkbox" id="dyImDry"> 演练</label>'
      + '</div>'
      + '<div class="dy-im-tabs">'
      + '<button class="dy-im-tab active" data-pane="auto">自动回复</button>'
      + '<button class="dy-im-tab" data-pane="prod">商品发送</button>'
      + '</div>'
      + '<div class="dy-im-pane" id="dyImPaneAuto">'
      + '<div class="dy-pw-hint">打开未读会话,若最后一条来自达人,按等级发送对应回复词(拟人节奏等待;同一达人 90 秒冷却)</div>'
      + '<div class="dy-im-lvgrid">' + lvRows + '</div>'
      + '<label class="dy-im-unknown" title="部分会话平台不返回达人等级;配置后等待一次仍未知时发送此文案"><b>LV?</b><input class="dy-pw-input" id="dyImReplyUnknown" placeholder="等级未知兜底回复(留空=跳过)"></label>'
      + '</div>'
      + '<div class="dy-im-pane" id="dyImPaneProd" style="display:none;">'
      + '<div class="dy-pw-sec" style="margin-top:0;border-top:none;padding-top:0;"><span class="dy-pw-sec-title">商品ID(一行一个,自动依次发送)</span><span id="dyImProdIdsClear" class="dy-link">清空</span></div>'
      + '<textarea id="dyImProdIds" class="dy-pw-input dy-im-ids" placeholder="一行一个商品ID&#10;如:3792439717824430396"></textarea>'
      + '<div class="dy-pw-row" style="margin-top:6px;align-items:center;">'
      + '<button id="dyImProdSendAll" class="dy-pw-btn primary" style="flex:1;">自动发送全部</button>'
      + '<label class="dy-im-dry" title="自动回复成功后,同时把这些商品卡发给该达人(每位达人一次)"><input type="checkbox" id="dyImProdAutoReply"> 回复时自动发送</label>'
      + '</div>'
      + '<div class="dy-pw-hint">自动发送=逐个在右侧搜索框搜索该ID并点击发送(每个发送后自动清空搜索);切换会话会自动中止</div>'
      + '<div class="dy-pw-sec"><span class="dy-pw-sec-title" id="dyImProdListTitle">商品列表</span>'
      + '<span><span class="dy-link" id="dyImProdRead" title="读取当前会话右侧商品面板">读取右侧商品</span>'
      + '<span class="dy-link" id="dyImProdImport" style="margin-left:8px;" title="从聊天中的商品/邀约卡片导入">会话导入</span></span></div>'
      + '<div id="dyImProdList" class="dy-im-prods"></div>'
      + '<div class="dy-pw-row" style="margin-top:6px;">'
      + '<input id="dyImProdName" class="dy-pw-input" placeholder="商品名称(手动添加)">'
      + '<input id="dyImProdPrice" class="dy-pw-input" style="max-width:64px;" placeholder="价格">'
      + '<button id="dyImProdAdd" class="dy-pw-btn dark">添加</button>'
      + '</div>'
      + '</div>'
      + '<div class="dy-pw-sec"><span class="dy-pw-sec-title">状态</span></div>'
      + '<div id="dyImStatus" class="dy-pw-msg">—</div>'
      + '<div class="dy-pw-sec"><span class="dy-pw-sec-title">运行记录</span><span id="dyImLogClear" class="dy-link">清空</span></div>'
      + '<div id="dyImLog" class="dy-pw-logbox" style="height:118px;"></div>'
      + '</div>';
    document.documentElement.appendChild(w);
    // 恢复上次拖拽位置(限制在视口内)
    try {
      const raw = localStorage.getItem('dy_im_pos_v1');
      if (raw) {
        const p = JSON.parse(raw) || {};
        if (p.left && p.top) {
          const l = Math.min(Math.max(0, parseInt(p.left, 10) || 0), Math.max(0, window.innerWidth - 80));
          const t = Math.min(Math.max(0, parseInt(p.top, 10) || 0), Math.max(0, window.innerHeight - 44));
          w.style.left = l + 'px';
          w.style.top = t + 'px';
          w.style.bottom = 'auto';
        }
      }
    } catch (e) { /* ignore */ }
    // 页签:自动回复 / 商品发送(记住上次选择)
    (() => {
      const panes = { auto: w.querySelector('#dyImPaneAuto'), prod: w.querySelector('#dyImPaneProd') };
      const tabs = [...w.querySelectorAll('.dy-im-tab')];
      const setTab = key => {
        tabs.forEach(t => t.classList.toggle('active', t.dataset.pane === key));
        if (panes.auto) panes.auto.style.display = key === 'auto' ? '' : 'none';
        if (panes.prod) panes.prod.style.display = key === 'prod' ? '' : 'none';
        try { localStorage.setItem('dy_im_tab_v1', key); } catch (e) { /* ignore */ }
      };
      tabs.forEach(t => { t.onclick = () => setTab(t.dataset.pane); });
      try { if (localStorage.getItem('dy_im_tab_v1') === 'prod') setTab('prod'); } catch (e) { /* ignore */ }
    })();
    // 拖拽 + 折叠
    (() => {
      const head = w.querySelector('#dyImHead');
      let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false, moved = false;
      head.addEventListener('mousedown', e => {
        if (e.target.id === 'dyImCollapse') return;
        dragging = true;
        moved = false;
        sx = e.clientX; sy = e.clientY;
        const r = w.getBoundingClientRect();
        ox = r.left; oy = r.top;
        e.preventDefault();
      });
      document.addEventListener('mousemove', e => {
        if (!dragging) return;
        if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 3) moved = true;
        const nx = Math.min(Math.max(0, ox + e.clientX - sx), Math.max(0, window.innerWidth - 80));
        const ny = Math.min(Math.max(0, oy + e.clientY - sy), Math.max(0, window.innerHeight - 44));
        w.style.left = nx + 'px';
        w.style.top = ny + 'px';
        w.style.bottom = 'auto';
      });
      document.addEventListener('mouseup', () => {
        if (!dragging) return;
        dragging = false;
        if (!moved) return; // 仅点击头部不保存位置
        try { localStorage.setItem('dy_im_pos_v1', JSON.stringify({ left: w.style.left, top: w.style.top })); } catch (e) { /* ignore */ }
      });
      const toggleCollapse = () => {
        const col = w.classList.toggle('collapsed');
        w.querySelector('#dyImCollapse').textContent = col ? '+' : '—';
      };
      w.querySelector('#dyImCollapse').addEventListener('click', toggleCollapse);
      head.addEventListener('dblclick', e => {
        if (e.target.id === 'dyImCollapse') return;
        toggleCollapse();
      });
    })();
    // 开关 + 演练 + 回复词
    const toggle = w.querySelector('#dyImToggle');
    const dry = w.querySelector('#dyImDry');
    const refreshToggle = () => {
      toggle.textContent = imCfg.enabled ? '● 运行中 · 点击关闭' : '已关闭 · 点击开启';
      toggle.className = 'dy-pw-btn ' + (imCfg.enabled ? 'primary' : 'ghost');
      dry.checked = imCfg.dryRun;
    };
    toggle.onclick = async () => {
      await imSaveCfg({ imAutoReply: !imCfg.enabled });
      refreshToggle();
      imSetStatus(imCfg.enabled ? '已开启' : '已关闭');
    };
    dry.onchange = async () => {
      await imSaveCfg({ imDryRun: dry.checked });
      imSetStatus(dry.checked ? '已切换到演练模式(不发送)' : '已切换到真实发送模式');
    };
    let saveTimer = null;
    const collectReplies = () => {
      const out = {};
      for (let i = 0; i <= 7; i++) {
        const el = w.querySelector('#dyImReply' + i);
        if (el && el.value.trim()) out[String(i)] = el.value.trim();
      }
      return out;
    };
    for (let i = 0; i <= 7; i++) {
      const el = w.querySelector('#dyImReply' + i);
      el.addEventListener('input', () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(async () => {
          await imSaveCfg({ imLevelReplies: collectReplies() });
        }, 500);
      });
    }
    const unknownEl = w.querySelector('#dyImReplyUnknown');
    unknownEl.addEventListener('input', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        await imSaveCfg({ imUnknownReply: unknownEl.value.trim() });
      }, 500);
    });
    w.querySelector('#dyImLogClear').onclick = () => { imLogs = []; imRenderLog(); };
    // 商品发送:读取右侧商品面板 / 从会话卡片导入 / 手动添加
    w.querySelector('#dyImProdRead').onclick = () => imBusyRun(async () => {
      const ok = await imEnsureProductPanel();
      const found = imReadPanelProducts();
      if (!found.length) {
        imSetStatus(imProductPanelEmpty() ? '该会话商品面板为空(暂无相关商品)'
          : (ok ? '右侧「商品」面板暂无商品' : '未找到右侧「商品」页签,请先在右侧打开商品面板'));
        return false;
      }
      const exist = new Set((imCfg.products || []).map(p => p.n));
      const merged = (imCfg.products || []).slice();
      let added = 0;
      for (const p of found) { if (!exist.has(p.n)) { merged.push(p); added++; } }
      imCfg.products = merged;
      await imSaveCfg({ imProducts: merged });
      imRenderProducts();
      imSetStatus(`已读取右侧 ${found.length} 个商品,新增 ${added} 个`);
      return true;
    });
    // 商品ID列表(一行一个):自动依次发送
    const idsArea = w.querySelector('#dyImProdIds');
    const sendAllBtn = w.querySelector('#dyImProdSendAll');
    const autoReplyCk = w.querySelector('#dyImProdAutoReply');
    const idsCount = () => imParseIdList(idsArea.value).length;
    const refreshSendAll = () => {
      const n = idsCount();
      sendAllBtn.textContent = n ? ('自动发送全部 (' + n + ')') : '自动发送全部';
      sendAllBtn.disabled = !n;
    };
    let idsTimer = null;
    idsArea.addEventListener('input', () => {
      refreshSendAll();
      clearTimeout(idsTimer);
      idsTimer = setTimeout(async () => { await imSaveCfg({ imProductIds: idsArea.value }); }, 500);
    });
    w.querySelector('#dyImProdIdsClear').onclick = async () => {
      idsArea.value = '';
      refreshSendAll();
      await imSaveCfg({ imProductIds: '' });
      imSetStatus('已清空商品ID列表');
    };
    autoReplyCk.onchange = async () => {
      await imSaveCfg({ imAutoSendOnReply: autoReplyCk.checked });
      imSetStatus(autoReplyCk.checked ? '已开启:回复达人后自动发送商品卡' : '已关闭「回复时自动发送」');
    };
    sendAllBtn.onclick = () => imBusyRun(async () => {
      const ids = imParseIdList(idsArea.value);
      if (!ids.length) { imSetStatus('请输入商品ID(一行一个)'); idsArea.focus(); return false; }
      const conv = imCurrentConvName();
      if (!conv) { imSetStatus('未选中会话,无法自动发送'); return false; }
      if (sendAllBtn.disabled) return false;
      sendAllBtn.disabled = true;
      sendAllBtn.textContent = '发送中…';
      try {
        const rs = await imAutoSendIds(ids, conv);
        imSetStatus(`自动发送完成:成功 ${rs.ok} 失败 ${rs.fail}` + (rs.aborted ? '(会话切换,已中止)' : ''));
        return true;
      } finally {
        sendAllBtn.disabled = false;
        refreshSendAll();
      }
    });
    w.querySelector('#dyImProdImport').onclick = async () => {
      const found = imParseCardProducts();
      if (!found.length) { imSetStatus('当前会话中未找到可导入的商品卡片(邀约卡/商品卡)'); return; }
      const exist = new Set((imCfg.products || []).map(p => p.n));
      const merged = (imCfg.products || []).slice();
      let added = 0;
      for (const p of found) { if (!exist.has(p.n)) { merged.push(p); added++; } }
      imCfg.products = merged;
      await imSaveCfg({ imProducts: merged });
      imRenderProducts();
      imSetStatus(`已导入 ${added} 个商品(共 ${merged.length} 个)`);
    };
    w.querySelector('#dyImProdAdd').onclick = async () => {
      const nameEl = w.querySelector('#dyImProdName');
      const priceEl = w.querySelector('#dyImProdPrice');
      const n = (nameEl.value || '').trim();
      if (!n) { imSetStatus('请填写商品名称'); return; }
      const p = { n, p: (priceEl.value || '').trim(), c: '', l: '' };
      imCfg.products = (imCfg.products || []).concat([p]);
      await imSaveCfg({ imProducts: imCfg.products });
      nameEl.value = '';
      priceEl.value = '';
      imRenderProducts();
      imSetStatus('已添加商品');
    };
    // 初始化值
    (async () => {
      await imLoadCfg();
      refreshToggle();
      for (let i = 0; i <= 7; i++) {
        const el = w.querySelector('#dyImReply' + i);
        const v = (imCfg.replies || {})[String(i)];
        if (el && v) el.value = v;
      }
      unknownEl.value = imCfg.unknownReply || '';
      idsArea.value = imCfg.ids || '';
      autoReplyCk.checked = !!imCfg.autoSendOnReply;
      refreshSendAll();
      imRenderProducts();
      imRenderLog();
      imSetStatus(imCfg.enabled ? (imCfg.dryRun ? '运行中(演练)' : '运行中') : '已关闭');
    })();
    // 外部设置变更同步
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.dy_settings) return;
        const nv = changes.dy_settings.newValue || {};
        imCfg.enabled = !!nv.imAutoReply;
        imCfg.dryRun = nv.imDryRun !== false;
        imCfg.replies = nv.imLevelReplies || {};
        imCfg.unknownReply = typeof nv.imUnknownReply === 'string' ? nv.imUnknownReply : '';
        imCfg.products = Array.isArray(nv.imProducts) ? nv.imProducts : [];
        imCfg.ids = typeof nv.imProductIds === 'string' ? nv.imProductIds : '';
        imCfg.autoSendOnReply = !!nv.imAutoSendOnReply;
        refreshToggle();
        imRenderProducts();
        if (document.activeElement !== idsArea) idsArea.value = imCfg.ids;
        if (document.activeElement !== unknownEl) unknownEl.value = imCfg.unknownReply || '';
        autoReplyCk.checked = imCfg.autoSendOnReply;
        refreshSendAll();
      });
    } catch (e) { /* ignore */ }
  }

  imInjectWidget();
  if (IS_PEER_IM) {
    imLoadCfg().then(() => imSetStatus(imCfg.enabled ? (imCfg.dryRun ? '运行中(演练)' : '运行中') : '已关闭'));
    setInterval(() => { imTick().catch(() => {}); }, 2500);
  }
})();

// 抖店达人邀约助手 - MAIN 世界数据桥
// 在页面上下文 hook fetch/XHR,截获达人广场列表接口响应,
// 提取达人数据后 postMessage 给内容脚本(隔离世界)
(() => {
  if (window.__DY_BRIDGE_INSTALLED__) return;
  window.__DY_BRIDGE_INSTALLED__ = true;

  const IS_KS = /kwaixiaodian/.test(location.hostname);
  const LIST_RE = IS_KS ? /\/distribute\/pc\/seller\/promoter\/list/ : /square_pc_api\/square\/search_feed_author/;
  // 同行合作参考:店铺主页「合作达人」列表接口(抖音)
  const PEER_RE = /square_pc_api\/shop\/shopProfileAuthorList/;
  const DEBUG_RE = IS_KS ? /\/gateway\/distribute\/|\/distribute\/pc\// : /square_pc_api\/|\/connection\/pc\/im\//;
  const MAX_RESP_KEEP = 900000;

  // 从同行合作达人接口提取记录(sec_author_id 唯一;昵称用于广场搜索)
  function extractPeerAuthors(data) {
    const out = [];
    const list = (data && data.data && data.data.author_list) || [];
    for (const it of list) {
      try {
        const secId = String(it.sec_author_id || '');
        if (!secId) continue;
        out.push({
          secId,
          nickname: it.name || '',
          avatar: it.avatar || '',
          fans: it.fans_num || 0,
          level: it.level != null ? it.level : 0,
          cates: Array.isArray(it.main_cate) ? it.main_cate : []
        });
      } catch (e) { /* ignore */ }
    }
    return out;
  }

  function handlePeerApi(url, respText) {
    let data = null;
    try { data = JSON.parse(respText); } catch (e) { data = null; }
    if (!data || data.code !== 0) return;
    const items = extractPeerAuthors(data);
    if (!items.length) return;
    let shopId = '';
    let pageNo = 1;
    try {
      const u = new URL(url, location.origin);
      shopId = u.searchParams.get('sec_shop_id') || '';
      pageNo = parseInt(u.searchParams.get('page_no') || '1', 10) || 1;
    } catch (e) { /* ignore */ }
    emit({ source: 'DY_DAREN_BRIDGE', kind: 'peer-authors', url: url.slice(0, 300), shopId, pageNo, items });
  }

  // IM页面:达人资料(含等级)。pigeonIM 打开会话时请求,实时捕获
  const IM_PROFILE_RE = /connection\/pc\/im\/kol\/profile/;
  function handleImProfile(url, respText) {
    let data = null;
    try { data = JSON.parse(respText); } catch (e) { data = null; }
    if (!data || data.code !== 0) return;
    // 实测结构:kol_basic_profile 在响应顶层(不在 data 下)
    const p = (data.data && data.data.kol_basic_profile) || data.kol_basic_profile;
    if (!p || !p.nickname) return;
    let uid = '';
    try { uid = new URL(url, location.origin).searchParams.get('uid') || ''; } catch (e) { /* ignore */ }
    emit({
      source: 'DY_DAREN_BRIDGE',
      kind: 'im-profile',
      uid,
      nickname: p.nickname,
      level: p.level != null ? p.level : null,
      fans: p.fans_sum || 0
    });
  }

  function parseReqBody(raw) {
    try {
      const o = JSON.parse(raw);
      if (IS_KS) return { page: Math.floor((o.offset || 0) / (o.limit || 20)) + 1, offset: o.offset, limit: o.limit, filters: o };
      return { page: o.page, type: o.type, search_id: o.search_id, filters: o.filters || {}, query: o.query || '' };
    } catch (e) {
      return null;
    }
  }

  // 从列表响应提取精简达人记录(按平台)
  function extractItems(req, data) {
    const out = [];
    if (IS_KS) {
      const list = (data && data.data && data.data.promoterList) || [];
      for (const it of list) {
        try {
          const v = it.viewInfo || {};
          out.push({
            uid: 'ks' + (it.promoterId != null ? it.promoterId : it.nickname),
            nickname: it.nickname || '',
            avatar: it.headUrl || '',
            fans: it.fansNum || 0,
            city: it.promoterCity || '',
            level: it.level || '',
            cates: (v.hotSaleChannel || '').split('/').filter(Boolean),
            cooperation: '',
            tags: (it.tags || []).map(x => (typeof x === 'string' ? x : (x && x.name) || '')).filter(Boolean),
            hasContact: false,
            isAllowedInvite: !!it.isAllowedInvite,
            hasInvited: !!it.hasInvited,
            isJoin: !!it.addCollect,
            imStatus: it.isAllowedInvite ? 1 : 0,   // 复用候选过滤:仅可邀约
            imHoverText: '',
            settleLow: null,
            settleHigh: null,
            mainSaleType: '',
            page: req ? req.page : null,
            type: null,
            capturedAt: Date.now()
          });
        } catch (e) { /* 单条失败忽略 */ }
      }
      return out;
    }
    // 抖音
    const list = (data && data.data && data.data.list) || [];
    for (const it of list) {
      try {
        const b = it.author_base || {};
        const t = it.author_tag || {};
        const c = it.author_crm || {};
        const conn = it.author_connection || {};
        const si = it.sale_info || {};
        const tot = si.total_sales_settle || si.total_sales || {};
        const sale = it.author_sale || {};
        out.push({
          uid: b.uid || ('aweme:' + (b.aweme_id || b.nickname || Math.random())),
          nickname: b.nickname || '',
          avatar: b.avatar_big || b.avatar || '',
          fans: b.fans_num || 0,
          city: b.city || '',
          level: b.author_level || 0,
          cates: Array.isArray(t.main_cate) ? t.main_cate : [],
          cooperation: t.cooperation_level || '',
          tags: (t.author_rec_reasons || []).map(r => r && r.reason).filter(Boolean),
          hasContact: !!(t.contact_icon || (t.author_rec_reasons || []).some(r => r && r.reason === '有联系方式')),
          invitationStatus: t.invitation_status || 0,
          inviteStatus: t.invite_status || 0,
          isJoin: !!(c && c.is_join),
          imStatus: conn.im_status,
          imHoverText: conn.im_hover_text || '',
          settleLow: tot.sale_low != null ? tot.sale_low : null,
          settleHigh: tot.sale_high != null ? tot.sale_high : null,
          mainSaleType: sale.main_sale_type || '',
          page: req ? req.page : null,
          type: req ? req.type : null,
          capturedAt: Date.now()
        });
      } catch (e) { /* 单条解析失败不影响其余 */ }
    }
    return out;
  }

  function emit(msg) {
    try { window.postMessage(msg, '*'); } catch (e) { /* ignore */ }
  }

  function handleListApi(url, reqBodyRaw, respText) {
    const req = parseReqBody(reqBodyRaw || '');
    let data = null;
    try { data = JSON.parse(respText); } catch (e) { data = null; }
    const items = data ? extractItems(req, data) : [];
    let total = null;
    let hasMore = null;
    if (IS_KS) {
      total = data && data.data && data.data.total != null ? data.data.total : null;
      // 快手 offset 分页:hasMore 由 offset+limit 与 total 推算
      const off = (req && req.offset) || 0;
      const lim = (req && req.limit) || 20;
      hasMore = total != null ? (off + lim) < total : null;
    } else {
      total = data && data.data && data.data.total != null ? data.data.total : null;
      hasMore = data && data.data ? !!data.data.has_more : null;
    }
    emit({
      source: 'DY_DAREN_BRIDGE',
      kind: 'list',
      url: url.slice(0, 300),
      req,
      total,
      hasMore,
      items
    });
  }

  function handleDebugApi(url, status) {
    emit({ source: 'DY_DAREN_BRIDGE', kind: 'api', url: url.slice(0, 300), status, ts: Date.now() });
  }

  // ---- hook fetch ----
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    let url = '';
    let body = null;
    try {
      if (typeof args[0] === 'string') url = args[0];
      else if (args[0] && args[0].url) url = args[0].url;
      const init = args[1];
      if (init && typeof init.body === 'string') body = init.body;
      else if (args[0] && typeof args[0].body === 'string') body = args[0].body;
    } catch (e) { /* ignore */ }

    const p = origFetch.apply(this, args);
    if (url && DEBUG_RE.test(url)) {
      p.then(res => {
        try {
          if (LIST_RE.test(url)) {
            const clone = res.clone();
            clone.text().then(t => handleListApi(url, body, t)).catch(() => {});
          } else if (PEER_RE.test(url)) {
            const clone = res.clone();
            clone.text().then(t => handlePeerApi(url, t)).catch(() => {});
          } else if (IM_PROFILE_RE.test(url)) {
            const clone = res.clone();
            clone.text().then(t => handleImProfile(url, t)).catch(() => {});
          } else {
            handleDebugApi(url, res.status);
          }
        } catch (e) { /* ignore */ }
      }).catch(() => {});
    }
    return p;
  };

  // ---- hook XHR ----
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, u, ...rest) {
    this.__dyUrl = u;
    this.__dyMethod = method;
    return origOpen.call(this, method, u, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const xhr = this;
    xhr.addEventListener('load', () => {
      try {
        const url = xhr.__dyUrl || '';
        if (!DEBUG_RE.test(url)) return;
        if (LIST_RE.test(url) || PEER_RE.test(url) || IM_PROFILE_RE.test(url)) {
          let text = '';
          try { text = xhr.responseText || ''; }
          catch (e1) {
            try {
              const r = xhr.response;
              text = r == null ? '' : (typeof r === 'string' ? r : JSON.stringify(r));
            } catch (e2) { text = ''; }
          }
          if (text.length > MAX_RESP_KEEP) text = text.slice(0, MAX_RESP_KEEP);
          if (LIST_RE.test(url)) handleListApi(url, typeof body === 'string' ? body : null, text);
          else if (PEER_RE.test(url)) handlePeerApi(url, text);
          else handleImProfile(url, text);
        } else {
          handleDebugApi(url, xhr.status);
        }
      } catch (e) { /* ignore */ }
    });
    return origSend.call(this, body);
  };
})();

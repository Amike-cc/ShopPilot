/**
 * content script
 * 按 URL 分流两种模式：
 *   rank   —— /shop/chance/product-rank         商品榜单 → 每行视频下方注入按钮
 *   detail —— /shop/chance/rank-product/detail  竞品详情 → 视频分析表格上方注入批量按钮
 *
 * 数据来源（v2.7.x）：进入页面后经页面世界桥**主动拉取**接口——页面世界的 window.fetch
 * 就是罗盘自己的签名包装器（自动附加 a_bogus/msToken），桥转发即可拿到完整数据。
 * 页面响应推送（fetch.js 的 hook）保留作补充，但不再依赖它（页面 bundle 可能保存原生
 * 引用绕过 hook，hook 成败取决于注入时序）。
 */
(function () {
  'use strict';

  if (window.__lpLoaded) return;
  window.__lpLoaded = true;

  // 第一优先级：document_start 就把响应拦截装进页面世界，赶在页面首批请求之前
  injectFetcher();

  /* ---------------- 状态 ---------------- */
  let mode = '';
  let rankBooted = false;
  let detailBooted = false;
  let detailPid = '';
  /** 「视频分析」页签是否已经打开过（打开后补拉一次详情） */
  let detailTabSeen = false;

  // rank
  const items = new Map();       // videoId -> item（主动拉取/页面推送累积，只增不删）
  let loading = false;
  let lastError = '';
  /**
   * 「当前数据对应哪套筛选」的签名。**只用页面请求原始参数算**（与 syncRankSource 同源）。
   *
   * 2026-11-15 审查：之前这里存的是 rankBaseParams() 的签名（合并了 DEFAULT_CFG 和补出来的
   * begin_date/end_date），却拿去和页面原始参数的签名比——两边口径不同，差一个键就永不相等，
   * 于是每 1.8 秒重启一次拉取，20 页永远翻不完。现在两边都从页面参数算，口径一致。
   */
  let rankPageSig = '';
  /** 上一次榜单拉取完成的时间（performance.now），用来忽略「旧请求」 */
  let rankLoadAt = 0;
  /** 本轮拉取开始时间：总榜请求在拉取中途落地时，结束后也要补一次 */
  let rankLoadStartedAt = 0;
  /** 榜单重启限流：同一口径不一致时防止每 1.8 秒重启一次（2026-11-15 审查） */
  const RANK_RESTART_WINDOW_MS = 30 * 1000;
  const RANK_RESTART_MAX = 2;
  let rankRestarts = [];
  /** 榜单加载代次：切换页面/强制重拉时旧请求回来不能覆盖新数据 */
  let rankRun = 0;
  let rankWatchStarted = false;
  let rankHintTimer = null;

  // detail
  let detailVideos = [];
  let detailMeta = { begin: '', end: '', done: false, error: '', note: '' };
  let detailLoading = false;
  /** 详情加载代次：切竞品时旧请求还在飞，回来必须认得出来 */
  let detailRun = 0;
  /** 批量复制代次 / 正在解析标记：连点不能重复换链，切竞品要让旧任务尽快停 */
  let detailCopyRun = 0;
  let detailCopyBusy = false;

  /* ---------------- 通用工具 ---------------- */

  function urlParam(name) {
    try {
      return new URL(location.href).searchParams.get(name) || '';
    } catch (e) {
      return '';
    }
  }

  function sanitize(s) {
    return String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, '').replace(/\s+/g, ' ').trim();
  }

  function flash(btn, text) {
    if (!btn) return;
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = text;
    clearTimeout(btn.__lpTimer);
    btn.__lpTimer = setTimeout(function () {
      if (btn.dataset.label) btn.textContent = btn.dataset.label;
    }, 1800);
  }

  /** 抓取失败的可见提示。此前失败是静默的——用户只看到"没有按钮"，不知道为什么。 */
  function renderErrorChip(text) {
    try {
      let chip = document.querySelector('.lp-errchip');
      if (!text) { if (chip) chip.remove(); return; }
      if (!chip) {
        chip = document.createElement('div');
        chip.className = 'lp-errchip';
        (document.body || document.documentElement).appendChild(chip);
      }
      chip.textContent = String(text).slice(0, 200);
    } catch (e) {}
  }

  function copyText(text, cb) {
    let finished = false;
    let firstErr = false;
    function recordCopyErr(msg) {
      // 每次复制只记第一条错误：fallback 会覆盖页面剪贴板的错误，排查时要看首因
      if (firstErr) return;
      firstErr = true;
      try { chrome.storage.local.set({ lpCopyErr: String(msg).slice(0, 140), lpCopyErrAt: Date.now() }); } catch (e) {}
    }
    function finish(ok) {
      if (finished) return;
      finished = true;
      // 只有真正写进剪贴板才留痕：这个键是验收/排查的「成功」依据，不能在尝试前就写
      if (ok) { try { chrome.storage.local.set({ lpLastCopy: String(text), lpCopyAt: Date.now() }); } catch (e) {} }
      cb && cb(ok);
    }
    function fallback() {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      ta.setAttribute('readonly', '');
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { recordCopyErr('exec-throw: ' + String((e && e.message) || e)); }
      if (!ok) recordCopyErr('exec-false focus=' + document.hasFocus());
      ta.remove();
      finish(ok);
    }
    // 优先页面世界剪贴板（罗盘 origin 已被应用授权 clipboard-sanitized-write）
    const bridgeId = 'c' + Date.now() + Math.random().toString(36).slice(2, 6);
    let bridged = false;
    function onBridge(e) {
      if (e.source !== window) return;
      const d = e.data;
      if (!d || d.__lp !== 'res' || d.id !== bridgeId) return;
      bridged = true;
      window.removeEventListener('message', onBridge);
      if (d.ok) { finish(true); return; }
      recordCopyErr('page-clipboard: ' + String(d.error || '').slice(0, 80));
      fallback();
    }
    window.addEventListener('message', onBridge);
    window.postMessage({ __lp: 'req', id: bridgeId, clipboard: text }, '*');
    setTimeout(function () {
      if (bridged) return;
      window.removeEventListener('message', onBridge);
      recordCopyErr('page-clipboard-timeout');
      fallback();
    }, 3000);
  }

  /* ---------------- 页面世界桥（fetch.js 注入） ----------------
   * v2.7.0 主通道：经页面桥**主动请求**罗盘接口。2026-11-09 实测：
   * 页面世界的 window.fetch 就是罗盘自己的签名包装器（rG，自动附加 a_bogus/msToken），
   * 桥转发的请求天然带签名——榜单/详情/换链三个接口重放全部拿到完整数据。
   * 旧「hook 推送」架构依赖 document_start 时序竞态（页面 bundle 抢先捕获原生引用就全盲），
   * 时灵时不灵；推送通道保留作补充（页面翻页/筛选时的新数据自动跟随）。 */
  const diag = { lastError: '', at: 0, note: '', bridge: '' };

  /** 分页请求间的小停顿，减轻服务端压力 */
  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function persistDiag() {
    try {
      diag.at = Date.now();
      chrome.storage.local.set({ lpDiagCs: { lastError: diag.lastError, note: String(diag.note || ''), bridge: diag.bridge || '', at: diag.at } });
    } catch (e) {}
  }

  function noteError(message) {
    diag.lastError = String(message || '');
    persistDiag();
  }

  /**
   * 可重试的错误：风控/限流/网关抖动。
   * 2026-11-09 实测：详情页打开瞬间的第一条 flow_more 常被「当前环境存在风险，请稍后重试」
   * 拒绝，同一 URL 隔几秒重放就 st=0（页面自己的请求也是第二次才成功）——这类错误
   * 只是冷却期，不能当最终失败一棒打死。参数类错误（如「店铺商品参数错误」）不重试。
   */
  const TRANSIENT_RE = /环境存在风险|请求过于频繁|操作频繁|访问频繁|稍后(再|重)试|请稍候|店铺商品参数错误|^st=602$|^st=11001$|HTTP 5\d\d|请求超时|Failed to fetch|网络/;
  /** 重试节奏：首次立即，之后 3s / 8s / 20s（合计 ~31s，覆盖实测的风控冷却窗口） */
  const RETRY_DELAYS = [0, 3000, 8000, 20000];

  function isTransientError(err) {
    return TRANSIENT_RE.test(String((err && err.message) || err || ''));
  }

  /**
   * 带风控冷却的接口请求：pageFetch + st 校验 + 瞬态错误自动重试。
   * onWait(秒, 第几次重试) 用于把「冷却中」写进详情工具条，避免用户以为卡死。
   */
  async function pageFetchRetry(url, opts, onWait) {
    let lastErr = null;
    for (let i = 0; i < RETRY_DELAYS.length; i++) {
      const wait = RETRY_DELAYS[i];
      if (wait > 0) {
        if (onWait) onWait(Math.round(wait / 1000), i);
        await sleep(wait);
      }
      let json = null;
      try {
        json = await pageFetch(url, opts);
      } catch (err) {
        lastErr = err;
      }
      if (json && json.st === 0) return json;
      if (json) lastErr = new Error(json.msg || ('st=' + json.st));
      noteError(String((lastErr && lastErr.message) || lastErr || ''));
      if (!isTransientError(lastErr)) throw lastErr || new Error('请求失败');
    }
    throw lastErr || new Error('请求失败');
  }

  /**
   * 页面世界引导（inline 同步注入源码）：
   * 装响应拦截 hook 必须赶在页面 bundle 之前——<script src> 是**异步加载**的，
   * 页面代码可能抢先捕获原生 fetch/XHR 引用，hook 就永远拦不到（v2.3.1 实测踩坑：
   * __lpFetcher 有值但 hook 没生效，按钮永远不出现）。
   * 用 function.toString() 拼成内联脚本，document_start 同步执行。
   * 若页面 CSP 拦内联 → 退回 src 注入（真 Chrome 走这条路）。
   */
  function lpPageWorldBootstrap() {
    try {
      if (document.documentElement.dataset.lpHook === '1') return;
      window.__lpFetcher = 'v2';
      // 抢先绑定原生剪贴板写入：罗盘 bundle 稍后会把 clipboard.writeText 换成自己的
      // 签名函数（实测经它写入必抛 "reading 'url'"）——document_start 时它还没动手，
      // 这里 bind 住的是真原生引用，桥写入走它即可绕开反复制。
      try {
        window.__lpNativeClipWrite = (navigator.clipboard && navigator.clipboard.writeText)
          ? navigator.clipboard.writeText.bind(navigator.clipboard)
          : null;
      } catch (e0) { window.__lpNativeClipWrite = null; }
      function post(payload) {
        payload.__lp = 'data';
        try { window.postMessage(payload, '*'); } catch (err) {}
      }
      function pickKind(url) {
        const s = String(url || '');
        if (s.indexOf('/compass_api/shop/product/product_rank/video_bring_good') >= 0) return 'rank';
        if (s.indexOf('/compass_api/shop/product/compete_product_detail/flow_source/flow_more') >= 0) return 'detail';
        return '';
      }
      // 主动请求通道 + 剪贴板写入通道
      window.addEventListener('message', function (e) {
        if (e.source !== window) return;
        const d = e.data;
        if (!d || d.__lp !== 'req') return;
        const reply = function (payload) {
          payload.__lp = 'res';
          payload.id = d.id;
          try { window.postMessage(payload, '*'); } catch (err) {}
        };
        if (d.clipboard) {
          // 剪贴板写入走页面世界，两道保险：
          // ① 原生 writeText 引用（document_start 抢先绑定，绕开罗盘的反复制 hook）；
          // ② execCommand 经典路径（罗盘没 hook 它；真实用户点击自带 activation + 焦点）。
          const text = String(d.clipboard);
          const done = function (ok, err) { ok ? reply({ ok: true }) : reply({ ok: false, error: String(err || '') }); };
          const viaExec = function () {
            try {
              const ta = document.createElement('textarea');
              ta.value = text;
              ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
              ta.setAttribute('readonly', '');
              document.body.appendChild(ta);
              ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
              let ok = false;
              try { ok = document.execCommand('copy'); } catch (e) {}
              ta.remove();
              if (ok) done(true); else done(false, 'page execCommand 失败');
            } catch (e) { done(false, String((e && e.message) || e)); }
          };
          const write = window.__lpNativeClipWrite ||
            ((navigator.clipboard && navigator.clipboard.writeText) ? navigator.clipboard.writeText.bind(navigator.clipboard) : null);
          if (write) {
            write(text).then(function () { done(true); }).catch(function () { viaExec(); });
          } else viaExec();
          return;
        }
        try {
          const init = { credentials: 'include', headers: { accept: 'application/json, text/plain, */*' } };
          if (d.opts) {
            if (d.opts.method) init.method = d.opts.method;
            if (d.opts.body) { init.body = d.opts.body; init.headers['content-type'] = 'application/json'; }
          }
          fetch(d.url, init).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
          }).then(function (j) {
            reply({ ok: true, data: j });
          }).catch(function (err) {
            reply({ ok: false, error: String((err && err.message) || err) });
          });
        } catch (err) {
          reply({ ok: false, error: String(err) });
        }
      });
      function safeWrap(obj, prop, wrapper) {
        try { obj[prop] = wrapper; return; } catch (e) {}
        try { Object.defineProperty(obj, prop, { value: wrapper, writable: true, configurable: true }); } catch (e2) {}
      }
      const origFetch = window.fetch;
      if (typeof origFetch === 'function') {
        safeWrap(window, 'fetch', function (input) {
          const kind = pickKind((input && input.url) || input);
          const p = origFetch.apply(this, arguments);
          if (kind) {
            p.then(function (r) {
              try { r.clone().json().then(function (j) { post({ kind: kind, data: j }); }).catch(function () {}); } catch (e) {}
            }).catch(function () {});
          }
          return p;
        });
      }
      const XHR = window.XMLHttpRequest;
      if (XHR && XHR.prototype && XHR.prototype.open) {
        const origOpen = XHR.prototype.open;
        const origSend = XHR.prototype.send;
        safeWrap(XHR.prototype, 'open', function (method, url) {
          try { this.__lpKind = pickKind(url); } catch (e) { this.__lpKind = ''; }
          return origOpen.apply(this, arguments);
        });
        safeWrap(XHR.prototype, 'send', function () {
          const self = this;
          if (self.__lpKind) {
            self.addEventListener('load', function () {
              try {
                const j = JSON.parse(self.responseText);
                if (j) post({ kind: self.__lpKind, data: j });
              } catch (e) {}
            });
          }
          return origSend.apply(this, arguments);
        });
      }
      document.documentElement.dataset.lpHook = '1';
    } catch (e) {
      try { document.documentElement.dataset.lpHookErr = String((e && e.message) || e).slice(0, 100); } catch (e2) {}
    }
  }

  function injectFetcher() {
    return new Promise(function (resolve) {
      try {
        // 内联同步注入：执行完立刻能查标记
        const s = document.createElement('script');
        s.textContent = '(' + lpPageWorldBootstrap.toString() + ')();';
        (document.head || document.documentElement).appendChild(s);
        if (document.documentElement.dataset.lpHook === '1') {
          resolve({ ok: true, reason: 'inline' });
          return;
        }
        // 内联被页面 CSP 拦 → 退回 src 注入
        if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
          resolve({ ok: false, reason: 'inline 被拦且 runtime.getURL 不可用' });
          return;
        }
        const s2 = document.createElement('script');
        s2.src = chrome.runtime.getURL('fetch.js');
        s2.onload = function () {
          s2.remove();
          setTimeout(function () {
            resolve({ ok: document.documentElement.dataset.lpHook === '1', reason: 'src' });
          }, 300);
        };
        s2.onerror = function () {
          s2.remove();
          resolve({ ok: false, reason: 'inline 与 src 注入均失败' });
        };
        (document.head || document.documentElement).appendChild(s2);
      } catch (e) {
        resolve({ ok: false, reason: String((e && e.message) || e) });
      }
    });
  }

  /** 经页面世界桥原样重放一条「带签名的完整 URL」：URL 不变 = 签名不变 */
  function pageFetch(url, opts) {
    return new Promise(function (resolve, reject) {
      const id = 'f' + Date.now() + Math.random().toString(36).slice(2, 6);
      let done = false;

      function onMsg(e) {
        if (e.source !== window) return;
        const d = e.data;
        if (!d || d.__lp !== 'res' || d.id !== id) return;
        done = true;
        window.removeEventListener('message', onMsg);
        d.ok ? resolve(d.data) : reject(new Error(d.error || 'request failed'));
      }

      window.addEventListener('message', onMsg);
      window.postMessage({ __lp: 'req', id: id, url: url, opts: opts || null }, '*');

      setTimeout(function () {
        if (done) return;
        window.removeEventListener('message', onMsg);
        reject(new Error('请求超时'));
      }, 20000);
    });
  }

  /* ---------------- 链接解析与下载（v2.5.0） ---------------- */
  const ENTITY_API = '/compass_api/shop/common/market/entity_by_ref';
  const RESOLVE_CONCURRENCY = 3;
  /** 批量换链的请求间隔（再加 0~120ms 抖动）：一次复制几百条时别把接口打成爬虫 */
  const RESOLVE_GAP_MS = 160;
  /** 单条视频的瞬态重试节奏：批量场景不能按风控冷却拉满 31 秒，否则 500 条要跑几小时 */
  const RESOLVE_RETRY_DELAYS = [800, 2500];
  /** 连续这么多条换链被限流 → 视为通道已被限流/配额用尽，停止消耗剩余条目 */
  const RESOLVE_RATE_LIMIT_ABORT = 3;
  /** 这些错误说明是限流/配额，不是这一个视频本身不可用 */
  const RATE_LIMIT_RE = /请求过于频繁|操作频繁|访问频繁|环境存在风险|今日可预览视频数量已达上限|100011|11001/;

  /**
   * video_ref → { videoId, playUrl }（POST entity_by_ref）。
   * 走页面桥：罗盘自己的 fetch 包装器会在调用时自动附加 a_bogus/msToken 签名。
   * 注意：接口每天有「可预览视频数量」上限（st=100011），解析失败要如实报，不要无限重试；
   * remaining_cnt 只是参考计数，实测为 0 时仍能换链，不能当硬闸。
   * 瞬态错误（限流/风控/网络）重试两次；参数类/空结果/每日上限立即失败，不浪费配额。
   */
  async function resolveVideoEntity(ref, onWait) {
    let lastErr = null;
    for (let i = 0; i <= RESOLVE_RETRY_DELAYS.length; i++) {
      if (i > 0) {
        const wait = RESOLVE_RETRY_DELAYS[i - 1];
        if (onWait) onWait(Math.round(wait / 1000));
        await sleep(wait);
      }
      try {
        const json = await pageFetch(`${location.origin}${ENTITY_API}`, {
          method: 'POST',
          body: JSON.stringify({ ref: String(ref || ''), access_type: 1, _lid: String(Date.now()) })
        });
        if (!json || json.st !== 0) throw new Error((json && json.msg) || ('st=' + (json && json.st)));
        const video = (json.entity && json.entity.video) || {};
        const videoId = String(video.video_id || '');
        const playUrl = String(video.play_url || '');
        if (!videoId && !playUrl) throw new Error('换链结果为空');
        return { videoId: videoId, playUrl: playUrl, remainingCnt: json.remaining_cnt };
      } catch (e) {
        lastErr = e;
        if (!isTransientError(e)) throw e;
      }
    }
    throw lastErr || new Error('换链失败');
  }

  /**
   * 并发解析一批视频的真实链接；onProgress(done, total, failed, note) 用于按钮进度。
   * shouldStop() 为真时（切了竞品/又发起了新的复制）尽快停下，别继续白打配额。
   */
  async function resolveVideoLinks(list, onProgress, shouldStop) {
    const valid = (list || []).filter(function (it) { return it && it.ref; });
    const results = new Array(valid.length);
    let idx = 0;
    let done = 0;
    let failed = 0;
    let quotaOut = false;
    let rateLimitStreak = 0;
    function report(note) {
      if (onProgress) onProgress(done, valid.length, failed, note || '');
    }
    async function worker() {
      while (idx < valid.length) {
        if (shouldStop && shouldStop()) return;
        const i = idx++;
        if (quotaOut) {
          results[i] = { error: '换链配额已用尽' };
          failed++;
          done++;
          report();
          continue;
        }
        try {
          results[i] = await resolveVideoEntity(valid[i].ref, function (sec) {
            report('限流冷却 ' + sec + 's');
          });
          if (results[i].videoId) { idCache.set(videoDedupeKey(valid[i]), results[i].videoId); saveIdCache(); }
          rateLimitStreak = 0;
          // remaining_cnt 只是服务端参考计数：2026-11-17 实测为 0 时换链仍成功，
          // 不能拿它当硬闸（旧实现打到 0 就放弃全部剩余，会白白少复制一半）。
          // 真正的限流/配额耗尽以连续 st=11001/「请求过于频繁」失败为准。
        } catch (e) {
          results[i] = { error: String((e && e.message) || e) };
          failed++;
          if (RATE_LIMIT_RE.test(results[i].error)) {
            rateLimitStreak++;
            if (rateLimitStreak >= RESOLVE_RATE_LIMIT_ABORT) quotaOut = true;
          } else {
            rateLimitStreak = 0;
          }
        }
        done++;
        report();
        if (!quotaOut && idx < valid.length) {
          await sleep(RESOLVE_GAP_MS + Math.floor(Math.random() * 120));
        }
      }
    }
    const workers = [];
    for (let w = 0; w < Math.min(RESOLVE_CONCURRENCY, valid.length); w++) workers.push(worker());
    await Promise.all(workers);
    return { results: results, valid: valid, failed: failed, quotaOut: quotaOut };
  }

  /**
   * 异步解析后再写剪贴板，用户激活（transient activation）可能已经过期：
   * 第一次写失败时把解析结果留在按钮上，用户再点一次——第二次写入发生在手势内。
   */
  function retryCopyIfPending(btn) {
    if (!btn || !btn.__lpPending) return false;
    const text = btn.__lpPending;
    copyText(text, function (ok) {
      if (ok) {
        btn.__lpPending = '';
        const n = String(text).split('\n').filter(Boolean).length;
        flash(btn, n > 1 ? `已复制 ${n} 条` : '已复制');
      } else {
        flash(btn, '复制失败，再点一次');
      }
    });
    return true;
  }

  /** 同一视频在页面里可能以不同 ref 出现（ref 是请求级引用键），按内容做去重 */
  function videoDedupeKey(v) {
    if (/^\d+$/.test(v.videoId)) return 'id:' + v.videoId;
    return 'meta:' + [v.title || '', v.author || '', v.publishTs || 0].join('|');
  }

  function buildName(it, realId) {
    const seq = it.rank
      ? String(it.rank).padStart(3, '0')
      : (it.seq ? String(it.seq).padStart(3, '0') : '');
    const parts = [
      seq,
      sanitize(it.author).slice(0, 16),
      sanitize(it.title).slice(0, 30),
      realId || it.videoId
    ].filter(Boolean);
    return `${it.folder || '罗盘带货视频'}/${parts.join('_')}.mp4`;
  }

  /** 后台下载批次状态：按钮进度、失败可见、SW 断线提示 */
  let dlState = null;
  let dlKeepPort = null;
  let dlKeepStopping = false;
  /** 每批下载前先问保存目录：marker 的结果 */
  let videoFolderResult = null;
  let videoFolderPending = false;

  function triggerVideoFolderMarker() {
    return new Promise(function (resolve) {
      videoFolderResult = null;
      videoFolderPending = true;
      try {
        const blob = new Blob([''], { type: 'video/mp4' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = '__shopilot_pick_video_folder__.mp4';
        a.style.display = 'none';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        setTimeout(function () {
          try { a.remove(); } catch (e) {}
          try { URL.revokeObjectURL(url); } catch (e) {}
        }, 60000);
      } catch (e) {
        videoFolderPending = false;
        resolve('timeout');
        return;
      }
      const deadline = Date.now() + 120000;
      (function wait() {
        if (videoFolderResult) {
          resolve(videoFolderResult);
          return;
        }
        if (Date.now() > deadline) {
          resolve('timeout');
          return;
        }
        setTimeout(wait, 150);
      })();
    });
  }

  async function ensureVideoFolder(btn) {
    flash(btn, '选择保存位置…');
    let result = 'timeout';
    try {
      result = await triggerVideoFolderMarker();
    } finally {
      videoFolderPending = false;
    }
    if (result === 'cancel' || result === 'timeout') {
      renderErrorChip(result === 'cancel'
        ? '罗盘下载：已取消保存位置，本批视频不会下载'
        : '罗盘下载：保存位置 120 秒未确认，本批视频不会下载');
      flash(btn, result === 'cancel' ? '已取消' : '未确认保存位置');
      return false;
    }
    return true;
  }

  function keepAlive(on) {
    if (on) {
      if (dlKeepPort) return;
      try {
        dlKeepPort = chrome.runtime.connect({ name: 'lp-keepalive' });
        dlKeepPort.onDisconnect.addListener(function () {
          dlKeepPort = null;
          if (dlKeepStopping) return;
          if (dlState && !dlState.cancelled) {
            renderErrorChip('罗盘下载：后台下载任务已断开，队列可能中断；请重新点击下载（浏览器扩展被重载时也会这样）');
          }
        });
      } catch (e) {
        dlKeepPort = null;
      }
      return;
    }
    dlKeepStopping = true;
    try { if (dlKeepPort) dlKeepPort.disconnect(); } catch (e) {}
    dlKeepPort = null;
    setTimeout(function () { dlKeepStopping = false; }, 300);
  }

  /** 主进程选完/取消保存位置后回传：取消时本批视频不会落盘，不能还报“下载完成”。 */
  document.addEventListener('__lp_video_save_result', function (event) {
    const detail = event && event.detail;
    if (detail !== 'ok' && detail !== 'cancel') return;
    videoFolderResult = detail;
    // marker 的结果由 ensureVideoFolder 等待；这里不要再动上一批的 dlState
    if (videoFolderPending) return;
    if (detail === 'cancel') {
      if (dlState) dlState.cancelled = true;
      renderErrorChip('罗盘下载：已取消保存位置，本批视频不会落盘');
    } else if (dlState && !dlState.cancelled) {
      renderErrorChip(null);
    }
  });

  async function downloadVideos(list, btn) {
    // 先问保存目录：用户取消就整批不解析链接、不占换链配额、不产生后台任务
    if (!(await ensureVideoFolder(btn))) return;
    // 同一视频可能以不同 ref 在多页出现：先按内容去重，别为同一条视频换两次链
    const valid = [];
    const seen = new Set();
    for (const it of list || []) {
      if (!it || !it.videoId || !(it.playUrl || it.ref)) continue;
      const key = videoDedupeKey(it);
      if (seen.has(key)) continue;
      seen.add(key);
      valid.push(it);
    }
    if (!valid.length) { flash(btn, '无可下载'); return; }
    // 已有直链的直接用；只为缺地址的条目换链（entity_by_ref 有配额）
    const needResolve = valid.filter(function (it) { return !it.playUrl && it.ref; });
    let resolved = { results: [], valid: [], failed: 0 };
    if (needResolve.length) {
      flash(btn, '解析链接…');
      resolved = await resolveVideoLinks(needResolve, function (done, total) {
        flash(btn, `解析链接 ${done}/${total}…`);
      });
    }
    const byRef = new Map();
    for (let i = 0; i < resolved.valid.length; i++) byRef.set(resolved.valid[i].ref, resolved.results[i]);
    const jobs = [];
    for (let i = 0; i < valid.length; i++) {
      const it = valid[i];
      const r = it.playUrl ? { videoId: it.videoId, playUrl: it.playUrl } : byRef.get(it.ref);
      if (r && r.playUrl) jobs.push({ url: r.playUrl, filename: buildName(it, r.videoId) });
    }
    if (!jobs.length) {
      flash(btn, needResolve.length ? `解析失败（${resolved.failed}）` : '无可下载');
      return;
    }
    flash(btn, `提交 ${jobs.length} 个…`);
    if (dlState) {
      dlState.total += jobs.length;
      dlState.btn = btn;
      dlState.lastAt = Date.now();
    } else {
      // jobs/lastAt：按 job id 去重 + 无进展兜底（2026-11-15 审查），见 DL_JOB_* 注释
      dlState = {
        total: jobs.length, done: 0, failed: 0, errors: [], btn: btn, cancelled: false,
        jobs: new Set(), lastAt: Date.now()
      };
    }
    keepAlive(true);
    chrome.runtime.sendMessage({ type: 'LP_DOWNLOAD', jobs: jobs }, function (resp) {
      void chrome.runtime.lastError;
      if (!resp || !resp.ok) {
        keepAlive(false);
        dlState = null;
        flash(btn, '提交失败');
      } else {
        flash(btn, `已提交 ${jobs.length} 个`);
      }
    });
  }

  /* ================= 模式一：商品榜单 ================= */
  /**
   * 榜单解析：video_id / video_play_url 在 2026-11 改版后置空，只发 video_ref 引用键。
   * 条目以 ref 兜底保住按钮渲染，真实链接在复制/下载时用 entity_by_ref 解析。
   */
  function parseRank(json) {
    const out = [];
    const list = (json && json.data && json.data.data_result) || [];
    for (const prod of list) {
      const p = prod.product_info || {};
      const vids = prod.video_list || [];
      for (const v of vids) {
        // v2.5.0：罗盘改版后 video_id / video_play_url 全空，只发 video_ref 引用键。
        // 条目以 video_ref 兜底保住按钮渲染；真实链接在复制/下载时用 ref 解析（entity_by_ref）。
        const id = String(v.video_id || v.video_ref || '');
        if (!id) continue;
        // 2026-11-15：短视频榜/总榜的 product_info 字段并不完全同名（name / product_name /
        // goods_name 都出现过）。只认 p.name 会让 productName 为空 → 行按钮永远匹配不上，
        // 表现成“插件没反应”。这里把常见别名都兜住；同时保留商品图，名称缺失时按图匹配。
        const productName = String(
          p.name || p.product_name || p.productName || p.goods_name || p.product_title || p.title || ''
        ).replace(/\s+/g, ' ').trim();
        const productId = String(p.id || p.product_id || p.goods_id || p.spu_id || '');
        const productImage = String(
          p.image_url || p.cover_url || p.cover || (Array.isArray(p.url_list) && p.url_list[0]) || ''
        );
        out.push({
          videoId: id,
          ref: String(v.video_ref || ''),
          playUrl: v.video_play_url || '',
          title: String(v.video_name || v.video_title || '').replace(/\s+/g, ' ').trim(),
          author: v.author_name || v.author_nick_name || '',
          publishTs: v.publish_ts || v.publish_time || 0,
          productId: productId,
          productName: productName,
          productImage: productImage,
          rank: p.rank || 0,
          price: p.price_bin || ''
        });
      }
    }
    return out;
  }

  /* ---------------- 主动拉取（v2.7.0 主通道） ----------------
   * 经页面桥重放接口 = 调用罗盘自己的签名包装器，签名自动附加（2026-11-09 实测三接口全通）。
   * 不再依赖 hook 时序竞态；页面推送通道保留作补充。 */
  const RANK_API = '/compass_api/shop/product/product_rank/video_bring_good';
  /** 总榜接口：页面筛选变化时它一定在主线程发请求，用它反推当前类目/价格带/周期。 */
  const MARKET_API = '/compass_api/shop/product/product_rank/market_hot_sale';
  const DETAIL_API = '/compass_api/shop/product/compete_product_detail/flow_source/flow_more';
  const RANK_PAGE_SIZE = 10;     // 榜单接口把 page_size 卡在 10
  const RANK_MAX_PAGE = 20;      // 10 × 20 = 200 条
  // 2026-11-09 实测：flow_more 的 page_size 20/50/100/200 都可用（返回对应行数）。
  // 从 10 提到 100：360 条只要 4 个请求，不再 36 连发——风控/限流概率随之大降。
  const DETAIL_PAGE_SIZE = 100;
  const DETAIL_MAX_PAGE = 20;    // 上限 2000 条
  /** 页间停顿（再加 0~250ms 抖动）：保持"人在翻页"的节奏，别把接口打成爬虫 */
  const PAGE_GAP_MS = 450;
  /** 兜底参数：只在页面自己的请求还没出现时用（类目跟着店铺走，不能长期写死） */
  const DEFAULT_CFG = {
    industry_id: '4',
    category_id: '1000003282,1000009114',
    brand_type: '-1',
    price_bin: '不限',
    date_type: '21'
  };

  /** 请求 URL 里不参与比对的易变参数（分页与签名每次不同） */
  const REQ_SKIP = ['page_no', 'page_size', 'rank_data_type', 'activity_id',
    'msToken', 'a_bogus', 'verifyFp', 'fp', '_lid', 't'];

  /** 从 performance 资源条目里取最近一次接口请求（同源，含类目/筛选/周期） */
  /**
   * 页面资源里的接口请求。ownOnly=true 只要**页面自己**发的（带 verifyFp/fp）——
   * 插件经页面桥的请求也会进 resource timing，用错了会把插件的分页请求当成页面参数。
   */
  function latestRequestEntry(apiPath, ownOnly) {
    try {
      const entries = performance.getEntriesByType('resource');
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (!e || !e.name || e.name.indexOf(apiPath) < 0) continue;
        if (ownOnly) {
          try {
            const u = new URL(e.name);
            if (!u.searchParams.get('verifyFp') && !u.searchParams.get('fp')) continue;
          } catch (err) { continue; }
        }
        return e;
      }
    } catch (e) {}
    return null;
  }

  function latestRequestParams(apiPath, ownOnly) {
    const entry = latestRequestEntry(apiPath, ownOnly);
    if (!entry) return null;
    try {
      const u = new URL(entry.name);
      const out = {};
      u.searchParams.forEach(function (v, k) { out[k] = v; });
      return out;
    } catch (e) {
      return null;
    }
  }

  /** 页面最近一次榜单请求里的业务参数（剔除分页与签名） */
  function pageRankParams() {
    const p = latestRequestParams(RANK_API, true);
    const out = {};
    if (!p) return out;
    Object.keys(p).forEach(function (k) {
      if (REQ_SKIP.indexOf(k) < 0 && p[k] !== '') out[k] = p[k];
    });
    return out;
  }

  /**
   * 从某个 rank 接口的页面请求里取“当前筛选”参数。
   * 保留 rank_data_type/activity_id：它们是接口选择参数，不是易变分页参数。
   */
  function latestFilterParams(apiPath) {
    const p = latestRequestParams(apiPath, true) || latestRequestParams(apiPath);
    if (!p) return {};
    const out = {};
    Object.keys(p).forEach(function (k) {
      if (REQ_SKIP.indexOf(k) < 0 && p[k] !== '') out[k] = p[k];
    });
    if (p.rank_data_type) out.rank_data_type = p.rank_data_type;
    if (p.activity_id !== undefined && p.activity_id !== '') out.activity_id = p.activity_id;
    return out;
  }

  /** 业务参数的稳定签名：只保留会改变数据集的键（分页/签名已剔除） */
  function paramsSignature(p) {
    return Object.keys(p || {})
      .filter(function (k) { return REQ_SKIP.indexOf(k) < 0 && p[k] !== ''; })
      .sort()
      .map(function (k) { return k + '=' + p[k]; })
      .join('&');
  }

  /**
   * 榜单请求参数：页面实际请求 > URL > 兜底。
   * 类目/价格带/品牌/搜索词必须跟用户当前看到的页面一致，否则拉回来的榜单
   * 是另一批商品，按钮按商品名匹配会大面积落空。
   */
  function rankBaseParams() {
    const fromUrl = {};
    ['industry_id', 'category_id', 'brand_type', 'price_bin', 'date_type', 'search_info'].forEach(function (k) {
      const v = urlParam(k);
      if (v) fromUrl[k] = v;
    });
    const videoP = latestFilterParams(RANK_API);
    const marketP = latestFilterParams(MARKET_API);
    // 短视频榜自己的请求可能跑在 worker 里，页面 performance 看不到；总榜 market_hot_sale
    // 一定在主线程发请求，且类目/价格带/周期相同——用它覆盖默认参数，避免插件拿旧默认类目
    // 拉到另一批商品（表现为“有数据但行按钮全不出现”）。
    const out = Object.assign({}, DEFAULT_CFG, videoP, marketP, fromUrl);
    if (videoP.rank_data_type) out.rank_data_type = videoP.rank_data_type;
    if (!out.begin_date || !out.end_date) {
      const dr = readPageDateRange() || dateRange();
      if (!out.begin_date) out.begin_date = dr.begin_date;
      if (!out.end_date) out.end_date = dr.end_date;
    }
    if (!out.search_info) out.search_info = readPageKeyword() || '';
    return out;
  }

  /** 详情周期：页面最近一次 flow_more 请求自带的区间最准，其次 URL，最后才猜 */
  function detailDateRange() {
    const own = latestRequestParams(DETAIL_API, true);
    if (own && own.begin_date && own.end_date) return { begin_date: own.begin_date, end_date: own.end_date };
    const p = latestRequestParams(DETAIL_API);
    if (p && p.begin_date && p.end_date) return { begin_date: p.begin_date, end_date: p.end_date };
    return urlDateRange() || readPageDateRange() || dateRange();
  }

  /** 近 7 天（截止昨天）——罗盘默认区间 */
  function dateRange() {
    const end = new Date();
    end.setDate(end.getDate() - 1);
    const begin = new Date(end);
    begin.setDate(begin.getDate() - 6);
    const f = function (d) {
      const p = function (n) { return n < 10 ? '0' + n : '' + n; };
      return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} 00:00:00`;
    };
    return { begin_date: f(begin), end_date: f(end) };
  }

  /** 页面头部展示的日期区间（如 2026/11/02 - 2026/11/08）优先，保证与用户所见一致 */
  function readPageDateRange() {
    try {
      const m = (document.body.innerText || '').match(/(\d{4}\/\d{2}\/\d{2})\s*-\s*(\d{4}\/\d{2}\/\d{2})/);
      if (m) return { begin_date: m[1] + ' 00:00:00', end_date: m[2] + ' 00:00:00' };
    } catch (e) {}
    return null;
  }

  /** 详情页 URL 自带的 date_value=起始秒,结束秒 */
  function urlDateRange() {
    const raw = urlParam('date_value');
    if (!raw) return null;
    const parts = raw.split(',');
    if (parts.length < 2) return null;
    const a = parseInt(parts[0], 10);
    const b = parseInt(parts[1], 10);
    if (!a || !b) return null;
    const f = function (ts) {
      const d = new Date(ts * 1000);
      const p = function (n) { return n < 10 ? '0' + n : '' + n; };
      return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} 00:00:00`;
    };
    return { begin_date: f(a), end_date: f(b) };
  }

  async function fetchRankPage(no, params) {
    const merged = Object.assign({}, params, {
      page_no: String(no),
      page_size: String(RANK_PAGE_SIZE),
      rank_data_type: params.rank_data_type || '1'
    });
    if (params.activity_id === undefined) merged.activity_id = '';
    const qs = new URLSearchParams(merged).toString();
    const json = await pageFetchRetry(`${location.origin}${RANK_API}?${qs}`);
    if (!json || json.st !== 0) throw new Error((json && json.msg) || ('st=' + (json && json.st)));
    // 排查用：记录响应顶层结构（2026-11-15 短视频榜疑似走 module_data，不是 data_result）
    try {
      const d = json.data || {};
      const md = d.module_data || {};
      const moduleKeys = Object.keys(md);
      const moduleKey = moduleKeys.find(function (k) { return /video|rank|goods/i.test(k); }) || moduleKeys[0] || '';
      document.documentElement.setAttribute('data-lp-raw', JSON.stringify({
        dataKeys: Object.keys(d).slice(0, 15),
        moduleKeys: moduleKeys.slice(0, 10),
        resultLen: Array.isArray(d.data_result) ? d.data_result.length : -1,
        moduleKey: moduleKey,
        moduleSample: moduleKey ? JSON.stringify(md[moduleKey]).slice(0, 700) : ''
      }).slice(0, 1400));
    } catch (e) {}
    const products = (json.data && json.data.data_result) || [];
    return { rows: parseRank(json), products: products.length };
  }

  async function loadRankAll(force) {
    if (loading && !force) return;
    const run = ++rankRun;
    rankLoadStartedAt = performance.now();
    loading = true;
    lastError = '';
    try {
      const ready = await injectFetcher();
      if (run !== rankRun) return;
      diag.bridge = ready.ok ? 'ok' : 'fail';
      persistDiag();
      if (!ready.ok) throw new Error('页面桥初始化失败（' + ready.reason + '）');
      // 等页面总榜请求出现（带当前类目/价格带/周期），避免先用 DEFAULT_CFG 拉错类目；
      // 短视频榜自己的请求可能在 worker 里，页面 performance 看不到，总榜请求是最可靠的过滤来源。
      const waitParamsStart = performance.now();
      while (run === rankRun && !latestRequestEntry(MARKET_API, true) && performance.now() - waitParamsStart < 4000) {
        await sleep(250);
      }
      if (run !== rankRun) return;
      const params = rankBaseParams();
      // 只记录「页面参数」的签名（与 syncRankSource 同源）；合并后的 params 不参与比较，
      // 否则 DEFAULT_CFG / 补出来的日期会被当成"用户换了筛选"。
      const pageP = latestFilterParams(MARKET_API) || latestFilterParams(RANK_API);
      rankPageSig = pageP && Object.keys(pageP).length ? paramsSignature(pageP) : '';
      let emptyStreak = 0;
      for (let p = 1; p <= RANK_MAX_PAGE; p++) {
        if (run !== rankRun) return;           // 被新的强制重拉取代：旧请求结果直接丢弃
        let page = null;
        try {
          page = await fetchRankPage(p, params);   // 瞬态错误（风控/限流/5xx）在内部冷却重试
        } catch (err) {
          lastError = String((err && err.message) || err);
          noteError(lastError);
          break;
        }
        if (run !== rankRun) return;
        applyRankRows(page.rows);
        // page_size 卡的是「商品数」，不是视频条数——必须用商品数判断是否到底
        emptyStreak = page.products ? 0 : emptyStreak + 1;
        if (emptyStreak >= 2) break;
        if (page.products < RANK_PAGE_SIZE) break;
        await sleep(PAGE_GAP_MS + Math.random() * 250);
      }
    } finally {
      if (run === rankRun) {
        rankLoadAt = performance.now();
        loading = false;
      }
    }
    if (run !== rankRun) return;
    if (!items.size) {
      renderErrorChip('罗盘下载：抓取失败' + (lastError ? '：' + lastError : '') + '（请确认已登录罗盘；点插件弹窗「重新抓取」重试）');
    } else {
      renderErrorChip(null);
    }
  }

  async function fetchDetailPage(pid, dr, pageNo, pageSize) {
    // 页面最近一次 flow_more 请求的参数优先（列集合/排序/周期都以页面为准）
    const req = latestRequestParams(DETAIL_API, true) || latestRequestParams(DETAIL_API) || {};
    const q = new URLSearchParams({
      product_id: pid,
      saleType: urlParam('saleType') || req.saleType || '0',
      source_entrance: 'video',
      date_type: urlParam('date_type') || req.date_type || '21',
      begin_date: dr.begin_date,
      end_date: dr.end_date,
      activity_id: urlParam('activity_id') || req.activity_id || '',
      index_selected: urlParam('index_selected') || req.index_selected ||
        'pay_amt,pay_ucnt,dh_product_click_ratio_uv,pay_cnt,pay_combo_cnt',
      page_size: String(pageSize || DETAIL_PAGE_SIZE),
      page_no: String(pageNo),
      sort_field: urlParam('sort_field') || req.sort_field || 'pay_amt',
      is_asc: urlParam('is_asc') || req.is_asc || 'false'
    });
    const json = await pageFetchRetry(`${location.origin}${DETAIL_API}?${q.toString()}`, null, function (sec, attempt) {
      // 冷却中把状态写进详情工具条：用户能看到还在重试，而不是以为卡死
      detailMeta.note = `服务端暂未就绪，${sec} 秒后自动重试（第 ${attempt} 次）`;
      renderDetailBar();
    });
    if (!json || json.st !== 0) throw new Error((json && json.msg) || ('st=' + (json && json.st)));
    return json;
  }

  /** 数据入库（主动拉取与页面推送共用）→ 只增不删，保证按钮不中途消失。
   *  以 ref 为主键：同一条视频可能先以 ref、后以真实 video_id 到达，不能算两条。 */
  function applyRankRows(rows) {
    let added = 0;
    for (const it of rows || []) {
      const key = it.ref || it.videoId;
      const prev = items.get(key);
      if (!prev) { added++; items.set(key, it); continue; }
      // 后到的真实 ID 更利于复制/命名，覆盖 ref 版
      if (/^\d+$/.test(it.videoId) && !/^\d+$/.test(prev.videoId)) items.set(key, it);
    }
    if (added) {
      lastError = '';
      renderErrorChip(null);
      injectRowButtons();
    }
    return added;
  }

  /**
   * 视频内容键 → 抖音 videoId 的按需缓存：复制/下载解析成功后写入，后续点击直接命中。
   *
   * 不能按 ref 缓存：`video_ref` 是**请求级引用键**，同一视频每次请求都会换（2026-11-17 实测），
   * 页面一刷新旧 ref 全部对不上。按 `videoDedupeKey`（标题|作者|发布时间）缓存才能跨页面复用。
   * 换链配额是**每天**的（用尽后 st=100011「今日可预览视频数量已达上限」），所以缓存必须落
   * 扩展存储：第二天再点「批量复制」直接从缓存补齐已解析的部分，不重复花配额。
   */
  const idCache = new Map();
  const ID_CACHE_KEY = 'lpIdCache';
  const ID_CACHE_MAX = 5000;
  let idCacheSaveTimer = null;
  function loadIdCache() {
    try {
      chrome.storage.local.get(ID_CACHE_KEY, function (obj) {
        const raw = obj && obj[ID_CACHE_KEY];
        if (!raw || typeof raw !== 'object') return;
        Object.keys(raw).forEach(function (key) {
          const id = raw[key];
          if (typeof id === 'string' && id) idCache.set(key, id);
        });
      });
    } catch (e) {}
  }
  function saveIdCache() {
    if (idCacheSaveTimer) return;
    idCacheSaveTimer = setTimeout(function () {
      idCacheSaveTimer = null;
      try {
        let entries = Array.from(idCache.entries());
        if (entries.length > ID_CACHE_MAX) entries = entries.slice(entries.length - ID_CACHE_MAX);
        const obj = {};
        entries.forEach(function (kv) { obj[kv[0]] = kv[1]; });
        chrome.storage.local.set({ [ID_CACHE_KEY]: obj });
      } catch (e) {}
    }, 800);
  }
  loadIdCache();

  /** 商品图比对键：去掉 query 与 ~tplv- 模板，只留素材文件名 */
  function imageKey(url) {
    const path = String(url || '').split('?')[0].split('#')[0];
    const m = path.match(/\/([^/]+?)(?:~tplv-[^/]*)?$/);
    return m ? m[1] : path;
  }

  function groups() {
    const map = new Map();
    for (const it of items.values()) {
      // productId 缺失时不能一条视频一个组：否则行按钮只能下到该商品的第一条视频。
      // 优先按 productId；其次按商品名；两者都没有才退化成单视频组。
      const key = it.productId || (it.productName ? 'name_' + it.productName : ('single_' + it.videoId));
      let g = map.get(key);
      if (!g) {
        g = { pid: key, rank: it.rank || 0, productName: it.productName || '', productImage: it.productImage || '', videos: [] };
        map.set(key, g);
      }
      g.videos.push(it);
    }
    const arr = Array.from(map.values());
    arr.sort(function (a, b) { return (a.rank || 9999) - (b.rank || 9999); });
    return arr;
  }

  function injectRowButtons() {
    const gs = groups();
    if (!gs.length) return;

    const rows = document.querySelectorAll('tr.aurora-table-row');
    for (let i = 0; i < rows.length; i++) {
      const tr = rows[i];

      // 必须是「带货短视频」单元格：里面有 2 张以上缩略图
      let cell = null;
      let best = 0;
      const tds = tr.querySelectorAll('td');
      for (let k = 0; k < tds.length; k++) {
        const n = tds[k].querySelectorAll('img').length;
        if (n >= 2 && n > best) { best = n; cell = tds[k]; }
      }
      if (!cell) continue;

      const text = tr.innerText || '';
      let g = gs.find(function (x) {
        return x.productName && text.indexOf(x.productName) >= 0;
      }) || gs.find(function (x) {
        return x.productName && x.productName.length > 10 &&
          text.indexOf(x.productName.slice(0, 10)) >= 0;
      });
      // 名称对不上（接口字段别名/标题截断/同名商品）时按商品图兜底：
      // 商品单元格通常在第 2 列；找不到就扫一个“只有 1 张图”的单元格。
      if (!g) {
        let productImg = tds[1] && tds[1].querySelector('img');
        if (!productImg) {
          for (let k = 0; k < tds.length && !productImg; k++) {
            if (tds[k].querySelectorAll('img').length === 1) productImg = tds[k].querySelector('img');
          }
        }
        const want = productImg ? imageKey(productImg.currentSrc || productImg.src) : '';
        if (want) {
          g = gs.find(function (x) { return x.productImage && imageKey(x.productImage) === want; });
        }
      }
      if (!g) continue;

      // 已有按钮：商品对得上就留着，对不上（搜索结果换行）就重挂，避免复制到错的商品
      const old = tr.querySelector('.lp-rowbtns');
      if (old) {
        if (old.dataset.gpid === g.pid) continue;
        old.remove();
      }

      const box = document.createElement('div');
      box.className = 'lp-rowbtns';
      box.dataset.gpid = g.pid;

      const cBtn = document.createElement('button');
      cBtn.type = 'button';
      cBtn.dataset.rowact = 'copy';
      cBtn.dataset.gpid = g.pid;
      cBtn.textContent = '复制链接';

      const dBtn = document.createElement('button');
      dBtn.type = 'button';
      dBtn.className = 'lp-rowdl';
      dBtn.dataset.rowact = 'dl';
      dBtn.dataset.gpid = g.pid;
      dBtn.textContent = '批量下载';

      box.appendChild(cBtn);
      box.appendChild(dBtn);
      cell.appendChild(box);
    }
  }

  async function copyProductLinks(g, btn) {
    if (retryCopyIfPending(btn)) return;
    const videos = g.videos.filter(function (v) { return v && v.videoId && (v.ref || v.playUrl); });
    if (!videos.length) { flash(btn, '无可复制'); return; }

    // 命中缓存就同步取值，复制仍在用户点击窗口内；未命中的才现解析
    const cachedLines = [];
    const seenLine = new Set();
    function pushLine(id) {
      const url = 'https://www.douyin.com/video/' + id;
      if (seenLine.has(url)) return;        // 同一条视频的 ref 版与真实 ID 版只复制一次
      seenLine.add(url);
      cachedLines.push(url);
    }
    const missRefs = [];
    const seen = new Set();
    for (const v of videos) {
      const key = videoDedupeKey(v);
      if (seen.has(key)) continue;
      seen.add(key);
      if (/^\d+$/.test(v.videoId)) { pushLine(v.videoId); continue; }
      const id = idCache.get(key) || '';
      if (id) pushLine(id);
      else if (v.ref) missRefs.push(v);
    }
    if (!missRefs.length) {
      const text = cachedLines.join('\n');
      btn.__lpPending = text;
      copyText(text, function (ok) {
        if (ok) { btn.__lpPending = ''; flash(btn, `已复制 ${cachedLines.length} 条`); }
        else flash(btn, `复制失败，再点一次（${cachedLines.length} 条已就绪）`);
      });
      return;
    }

    // 缓存未就绪（点得太快）：现解析，失败如实报
    flash(btn, '解析链接…');
    const resolved = await resolveVideoLinks(missRefs, function (done, total) {
      flash(btn, `解析链接 ${done}/${total}…`);
    });
    for (let i = 0; i < resolved.valid.length; i++) {
      const r = resolved.results[i];
      if (r && r.videoId) pushLine(r.videoId);
    }
    const lines = cachedLines;
    if (!lines.length) { flash(btn, `解析失败（${resolved.failed}）`); return; }
    const text = lines.join('\n');
    btn.__lpPending = text;
    copyText(text, function (ok) {
      if (ok) { btn.__lpPending = ''; flash(btn, `已复制 ${lines.length} 条` + (resolved.failed ? `（${resolved.failed} 条失败）` : '')); }
      else flash(btn, `复制失败，再点一次（${lines.length} 条已就绪）`);
    });
  }

  /* ---------------- 搜索框诊断（仅榜单） ----------------
   * 搜索/筛选由罗盘页面自己重新请求；这里除了诊断属性，还负责发现「页面换了筛选」——
   * 主动拉取只在进入页面时跑一次，筛选变了必须清掉旧数据重拉，否则按钮对不上表格。 */
  function readPageKeyword() {
    try {
      const inputs = document.querySelectorAll('input[placeholder]');
      for (let i = 0; i < inputs.length; i++) {
        const el = inputs[i];
        const ph = el.getAttribute('placeholder') || '';
        if (ph.indexOf('可搜索所选条件') >= 0) return (el.value || '').trim();
      }
    } catch (e) {}
    return null;
  }

  function resetRankView() {
    items.clear();
    const old = document.querySelectorAll('.lp-rowbtns');
    for (let i = 0; i < old.length; i++) old[i].remove();
    renderErrorChip(null);
  }

  function syncRankSource() {
    if (mode !== 'rank') return;
    // 总榜接口在主线程发请求，能稳定反映当前筛选；短视频榜请求可能跑在 worker 里看不到。
    const marketEntry = latestRequestEntry(MARKET_API, true);
    const entry = marketEntry || latestRequestEntry(RANK_API, true);
    if (!entry) return;
    const p = marketEntry ? latestRequestParams(MARKET_API, true) : latestRequestParams(RANK_API, true);
    if (!p) return;
    const sig = paramsSignature(p);
    if (loading) {
      if (sig !== rankPageSig) {
        // 别等 20 页翻完再补拉：立即用最新筛选重启，第一页就能对上当前表格。
        // 两侧签名同源（都取页面请求原始参数），不会因为 DEFAULT_CFG / begin_date 的差异
        // 误判成"筛选变了"。限流仍然保留：真·连续换筛选时不要把接口打爆。
        const now = Date.now();
        rankRestarts = rankRestarts.filter(function (t) { return now - t < RANK_RESTART_WINDOW_MS; });
        if (rankRestarts.length >= RANK_RESTART_MAX) {
          rankPageSig = sig;
          renderErrorChip('罗盘下载：筛选变化过于频繁，已暂停重拉；稍后点插件弹窗「重新抓取」即可');
          return;
        }
        rankRestarts.push(now);
        rankPageSig = sig;
        resetRankView();
        loadRankAll(true);
      }
      return;
    }
    // 只认「晚于上一次拉取」的页面请求；总榜请求若在本轮拉取中途落地，结束后也要补拉。
    const afterLoadStart = !!marketEntry && entry.startTime > rankLoadStartedAt;
    if (entry.startTime <= rankLoadAt && !afterLoadStart) return;
    if (sig === rankPageSig) return;
    rankPageSig = sig;
    // 页面换了类目/价格带/搜索词：旧数据不再对应当前表格，清掉重拉
    resetRankView();
    loadRankAll();
  }

  function watchPageKeyword() {
    setInterval(function () {
      if (mode !== 'rank') return;
      try {
        const gs = groups();
        const sample = gs.slice(0, 3).map(function (g) {
          return (g.productName || '-') + '#' + (g.productImage ? imageKey(g.productImage) : '-');
        }).join('|');
        document.documentElement.setAttribute('data-lp-kw',
          'kw=' + (readPageKeyword() || '') + ';loading=' + loading + ';items=' + items.size +
          ';g=' + gs.length + ';sample=' + sample.slice(0, 200));
      } catch (e) {}
    }, 1500);
  }

  /** 榜单兜底提示：主动拉取完成后仍无数据才显示（正常情况下按钮会先出现） */
  function startRankHintTimer() {
    return setTimeout(function () {
      if (mode === 'rank' && items.size === 0 && !loading) {
        renderErrorChip('罗盘下载：未获取到榜单数据' + (lastError ? '：' + lastError : '') + '。请确认已登录罗盘，或点插件弹窗「重新抓取」重试');
      }
    }, 12000);
  }

  /* ================= 模式二：竞品详情 · 视频分析 ================= */
  function parseDetailItem(it, seq) {
    const b = (it && it.base_info) || {};
    const v = b.video_base_info || {};
    const a = v.author_info || {};
    // v2.7.0：详情接口改版后 video_id / video_url 全空（video_url 键整个消失），只有 video_ref
    // 引用键——以 ref 兜底，真实链接在复制/下载时解析（entity_by_ref，页面桥自动签名）。
    const id = String(v.video_id || v.video_ref || '');
    if (!id) return null;
    return {
      videoId: id,
      ref: String(v.video_ref || ''),
      playUrl: String(v.video_url || ''),
      title: String(v.video_title || '').replace(/\s+/g, ' ').trim(),
      author: a.author_nick_name || '',
      publishTs: v.publish_time || 0,
      seq: seq,
      folder: '罗盘竞品视频'
    };
  }

  /**
   * 数据入库（主动拉取与页面推送共用）→ 只增不删，保证按钮不中途消失。
   * 页面换筛选时由 syncRankSource 清空后重拉。
   */
  function detailRowsOf(json) {
    return Array.isArray(json)
      ? json
      : ((json && json.data && json.data.data_result) || (Array.isArray(json && json.data) ? json.data : []));
  }

  function applyDetailRows(json) {
    const arr = detailRowsOf(json);
    const base = detailVideos.length;
    let added = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = parseDetailItem(arr[i], base + i + 1);
      if (!v) continue;
      const key = v.ref || v.videoId;
      let hit = -1;
      for (let k = 0; k < detailVideos.length; k++) {
        if ((detailVideos[k].ref || detailVideos[k].videoId) === key) { hit = k; break; }
      }
      if (hit < 0) {
        detailVideos.push(v);
        added++;
      } else if (/^\d+$/.test(v.videoId) && !/^\d+$/.test(detailVideos[hit].videoId)) {
        detailVideos[hit] = v;
      }
    }
    if (added) {
      detailMeta.error = '';
      detailMeta.done = true;
      renderDetailBar();
      injectDetailRowButtons();
      renderErrorChip(null);
    }
    return added;
  }

  /** 「视频分析」页签是否已被用户打开（aria-selected / active 类 / 面板可见） */
  function detailTabActive() {
    const tabs = document.querySelectorAll('[role=tab], .aurora-tabs-tab-btn');
    for (let i = 0; i < tabs.length; i++) {
      const txt = (tabs[i].textContent || '').trim();
      if (txt !== '视频分析') continue;
      if (tabs[i].getAttribute('aria-selected') === 'true') return true;
      if (/(^|\s)(active|aurora-tabs-tab-btn-active)(\s|$)/i.test(String(tabs[i].className || ''))) return true;
      const id = tabs[i].getAttribute('aria-controls');
      const panel = id ? document.getElementById(id) : null;
      if (panel && panel.offsetParent !== null) return true;
    }
    return false;
  }

  /**
   * 等页面会话就绪再拉详情（2026-11-10 实测）：
   * 详情页刚打开就发 flow_more，会拿到 st=602「店铺商品参数错误」或「环境存在风险」；
   * 页面自己的第一条 flow_more 到达后，同样的参数就 st=0。所以首拉前先等：
   * 页面的 flow_more 已出现，或「视频分析」页签已打开且表格有数据，最多等 10 秒。
   * 页签刚开时再给页面 4 秒发请求——周期/列集合要跟用户眼前这张表一致，不能抢跑。
   */
  async function waitDetailWarmup(run) {
    const started = performance.now();
    let tabOnAt = 0;
    while (performance.now() - started < 10000) {
      if (run !== detailRun) return false;
      if (latestRequestEntry(DETAIL_API, true)) return true;
      if (detailTabActive()) {
        if (!tabOnAt) tabOnAt = performance.now();
        const rows = document.querySelectorAll('tr.aurora-table-row').length;
        if (rows > 0) return true;
        if (performance.now() - tabOnAt > 4000) return true;
      }
      await sleep(250);
    }
    return true;
  }

  /**
   * 进入竞品详情页（v2.7.0）：重置 UI 后**主动**经页面桥分页拉取 flow_more
   * （签名由页面世界的罗盘包装器自动附加，实测 st=0 + 10 行）。页面推送仍作为补充来源。
   */
  function loadDetail() {
    const run = ++detailRun;
    detailLoading = true;
    detailMeta = { begin: '', end: '', done: false, error: '', note: '' };
    detailVideos = [];
    // 切竞品后旧列表的「待复制」文本不能再被下一次点击命中，正在跑的换链也要尽快停
    detailCopyRun++;
    detailCopyBusy = false;
    const staleCopyBtn = document.querySelector('.lp-dbar [data-dact="copy"]');
    if (staleCopyBtn) staleCopyBtn.__lpPending = '';
    clearDetailRowButtons();
    renderDetailBar();

    (async function () {
      const pid = urlParam('product_id') || '';
      try {
        if (!pid) throw new Error('URL 缺少 product_id');
        const ready = await injectFetcher();
        if (run !== detailRun) return;
        diag.bridge = ready.ok ? 'ok' : 'fail';
        persistDiag();
        if (!ready.ok) throw new Error('页面桥初始化失败（' + ready.reason + '）');

        // 会话就绪再拉：页面的第一条 flow_more 到达后再发，周期参数也随页面走
        await waitDetailWarmup(run);
        if (run !== detailRun) return;
        const dr = detailDateRange();
        detailMeta.begin = dr.begin_date;
        detailMeta.end = dr.end_date;
        renderDetailBar();

        // 服务端可能钳制 page_size：第 1 页实际返回多少，后续就按多少判断「到底」
        let pageSize = DETAIL_PAGE_SIZE;
        for (let p = 1; p <= DETAIL_MAX_PAGE; p++) {
          const json = await fetchDetailPage(pid, dr, p, pageSize);
          if (run !== detailRun) return;          // 已经切到别的竞品，旧请求直接丢弃
          detailMeta.note = '';
          const rawCount = detailRowsOf(json).length;
          if (p === 1 && rawCount > 0 && rawCount < pageSize) pageSize = rawCount;
          applyDetailRows(json);
          renderDetailBar();
          // 用接口原始行数判断到底：页面推送可能先塞过第 1 页，去重后的 added 会假性为 0
          if (!rawCount) break;
          if (rawCount < pageSize) break;
          await sleep(PAGE_GAP_MS + Math.random() * 250);
        }
        if (run !== detailRun) return;
        detailMeta.error = '';
      } catch (err) {
        if (run !== detailRun) return;
        detailMeta.error = String((err && err.message) || err);
        noteError(detailMeta.error);
      } finally {
        if (run !== detailRun) return;            // 旧代次不许改写新一次加载的 UI 状态
        detailLoading = false;
        detailMeta.done = true;
        detailMeta.note = '';
        renderDetailBar();
        injectDetailRowButtons();
        if (!detailVideos.length) {
          renderErrorChip('罗盘下载：竞品视频抓取失败' + (detailMeta.error ? '：' + detailMeta.error : '') + '（稍后点插件弹窗「重新抓取」重试）');
        } else if (detailMeta.error) {
          // 拿到一部分但被限流打断：如实告知，别让用户以为已经拿全
          renderErrorChip('罗盘下载：已获取 ' + detailVideos.length + ' 条视频，服务端限流中断；稍后点插件弹窗「重新抓取」继续');
        } else {
          renderErrorChip(null);
        }
      }
    })();
  }

  /** 当前激活的主标签面板（商品概览 / 视频分析 …）的容器 */
  function activePanelHost() {
    const names = ['商品概览', '直播分析', '视频分析', '商品卡分析'];
    const tabs = document.querySelectorAll('[role=tab]');
    for (let i = 0; i < tabs.length; i++) {
      const txt = (tabs[i].textContent || '').trim();
      if (names.indexOf(txt) < 0) continue;
      const id = tabs[i].getAttribute('aria-controls');
      const panel = id ? document.getElementById(id) : null;
      if (panel && panel.parentElement) return { host: panel.parentElement, anchor: panel };
    }
    return null;
  }

  function findVideoTable() {
    const ths = document.querySelectorAll('th');
    for (let i = 0; i < ths.length; i++) {
      const t = (ths[i].innerText || '').replace(/\s+/g, '');
      if (t.indexOf('短视频信息') >= 0) {
        const tw = ths[i].closest('div.aurora-table');
        if (tw) return tw;
      }
    }
    return null;
  }

  /** 发布时间戳 -> 页面上的 "MM/DD HH:mm" */
  function fmtPub(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    const p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /** 用行内文本（标题 / 发布时间）反查是哪条视频 */
  function matchDetailRow(text) {
    if (!text) return null;
    let hit = detailVideos.find(function (v) {
      return v.title && v.title.length > 8 && text.indexOf(v.title) >= 0;
    });
    if (hit) return hit;
    hit = detailVideos.find(function (v) {
      return v.title && v.title.length > 12 && text.indexOf(v.title.slice(0, 12)) >= 0;
    });
    if (hit) return hit;
    return detailVideos.find(function (v) {
      const t = fmtPub(v.publishTs);
      return t && text.indexOf(t) >= 0;
    }) || null;
  }

  /** 清掉旧的逐行按钮（数据刷新后要重建） */
  function clearDetailRowButtons() {
    const old = document.querySelectorAll('.lp-drowbtns');
    for (let i = 0; i < old.length; i++) old[i].remove();
  }

  /** 表格每行注入「复制链接 / 下载」 */
  function injectDetailRowButtons() {
    if (!detailVideos.length || detailLoading) return;
    const rows = document.querySelectorAll('tr.aurora-table-row');
    for (let i = 0; i < rows.length; i++) {
      const tr = rows[i];
      if (tr.querySelector('.lp-drowbtns')) continue;
      const td = tr.querySelector('td');
      if (!td) continue;

      const v = matchDetailRow(tr.innerText || '');
      if (!v) continue;

      const box = document.createElement('div');
      box.className = 'lp-drowbtns';

      const cBtn = document.createElement('button');
      cBtn.type = 'button';
      cBtn.dataset.drowact = 'copy';
      cBtn.dataset.vid = v.videoId;
      cBtn.textContent = '复制链接';

      const dBtn = document.createElement('button');
      dBtn.type = 'button';
      dBtn.className = 'lp-drowdl';
      dBtn.dataset.drowact = 'dl';
      dBtn.dataset.vid = v.videoId;
      dBtn.textContent = '下载';

      box.appendChild(cBtn);
      box.appendChild(dBtn);
      td.appendChild(box);
    }
  }

  function fmtRange(begin, end) {
    function short(s) {
      const m = String(s || '').match(/(\d{4})\/(\d{2})\/(\d{2})/);
      return m ? `${m[2]}/${m[3]}` : '';
    }
    const b = short(begin);
    const e = short(end);
    if (b && e) return b === e ? b : `${b}–${e}`;
    return b || e || '';
  }

  /** 站点顶部固定导航的高度，吸顶时要把工具条压到它下面 */
  function stickyTop() {
    try {
      const els = document.querySelectorAll('div[class*=headerWrapper], header');
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if ((s.position === 'fixed' || s.position === 'sticky') &&
            r.width > window.innerWidth * 0.8 &&
            r.top <= 1 && r.height > 20 && r.height < 200) {
          return Math.round(r.height);
        }
      }
    } catch (e) {}
    return 0;
  }

  function renderDetailBar() {
    const bar = document.querySelector('.lp-dbar');
    if (!bar) return;
    const info = bar.querySelector('.lp-dinfo');
    if (!info) return;

    bar.style.top = stickyTop() + 'px';

    const range = fmtRange(detailMeta.begin, detailMeta.end);
    let text;
    if (detailLoading) {
      text = detailMeta.note
        ? `${detailMeta.note} · 已收 ${detailVideos.length} 条`
        : `抓取中 · 已收 ${detailVideos.length} 条`;
    } else if (detailMeta.error) {
      text = `抓取失败：${detailMeta.error}`;
    } else if (!detailVideos.length) {
      text = detailMeta.done ? '未抓到视频' : '准备抓取…';
    } else {
      text = `${detailVideos.length} 条视频` + (range ? ` · ${range}` : '');
    }
    info.textContent = text;
    info.title = text;

    const copyBtn = bar.querySelector('[data-dact="copy"]');
    const dlBtn = bar.querySelector('[data-dact="dl"]');
    const dis = !detailVideos.length;
    if (copyBtn) copyBtn.disabled = dis;
    if (dlBtn) dlBtn.disabled = dis;

    if (detailLoading) {
      bar.classList.add('lp-dbar-busy');
    } else {
      bar.classList.remove('lp-dbar-busy');
    }
  }

  function injectDetailBar() {
    // 有视频分析表格 → 贴在表格上方；否则贴到当前标签面板顶部（任何标签页都能用）
    const tw = findVideoTable();
    let host = null;
    let anchor = null;

    if (tw && tw.parentElement) {
      host = tw.parentElement;
      anchor = tw;
    } else {
      const p = activePanelHost();
      if (!p) return;
      host = p.host;
      anchor = p.anchor;
    }

    let bar = document.querySelector('.lp-dbar');
    if (bar && bar.parentElement !== host) {
      bar.remove();
      bar = null;
    }

    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'lp-dbar';

      const info = document.createElement('span');
      info.className = 'lp-dinfo';
      info.textContent = '视频分析';

      const spacer = document.createElement('span');
      spacer.className = 'lp-dspacer';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'lp-dbtn';
      copyBtn.dataset.dact = 'copy';
      copyBtn.textContent = '批量复制';

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'lp-dbtn lp-dbtn-main';
      dlBtn.dataset.dact = 'dl';
      dlBtn.textContent = '批量下载';

      bar.appendChild(info);
      bar.appendChild(spacer);
      bar.appendChild(copyBtn);
      bar.appendChild(dlBtn);
      try {
        host.insertBefore(bar, anchor && anchor.parentElement === host ? anchor : host.firstChild);
      } catch (e) {
        host.insertBefore(bar, host.firstChild);
      }
    }
    renderDetailBar();
  }

  /** 单行「复制链接」：ref 必须先换链成真实抖音 ID（v2.7.3 修） */
  async function copyDetailVideoLink(v, btn) {
    if (retryCopyIfPending(btn)) return;
    let id = /^\d+$/.test(v.videoId) ? v.videoId : (idCache.get(videoDedupeKey(v)) || '');
    if (!id && v.ref) {
      flash(btn, '解析链接…');
      try {
        const r = await resolveVideoEntity(v.ref);
        if (r.videoId) { idCache.set(videoDedupeKey(v), r.videoId); saveIdCache(); id = r.videoId; }
      } catch (e) {
        noteError('换链失败：' + String((e && e.message) || e));
        flash(btn, '解析失败');
        return;
      }
    }
    if (!id) { flash(btn, '暂无可用链接'); return; }
    const url = 'https://www.douyin.com/video/' + id;
    btn.__lpPending = url;
    copyText(url, function (ok) {
      if (ok) { btn.__lpPending = ''; flash(btn, '已复制'); }
      else flash(btn, '复制失败，再点一次');
    });
  }

  /**
   * 批量复制：**一次复制全部**（v2.9.2）。
   *
   * 旧实现单次只换 20 条、再点一次才继续下一批——510 条要点 26 次；用户要求一下复制全部。
   * 现在按表格顺序解析整张表（去重后），命中缓存的直接复用。换链接口仍有限流与
   * 每日「可预览视频数量」上限，所以：限速 + 瞬态重试 + 连续限流即停，复制成功的部分并如实报
   * 未解析条数；稍后再点一次会继续补解析（已解析的走持久化缓存），最终拼出完整列表。
   */
  async function detailCopy(btn) {
    if (retryCopyIfPending(btn)) return;
    if (!detailVideos.length) { flash(btn, '暂无数据'); return; }
    // 「全部」以抓取结束后的列表为准：抓取中只复制已收到的几条，会与用户预期不符
    if (detailLoading) { flash(btn, `还在抓取（已收 ${detailVideos.length} 条），稍候再复制`); return; }
    if (detailCopyBusy) { flash(btn, '正在解析，请稍候…'); return; }
    detailCopyBusy = true;
    const myRun = ++detailCopyRun;
    const ownerRun = detailRun;
    const stopped = function () { return myRun !== detailCopyRun || ownerRun !== detailRun; };
    try {
      const items = [];
      const seen = new Set();
      for (const v of detailVideos) {
        const key = videoDedupeKey(v);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(v);
      }
      if (!items.length) { flash(btn, '暂无可用链接'); return; }

      // 先按表格顺序占位：命中缓存/已是真实 ID 的同步填，缺的才换链
      const slots = new Array(items.length).fill('');
      const pending = [];
      items.forEach(function (v, pos) {
        if (/^\d+$/.test(v.videoId)) { slots[pos] = 'https://www.douyin.com/video/' + v.videoId; return; }
        const cached = idCache.get(videoDedupeKey(v)) || '';
        if (cached) slots[pos] = 'https://www.douyin.com/video/' + cached;
        else if (v.ref) pending.push({ v: v, pos: pos });
      });

      let failed = 0;
      let quotaOut = false;
      if (pending.length) {
        flash(btn, `解析链接 0/${pending.length}…`);
        const resolved = await resolveVideoLinks(pending.map(function (x) { return x.v; }), function (done, total, fail, note) {
          flash(btn, `解析链接 ${done}/${total}…` + (note ? ' · ' + note : ''));
        }, stopped);
        if (stopped()) return;   // 切了竞品/又发起新任务：旧结果不许写剪贴板
        failed = resolved.failed;
        quotaOut = resolved.quotaOut;
        for (let k = 0; k < resolved.valid.length; k++) {
          const r = resolved.results[k];
          if (r && r.videoId) slots[pending[k].pos] = 'https://www.douyin.com/video/' + r.videoId;
        }
      }

      const lines = Array.from(new Set(slots.filter(Boolean)));
      // 复制口径留痕：整表行数 / 去重后条目 / 实际解析成功数 / 最终唯一链接数。
      // 验收与排查都看这一条，避免再从按钮文案反猜「到底处理了多少条」。
      try {
        chrome.storage.local.set({
          lpLastCopyStats: {
            rows: detailVideos.length,
            items: items.length,
            pending: pending.length,
            filled: slots.filter(Boolean).length,
            unresolved: failed,
            quotaOut: quotaOut,
            urls: lines.length,
            at: Date.now()
          }
        });
      } catch (e) {}
      if (!lines.length) {
        flash(btn, pending.length ? `解析失败（${failed} 条）` : '暂无可用链接');
        return;
      }
      const text = lines.join('\n');
      btn.__lpPending = text;
      const suffix = failed ? `（${quotaOut ? '换链配额用尽，' : ''}${failed} 条未解析）` : '';
      if (quotaOut) {
        noteError(`批量复制：换链配额用尽，${failed} 条未解析`);
        renderErrorChip(`罗盘下载：换链配额用尽，已复制 ${lines.length}/${items.length} 条；稍后再点「批量复制」补齐剩余`);
      }
      copyText(text, function (ok) {
        if (ok) {
          btn.__lpPending = '';
          flash(btn, `已复制 ${lines.length} 条` + suffix);
        } else {
          flash(btn, `再点一次复制（${lines.length} 条已就绪）` + suffix);
        }
      });
    } finally {
      if (myRun === detailCopyRun) detailCopyBusy = false;
    }
  }

  /* ---------------- 点击（页面拦截冒泡，必须捕获阶段） ---------------- */
  window.addEventListener('click', function (ev) {
    const t = ev.target;
    if (!t || !t.closest) return;

    const dbtn = t.closest('[data-dact]');
    if (dbtn) {
      ev.preventDefault();
      ev.stopPropagation();
      if (dbtn.dataset.dact === 'copy') detailCopy(dbtn);
      else if (dbtn.dataset.dact === 'dl') downloadVideos(detailVideos, dbtn);
      return;
    }

    const rbtn = t.closest('[data-drowact]');
    if (rbtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const v = detailVideos.find(function (x) { return x.videoId === rbtn.dataset.vid; }) ||
        detailVideos.find(function (x) { return (x.ref || x.videoId) === rbtn.dataset.vid; });
      if (!v) return;
      if (rbtn.dataset.drowact === 'copy') {
        copyDetailVideoLink(v, rbtn);
      } else {
        downloadVideos([v], rbtn);
      }
      return;
    }

    const btn = t.closest('[data-rowact]');
    if (!btn) return;

    ev.preventDefault();
    ev.stopPropagation();

    const g = groups().find(function (x) { return x.pid === btn.dataset.gpid; });
    if (!g) return;
    if (btn.dataset.rowact === 'copy') copyProductLinks(g, btn);
    else if (btn.dataset.rowact === 'dl') downloadVideos(g.videos, btn);
  }, true);

  /* ---------------- 外部指令（popup / 后台下载分块） ---------------- */

  /**
   * ShopPilot / Electron 适配：没有 chrome.downloads，后台把视频流按 1MiB 分块
   * 发到这里，攒齐后用 Blob + <a download> 触发下载——最终由应用的下载管理器落盘。
   * 同时兼容原版 Chrome（原版走 chrome.downloads，不会发这两种消息）。
   */
  const lpChunks = {};   // id -> { parts: Uint8Array[], received: number }
  function lpB64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
    if (!msg || !msg.type) return;
    if (msg.type === 'LP_JOB') {
      if (!dlState) { reply({ ok: true }); return; }
      // 同一条终态可能重投（SW 重连、页面重注入）：按 job id 去重，否则 done/failed 会多算
      const jobId = String(msg.id || '');
      if (jobId) {
        if (dlState.jobs.has(jobId)) { reply({ ok: true }); return; }
        dlState.jobs.add(jobId);
      }
      dlState.lastAt = Date.now();
      if (msg.ok) dlState.done++;
      else {
        dlState.failed++;
        if (msg.error && dlState.errors.length < 5) dlState.errors.push(String(msg.error).slice(0, 120));
      }
      const processed = dlState.done + dlState.failed;
      if (dlState.cancelled) {
        // 已取消保存位置：只更新进度，最终保留“本批不会落盘”的提示
        if (processed >= dlState.total) { keepAlive(false); dlState = null; }
        else flash(dlState.btn, `下载 ${processed}/${dlState.total}`);
        reply({ ok: true });
        return;
      }
      if (msg.ok) {
        flash(dlState.btn, `下载 ${processed}/${dlState.total}`);
      } else {
        renderErrorChip('罗盘下载：' + (msg.filename || '视频') + ' 失败：' + (msg.error || '未知错误') +
          (processed < dlState.total ? '（其余继续）' : ''));
        flash(dlState.btn, `下载 ${processed}/${dlState.total} · 失败 ${dlState.failed}`);
      }
      if (processed >= dlState.total) {
        keepAlive(false);
        if (dlState.failed) {
          renderErrorChip('罗盘下载：完成 ' + dlState.done + ' 个，失败 ' + dlState.failed + ' 个：' + dlState.errors.join('；'));
          flash(dlState.btn, `完成 ${dlState.done} · 失败 ${dlState.failed}`);
        } else {
          renderErrorChip(null);
          flash(dlState.btn, `已下载 ${dlState.done} 个`);
        }
        dlState = null;
      }
      reply({ ok: true });
      return;
    }
    if (msg.type === 'LP_CHUNK') {
      try {
        const buf = lpChunks[msg.id] || (lpChunks[msg.id] = { parts: [], received: 0 });
        const bytes = lpB64ToBytes(String(msg.b64 || ''));
        buf.parts[msg.seq] = bytes;
        buf.received += bytes.length;
        if (buf.received > 400 * 1024 * 1024) { delete lpChunks[msg.id]; reply({ ok: false, error: '文件超过 400MB 上限' }); return; }
        reply({ ok: true });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (msg.type === 'LP_SAVE') {
      try {
        const buf = lpChunks[msg.id];
        if (!buf) { reply({ ok: false, error: '分块缺失（页面可能刚刷新，请重试）' }); return; }
        delete lpChunks[msg.id];
        const parts = [];
        for (let i = 0; i < buf.parts.length; i++) { if (buf.parts[i]) parts.push(buf.parts[i]); }
        const blob = new Blob(parts, { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = String(msg.filename || 'video.mp4').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'video.mp4';
        a.style.display = 'none';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        // 10 分钟后再回收：大文件时应用的下载器可能还在读这个 blob
        setTimeout(function () {
          try { a.remove(); } catch (e) {}
          try { URL.revokeObjectURL(url); } catch (e) {}
        }, 10 * 60 * 1000);
        reply({ ok: true });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (msg.type === 'LP_RELOAD') {
      // v2.3.0：数据跟随页面自身请求，所以「重新抓取」= 刷新页面（页面会重新发带签名的请求）
      location.reload();
      reply({ ok: true });
    } else if (msg.type === 'LP_STATS') {
      if (mode === 'detail') {
        reply({
          ok: true,
          mode: 'detail',
          products: detailVideos.length ? 1 : 0,
          videos: detailVideos.length,
          error: detailMeta.error
        });
      } else {
        const gs = groups();
        const vids = gs.reduce(function (n, g) { return n + g.videos.length; }, 0);
        reply({ ok: true, mode: 'rank', products: gs.length, videos: vids, error: lastError });
      }
    }
  });

  /* ---------------- 页面响应推送（fetch.js 主通道，v2.3.0） ----------------
   * 罗盘接口强校验 a_bogus/msToken 签名，插件自己发请求拿不到数据（「获取不到链接」根因）；
   * fetch.js 在页面世界 hook fetch/XHR，把页面自己的请求响应原样推过来——
   * 签名、分页、筛选全部天然正确。 */
  window.addEventListener('message', function (e) {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.__lp !== 'data' || !d.kind) return;
    try {
      if (d.kind === 'rank') {
        applyRankRows(parseRank(d.data));
      } else if (d.kind === 'detail') {
        applyDetailRows(d.data);
      }
    } catch (err) {}
  });

  /* ---------------- 模式调度 ---------------- */
  function detectMode() {
    const p = location.pathname;
    if (p.indexOf('/chance/rank-product/detail') >= 0) return 'detail';
    if (p.indexOf('/chance/product-rank') >= 0) return 'rank';
    return '';
  }

  function startRank() {
    // 每次回到榜单页都要重拉：SPA 从别的页面切回来时旧的 items 已经和当前表格不对应，
    // 只靠 rankBooted 首启一次会让按钮持续缺失/串商品。
    if (!rankWatchStarted) { rankWatchStarted = true; watchPageKeyword(); }
    if (rankHintTimer) { clearTimeout(rankHintTimer); rankHintTimer = null; }
    rankRestarts = [];
    // 立刻把「当前页面筛选」记成已知签名：否则 boot 期间 tick 会把「页面有参数、我这边还是空」
    // 当成一次筛选变化，白耗一次重启预算（连点两次就会弹出「筛选变化过于频繁」）。
    const bootFilter = latestFilterParams(MARKET_API) || latestFilterParams(RANK_API);
    rankPageSig = bootFilter && Object.keys(bootFilter).length ? paramsSignature(bootFilter) : '';
    rankLoadAt = 0;
    resetRankView();
    loadRankAll(true);
    rankHintTimer = startRankHintTimer();
  }

  function startDetail(force) {
    const pid = urlParam('product_id') || '';
    if (!force && detailBooted && pid === detailPid) return;
    detailBooted = true;
    detailPid = pid;
    loadDetail();
  }

  /** 离开榜单/详情页时清掉注入 UI，避免 SPA 切页后工具条挂在别的页面 */
  function cleanupInjected() {
    const sels = ['.lp-rowbtns', '.lp-drowbtns', '.lp-dbar'];
    for (let i = 0; i < sels.length; i++) {
      const nodes = document.querySelectorAll(sels[i]);
      for (let k = 0; k < nodes.length; k++) nodes[k].remove();
    }
    renderErrorChip(null);
  }

  function tick() {
    const m = detectMode();
    if (m !== mode) {
      mode = m;
      cleanupInjected();
      if (m === 'rank') { rankBooted = true; startRank(); }
      if (m === 'detail') { detailTabSeen = false; startDetail(true); }
    }

    if (mode === 'rank') {
      try { syncRankSource(); } catch (e) {}
      try { injectRowButtons(); } catch (e) {}
    } else if (mode === 'detail') {
      // 站内切换到别的竞品时，URL 变了但路由没刷新，这里补一次重置（重新主动拉取）
      const pid = urlParam('product_id') || '';
      if (pid && pid !== detailPid) { startDetail(); }
      // 用户打开「视频分析」页签：页面自己的 flow_more 刚发出——等它落地后重拉一次。
      // 首拉发生在页面刚打开时（会话未就绪），只有这一下能把 st=602/风控 的那次补回来。
      const tabOn = detailTabActive();
      if (tabOn && !detailTabSeen) {
        detailTabSeen = true;
        if (!detailLoading && (!detailVideos.length || detailMeta.error)) {
          setTimeout(function () {
            if (mode === 'detail' && !detailLoading && (!detailVideos.length || detailMeta.error)) startDetail(true);
          }, 1500);
        }
      } else if (!tabOn) {
        detailTabSeen = false;
      }
      try { injectDetailBar(); } catch (e) {}
      try { injectDetailRowButtons(); } catch (e) {}
    }
  }

  /**
   * 下载进度兜底（2026-11-15 审查）。
   *
   * `dlState` 只在 processed >= total 时清空，靠 LP_JOB 逐条累加。任何一条终态丢失
   * （页签导航、扩展重载、主进程卡在同步文件夹弹窗）都会让按钮永远停在「下载 x/y」、
   * keepalive 端口不释放，下一批还把新任务加进同一个计数器。
   *
   * 阈值取「无任何终态消息」的静默时长，而不是整批耗时：单个大文件（44MB）在慢网下
   * 也要几十秒才回一条，所以 2 分钟只提示、10 分钟才放弃跟踪，且**不谎报完成**——
   * 真实落盘结果以应用右侧「下载」面板为准。
   */
  const DL_JOB_WARN_MS = 120 * 1000;
  const DL_JOB_GIVE_UP_MS = 600 * 1000;
  function watchDownloadSilence() {
    if (!dlState) return;
    const silent = Date.now() - (dlState.lastAt || 0);
    if (silent < DL_JOB_WARN_MS) return;
    const pending = Math.max(0, dlState.total - dlState.done - dlState.failed);
    if (silent >= DL_JOB_GIVE_UP_MS) {
      keepAlive(false);
      renderErrorChip('罗盘下载：后台队列 ' + Math.round(silent / 60000) + ' 分钟没有回音，已停止跟踪；' +
        (pending > 0 ? '仍有 ' + pending + ' 个未确认，' : '') + '请到右侧「下载」面板核对结果');
      dlState = null;
      return;
    }
    if (!dlState.warned) {
      dlState.warned = true;
      renderErrorChip('罗盘下载：后台队列 2 分钟没有回音，可能已中断；' +
        (pending > 0 ? '剩 ' + pending + ' 个未确认，' : '') + '请到右侧「下载」面板核对');
    }
  }

  function boot() {
    tick();
    setInterval(tick, 1800);
    setInterval(watchDownloadSilence, 5000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();

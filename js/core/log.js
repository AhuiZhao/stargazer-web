/* =====================================================================
* AppLog · 应用内诊断日志（core 层，零依赖，最先加载）
* ---------------------------------------------------------------------
* 为什么需要：Android WebView 里 console.* 默认被丢弃（MainActivity 没有
* onConsoleMessage），出错时只能靠"现象"猜。本模块自带环形缓冲 + 面板，
* 不接电脑也能看到日志并一键复制。
*
* 采集内容：
*   1. window.onerror / unhandledrejection（脚本异常，含堆栈）
*   2. console.log/info/warn/error（包装原方法，不影响控制台）
*   3. AppLog.add(...) 主动埋点（BLE 状态、校准、切页、内存等）
*   4. 每 30s 采样 JS 堆占用 + 对话流节点数（用于定位"对话页闪退"是否 DOM/内存膨胀）
*
* 入口：#settingsDrawer 内自动注入「诊断日志」按钮；也可在控制台执行
*       AppLog.open() / AppLog.text() / AppLog.clear()
* ===================================================================== */
window.AppLog = (function () {
  'use strict';

  const MAX = 800;                 // 环形缓冲上限
  const buf = [];                  // [{t, lvl, tag, msg}]
  let memTimer = null;
  // 先抓住原生 console（下面会包装它）。用途：把日志同时打到原生控制台——
  // 内存缓冲在"闪退"（进程被系统杀掉）时会整体丢失，只有打出去才能被
  // CDP / logcat 捕获到，从而留下崩溃现场。
  const ORIG = { log: console.log.bind(console), warn: console.warn.bind(console), error: console.error.bind(console) };

  /* ---------- 格式化 ---------- */
  function fmtArg (a) {
    if (a == null) return String(a);
    if (typeof a === 'string') return a;
    if (a instanceof Error) return (a.message || 'Error') + (a.stack ? '\n' + a.stack : '');
    try {
      const s = JSON.stringify(a);
      return s === undefined ? String(a) : s;
    } catch (e) { return String(a); }
  }
  function nowStr (t) {
    const d = new Date(t);
    const p = n => (n < 10 ? '0' : '') + n;
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  }

  /* ---------- 写入 ---------- */
  function add (lvl, tag, args) {
    let msg;
    if (Array.isArray(args)) msg = args.map(fmtArg).join(' ');
    else msg = fmtArg(args);
    const lv = lvl || 'INFO';
    buf.push({ t: Date.now(), lvl: lv, tag: tag || '', msg: msg });
    if (buf.length > MAX) buf.splice(0, buf.length - MAX);
    // 同步打到原生控制台（tag==='console' 的已在包装层输出过，避免重复）
    if (tag !== 'console') {
      try {
        const fn = lv === 'ERR' ? ORIG.error : lv === 'WARN' ? ORIG.warn : ORIG.log;
        fn('[AppLog][' + lv + ']' + (tag ? '(' + tag + ')' : '') + ' ' + msg);
      } catch (e) { /* ignore */ }
    }
    scheduleRender();
  }
  function info (tag, ...a) { add('INFO', tag, a); }
  function warn (tag, ...a) { add('WARN', tag, a); }
  function err (tag, ...a) { add('ERR', tag, a); }

  /* ---------- 全局异常捕获 ---------- */
  window.addEventListener('error', e => {
    const where = (e.filename || '') + (e.lineno ? ':' + e.lineno + (e.colno ? ':' + e.colno : '') : '');
    add('ERR', 'window', [ (e.message || 'error') + (where ? ' @' + where : '') ]);
  });
  window.addEventListener('unhandledrejection', e => {
    add('ERR', 'promise', [ '未处理的 Promise 拒绝: ' + fmtArg(e && e.reason) ]);
  });
  // 页面被卸载/隐藏：用于区分"闪退"（进程被杀，通常没有 pagehide）与主动切后台
  window.addEventListener('pagehide', () => add('WARN', 'lifecycle', ['pagehide（页面卸载/进程回收）']));
  window.addEventListener('beforeunload', () => add('WARN', 'lifecycle', ['beforeunload']));
  document.addEventListener('visibilitychange', () => {
    add('INFO', 'lifecycle', ['visibility=' + document.visibilityState]);
  });

  /* ---------- console 包装 ---------- */
  ['log', 'info', 'warn', 'error'].forEach(k => {
    const orig = (console[k] || console.log).bind(console);
    console[k] = function () {
      try {
        add(k === 'error' ? 'ERR' : k === 'warn' ? 'WARN' : 'INFO', 'console', Array.prototype.slice.call(arguments));
      } catch (e) { /* 日志本身绝不抛错 */ }
      try { orig.apply(null, arguments); } catch (e) { /* ignore */ }
    };
  });

  /* ---------- 周期性资源采样（定位内存膨胀） ---------- */
  function sampleMem () {
    let heap = null;
    try { heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) + 'MB' : null; } catch (e) { /* ignore */ }
    const flow = document.getElementById('chatFlow');
    const nodes = flow ? flow.childElementCount : null;
    if (heap != null || nodes != null) {
      add('INFO', 'mem', ['JS堆 ' + (heap == null ? 'n/a' : heap) + ' · 对话流节点 ' + (nodes == null ? 'n/a' : nodes)]);
    }
  }
  function startMemSample () {
    if (memTimer) return;
    memTimer = setInterval(sampleMem, 30000);
  }

  /* ---------- 文本导出 ---------- */
  function text () {
    return buf.map(e => nowStr(e.t) + ' [' + e.lvl + ']' + (e.tag ? ' (' + e.tag + ')' : '') + ' ' + e.msg).join('\n');
  }
  function clear () { buf.length = 0; renderPanel(); }

  /* ---------- 面板 UI（自动注入，无需改 HTML） ---------- */
  let panelEl = null, bodyEl = null, filterLvl = 'ALL';
  let panelRaf = 0;

  /** ★ 面板重绘按帧合并（2026-09-18）。
   *  renderPanel() 会把最多 800 行日志整体拼成字符串一次性塞进 textContent，
   *  是 O(n) 操作。旧版在 add() 里"每写一条就重绘一次"——BLE 链路繁忙时
   *  一秒可产生数百条（插件日志 + 遥测 + 埋点），面板打开状态下就是 O(n²)，
   *  会把 WebView 主线程拖到卡顿甚至无响应。改为每帧最多重绘一次，
   *  连发 3000 条也只重绘一帧。 */
  function scheduleRender () {
    if (!panelEl || panelEl.classList.contains('hidden')) return;
    if (panelRaf) return;
    const f = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 100); };
    panelRaf = f(function () { panelRaf = 0; renderPanel(); });
  }

  function matches (e) {
    if (filterLvl === 'ALL') return true;
    if (filterLvl === 'ERR') return e.lvl === 'ERR' || e.lvl === 'WARN';
    return true;
  }
  function renderPanel () {
    if (!bodyEl) return;
    const shown = buf.filter(matches);
    bodyEl.textContent = shown.map(e => nowStr(e.t) + ' [' + e.lvl + ']' + (e.tag ? ' (' + e.tag + ')' : '') + ' ' + e.msg).join('\n');
    bodyEl.scrollTop = bodyEl.scrollHeight;
    const cnt = panelEl && panelEl.querySelector('.al-count');
    if (cnt) cnt.textContent = shown.length + ' / ' + buf.length;
  }

  function buildPanel () {
    if (panelEl) return;
    // 样式内联注入：不依赖 app.css（避免样式表改动与缓存问题）
    if (!document.getElementById('appLogStyle')) {
      const st = document.createElement('style');
      st.id = 'appLogStyle';
      st.textContent =
        '#appLogPanel{position:fixed;left:0;right:0;bottom:0;top:8%;z-index:9999;' +
        'background:rgba(8,11,22,.97);border-top:1px solid rgba(148,163,216,.3);' +
        'display:flex;flex-direction:column;font-family:ui-monospace,Consolas,monospace}' +
        '#appLogPanel.hidden{display:none}' +
        '#appLogPanel .al-head{display:flex;align-items:center;gap:8px;padding:8px 10px;' +
        'color:#C8D3F0;font-size:12px;border-bottom:1px solid rgba(148,163,216,.18)}' +
        '#appLogPanel .al-head .spacer{flex:1}' +
        '#appLogPanel .al-count{color:#7C8DB5;font-size:11px}' +
        '#appLogPanel .al-btn{background:rgba(148,163,216,.14);border:1px solid rgba(148,163,216,.25);' +
        'color:#C8D3F0;border-radius:6px;padding:4px 10px;font-size:12px}' +
        '#appLogPanel .al-body{flex:1;margin:0;padding:8px 10px;overflow:auto;white-space:pre-wrap;' +
        'word-break:break-all;color:#9FE8C0;font-size:11px;line-height:1.5}' +
        '@media (min-width:900px){#appLogPanel{left:auto;right:0;top:0;width:min(560px,50vw);border-left:1px solid rgba(148,163,216,.3)}}';
      document.head.appendChild(st);
    }
    panelEl = document.createElement('div');
    panelEl.id = 'appLogPanel';
    panelEl.className = 'hidden';
    panelEl.innerHTML =
      '<div class="al-head">' +
      '  <span>诊断日志</span>' +
      '  <span class="al-count"></span>' +
      '  <span class="spacer"></span>' +
      '  <button class="al-btn" data-act="filter">全部</button>' +
      '  <button class="al-btn" data-act="copy">复制</button>' +
      '  <button class="al-btn" data-act="clear">清空</button>' +
      '  <button class="al-btn" data-act="close">✕</button>' +
      '</div>' +
      '<pre class="al-body"></pre>';
    document.body.appendChild(panelEl);
    bodyEl = panelEl.querySelector('.al-body');
    panelEl.querySelector('[data-act="close"]').onclick = close;
    panelEl.querySelector('[data-act="clear"]').onclick = clear;
    panelEl.querySelector('[data-act="copy"]').onclick = copy;
    const f = panelEl.querySelector('[data-act="filter"]');
    f.onclick = () => {
      filterLvl = filterLvl === 'ALL' ? 'ERR' : 'ALL';
      f.textContent = filterLvl === 'ALL' ? '全部' : '仅异常';
      renderPanel();
    };
  }

  async function copy () {
    const t = text();
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(t); ok = true; }
    } catch (e) { /* 走兜底 */ }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = t;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        ok = true;
      } catch (e) { /* ignore */ }
    }
    warn('applog', ok ? '日志已复制（' + buf.length + ' 条）' : '复制失败，可长按选中日志文本');
  }

  function open () { buildPanel(); panelEl.classList.remove('hidden'); renderPanel(); }
  function close () { if (panelEl) panelEl.classList.add('hidden'); }
  function toggle () { buildPanel(); panelEl.classList.contains('hidden') ? open() : close(); }

  function injectEntry () {
    const drawer = document.getElementById('settingsDrawer');
    if (!drawer || document.getElementById('appLogBtn')) return;
    const btn = document.createElement('button');
    btn.id = 'appLogBtn';
    btn.className = 'btn-ghost drawer-btn';
    btn.textContent = '诊断日志（错误 / 链路）';
    btn.onclick = open;
    const save = document.getElementById('drawerSave');
    if (save && save.parentNode) save.parentNode.insertBefore(btn, save);
    else drawer.appendChild(btn);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectEntry);
  } else {
    injectEntry();
  }
  startMemSample();
  add('INFO', 'applog', ['诊断日志已启动']);

  return { add, info, warn, error: err, err, text, clear, open, close, toggle,
           get size () { return buf.length; } };
})();

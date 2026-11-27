/* =====================================================================
 * SkyCtl · SkyView iframe 控制桥（services 层，依赖 Bus）
 * ---------------------------------------------------------------------
 * 双通道（同源优先直调，postMessage 兜底）：
 *   宿主 → iframe : SkyView.* 直调 / { source:'host', type:'goto'|'gotoStar'|... }
 *   iframe → 宿主 : { source:'skyview', type:'ready'|'identify'|'skyStatus'|... }
 *
 * 相对旧版的修复：
 *   1. 就绪前排队的消息在 markReady 时 flush——旧版队列只进不出，早发指令静默丢失（P1）
 *   2. 就绪后把宿主 Ble 注入 iframe 的 window.SkyBLE——补上 ble-adapter 头部宣称
 *      但从未实现的"双通道同步"（iframe 校准面板因此共用宿主 BLE 链路）
 *
 * 就绪竞态：skyview ready 可能先于宿主监听器注册 → 消息监听顶层注册 + 轮询兜底。
 * ===================================================================== */
window.SkyCtl = (function () {
  'use strict';

  let frame = null;
  let ready = false;
  let skyFailed = false;     // 加载失败终态（此后 post() 直接丢弃，见 pollReady 超时分支）
  const queue = [];
  let api = null;            // iframe 内 window.SkyView 直读句柄（同源可用）
  let lastCal = null;        // 宿主校准参数（iframe 每次就绪都要重新注入）

  function init () {
    frame = document.getElementById('skyFrame');
    window.addEventListener('message', onMessage);
    pollReady();
  }

  /* ★ 2026-11-27 新增：让宿主可以"我就是这个 iframe 的宿主，直接接管"。
   *
   * 起因（观星版实测）：ready 只由两种途径置位 —— iframe 的 postMessage('ready')，
   * 或 pollReady 里 tryDirect() 返回 true。而观星版的 iframe 可能在宿主注册
   * message 监听**之前**就已经 ready，postMessage 发出去没人接；
   * 于是 SkyCtl.ready 永远 false，gotoName 等全部返回 null ——
   * 表现为"星图明明画出来了，搜索却一直说没找到"。
   * 这里加一个静默探针：只要 iframe 的 SkyView.ready 为真，就直接 markReady。 */
  function adopt () {
    if (ready) return true;
    if (!frame) frame = document.getElementById('skyFrame');
    if (tryDirect()) { markReady(); return true; }
    return false;
  }

  function tryDirect () {
    try {
      if (frame && frame.contentWindow && frame.contentWindow.SkyView) {
        api = frame.contentWindow.SkyView;
        return !!api.ready;
      }
    } catch (e) { /* 跨域/未加载 */ }
    return false;
  }

  function pollReady () {
    let n = 0;
    const timer = setInterval(() => {
      n++;
      if (tryDirect() || ready) {
        clearInterval(timer);
        markReady();
      } else if (n > 100) {   // ~50s 超时
        clearInterval(timer);
        /* ★ 置失败态并清空队列（2026-09-20 鲁棒性审计后修）：
         *   ready 只在 markReady() 置位，而这个超时分支既不置 ready 也不清队列，
         *   于是此后每次 post()（GOTO/校准/定位）都往 queue 里堆且永不 flush ——
         *   典型的「状态机卡死 + 只增不减」。 */
        skyFailed = true;
        queue.length = 0;
        Bus.emit('sky:loadfail');
      }
    }, 500);
  }

  function markReady () {
    if (ready) return;
    ready = true;
    tryDirect();   // 确保 api 句柄已取（ready 由 postMessage 触发时 api 可能还是 null）
    applyCulture();   // ★ 应用已保存的星空文化偏好（引擎就绪后才可能成功）

    const tip = document.getElementById('skyLoad');
    if (tip) { tip.style.opacity = '0'; setTimeout(() => { tip.style.display = 'none'; }, 500); }

    /* ★ 2026-11-12：这里原来**硬写** core.landscapes.visible = false，
     *   把设置里的「地面」开关整个抹掉（用户开了也没用）。现在改为交给
     *   applyView() 按设置下发 —— 单一数据源是 Store，不在就绪回调里另定一套。 */
    try { applyView(); } catch (e) { /* api 未就绪时跳过，不影响主流程 */ }

    // 双通道同步：iframe 校准面板复用宿主 BLE 链路（WebView 无 Web Bluetooth，
    // iframe 自带的 ble.js 不可用，用宿主同签名对象覆盖）
    try { if (window.Ble) frame.contentWindow.SkyBLE = window.Ble; } catch (e) { /* ignore */ }
    /* ★ 声明「云台由宿主驱动」：iframe 的 _mountSync 见到此标记就不再自行下发，
     *   否则同一次定位会被 iframe 与宿主各写一条 GOTO（见 skyview.js _mountSync）。 */
    try { frame.contentWindow.__hostDrivesMount = true; } catch (e) { /* ignore */ }
    // 宿主能力注入：云台动作的可见性提示等（iframe 联动与宿主 GOTO 同口径）
    try { if (window.SkyHost) frame.contentWindow.SkyHost = window.SkyHost; } catch (e) { /* ignore */ }
    // 校准参数注入：iframe 自带 ble.js 的 calParams 永远是空，不同步的话
    // 星图联动的云台指向会一直走"未校准粗指向"，与宿主 GOTO 不一致。
    try { if (api && api.setCalibration) api.setCalibration(lastCal); } catch (e) { /* ignore */ }
    // iframe 内异常/未处理拒绝 → 汇入宿主诊断日志（同源可直接挂钩）
    try {
      const w = frame.contentWindow;
      if (w && !w.__appLogHooked) {
        w.__appLogHooked = true;
        w.addEventListener('error', ev => {
          try { if (window.AppLog) AppLog.warn('skyview', (ev.message || 'error') + ' @' + (ev.filename || '') + ':' + (ev.lineno || 0)); } catch (e2) { /* ignore */ }
        });
        w.addEventListener('unhandledrejection', ev => {
          try { if (window.AppLog) AppLog.warn('skyview', '未处理拒绝: ' + ((ev.reason && ev.reason.message) || ev.reason)); } catch (e2) { /* ignore */ }
        });
      }
    } catch (e) { /* 跨域：跳过 */ }

    // chrome 收编：iframe 自带顶栏/工具栏/指星按钮与宿主 UI 重复且互相遮挡，
    // 同源注入样式隐藏（星图画布/选中信息卡/FOV 角标保留，功能经 SkyView API 可用）
    try {
      const doc = frame.contentDocument;
      if (doc && !doc.getElementById('host-chrome')) {
        const st = doc.createElement('style');
        st.id = 'host-chrome';
        st.textContent =
          '#topbar,#toolbar,#cal-fab,#cal-panel{display:none!important}' +
          '#info-card{border-radius:12px;border:1px solid rgba(148,163,216,.18)}' +
          '#hud{opacity:.55}';
        doc.head.appendChild(st);
      }
    } catch (e) { /* 跨域时跳过（同源自托管不会发生） */ }

    flush();
    Bus.emit('sky:ready');
  }

  function onMessage (ev) {
    if (!frame || ev.source !== frame.contentWindow) return;
    const d = ev.data || {};
    if (d.source !== 'skyview') return;
    if (d.type === 'ready') markReady();
    /* ★ 直调去重（2026-09-20 排查后修）：iframe 的 identify()/skyStatus() 既 return
     *   又 post()，而 direct() 成功时返回值已由调用方处理 —— 两条路都放行会让同一个
     *   结果把 UI 更新两遍（重复 DOM 渲染）。直调刚发生过的短窗口内忽略这两条回发。 */
    else if (d.type === 'identify') { if (Date.now() - lastDirectAt > 500) Bus.emit('sky:identify', d); }
    else if (d.type === 'skyStatus') { if (Date.now() - lastDirectAt > 500) Bus.emit('sky:status', d); }
    else if (d.type === 'selection') Bus.emit('sky:selection', d); // 用户在星图点选/搜索选中的天体
    else if (d.type === 'goto') Bus.emit('sky:goto', d);   // 星图定位回传（含 az/alt，供云台下发）
    /* ★ 星空文化（2026-09-20）：失败必须可见。引擎版本一变行为就可能不同，
     *   静默失败会表现为"设置里选了却毫无变化"，无从排查。 */
    else if (d.type === 'culture-fail') {
      if (window.AppLog) AppLog.warn('sky', '星空文化切换失败 want=' + d.want + ' back=' + (d.back || d.err));
      Bus.emit('ble:fw', '星图星空文化切换失败（已保持原样）：' + (d.back || d.err || ''));
    }
    else if (d.type === 'culture-labels-fail') {
      if (window.AppLog) AppLog.warn('sky', '星空文化标签表加载失败：' + (d.key || '') + ' ' + d.err);
      /* ★ 回退（不是只记日志）：偏好文化的数据文件读不出来 ⇒ 引擎那边同样画不出
       *   连线与名字，留在该文化只会得到"空状态"。这里主动退回西方并告知用户。
       *   注意：这份文件与引擎加载的是同一个，所以这个 fetch 就是数据有效性校验。 */
      if (d.key && d.key !== 'western') {
        const ok = setSkyCulture('western');
        if (window.AppLog) AppLog.warn('sky', '已回退到西方星座（fallback=' + ok + '）');
        Bus.emit('ble:fw', '「中国星官」数据读取失败，已回退到西方星座（详见诊断日志）');
      }
    }
    else if (d.type === 'culture-labels') {
      if (window.AppLog) AppLog.info('sky', '星空文化标签表就绪：' + d.key + '｜星座/星官 ' + d.cst + ' 条｜HIP 归属 ' + d.xg + ' 条');
    }
    else if (d.type === 'xingguan-ready') {
      if (window.AppLog) AppLog.info('sky', '星官层级表就绪：' + d.hips + ' 星｜分组名 ' + d.groups + ' 个｜有宿归属 ' + d.withMansion + ' 星');
    }
    else if (d.type === 'xingguan-fail') {
      if (window.AppLog) AppLog.warn('sky', '星官层级表加载失败：' + d.err);
    }
    }

  /* ---------- 发送：直调优先，postMessage 兜底，未就绪排队 ---------- */
  function post (msg) {
    if (skyFailed) return;                 // 加载已失败：直接丢弃，不再无界堆积
    if (!ready) { queue.push(msg); return; }
    try { frame.contentWindow.postMessage(msg, '*'); } catch (e) { /* ignore */ }
  }

  function flush () {
    while (queue.length) {
      try { frame.contentWindow.postMessage(queue.shift(), '*'); } catch (e) { break; }
    }
  }

  /** 直调可用时走直调（同步返回），否则 postMessage（异步，结果经 Bus 回发） */
  let lastDirectAt = 0;
  function direct (fn, fallbackMsg) {
    if (api && api.ready) { lastDirectAt = Date.now(); return fn(); }
    if (fallbackMsg) post(fallbackMsg);
    return null;
  }

  /* ---------- 高层指令 ---------- */
  /** 定位星：直调优先（同步返回是否命中星表），postMessage 兜底（返回 null 未知） */
  function gotoStar (name, zoom) {
    if (api && api.ready) {
      try { return !!api.gotoStar(name, zoom != null ? zoom : 8); } catch (e) { /* fallthrough */ }
    }
    post({ source: 'host', type: 'gotoStar', name, zoom });
    return null;
  }
  /** RA(小时)/DEC(度) 直接定位（GOTO 输入数字对） */
  function gotoRaDec (ra, dec) { post({ source: 'host', type: 'gotoRaDec', ra, dec }); }
  /** 行星/月球/太阳定位（直调优先；postMessage 兜底 iframe 未实现该 case，仅直调可靠） */
  function gotoObject (name) {
    if (api && api.ready) {
      try { return !!api.gotoObject(name); } catch (e) { /* fallthrough */ }
    }
    return false;
  }
  /** 星座定位（星座 → 代表星，直调优先） */
  function gotoConstellation (name) {
    if (api && api.ready) {
      try { return !!api.gotoConstellation(name); } catch (e) { /* fallthrough */ }
    }
    return false;
  }
  /** 统一名字解析（2026-09-21）：精确星名 → 星群/星官/宿/垣（成员几何中心）→
   *  子串模糊星名 → 西方星座。判据全在星图侧（只有它同时握有星表与星官层级），
   *  宿主**不要**自己排优先级 —— 星表模糊匹配会把"北斗七"解析成摇光的别名。
   *  @returns {{name:string, kind:string}|null}；引擎未就绪返回 null（调用方兜底）。 */
  function gotoName (name) {
    if (api && api.ready && api.gotoName) {
      try { return api.gotoName(name) || null; } catch (e) { /* fallthrough */ }
    }
    return null;
  }
  /** 该名字是否为星表里的**精确**星名（非子串模糊）。
   *  供宿主消歧：组名 + 星 / 序号 = 一颗星（织女星、参宿四），否则是组（北斗七星）。 */
  function hasStar (name) {
    if (api && api.ready && api.hasStar) {
      try { return !!api.hasStar(name); } catch (e) { /* fallthrough */ }
    }
    return false;
  }
  /** 88 个西方星座的中文名（宿主扫名用）。引擎未就绪返回 []。 */
  function constellationNames () {
    if (api && api.ready && api.constellationNames) {
      try { return api.constellationNames() || []; } catch (e) { /* fallthrough */ }
    }
    return [];
  }
  /** 近似名解析（差异 ≤1 字）→ {name,score}｜null。仅供"先问再指"用：
   *  宿主在定位全部失败后调用它，命中则**问一句**再指，绝不自动跳到别的星。 */
  function nearestName (text) {
    if (api && api.ready && api.nearestName) {
      try { return api.nearestName(text) || null; } catch (e) { /* fallthrough */ }
    }
    return null;
  }
  /** 地平线以上的太阳系天体 → [{zh,en,mag,az,alt}]（推荐用）。引擎未就绪返回 []。 */
  function visibleSolar (minAlt) {
    if (api && api.ready && api.visibleSolar) {
      try { return api.visibleSolar(minAlt) || []; } catch (e) { /* fallthrough */ }
    }
    return [];
  }
  /** 工具栏开关（星座/星官连线、图案、大气、网格…）。on 省略即取反。
   *  @returns {boolean|null} 开关后的状态；null=引擎未就绪。 */
  function setTool (key, on) {
    if (api && api.ready && api.setTool) {
      try {
        const r = api.setTool(key, on);
        if (r !== null && r !== undefined) return !!r;
      } catch (e) { /* fallthrough */ }
    }
    post({ source: 'host', type: 'setTool', key, on });
    return null;
  }
  /** 注入/清除校准参数（宿主校准完成或启动恢复历史参数时调用）。
   *  iframe 未就绪时先缓存，markReady 时统一应用。 */
  function setCalibration (p) {
    lastCal = (p && p.AN !== undefined) ? p : null;
    if (!ready) return null;
    if (api && api.setCalibration) {
      try { api.setCalibration(lastCal); return true; } catch (e) { /* fallthrough */ }
    }
    post({ source: 'host', type: 'setCalibration', params: lastCal });
    return null;
  }
  /** 指星联动当前是否开启（只读）。用于准确措辞（本来就是关的，就别宣称"已关闭"）。*/
  function linkMountOn () {
    if (ready && api && typeof api.linkMountOn === 'boolean') return api.linkMountOn;
    return null;
  }
  /** 开关指星联动。★ 只在用户明确要求时调用（回零＝"接管并停住"）。
   *  调用方必须把这件事告知用户 —— 静默关掉联动就是"自动追踪莫名失效"（踩过一次），
   *  故回零同时置宿主的粘性接管，状态栏常驻显示「手动接管」。 */
  /* ---------- 星空文化（2026-09-20）----------
   * 西方星座 ↔ 中国星官。两套数据在 iframe 初始化时就都挂上了，所以切换只是
   * 改引擎指针（不重载星图）；又因连线/标签默认是关的，切换不会造成肉眼可见的闪动。 */
  function applyCulture () {
    const s = (window.Store && Store.getSettings) ? Store.getSettings() : {};
    setSkyCulture(s.skyCulture === 'western' ? 'western' : 'chinese');
  }
  /** @returns {boolean|null} true=已生效 ｜ null=引擎未就绪（ready 后会自动应用）｜ false=引擎拒绝 */
  function setSkyCulture (key) {
    const want = (key === 'western') ? 'western' : 'chinese';
    if (ready && api && api.setCulture) {
      try {
        const r = api.setCulture(want);
        if (r === true) return true;
        if (r === false) {
          if (window.AppLog) AppLog.warn('sky', '星空文化切换被引擎拒绝：' + want);
          return false;
        }
        return null;
      } catch (e) { /* fallthrough */ }
    }
    post({ source: 'host', type: 'setCulture', key: want });
    return null;
  }

  /* ---------- 星图显示开关（2026-11-09，用户要求"地面开关 + 显眼的星座开关"）----------
   * 引擎侧真正的开关（engine-src/src/landscape.c / constellations.c 的 PROPERTY 表 ✓）：
   *   landscapes.visible ／ atmosphere.visible ／ constellations.{lines,labels,images,bounds}_visible
   * ⇒ 打开地面、显示星座连线/名字，全部即时生效（不重载星图 ✓）。 */
  function setView (opts) {
    const o = opts || {};
    if (ready && api && api.setView) {
      try { return api.setView(o); } catch (e) { /* fallthrough */ }
    }
    post({ source: 'host', type: 'setView', opts: o });
    return null;
  }
  /* ---------- 地景选择（2026-11-27）----------
   * 引擎侧是 landscapes.current_id（landscape.c:295-312 的 fn 属性 ✓），
   * 切换即时生效、不重载星图。
   *   'zero'   只在地平线以下铺一层深色（最干净，默认）
   *   'lenghu' 冷湖实景全景（scripts/gen-landscape-hips.py 生成，天空透明） */
  function setLandscape (key) {
    const k = String(key || 'zero');
    if (ready && api && api.setLandscape) {
      try { return api.setLandscape(k); } catch (e) { /* fallthrough */ }
    }
    post({ source: 'host', type: 'setLandscape', key: k });
    return null;
  }
  function getLandscape () {
    if (ready && api && api.getLandscape) {
      try { return api.getLandscape(); } catch (e) { /* fallthrough */ }
    }
    return null;
  }
  /** 启动或设置变更时，把整组开关一次性下发 ✓
   *  ★ 2026-11-11 实测更正：引擎 constellations.c:985-988 把 lines/labels/
   *    images/bounds **全部初始化为 false**。所以这里必须显式给出默认值，
   *    不能"没设置就不下发"——不下发就等于全关，真机表现为
   *    「中文星名与星座连线整片消失」。
   *    默认：地面/大气关（本项目的干净星空取舍），连线/标签开。 */
  const VIEW_DEFAULTS = {
    skyLandscape: true, skyAtmosphere: false,
    skyConLines: true, skyConLabels: true,
    skyConImages: false, skyConBounds: false
  };
  function applyView () {
    const s = (window.Store && Store.getSettings) ? Store.getSettings() : {};
    const pick = (key, name) => {
      const v = (s[key] === undefined || s[key] === null) ? VIEW_DEFAULTS[key] : s[key];
      return !!v;
    };
    return setView({
      landscape: pick('skyLandscape', 'landscape'),
      atmosphere: pick('skyAtmosphere', 'atmosphere'),
      lines: pick('skyConLines', 'lines'),
      labels: pick('skyConLabels', 'labels'),
      images: pick('skyConImages', 'images'),
      bounds: pick('skyConBounds', 'bounds')
    });
  }

  function setLinkMount (on) {
    if (ready && api && api.setLinkMount) {
      try { api.setLinkMount(!!on); return true; } catch (e) { /* fallthrough */ }
    }
    return null;
  }
  /** 一颗星的结构化事实（中名/西名/星等/赤经赤纬/西方星座/中国星官/当前地平坐标）。
   *  查不到返回 null。宿主 AI 问答用它把"确定事实"喂给模型。 */
  function starFacts (name) {
    if (api && api.starFacts) { try { return api.starFacts(name); } catch (e) { /* fallthrough */ } }
    return null;
  }
  /** 从一段话里找出提到的天体名（最多 2 个）。星表在 iframe 里，只能由它扫。 */
  function findStarsInText (text) {
    if (api && api.findStarsInText) { try { return api.findStarsInText(text) || []; } catch (e) { /* fallthrough */ } }
    return [];
  }
  /** 从一段话里找出提到的「宿 / 垣 / 象 / 星官」名（最多 2 个）。 */
  function findGroupsInText (text) {
    if (api && api.findGroupsInText) { try { return api.findGroupsInText(text) || []; } catch (e) { /* fallthrough */ } }
    return [];
  }
  /** 按「宿 / 垣 / 象 / 星官」名反查成员（下辖星官 + 成员星）。查不到返回 null。 */
  function groupInfo (name) {
    if (api && api.groupInfo) { try { return api.groupInfo(name); } catch (e) { /* fallthrough */ } }
    return null;
  }
  function gotoAzAlt (az, alt) { post({ source: 'host', type: 'goto', az, alt }); }
  function pointTo (az, alt) { post({ source: 'host', type: 'pointTo', az, alt }); }
  function setLocation (lat, lng) {
    direct(() => api.setLocation(lat, lng), { source: 'host', type: 'setLocation', lat, lng });
  }
  function identify (opts) {
    return direct(() => api.identify(opts || {}), { source: 'host', type: 'identify', ...(opts || {}) });
  }
  function skyStatus (opts) {
    return direct(() => api.skyStatus(opts), { source: 'host', type: 'skyStatus' });
  }
  /** 校准用：可见亮星清单（minAlt/maxMag 默认放宽到可点选范围），直调同步返回或经 sky:status 回发 */
  function listVisible (opts) {
    const o = Object.assign({ minAlt: 10, maxMag: 4.5, limit: 50, sort: 'alt' }, opts || {});
    return direct(() => api.skyStatus(o), { source: 'host', type: 'skyStatus', ...o });
  }
  /** 星表是否就绪（identify 的前置）
   *  ★ 单调缓存（2026-09-20）：旧版每次调用都 api.search('织女')，而这是全星表
   *  检索（遍历 5188 条并逐条拼显示名）。它在遥测热路径上被调用，代价极高。
   *  这里只缓存「已就绪」这个单调事实：一旦为真就不必再问；为假时仍会复检，
   *  所以星表晚于首次调用加载也不会被永久误判。 */
  let starsReadyFlag = false;
  function starsReady () {
    if (starsReadyFlag) return true;
    try { starsReadyFlag = !!(api && api.search && api.search('织女').length > 0); }
    catch (e) { starsReadyFlag = false; }
    return starsReadyFlag;
  }
  /** 星表显示名（三段式：通俗-星官-英文，如「北极星-勾陈一-Polaris」），未命中返回 null */
  function displayName (name) {
    if (api && api.ready) {
      try {
        const hits = api.search(name);
        if (hits && hits.length) return hits[0];
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  return { init, adopt, gotoStar, gotoRaDec, gotoObject, gotoConstellation, gotoName, hasStar, constellationNames, nearestName, visibleSolar, setTool, gotoAzAlt, pointTo, setLocation, identify, skyStatus, listVisible, starsReady, displayName, setCalibration, linkMountOn, setLinkMount, setSkyCulture, setView, applyView, setLandscape, getLandscape, starFacts, findStarsInText, findGroupsInText, groupInfo,
           get ready () { return ready; } };
})();

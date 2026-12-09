/* =====================================================================
 * 冷湖天文 · 观星版 —— 行为层（2026-11-28 定稿）
 * ---------------------------------------------------------------------
 * 独立宿主页（lite/index.html）的全部逻辑，只依赖 core/bus、core/store、
 * services/skyctl —— 不加载 ui.js / main.js / assistant.js / voice.js。
 *
 * 界面只有一个星图 + 一条顶栏，没有底部资料条。
 * 点中天体的资料由**星图自带的右下角信息卡**显示。
 *
 * 做四件事，全部本地、零联网、零密钥：
 *   ① 点星 → 星图信息卡显示星名 / 星官 / 宿 / 三垣四象 / 星座 / 星等 / 照片
 *   ② 搜索 → 输星名直接定位（行星走 gotoObject，恒星/星官/星座走 gotoName）
 *   ③ 观测地 → 设置优先，其次系统定位，最后回落冷湖观测基地
 *   ④ 设置 → 观测地 / 星座体系 / 星图显示开关 / 地面样式
 *
 * ★ 两个发行变体由 URL 参数区分（打包脚本负责写进各自的 index.html）：
 *     ?card=0  → 纯星图：连星图自带的信息卡也隐藏，画面上只剩星空
 *     （默认）  → 保留星图自带的信息卡（点星能看资料）
 * ===================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  /* 冷湖天文观测基地（赛什腾山）：本项目主场，定位不可用时用它，
   * 比丢一个北京默认值有意义得多。 */
  const LENGHU = { lat: 38.6069, lng: 93.8961, label: '冷湖观测基地' };

  /* 行星/日月中名（不依赖 assistant.js） */
  const SOLAR_ZH = /^(太阳|月球|月亮|水星|金星|火星|木星|土星|天王星|海王星|冥王星)$/;
  function isSolarName (n) {
    n = String(n || '').trim();
    if (!n) return false;
    if (SOLAR_ZH.test(n)) return true;
    return SOLAR_ZH.test(n.split('-')[0]);
  }

  /* ---------- 资料卡开关（2026-11-28：从"两个发行版"改成"设置里一个开关"）----------
   * 存储在 Store 的 skyInfoCard（默认 true = 显示）。
   * 关掉后星图自带的信息卡隐藏，画面上只剩星空。 */
  const CARD_DEFAULT = true;

  function cardOn () {
    const s = (window.Store && Store.getSettings) ? Store.getSettings() : {};
    return (s.skyInfoCard === undefined || s.skyInfoCard === null)
      ? CARD_DEFAULT : !!s.skyInfoCard;
  }

  /* ---------- 星图 iframe 句柄 ---------- */
  const frame = $('skyFrame');
  const skyApi = () => {
    try {
      const w = frame && frame.contentWindow;
      return (w && w.SkyView && w.SkyView.ready) ? w.SkyView : null;
    } catch (e) { return null; }
  };

  let skyReady = false;

  /* =================================================================
   * 一、天体资料（2026-11-28：改为「星图内信息卡」，不再有底部栏）
   * =============================================================== */
  /* ★ 设计定稿：这一版是**纯星图**，界面上不出现任何常驻文字条。
   *   点中天体后的资料由**星图 iframe 自带的信息卡**显示（那是引擎/星图页
   *   原本就有的组件，位置在星图右下角，样式与星图一体）。
   *   所以 setInfo / flash 不再往宿主 DOM 写任何东西 —— 保留空实现，
   *   只是为了不改动下面几十处调用点（它们传的数据仍被 sky:selection 用去说话/定位）。 */
  let current = null;

  function setInfo (d) {
    /* 只记状态，不渲染。星图自己的 #info-card 负责显示。 */
    current = d || null;
  }

  /** 轻提示：这一版没有文字条，所以只写日志；需要让用户看见的反馈
   *  （比如搜索没找到）改由搜索框自己的状态表现。 */
  function flash (msg) {
    if (window.AppLog) AppLog.info('lite', String(msg));
  }

  /* =================================================================
   * 二、定位
   * =============================================================== */
  function goTo (name, kind) {
    name = String(name || '').trim();
    if (!name) return;

    /* RA/DEC 数字对（搜索框也能直接输坐标） */
    const m = name.match(/^([0-9]+(?:\.[0-9]+)?)\s*h?\s*[,， ]\s*(-?[0-9]+(?:\.[0-9]+)?)\s*°?$/);
    if (m) {
      const ra = parseFloat(m[1]), dec = parseFloat(m[2]);
      SkyCtl.gotoRaDec(ra, dec);
      setInfo({ displayName: 'RA ' + ra + 'h / DEC ' + dec + '°' }, true);
      return;
    }

    let done = null;
    /* 三段式显示名（"天狼星-天狼-Sirius"）整串直接丢给 gotoName 会失败 ——
     * 星表里存的是中文俗名「天狼星」，整串匹配不上。
     * 所以逐段再试（实测：点搜索结果「天狼星-天狼-Sirius」曾报"没有找到"）。 */
    const cands = [name];
    String(name).split('-').forEach(function (seg) {
      seg = seg.trim();
      if (seg && cands.indexOf(seg) < 0) cands.push(seg);
    });

    for (let i = 0; i < cands.length && !done; i++) {
      const c = cands[i];
      if (kind === 'solar' || isSolarName(c)) {
        try { if (SkyCtl.gotoObject(c)) done = { name: c, kind: 'solar' }; } catch (e) {}
      }
      if (!done) { try { done = SkyCtl.gotoName(c); } catch (e) {} }
    }

    if (!done) {
      flash('没有找到「' + name + '」—— 试试亮星名（天狼星）、星官（北斗七星）或行星（木星）');
      return;
    }

    /* ★ 定位成功后必须自己补资料：gotoName/gotoObject 只移动视野，
     *   **不会**产生 selection 回传（回传只在用户点选或引擎选中变化时发）——
     *   所以这里如果只等事件，资料条会永远停在"正在定位…"（实测过）。 */
    showResolved(done);
  }

  /** 把一次成功的定位结果落到资料条上（用 starFacts 补星官/宿/星座）。 */
  function showResolved (done) {
    const nm = done.name || '';
    let facts = null;
    try { facts = (window.SkyCtl && SkyCtl.starFacts && nm) ? SkyCtl.starFacts(nm) : null; } catch (e) {}
    if (facts) {
      setInfo(Object.assign({}, facts, {
        displayName: facts.displayName || nm,
        kind: facts.kind || done.kind
      }));
    } else {
      setInfo({ displayName: nm, kind: done.kind });
    }
  }

  /* =================================================================
   * 三、搜索
   * =============================================================== */
  function buildSearch () {
    const input = $('searchInput'); if (!input) return;
    const box = $('searchSuggest');

    let items = [], sel = -1, timer = null;

    function hide () { box.classList.add('hidden'); box.innerHTML = ''; items = []; sel = -1; }

    function collect (q) {
      const out = [];
      const api = skyApi();

      /* ① 行星优先：星表里有「太阳守」「月」等同名恒星，不先认就会抢走 */
      try {
        const solar = (window.SkyCtl && SkyCtl.visibleSolar) ? (SkyCtl.visibleSolar(-90) || []) : [];
        solar.forEach(function (s) {
          const zh = s.zh || '';
          if (!zh) return;
          if (zh.indexOf(q) >= 0) out.push({ q: zh, kind: 'solar', label: zh, meta: '行星' });
        });
      } catch (e) { /* 引擎未就绪 */ }

      /* ② 恒星：问 iframe 的 search（返回三段式显示名） */
      if (api && api.search) {
        try {
          (api.search(q) || []).forEach(function (n) {
            if (out.some(function (o) { return o.label === n; })) return;
            out.push({ q: n, kind: 'auto', label: n, meta: '恒星' });
          });
        } catch (e) { /* ignore */ }
      }

      /* ③ 星官 / 宿 / 垣 / 象 / 民间星群（北斗七星、夏季大三角…）：
       *   search() 只查恒星表（实测搜不到「北斗七星」），
       *   groupInfo() 只认 xgHier 那 315 组、认不出手写的民间星群，
       *   而 gotoName() 是"边查边定位"——搜索框每敲一个字星图就会跳，副作用太大。
       *   所以用 groupNameList() 取全表，自己按"包含"匹配（纯查询，不动视野）。 */
      try {
        const groups = (api && api.groupNameList) ? api.groupNameList() : [];
        groups.forEach(function (g) {
          if (g.indexOf(q) < 0) return;                    // 名字里含输入串
          if (out.some(function (o) { return o.label === g; })) return;
          out.push({ q: g, kind: 'auto', label: g, meta: '星官 / 星群' });
        });
      } catch (e) { /* ignore */ }

      /* ④ 西方星座：constellationNames 是 88 星座中文名（含别名）的纯查询列表 */
      if (!out.some(function (o) { return o.label === q; })) {
        try {
          const names = (api && api.constellationNames) ? api.constellationNames() : [];
          if (names.indexOf(q) >= 0) out.push({ q: q, kind: 'auto', label: q, meta: '星座' });
        } catch (e) { /* ignore */ }
      }
      return out.slice(0, 20);
    }

    function render (list) {
      items = list; sel = -1;
      box.innerHTML = '';
      if (!list.length) {
        const d = document.createElement('div');
        d.className = 's-item';
        d.innerHTML = '<span class="s-name muted">没有找到匹配的天体</span>';
        box.appendChild(d);
        box.classList.remove('hidden');
        return;
      }
      list.forEach(function (it, i) {
        const el = document.createElement('div');
        el.className = 's-item';
        el.dataset.i = String(i);
        const n = document.createElement('span'); n.className = 's-name'; n.textContent = it.label;
        const mth = document.createElement('span'); mth.className = 's-meta'; mth.textContent = it.meta || '';
        el.appendChild(n); el.appendChild(mth);
        /* mousedown 而不是 click：blur 会先触发，click 就丢了 */
        el.addEventListener('mousedown', function (ev) { ev.preventDefault(); pick(it); });
        box.appendChild(el);
      });
      box.classList.remove('hidden');
    }

    function pick (it) {
      hide(); input.value = ''; input.blur();
      goTo(it.q, it.kind);
    }

    function highlight () {
      Array.prototype.forEach.call(box.children, function (c, i) {
        c.classList.toggle('on', i === sel);
      });
    }

    input.addEventListener('input', function () {
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q) { hide(); return; }
      timer = setTimeout(function () { render(collect(q)); }, 110);
    });

    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { hide(); input.blur(); return; }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        if (!items.length) return;
        ev.preventDefault();
        sel += (ev.key === 'ArrowDown' ? 1 : -1);
        if (sel < 0) sel = items.length - 1;
        if (sel >= items.length) sel = 0;
        highlight();
        return;
      }
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (sel >= 0 && items[sel]) pick(items[sel]);
        else if (items.length) pick(items[0]);
        else if (input.value.trim()) { const v = input.value.trim(); hide(); input.value = ''; goTo(v); }
      }
    });
    input.addEventListener('blur', function () { setTimeout(hide, 160); });

    $('searchGo').addEventListener('click', function () {
      const q = input.value.trim();
      if (!q) { input.focus(); return; }
      if (items.length && sel >= 0) pick(items[sel]);
      else if (items.length) pick(items[0]);
      else { hide(); input.value = ''; goTo(q); }
    });
  }

  /* =================================================================
   * 四、观测地
   * =============================================================== */
  function applyLoc (lat, lng, label) {
    lat = Number(lat); lng = Number(lng);
    if (!isFinite(lat) || !isFinite(lng)) return false;
    try { SkyCtl.setLocation(lat, lng); } catch (e) { /* 引擎未就绪，就绪后会按 Store 重下 */ }
    const chip = $('locChip');
    if (chip) {
      chip.textContent = (label || '观测地') + ' ' + lat.toFixed(2) + '°, ' + lng.toFixed(2) + '°';
      chip.classList.add('ok');
    }
    if (window.AppLog) AppLog.info('lite', '观测地 → ' + (label || '') + ' ' +
      lat.toFixed(4) + ',' + lng.toFixed(4));
    return true;
  }

  function currentLoc () {
    const s = Store.getSettings();
    return (s.lat != null && s.lng != null) ? { lat: s.lat, lng: s.lng } : null;
  }

  function locate () {
    const saved = currentLoc();
    if (saved) { applyLoc(saved.lat, saved.lng, '设置'); return; }

    if (!navigator.geolocation) { applyLoc(LENGHU.lat, LENGHU.lng, LENGHU.label); return; }
    navigator.geolocation.getCurrentPosition(
      function (p) { applyLoc(p.coords.latitude, p.coords.longitude, '当前位置'); },
      function (e) {
        if (window.AppLog) AppLog.warn('lite', '系统定位不可用：' + ((e && e.message) || '被拒绝'));
        applyLoc(LENGHU.lat, LENGHU.lng, LENGHU.label);
        flash('未能获取系统定位，已使用「冷湖观测基地」；可在设置里手动填经纬度');
      },
      { timeout: 8000, maximumAge: 600000, enableHighAccuracy: false }
    );
  }

  /* =================================================================
   * 五、设置抽屉
   * =============================================================== */
  const VIEW_KEYS = [
    ['svLandscape', 'skyLandscape'],
    ['svAtmosphere', 'skyAtmosphere'],
    ['svConLines', 'skyConLines'],
    ['svConLabels', 'skyConLabels'],
    ['svConImages', 'skyConImages'],
    ['svConBounds', 'skyConBounds']
  ];

  /* ---------- 地面样式（2026-11-27）----------
   * 「地面」不只是一个开关：关掉是纯星空，开着可以是**戈壁地形**（lenghu，
   * 默认；CC0 示意素材，天空已做透明）或**深色地平线**（zero，最干净）。
   *
   * ★ 2026-11-28：夜间发黑已在**引擎侧**根治（landscape.c 的
   *   get_global_brightness 加了 0.55 夜间下限），所以这里回到单份数据
   *   `lenghu`，不再需要 `lenghu-night` 那种"数据侧预提亮"的补丁。
   *   （预提亮的做法会把天空和过曝一起带上去，属于打补丁盖根因。） */
  const GROUND_DEFAULT = 'lenghu';
  const GROUND_REAL = 'lenghu';

  function groundStyle () {
    const s = (window.Store && Store.getSettings) ? Store.getSettings() : {};
    /* ★ 2026-12-09 用户定案：默认就是戈壁地形；只有用户显式选过「深色地平线」
     *   才用 zero。旧版本存下的 skyGroundStyle 缺失时也回到戈壁。 */
    return s.skyGroundStyle === 'zero' ? 'zero' : GROUND_REAL;
  }

  /** 把地面样式下发给星图。只在「地面」开关开着时生效。
   *  ★ 直调 iframe 的 SkyView.setLandscape（同源可用），不走 postMessage：
   *    postMessage 那条路还得在 skyview.js 的消息分发器里加分支，
   *    而 lite 本来就是同源直调为主（见 skyApi() 的做法）。 */
  function applyGround () {
    const s = (window.Store && Store.getSettings) ? Store.getSettings() : {};
    const on = (s.skyLandscape === undefined || s.skyLandscape === null) ? true : !!s.skyLandscape;
    const key = on ? groundStyle() : 'zero';
    const api = skyApi();
    if (api && api.setLandscape) {
      try { api.setLandscape(key); return; } catch (e) { /* 引擎未就绪 */ }
    }
    try {
      const f = $('skyFrame');
      if (f && f.contentWindow && f.contentWindow.SkyView && f.contentWindow.SkyView.setLandscape) {
        f.contentWindow.SkyView.setLandscape(key);
      }
    } catch (e) { /* 引擎未就绪：就绪后会重放 */ }
  }

  let drawerPage = null;

  function openDrawer () {
    $('drawer').classList.remove('hidden');
    showMenu();
    syncDrawer();
    Bus.emit('drawer:open');
  }
  function closeDrawer () { $('drawer').classList.add('hidden'); }

  function showMenu () {
    drawerPage = null;
    $('setMenu').classList.remove('hidden');
    document.querySelectorAll('.set-page').forEach(function (p) { p.classList.add('hidden'); });
    $('drawerBack').classList.add('hidden');
    $('drawerTitle').textContent = '设置';
  }

  function goPage (name) {
    const map = { loc: '观测地', sky: '星图显示', about: '关于' };
    if (!map[name]) return;
    drawerPage = name;
    $('setMenu').classList.add('hidden');
    document.querySelectorAll('.set-page').forEach(function (p) { p.classList.add('hidden'); });
    const pg = $('page' + name.charAt(0).toUpperCase() + name.slice(1));
    if (pg) pg.classList.remove('hidden');
    $('drawerBack').classList.remove('hidden');
    $('drawerTitle').textContent = map[name];
    syncDrawer();
  }

  /** 把 Store 的当前值刷进抽屉（单一真相：永远从 Store 回填） */
  function syncDrawer () {
    const s = Store.getSettings();

    /* 一级菜单摘要 */
    const loc = (s.lat != null && s.lng != null)
      ? Number(s.lat).toFixed(2) + '°, ' + Number(s.lng).toFixed(2) + '°'
      : '自动（系统定位 / 冷湖）';
    const sl = $('sumLoc'); if (sl) sl.textContent = loc;

    const culture = s.skyCulture === 'western' ? '西方星座' : '中国星官';
    const lines = s.skyConLines ? '连线' : '';
    const ss = $('sumSky'); if (ss) ss.textContent = culture + (lines ? ' · ' + lines : '');

    const ab = $('sumAbout'); if (ab) ab.textContent = '1.0';

    /* 观测地输入框 */
    const lat = $('setLat'), lng = $('setLng');
    if (lat) lat.value = (s.lat != null) ? String(s.lat) : '';
    if (lng) lng.value = (s.lng != null) ? String(s.lng) : '';

    /* 六个开关：缺失时用 VIEW_FALLBACK 回填，不能直接 !!s[key]
     * （否则首次运行时键不存在 → 界面全未勾选，但引擎按自己的默认值渲染，
     *   出现"界面说关了、画面却开着"的不一致） */
    VIEW_KEYS.forEach(function (pair) {
      const el = $(pair[0]);
      if (!el) return;
      const v = (s[pair[1]] === undefined || s[pair[1]] === null)
        ? VIEW_FALLBACK[pair[1]] : !!s[pair[1]];
      el.checked = !!v;
    });

    /* 资料卡开关（默认开，缺失时按开回填） */
    const ic = $('svInfoCard');
    if (ic) ic.checked = cardOn();

    /* 星座体系 */
    const seg = $('cultureSeg');
    if (seg) {
      const cur = s.skyCulture === 'western' ? 'western' : 'chinese';
      seg.querySelectorAll('.seg-btn').forEach(function (b) {
        b.classList.toggle('on', b.dataset.culture === cur);
      });
      const st = $('skyCultureState');
      if (st) st.textContent = '当前：' + (cur === 'western' ? '西方星座（88 星座）' : '中国星官（三垣二十八宿）');
    }

    /* 地面样式高亮 + 地面关掉时整块置灰（避免"点了没反应"） */
    const gseg = $('groundSeg');
    if (gseg) {
      const gcur = groundStyle();
      gseg.querySelectorAll('.seg-btn').forEach(function (b) {
        b.classList.toggle('on', b.dataset.ground === gcur);
      });
      const on = (s.skyLandscape === undefined || s.skyLandscape === null) ? true : !!s.skyLandscape;
      const pickBox = $('groundPick');
      if (pickBox) {
        pickBox.style.opacity = on ? '' : '.45';
        pickBox.style.pointerEvents = on ? '' : 'none';
      }
    }
  }

  function bindDrawer () {
    $('settingsBtn').onclick = openDrawer;
    $('drawerClose').onclick = closeDrawer;
    $('drawerMask').onclick = closeDrawer;
    $('drawerBack').onclick = showMenu;
    document.querySelectorAll('.set-item').forEach(function (b) {
      b.onclick = function () { goPage(b.dataset.page); };
    });

    /* 观测地保存 */
    $('saveLoc').onclick = function () {
      const la = parseFloat($('setLat').value), ln = parseFloat($('setLng').value);
      if (!isFinite(la) || !isFinite(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) {
        flash('经纬度不合法：纬度 -90~90，经度 -180~180');
        return;
      }
      Store.saveSettings({ lat: la, lng: ln });
      applyLoc(la, ln, '设置');
      showMenu();
    };
    $('useLenghu').onclick = function () {
      Store.saveSettings({ lat: LENGHU.lat, lng: LENGHU.lng });
      applyLoc(LENGHU.lat, LENGHU.lng, LENGHU.label);
      syncDrawer();
      showMenu();
    };
    $('useGps').onclick = function () {
      /* 清掉手填值 ⇒ 交回系统定位 */
      Store.saveSettings({ lat: null, lng: null });
      syncDrawer();
      showMenu();
      locate();
    };

    /* 六个显示开关：即时保存 + 即时生效 */
    VIEW_KEYS.forEach(function (pair) {
      const el = $(pair[0]); if (!el) return;
      el.addEventListener('change', function () {
        const patch = {}; patch[pair[1]] = !!el.checked;
        Store.saveSettings(patch);
        applyView();
        syncDrawer();
      });
    });

    /* 资料卡开关：即时保存 + 即时生效（直接改 iframe 里那条规则的 disabled） */
    const ic = $('svInfoCard');
    if (ic) {
      ic.addEventListener('change', function () {
        Store.saveSettings({ skyInfoCard: !!ic.checked });
        applyCardStyle();
        flash(ic.checked ? '资料卡已打开' : '资料卡已隐藏（屏幕上只剩星空）');
      });
    }

    /* 地面样式：点一下即生效（只在「地面」开着时有意义） */
    const gseg = $('groundSeg');
    if (gseg) {
      gseg.addEventListener('click', function (ev) {
        const btn = ev.target.closest ? ev.target.closest('.seg-btn') : null;
        if (!btn) return;
        const key = btn.dataset.ground === 'lenghu' ? 'lenghu' : 'zero';
        Store.saveSettings({ skyGroundStyle: key });
        /* 选实景时自动把「地面」打开 —— 否则点了没有反应，看起来像坏了 */
        if (key === 'lenghu') {
          const sw = $('svLandscape');
          if (sw && !sw.checked) { sw.checked = true; Store.saveSettings({ skyLandscape: true }); }
        }
        applyView();
        syncDrawer();
        flash(key === 'lenghu' ? '地面已换成「戈壁示意」' : '地面已换成「深色地平线」');
      });
    }

    /* 星座体系：点一下即生效 */
    const seg = $('cultureSeg');
    if (seg) {
      seg.addEventListener('click', function (ev) {
        const btn = ev.target.closest ? ev.target.closest('.seg-btn') : null;
        if (!btn) return;
        const key = btn.dataset.culture === 'western' ? 'western' : 'chinese';
        Store.saveSettings({ skyCulture: key });
        const ok = SkyCtl.setSkyCulture ? SkyCtl.setSkyCulture(key) : null;
        syncDrawer();
        if (ok === false) flash('引擎没有接受这次切换，已保持原样');
      });
    }

    /* 关于：版本 + 数据来源 */
    const ver = $('aboutVer');
    if (ver) ver.textContent = '冷湖天文 · 观星版 1.0';
    const data = $('aboutData');
    if (data) {
      data.textContent =
        '星表与星座数据：Stellarium（GPL/AGPL，数据 CC BY-SA）\n' +
        '中国星官数据：Stellarium 中文星空文化（三垣二十八宿）\n' +
        '银河 / 深空影像：Stellarium 官方 HiPS（CC BY 4.0 / NASA PD）\n' +
        '行星纹理：NASA / 官方 surveys（CC BY 4.0）\n' +
        '渲染引擎：Stellarium Web Engine（AGPL v3）';
    }
  }

  /* 星图显示开关下发（含地面样式）
   * ★ 观星版必须**自己算一份完整的开关值**再下发，不能只依赖 SkyCtl.applyView：
   *   SkyCtl.applyView 读 Store，而 Store 里这几个键在首次运行是**缺失**的
   *   （DEFAULTS 在 skyctl 里，但 lite.js 的 syncDrawer 直接 !!s[key] 判空）。
   *   实测症状：界面显示"星座图/边界"未勾选，画面里却出现星座人物图 ——
   *   显示与行为不一致，观星时非常干扰。
   *   所以这里显式给出观星版的默认值（图/边界/连线关，名称开），
   *   用户改过就以 Store 为准。 */
  const VIEW_FALLBACK = {
    skyConLines: false, skyConLabels: true,
    skyConImages: false, skyConBounds: false,
    skyAtmosphere: false, skyLandscape: true
  };

  function viewState () {
    const s = (window.Store && Store.getSettings) ? Store.getSettings() : {};
    /* ★ 2026-12-09：宿主可用 ?lines=0/1 强制指定是否画星座连线。
     *   SmartLab 通过 root URL 传 lines=0，避免用户旧 localStorage 把连线又打开。 */
    const qLines = new URLSearchParams(location.search).get('lines');
    const pick = function (k) {
      if (k === 'skyConLines' && (qLines === '0' || qLines === '1')) return qLines === '1';
      return (s[k] === undefined || s[k] === null) ? VIEW_FALLBACK[k] : !!s[k];
    };
    return {
      landscape: pick('skyLandscape'),
      atmosphere: pick('skyAtmosphere'),
      lines: pick('skyConLines'),
      labels: pick('skyConLabels'),
      images: pick('skyConImages'),
      bounds: pick('skyConBounds')
    };
  }

  function applyView () {
    /* 先按我们算好的完整值直调星图（同源，确定生效） */
    const v = viewState();
    const api = skyApi();
    if (api && api.setView) {
      try { api.setView(v); } catch (e) { /* 未就绪：下面的重放会补 */ }
    } else {
      try {
        const f = $('skyFrame');
        if (f && f.contentWindow && f.contentWindow.SkyView && f.contentWindow.SkyView.setView) {
          f.contentWindow.SkyView.setView(v);
        }
      } catch (e) { /* ignore */ }
    }
    /* 再走一次 SkyCtl 的路径（它负责把值同步给 __viewOpts，供引擎首帧重放） */
    if (window.SkyCtl && SkyCtl.applyView) {
      try { SkyCtl.applyView(); } catch (e) { /* ignore */ }
    }
    applyGround();
    applyCardStyle();      // 资料卡显隐（设置里的开关）
  }

  /* =================================================================
   * 六、小工具（2026-11-28：只剩全屏，已挪到顶栏）
   * =============================================================== */
  function bindTools () {
    const fb = $('btnFull');
    if (fb) {
      fb.onclick = function () {
        const el = document.documentElement;
        const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
        if (!fsEl) {
          /* ★ 2026-12-09：IDE 内嵌浏览器（Electron）拒绝标准 requestFullscreen，
           *   且拒绝后 user activation 已丢失；Electron 里直接走 webkit 前缀。
           *   Android WebView / 桌面 Chrome 仍走标准 API。 */
          if (/Electron/i.test(navigator.userAgent) && el.webkitRequestFullscreen) {
            try { el.webkitRequestFullscreen(); return } catch (e) { /* 继续 */ }
          }
          if (el.requestFullscreen) {
            const p = el.requestFullscreen();
            if (p && p.catch) p.catch(function () { /* 保持原状 */ });
          } else if (el.webkitRequestFullscreen) {
            el.webkitRequestFullscreen();
          }
        } else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        } else if (document.exitFullscreen) {
          document.exitFullscreen();
        }
      };
      const sync = function () {
        fb.classList.toggle('on', !!(document.fullscreenElement || document.webkitFullscreenElement));
      };
      document.addEventListener('fullscreenchange', sync);
      document.addEventListener('webkitfullscreenchange', sync);
    }
  }

  /* =================================================================
   * 七、星图接线
   * =============================================================== */
  function onSkyReady () {
    if (skyReady) return;
    skyReady = true;
    /* ★ 关键：把 skyctl 的就绪态一并接管。
     *   观星版没有 ui.js/main.js，而 SkyCtl.ready 只由 iframe 的 postMessage('ready')
     *   或 pollReady 的 tryDirect 置位。iframe 若先于我们 ready，那条消息没人接，
     *   SkyCtl.ready 就永远 false ⇒ gotoName/gotoStar 全部返回 null
     *   （实测表现：星图正常渲染，但搜索任意星名都回"没有找到"）。
     *   adopt() 直接读 iframe 的 SkyView.ready 并 markReady。 */
    try { if (SkyCtl.adopt) SkyCtl.adopt(); } catch (e) { /* ignore */ }
    const tip = $('skyLoad');
    if (tip) { tip.style.opacity = '0'; setTimeout(function () { tip.style.display = 'none'; }, 420); }

    /* 文化体系：先按 Store 切一次（引擎默认可能是 chinese，但设置可能存的是 western） */
    const s = Store.getSettings();
    try { if (SkyCtl.setSkyCulture) SkyCtl.setSkyCulture(s.skyCulture || 'chinese'); } catch (e) {}
    applyView();
    /* 引擎首帧会把可见性重置回默认 ⇒ 稍后重放两次 */
    setTimeout(applyView, 1200);
    setTimeout(applyView, 4000);

    tidySkyFrame();
    setTimeout(tidySkyFrame, 1500);   // 引擎首帧后 iframe 可能重建部分节点
    /* 再多补两次：实测 iframe 的 <head> 有时晚于 ready 建立，
     * 第一次调 applyCardStyle 会因拿不到挂载点直接返回。 */
    setTimeout(applyCardStyle, 3500);
    setTimeout(applyCardStyle, 8000);

    locate();
    setInfo(null);
  }

  /* 星图回传选中天体 */
  Bus.on('sky:selection', function (d) {
    if (!d) return;
    const nm = d.displayName || d.name;
    /* selection 只带 name/ra/dec/mag/az/alt；星官·宿·星座等身份要靠 starFacts 补 */
    let facts = null;
    try { facts = SkyCtl.starFacts ? SkyCtl.starFacts(nm) : null; } catch (e) {}
    if (facts && facts.kind === 'star') {
      setInfo(Object.assign({}, facts, { displayName: facts.displayName || nm, alt: d.alt, az: d.az }));
    } else if (facts && facts.kind === 'solar') {
      setInfo(Object.assign({}, facts, { displayName: facts.displayName || nm }));
    } else {
      setInfo(d);
    }
  });

  Bus.on('sky:ready', onSkyReady);
  Bus.on('sky:loadfail', function () {
    const tip = $('skyLoad');
    if (tip) tip.textContent = '星图加载失败——请重启应用';
  });

  /* ★ 2026-11-28 定稿：资料改由**星图自带的信息卡**显示，宿主不再有底部栏。
   *
   * 之前的做法是"藏掉星图信息卡 + 在宿主底部另起一条资料栏"，问题：
   *   ① 两处显示同一份东西，改一处忘一处；
   *   ② 底部那条把星图挤矮了；
   *   ③ 照片得跨 iframe 搬来搬去，很绕。
   * 现在：星图信息卡（右下角，星名/星等/坐标/照片，与星图一体）保持原样，
   * 宿主这边一个文字条都不留 —— 界面上只剩星图。
   *
   * 这里只做两件事：
   *   · 把卡上的「对准」按钮藏起来（那是驱动云台的语义，这一版没有云台）；
   *   · 把 FOV 角标与方位字母调淡，不抢星空。 */
  function tidySkyFrame () {
    if (!frame) return;
    let doc;
    try { doc = frame.contentWindow.document; } catch (e) { return; }
    if (!doc) return;
    applyCardStyle();
  }

  /** 资料卡显隐（设置里可开关，实时生效）。
   *  ★ 用一条**固定的** style 规则，只改它的 disabled 状态 ——
   *    这样切换时不必反复插入/删除 <style>，也不会和 iframe 自身的样式打架。 */
  function applyCardStyle () {
    let doc;
    try { doc = frame.contentWindow.document; } catch (e) { return; }
    if (!doc) return;
    /* ★ head 可能还没建立（引擎首次插入样式时实测遇到过 head 为 null），
     *   回落到 documentElement —— 两者都拿不到才放弃本次（下次重放会补）。 */
    const host = doc.head || doc.documentElement;
    if (!host) return;
    const on = cardOn();

    /* 一条规则：藏「对准」按钮（无云台）、调淡 FOV 与方位字母 */
    let base = doc.getElementById('lite-chrome');
    if (!base) {
      base = doc.createElement('style');
      base.id = 'lite-chrome';
      base.textContent =
        '#info-card .card-actions,#info-card #info-goto,#info-card button{display:none!important}' +
        '#cardinals,#cardinal-labels{opacity:.30}';
      try { host.appendChild(base); } catch (e) { return; }
    }
    /* 独立的开关规则：隐藏/显示信息卡与 FOV 角标
     * 用 textContent 直接改写内容（比 style.disabled 更保险：后者不是所有内核都支持）。 */
    let hide = doc.getElementById('lite-hide-card');
    if (!hide) {
      hide = doc.createElement('style');
      hide.id = 'lite-hide-card';
      try { host.appendChild(hide); } catch (e) { return; }
    }
    hide.textContent = on ? '' : '#info-card{display:none!important}#hud{display:none!important}';
  }
  /* 星空文化切换失败：必须在界面上可见，否则"选了没变化"无从排查 */
  Bus.on('ble:fw', function (m) {
    if (m && /文化|星官|星座/.test(m)) flash(String(m));
  });

  /* =================================================================
   * 八、启动
   * =============================================================== */
  function boot () {
    buildSearch();
    bindDrawer();
    bindTools();
    setInfo(null);
    /* 一开始就把设置项按当前状态回填（否则在打开抽屉之前，
     * 复选框全是浏览器默认的"未勾选"，与真实状态不符） */
    syncDrawer();

    /* 星图可能已经就绪（缓存命中，ready 早于我们的订阅） */
    const api = skyApi();
    if (api) onSkyReady();
    else {
      /* 兜底轮询：postMessage 的 ready 有时早于本文件执行 */
      let tries = 0;
      const t = setInterval(function () {
        tries++;
        if (skyApi()) { clearInterval(t); onSkyReady(); }
        else if (tries > 60) {
          clearInterval(t);
          const tip = $('skyLoad');
          if (tip) tip.textContent = '星图加载较慢…若长时间无画面，请重启应用';
        }
      }, 500);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* 自检入口 */
  window.LiteMode = {
    setInfo: setInfo, goTo: goTo, applyLoc: applyLoc,
    get current () { return current; },
    get ready () { return skyReady; }
  };
})();

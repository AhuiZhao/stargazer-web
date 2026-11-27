/* =====================================================================
 * skyview-opts.js · 「设置 → 星图显示」的接线（2026-11-09）
 * ---------------------------------------------------------------------
 * 用户要求：① 要有地面开关 ② 星座切换与开关要显眼
 *
 * 做法：不新造存储/通道，复用三样既有机制 ✓
 *   · 存储：Store.getSettings / saveSettings
 *           键：skyLandscape / skyAtmosphere / skyConLines / skyConLabels /
 *               skyConImages / skyConBounds（默认全 false ⇒ 与改造前行为一致 ✓）
 *   · 切换：SkyCtl.setSkyCulture（改引擎指针，即时生效，不重载星图 ✓）
 *   · 开关：SkyCtl.setView → 引擎 landscapes.visible / atmosphere.visible /
 *           constellations.{lines,labels,images,bounds}_visible
 *
 * ★ 不在自己这儿缓存状态：UI 永远从 Store 回填 ✓（避免两处真相 ✓）
 * ===================================================================== */
(function () {
  const $ = id => document.getElementById(id);

  /* 复选框 id ↔ 设置键（顺序即界面顺序 ✓） */
  const KEYS = [
    ['svLandscape', 'skyLandscape'],
    ['svAtmosphere', 'skyAtmosphere'],
    ['svConLines', 'skyConLines'],
    ['svConLabels', 'skyConLabels'],
    ['svConImages', 'skyConImages'],
    ['svConBounds', 'skyConBounds']
  ];

  function settings () {
    return (window.Store && Store.getSettings) ? Store.getSettings() : {};
  }

  /** 用户动手改了任一开关 → 立刻把设置版本落盘（迁移才算真正结束）。
   *  否则迁移逻辑会在下次读设置时把「地面」再扳回默认值。 */
  function markMigrated () {
    if (window.Store && Store.saveSettings) Store.saveSettings({});
  }

  /* 与 SkyCtl.VIEW_DEFAULTS 保持一致：引擎默认全关，这里给出本项目实际生效的默认值，
   * 否则界面会显示"全未勾选"而星图其实开着（或反过来）。 */
  const DEFAULTS = {
    skyLandscape: true, skyAtmosphere: false,
    skyConLines: true, skyConLabels: true,
    skyConImages: false, skyConBounds: false
  };

  /** 把设置刷到 UI（启动 / 打开抽屉时调用）✓ */
  function syncUI () {
    const s = settings();
    KEYS.forEach(function (pair) {
      const el = $(pair[0]);
      if (el) {
        const v = (s[pair[1]] === undefined || s[pair[1]] === null) ? DEFAULTS[pair[1]] : s[pair[1]];
        el.checked = !!v;
      }
    });
    const cur = (s.skyCulture === 'western') ? 'western' : 'chinese';
    const seg = $('cultureSeg');
    if (seg) {
      const btns = seg.querySelectorAll('.seg-btn');
      for (let i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('on', btns[i].dataset.culture === cur);
      }
    }
  }

  /** 把整组开关下发给星图 ✓ */
  function applyAll () {
    if (!window.SkyCtl || !SkyCtl.applyView) return;
    try { SkyCtl.applyView(); } catch (e) { /* 引擎未就绪：由 postMessage 路径兜底 ✓ */ }
  }

  function init () {
    /* ---- 六个开关：即时保存 + 即时生效 ---- */
    KEYS.forEach(function (pair) {
      const el = $(pair[0]);
      if (!el) return;
      el.addEventListener('change', function () {
        const patch = {};
        patch[pair[1]] = !!el.checked;
        if (window.Store && Store.saveSettings) Store.saveSettings(patch);
        markMigrated();
        applyAll();
        if (window.AppLog) AppLog.info('sky', '星图显示：' + pair[1] + ' = ' + (el.checked ? 1 : 0));
      });
    });

    /* ---- 星座体系：点一下即生效（不用保存）---- */
    const seg = $('cultureSeg');
    if (seg) {
      seg.addEventListener('click', function (ev) {
        const btn = ev.target.closest ? ev.target.closest('.seg-btn') : null;
        if (!btn) return;
        const key = (btn.dataset.culture === 'western') ? 'western' : 'chinese';
        if (window.Store && Store.saveSettings) Store.saveSettings({ skyCulture: key });
        const applied = (window.SkyCtl && SkyCtl.setSkyCulture) ? SkyCtl.setSkyCulture(key) : null;
        syncUI();
        const name = (key === 'western') ? '西方星座（88 星座）' : '中国星官（三垣二十八宿）';
        if (window.UI && UI.chat) {
          UI.chat('sys', '星座体系已切到「' + name + '」' +
            (applied === false ? '（引擎没接受，已保持原样）' : ''));
        }
        if (window.AppLog) AppLog.info('sky', '星座体系切换 → ' + key);
      });
    }

    syncUI();
    applyAll();
    /* 引擎首帧流程会把 visible 重置回默认 ⇒ 稍后重放一次 ✓ */
    setTimeout(applyAll, 3000);
    setTimeout(function () { syncUI(); applyAll(); }, 6000);
    if (window.Bus && Bus.on) Bus.on('drawer:open', syncUI);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.SkyviewOpts = { syncUI: syncUI, applyAll: applyAll };
})();

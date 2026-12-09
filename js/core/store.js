/* =====================================================================
 * Store · 本机持久化（core 层，零依赖）
 * ---------------------------------------------------------------------
 * 密钥 / 观测地 / 校准参数 / 偏好。当前用 localStorage；
 * 上 Capacitor 壳后可换 Preferences 插件（接口不变：get/set/del，值一律 JSON）。
 * 所有 key 统一带 'stargazer:' 前缀。
 * ===================================================================== */
window.Store = (function () {
  'use strict';
  const PREFIX = 'stargazer:';

  function get (key, fallback) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function set (key, val) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(val)); } catch (e) { /* 存储满/隐私模式：静默 */ }
  }
  function del (key) {
    try { localStorage.removeItem(PREFIX + key); } catch (e) { /* ignore */ }
  }

  /* ---------- 便捷访问：settings 对象 ---------- */
  const DEFAULTS = {
    llmBase: '', llmKey: '', llmModel: '',       // AI（只走 DeepSeek，一个 key）
    mimoKey: '', mimoModel: '', mimoVoice: '',   // 语音朗读（MiMo）
    mimoSpeed: 'normal',                         // 朗读语速 slow|normal|fast（MiMo 无语速参数，靠指令）
    mimoPron: 'hint',                            // 读音纠正 hint|replace|off（MiMo 无多音字机制）
    tcSecretId: '', tcSecretKey: '',             // 语音识别（腾讯一句话识别）
    lat: null, lng: null,
    /* 星空文化：'chinese' 中国星官（默认，贴合冷湖天文台定位）| 'western' 88 星座。
     * 由设置页写入，星图 iframe 按它决定加载哪套 skycultures 数据。 */
    skyCulture: 'chinese',
  /* 星图显示开关（2026-11-11 补默认值）：
   * ★ 此前这六个键**没有任何默认值**，applyView 取到 undefined 再 `!!` 就变成
   *   false 下发，把引擎的星座连线与星名一起关掉 —— 真机上表现为
   *   "中文星名没了 / 星座连线没了"，而且重装或清数据后必现。
   *   引擎侧 constellations.c:985-988 默认也是 false，所以这里必须显式给 true。 */
  /* 地面默认**开**（2026-11-12 用户要求「加上地面」）：用零地平线，只在地平线
   * 以下铺深色，不遮挡星空；要实拍全景去设置里换 guereins。 */
  skyLandscape: true, skyAtmosphere: false,
  /* ★ 2026-12-09 用户定案：默认不画星座连线，星名保留。 */
  skyConLines: false, skyConLabels: true,
  skyConImages: false, skyConBounds: false,
    /* 点星即讲（2026-10-10）：在星图上点一颗星，助手用**本地资料**讲一句
     *（不调模型、不联网）。顶栏那个开关控制它；默认开。
     * clickTellTold：只在第一次自动播报时说明一次规则（免得用户以为"它怎么自己说话"）。 */
    clickTell: true,
    clickTellTold: false
  };
  /* ★ 设置版本（2026-11-12）：localStorage 里的旧值会**盖住** DEFAULTS，
   *   所以把「地面」默认改成开之后，老安装仍是 false —— 而那个 false 是
   *   上一版默认值写进去的，不是用户选的。v1 无版本号 ⇒ 迁移一次；
   *   用户之后主动关掉会带 v2 存盘，不再迁移。 */
  const SETTINGS_VERSION = 4;
  function getSettings () {
    const raw = get('settings', {});
    const s = Object.assign({}, DEFAULTS, raw);
    if (!raw || !raw.settingsVersion || raw.settingsVersion < SETTINGS_VERSION) {
      /* 迁移只做一次并落盘：否则每次读都会把用户后来手动关掉的开关又扳回去。
       * v3：默认改为不画星座连线。
       * v4：默认地面改为「戈壁地形」（旧版默认 zero 会盖住新默认）。 */
      s.skyLandscape = DEFAULTS.skyLandscape;
      s.skyConLines = DEFAULTS.skyConLines;
      s.skyGroundStyle = 'lenghu';
      s.settingsVersion = SETTINGS_VERSION;
      set('settings', s);
    }
    return s;
  }
  function saveSettings (patch) {
    const s = Object.assign(getSettings(), patch, { settingsVersion: SETTINGS_VERSION });
    set('settings', s);
    return s;
  }

  return { get, set, del, getSettings, saveSettings };
})();

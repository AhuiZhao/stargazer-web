/* =====================================================================
 * SkyTime · 观测时段与天光环境（core 层，零依赖）
 * ---------------------------------------------------------------------
 * 太阳高度角：NOAA 低精度算法（误差 < 0.1°，昼夜判定绰绰有余）
 * 月相月龄：会合周期推算（误差 < 0.5 天，业余观测级足够）
 * 时段判定（天文标准）：
 *   太阳高度 > -6°        白天/民用晨昏影 —— 恒星不可见
 *   -18° ~ -6°            天文晨昏影     —— 亮星渐现，深空需等待
 *   < -18°                天文黑夜       —— 最佳观测窗口
 * 用途：AI 对话环境注入（防"白天说月光亮"式幻觉）/ 状态栏时段显示 /
 *       白天指星提示。M3 引入 astronomy-engine 后可替换为高精度实现。
 * ===================================================================== */
window.SkyTime = (function () {
  'use strict';

  const SYNODIC = 29.530588853;         // 朔望月（天）
  const NEW_MOON_JD = 2451550.26;       // 基准新月：2000-01-06 18:14 UTC

  function jd (date) { return date.getTime() / 86400000 + 2440587.5; }
  function rad (d) { return d * Math.PI / 180; }
  function deg (r) { return r * 180 / Math.PI; }
  function norm360 (d) { d = d % 360; return d < 0 ? d + 360 : d; }

  /* ---------- 太阳赤经赤纬（度） ---------- */
  function sunRaDec (date) {
    const n = jd(date) - 2451545.0;                       // J2000 起儒略日数
    const L = norm360(280.460 + 0.9856474 * n);           // 平黄经
    const g = rad(norm360(357.528 + 0.9856003 * n));      // 平近点角
    const lambda = rad(L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g));
    const eps = rad(23.439 - 0.0000004 * n);              // 黄赤交角
    return {
      ra: norm360(deg(Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)))),
      dec: deg(Math.asin(Math.sin(eps) * Math.sin(lambda)))
    };
  }

  /* ---------- 太阳高度角（度）。lat/lng 度，date 默认现在 ---------- */
  function sunAlt (lat, lng, date) {
    date = date || new Date();
    const s = sunRaDec(date);
    const n = jd(date) - 2451545.0;
    const lst = norm360(280.46061837 + 360.98564736629 * n + (lng || 0)); // 恒星时
    const H = rad(lst - s.ra);                                            // 时角
    const phi = rad(lat || 0), d = rad(s.dec);
    return deg(Math.asin(Math.sin(phi) * Math.sin(d) + Math.cos(phi) * Math.cos(d) * Math.cos(H)));
  }

  /* ---------- 月龄 / 月相 / 月光强度 ---------- */
  function moon (date) {
    date = date || new Date();
    const age = ((jd(date) - NEW_MOON_JD) % SYNODIC + SYNODIC) % SYNODIC;
    const names = [
      [1.0, '朔（新月）'], [6.4, '娥眉月'], [8.4, '上弦月'], [13.8, '盈凸月'],
      [15.8, '望（满月）'], [21.1, '亏凸月'], [23.1, '下弦月'], [28.5, '残月'],
      [30, '朔（新月）']
    ];
    let name = '朔（新月）';
    for (const [lim, n] of names) { if (age < lim) { name = n; break; } }
    const illum = (1 - Math.cos(2 * Math.PI * age / SYNODIC)) / 2;   // 照明比 0-1
    let glow = '弱';
    if (illum > 0.7) glow = '强（深空观测大敌）';
    else if (illum > 0.35) glow = '中';
    return { age, name, illum, glow };
  }

  /* ---------- 观测时段判定 ---------- */
  function session (lat, lng, date) {
    date = date || new Date();
    const alt = sunAlt(lat, lng, date);
    const m = moon(date);
    let period, label;
    if (alt > -6) { period = 'day'; label = alt > 0 ? '白天' : '晨昏影'; }
    else if (alt > -18) { period = 'twilight'; label = '天文晨昏影'; }
    else { period = 'night'; label = '天文黑夜'; }
    return { sunAlt: alt, period, label, moon: m, time: date };
  }

  /* ---------- AI 环境上下文（注入 system，防时空幻觉） ---------- */
  function ctx (lat, lng) {
    const s = session(lat, lng);
    const t = s.time;
    const hh = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
    const env = '【当前观测环境】本地时间 ' + hh +
      '，太阳高度 ' + s.sunAlt.toFixed(0) + '°（' + s.label + '），月龄 ' + s.moon.age.toFixed(1) +
      ' 天（' + s.moon.name + '，月光影响：' + s.moon.glow + '）。';
    if (s.period === 'day') {
      return env + '★现在是白天：白天看不到恒星和深空天体（它们不在地平线上或天色太亮）。但太阳正在空中、是白天最亮最易观测的天体——观测太阳是白天的正解，但必须用专用太阳滤光镜/巴德膜，绝对禁止裸眼或普通望远镜直视。月亮白天淡、傍晚渐显；金星偶尔白天可见。';
    }
    if (s.period === 'twilight') {
      return env + '★现在在晨昏/傍晚：太阳正在地平线附近或刚落（若要观测太阳同样须滤光）。亮星刚显现，深空天体还需等天更黑。';
    }
    return env + '★现在是黑夜：适合观测，月光是主要变量' +
      (s.moon.illum > 0.7 ? '（当前满月前后，深空观测受影响大，建议优先行星/双星）' : '') + '。';
  }

  return { sunAlt, moon, session, ctx };
})();

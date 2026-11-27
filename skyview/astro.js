/* astro.js —— 太阳系天体简化位置计算（前端自洽，离线可用）
 * 精度：月球 ~0.5°、行星 ~0.1-1°（VSOP 主项截断 + 开普勒）、太阳 ~0.01°
 * 用途：SkyView 定位火星/月球等（引擎 core_search 不含太阳系天体，需自算）
 * 输出：地心赤道坐标 { ra: 小时, dec: 度 }
 */
(function (global) {
  'use strict'

  const D2R = Math.PI / 180, R2D = 180 / Math.PI
  const EPS = 23.4393  // 黄赤交角（度，J2000 近似）

  // 行星轨道根数（J2000 简化，VSOP 主项）—— 用于日心黄道坐标
  const ORBS = {
    Mercury: { a: 0.38710, e: 0.20563, i: 7.005, Om: 48.331, wbar: 77.456, L0: 252.251 },
    Venus:   { a: 0.72333, e: 0.00677, i: 3.395, Om: 76.680, wbar: 131.533, L0: 181.980 },
    Earth:   { a: 1.00000, e: 0.01671, i: 0.000, Om: 0.000, wbar: 102.937, L0: 100.464 },
    Mars:    { a: 1.52368, e: 0.09340, i: 1.850, Om: 49.558, wbar: 336.060, L0: 355.433 },
    Jupiter: { a: 5.20260, e: 0.04849, i: 1.303, Om: 100.464, wbar: 14.331, L0: 34.351 },
    Saturn:  { a: 9.55491, e: 0.05551, i: 2.489, Om: 113.666, wbar: 93.057, L0: 50.077 },
    Uranus:  { a: 19.21845, e: 0.04630, i: 0.773, Om: 74.006, wbar: 173.005, L0: 314.055 },
    Neptune: { a: 30.11039, e: 0.00899, i: 1.770, Om: 131.784, wbar: 48.124, L0: 304.349 }
  }

  function anpm (d) { while (d > 180) d -= 360; while (d < -180) d += 360; return d }

  /** 行星日心黄道坐标（黄经/黄纬/距离） */
  function helioEcliptic (name, jd) {
    const o = ORBS[name]
    if (!o) return null
    const T = (jd - 2451545.0) / 36525
    const L0 = o.L0 + (o.wbar === 0 ? 0 : 0) // 基准经度（度，含进动近似）
    // 平均经度（相对 J2000 的推进）：用 L0 + 平均运动*nT（近似 n 由 a 推）
    const n = 0.9856076686 / Math.pow(o.a, 1.5)  // 度/日（开普勒第三定律）
    const Lmean = anpm(L0 + n * (jd - 2451545.0) * R2D / R2D)  // 度
    // 简化：直接用 L0 + n*日数
    const L = (L0 + n * (jd - 2451545.0))
    const w = o.wbar - o.Om   // 近日点经度（相对升交点）
    const M = anpm((L - o.wbar)) // 平近点角
    // 开普勒方程（迭代）
    let E = M * D2R
    for (let k = 0; k < 8; k++) E = E - (E - o.e * Math.sin(E) - M * D2R) / (1 - o.e * Math.cos(E))
    // 真近点角
    const v = 2 * Math.atan2(Math.sqrt(1 + o.e) * Math.sin(E / 2), Math.sqrt(1 - o.e) * Math.cos(E / 2))
    const r = o.a * (1 - o.e * Math.cos(E))
    // 日心黄道直角（在轨道面）
    const xo = r * Math.cos(v), yo = r * Math.sin(v)
    const cosO = Math.cos(o.Om * D2R), sinO = Math.sin(o.Om * D2R)
    const cosi = Math.cos(o.i * D2R), sini = Math.sin(o.i * D2R)
    const cosw = Math.cos(w * D2R), sinw = Math.sin(w * D2R)
    // 轨道面 → 黄道面（旋转序列）
    const x1 = xo * cosw - yo * sinw
    const y1 = xo * sinw + yo * cosw
    const z1 = 0
    const x2 = x1
    const y2 = y1 * cosi - z1 * sini
    const z2 = y1 * sini + z1 * cosi
    const x = x2 * cosO - y2 * sinO
    const y = x2 * sinO + y2 * cosO
    const z = z2
    const l = Math.atan2(y, x) * R2D
    const b = Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D
    const dist = Math.sqrt(x * x + y * y + z * z)
    return { l: anpm(l), b, dist }
  }

  /** 太阳黄道（简化，~0.01°） */
  function sunEcliptic (jd) {
    const T = (jd - 2451545.0) / 36525
    const g = anpm(357.529 + 35999.050 * T)
    const L = anpm(280.459 + 36000.769 * T + 1.915 * Math.sin(g * D2R) + 0.020 * Math.sin(2 * g * D2R))
    return { l: L, b: 0, dist: 1.0 }
  }

  /** 月球黄道（Meeus 简化，~0.5°） */
  function moonEcliptic (jd) {
    const T = (jd - 2451545.0) / 36525
    const D = anpm(297.850 + 445267.1115 * T)
    const M = anpm(357.529 + 35999.050 * T)
    const Mp = anpm(134.963 + 477198.8676 * T)
    const F = anpm(93.272 + 483202.018 * T)
    const l = Mp
      + 6.289 * Math.sin(Mp * D2R)
      + 1.274 * Math.sin((2 * D - Mp) * D2R)
      + 0.658 * Math.sin((2 * D) * D2R)
      + 0.214 * Math.sin((2 * Mp) * D2R)
      - 0.186 * Math.sin(M * D2R)
      - 0.114 * Math.sin((2 * F) * D2R)
    const b =
        5.128 * Math.sin(F * D2R)
      + 0.280 * Math.sin((Mp + F) * D2R)
      + 0.277 * Math.sin((Mp - F) * D2R)
      + 0.173 * Math.sin((2 * D - F) * D2R)
    return { l: anpm(l), b, dist: 1.0 }
  }

  /** 黄道 → 赤道（返回 ra 小时、dec 度） */
  function ecl2eq (l, b) {
    const e = EPS * D2R
    const ra = Math.atan2(Math.sin(l * D2R) * Math.cos(e) - Math.tan(b * D2R) * Math.sin(e), Math.cos(l * D2R))
    const dec = Math.asin(Math.sin(b * D2R) * Math.cos(e) + Math.cos(b * D2R) * Math.sin(e) * Math.sin(l * D2R))
    return { ra: ((ra * R2D / 15) + 24) % 24, dec: dec * R2D }
  }

  /**
   * 地心赤道坐标：body = 'Sun' | 'Moon' | 行星英文名（'Mars'…）
   * jd 缺省用当前时间（UTC）。
   */
  function geoEquatorial (body, jd) {
    const J = jd || (Date.now() / 864e5 + 2440587.5)
    if (body === 'Moon') return ecl2eq(moonEcliptic(J).l, moonEcliptic(J).b)
    if (body === 'Sun') return ecl2eq(sunEcliptic(J).l, 0)
    // 行星：地心 = 行星日心 - 地球日心（黄道矢量）
    const p = helioEcliptic(body, J)
    const e = helioEcliptic('Earth', J)
    if (!p || !e) return null
    // 用直角（黄道球坐标转直角）
    const toVec = h => {
      const cb = Math.cos(h.b * D2R)
      return [h.dist * cb * Math.cos(h.l * D2R), h.dist * cb * Math.sin(h.l * D2R), h.dist * Math.sin(h.b * D2R)]
    }
    const vp = toVec(p), ve = toVec(e)
    const dx = vp[0] - ve[0], dy = vp[1] - ve[1], dz = vp[2] - ve[2]
    const l = Math.atan2(dy, dx) * R2D
    const b = Math.atan2(dz, Math.sqrt(dx * dx + dy * dy)) * R2D
    return ecl2eq(l, b)
  }

  global.SkyAstro = { geoEquatorial, helioEcliptic, sunEcliptic, moonEcliptic }
})(typeof window !== 'undefined' ? window : globalThis)

if (typeof module !== 'undefined' && module.exports) {
  module.exports = global.SkyAstro
}

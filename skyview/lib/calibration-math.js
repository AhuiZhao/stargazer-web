// 寻星笔 5 参数 Taki 模型校准数学库
// 设计文档：.doc/STAR_POINTER_CALIBRATION_DESIGN.md v2.0
// 模型：ΔAz = AN − IA·tan(alt)·sin(az) − IE·tan(alt)·cos(az) + χ·tan(alt)
//       ΔAlt = AW + IA·cos(az) − IE·sin(az)
// 参数：IA(东西倾) IE(南北倾) AN(Az零位) AW(Alt零位) χ(两轴不正交)

const DEG = Math.PI / 180

// ====== 矩阵运算（小规模，手写够用） ======

export function matT (A) {
  const rows = A.length, cols = A[0].length
  const R = Array.from({ length: cols }, () => new Array(rows))
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < cols; j++) R[j][i] = A[i][j]
  return R
}

export function matMul (A, B) {
  const m = A.length, n = B[0].length, k = B.length
  const R = Array.from({ length: m }, () => new Array(n).fill(0))
  for (let i = 0; i < m; i++)
    for (let j = 0; j < n; j++) {
      let s = 0
      for (let p = 0; p < k; p++) s += A[i][p] * B[p][j]
      R[i][j] = s
    }
  return R
}

// n×n 矩阵求逆（Gauss-Jordan，部分主元）
export function matInv (A) {
  const n = A.length
  const M = A.map((r, i) => {
    const row = new Array(2 * n).fill(0)
    for (let j = 0; j < n; j++) row[j] = r[j]
    row[n + i] = 1
    return row
  })
  for (let i = 0; i < n; i++) {
    let p = i
    for (let k = i + 1; k < n; k++)
      if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k
    if (p !== i) [M[i], M[p]] = [M[p], M[i]]
    const piv = M[i][i]
    if (Math.abs(piv) < 1e-12) return null
    for (let j = 0; j < 2 * n; j++) M[i][j] /= piv
    for (let k = 0; k < n; k++) {
      if (k === i) continue
      const f = M[k][i]
      for (let j = 0; j < 2 * n; j++) M[k][j] -= f * M[i][j]
    }
  }
  return M.map(r => r.slice(n))
}

// 解 A·x = b（高斯消元，部分主元）
export function solveLinear (A, b) {
  const n = b.length
  const M = A.map((r, i) => [...r, b[i]])
  for (let i = 0; i < n; i++) {
    let p = i
    for (let k = i + 1; k < n; k++)
      if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k
    if (p !== i) [M[i], M[p]] = [M[p], M[i]]
    const piv = M[i][i]
    if (Math.abs(piv) < 1e-12) return null
    for (let k = 0; k < n; k++) {
      if (k === i) continue
      const f = M[k][i] / piv
      for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]
    }
  }
  return M.map(r => {
    for (let j = 0; j < n; j++) if (Math.abs(r[j]) > 1e-12) return r[n] / r[j]
    return NaN
  })
}

// 条件数近似：||A||_inf · ||A^-1||_inf
export function condNumber (A) {
  const normA = Math.max(...A.map(r => r.reduce((s, x) => s + Math.abs(x), 0)))
  const inv = matInv(A)
  if (!inv) return Infinity
  const normInv = Math.max(...inv.map(r => r.reduce((s, x) => s + Math.abs(x), 0)))
  return normA * normInv
}

// ====== 5 参数 Taki 模型 ======

/**
 * 正向：天文坐标 + 参数 → 机械坐标（与天文同向）
 * @param {number} az 天文方位（度，北顺时针 0-360）
 * @param {number} alt 高度（度）
 * @param {Object} p {IA, IE, AN, AW, chi}（度）
 * @returns {{azMech:number, altMech:number}}
 */
export function forwardModel (az, alt, p) {
  const azR = az * DEG, altR = alt * DEG
  const t = Math.tan(altR), s = Math.sin(azR), c = Math.cos(azR)
  const dAz = p.AN - p.IA * t * s - p.IE * t * c + p.chi * t
  const dAlt = p.AW + p.IA * c - p.IE * s
  let azMech = (az + dAz) % 360
  if (azMech < 0) azMech += 360
  return { azMech, altMech: alt + dAlt }
}

/**
 * GOTO 反算：天文目标 → 云台编码器目标
 * @returns {{X:number, Y:number}} gimbalX（Az 反向）, gimbalY（含限幅）
 */
export function skyToGimbal (az, alt, p) {
  const { azMech, altMech } = forwardModel(az, alt, p)
  let Y = altMech
  if (Y < -20) Y = -20
  if (Y > 110) Y = 110
  return { X: -azMech, Y }
}

/**
 * 每颗星的残差（度，欧氏距离 az+alt）
 */
export function computeResiduals (stars, p) {
  return stars.map(s => {
    const { azMech: azModel, altMech: altModel } = forwardModel(s.az, s.alt, p)
    let azObs = (-s.X) % 360
    if (azObs < 0) azObs += 360
    let rAz = azObs - azModel
    while (rAz > 180) rAz -= 360
    while (rAz < -180) rAz += 360
    const rAlt = s.Y - altModel
    return Math.hypot(rAz, rAlt)
  })
}

/**
 * 单颗星的设计矩阵行 + 观测残差
 * 残差方程：
 *   Az_mech - az = AN - IA·t·s - IE·t·c + χ·t
 *   Alt_mech - alt = AW + IA·c - IE·s
 */
function starEquation (s) {
  const azR = s.az * DEG, altR = s.alt * DEG
  const t = Math.tan(altR), si = Math.sin(azR), ci = Math.cos(azR)
  let azMech = (-s.X) % 360
  if (azMech < 0) azMech += 360
  let dAz = azMech - s.az
  while (dAz > 180) dAz -= 360
  while (dAz < -180) dAz += 360
  return {
    rows: [
      [-t * si, -t * ci, 1, 0, t],  // Az 行
      [ci, -si, 0, 1, 0]             // Alt 行
    ],
    b: [dAz, s.Y - s.alt]
  }
}

/**
 * 最小二乘解算（不含野值剔除）
 * @param {Array} stars [{az, alt, X, Y}, ...]
 * @returns {{params, condNum}|null}
 */
export function solveLS (stars) {
  if (stars.length < 3) return null
  const rows = [], b = []
  for (const s of stars) {
    const eq = starEquation(s)
    rows.push(...eq.rows)
    b.push(...eq.b)
  }
  // A^T A · p = A^T b
  const n = 5
  const AtA = [], Atb = []
  for (let i = 0; i < n; i++) {
    AtA.push([])
    let v = 0
    for (let j = 0; j < n; j++) {
      let s = 0
      for (let k = 0; k < rows.length; k++) s += rows[k][i] * rows[k][j]
      AtA[i].push(s)
    }
    for (let k = 0; k < rows.length; k++) v += rows[k][i] * b[k]
    Atb.push(v)
  }
  const p = solveLinear(AtA, Atb)
  if (!p) return null
  return {
    params: { IA: p[0], IE: p[1], AN: p[2], AW: p[3], chi: p[4] },
    condNum: condNumber(AtA)
  }
}

/**
 * 参数标准误差：σ_p = sqrt(diag((A^T A)^-1) · σ²)
 */
export function paramStdErrors (stars, p) {
  const rows = [], b = []
  for (const s of stars) {
    const eq = starEquation(s)
    rows.push(...eq.rows); b.push(...eq.b)
  }
  const n = 5
  const AtA = []
  for (let i = 0; i < n; i++) {
    AtA.push([])
    for (let j = 0; j < n; j++) {
      let s = 0
      for (let k = 0; k < rows.length; k++) s += rows[k][i] * rows[k][j]
      AtA[i].push(s)
    }
  }
  const AtAInv = matInv(AtA)
  if (!AtAInv) return null
  const res = computeResiduals(stars, p)
  const sse = res.reduce((s, r) => s + r * r, 0)
  const dof = Math.max(1, 2 * stars.length - n)
  const sigma2 = sse / dof
  return [0, 1, 2, 3, 4].map(i => Math.sqrt(Math.abs(AtAInv[i][i]) * sigma2))
}

/**
 * 完整校准解算（含野值剔除迭代 + 显著性）
 * @param {Array} stars [{az, alt, X, Y}, ...]
 * @param {Object} opts {maxResidual=2.0, minStars=4}
 * @returns {Object|null} {params, usedStars, removedStars, residuals, condNum, stdErrors, quality, ...}
 */
export function solveCalibration (stars, opts = {}) {
  // 野值阈值：默认 1.0°（指星笔精度目标 1-2°，单星残差超 1° 视为可疑）
  // 0.1° 编码器噪声下正常星残差 ~0.05°，远低于此阈值不会误剔
  const maxRes = opts.maxResidual != null ? opts.maxResidual : 1.0
  const minStars = opts.minStars != null ? opts.minStars : 4

  if (stars.length < minStars) {
    return { error: '星数不足，至少 ' + minStars + ' 颗', usedStars: stars, removedStars: [] }
  }

  let current = stars.slice()
  let result = solveLS(current)
  if (!result) return { error: '矩阵奇异，星分布可能严重共线', usedStars: stars, removedStars: [] }

  const removed = []
  // 野值剔除迭代：剔除残差最大的星，直到所有星残差 ≤ 阈值 或 剩余 = minStars
  while (current.length > minStars) {
    const res = computeResiduals(current, result.params)
    const worstIdx = res.indexOf(Math.max(...res))
    const worstRes = res[worstIdx]
    if (worstRes <= maxRes) break
    removed.push({ star: current[worstIdx], residual: worstRes })
    current = current.filter((_, i) => i !== worstIdx)
    const next = solveLS(current)
    if (!next) break
    result = next
  }

  const res = computeResiduals(current, result.params)
  const stdErrors = paramStdErrors(current, result.params)
  const avgRes = res.reduce((s, r) => s + r, 0) / res.length
  const maxR = Math.max(...res)

  // 质量评估（基于残差）
  let quality
  if (avgRes < 0.3 && maxR < 0.5) quality = '⭐ 优秀'
  else if (avgRes < 1.0 && maxR < 1.5) quality = '👍 良好'
  else quality = '⚠️ 精度偏低'

  // 倾斜检测
  const tiltMag = Math.hypot(result.params.IA, result.params.IE)
  const tiltSig = stdErrors
    ? Math.max(
      Math.abs(result.params.IA) / Math.max(stdErrors[0], 1e-9),
      Math.abs(result.params.IE) / Math.max(stdErrors[1], 1e-9)
    )
    : 0

  // 方向接反检测
  const reversed = Math.abs(Math.abs(result.params.AN) - 180) < 10

  return {
    params: result.params,
    usedStars: current,
    removedStars: removed,
    residuals: res,
    condNum: result.condNum,
    stdErrors,
    quality,
    avgResidual: avgRes,
    maxResidual: maxR,
    tiltMagnitude: tiltMag,
    tiltSignificance: tiltSig,
    tiltDetected: tiltSig > 2 && tiltMag > 0.1,
    reversed,
    error: null
  }
}

/**
 * 反算：云台编码器 (gimbalX 天文同向, gimbalY) → 天文坐标
 * 2 轮迭代（参数小，2 轮收敛到 <0.001°）
 * @returns {{az:number, alt:number}}
 */
export function gimbalToSky (gimbalX, gimbalY, p) {
  if (!p) return { az: gimbalX, alt: gimbalY }
  let az = gimbalX
  let alt = gimbalY
  for (let i = 0; i < 2; i++) {
    // 高度修正（ΔAlt 只依赖 az）
    const dAlt = p.AW + p.IA * Math.cos(az * DEG) - p.IE * Math.sin(az * DEG)
    alt = gimbalY - dAlt
    // 方位修正（ΔAz 依赖 az 和 alt）
    const t = Math.tan(alt * DEG)
    const dAz = p.AN - p.IA * t * Math.sin(az * DEG) - p.IE * t * Math.cos(az * DEG) + p.chi * t
    az = gimbalX - dAz
    while (az < 0) az += 360
    while (az >= 360) az -= 360
  }
  return { az, alt }
}

// ====== 工具 ======

export function normAz360 (d) {
  while (d < 0) d += 360
  while (d >= 360) d -= 360
  return d
}

/**
 * 两星简易校准（降阶模型）：假设底座已气泡粗平（IA/IE/χ ≈ 0），
 * 只解 AN（方位零位）与 AW（高度零位）——每星给 2 个方程，取圆周均值。
 * @param {Array} stars [{az, alt, X, Y}, ...]  X 为编码器原始方位，Y 为机械高度
 * @returns {{params:{IA,IE,AN,AW,chi}, anSpread, awSpread, quality}|{error:string}}
 *   spread = 圆周标准差（度），反映"两星是否讲同一个故事"——>1° 说明底座不平，应上全模型
 */
export function solveCalibration2Star (stars) {
  if (!stars || stars.length < 2) return { error: '两星校准至少需要 2 颗星' }

  // 圆周均值（处理 359/1 度跨越）
  const circMean = (arr) => {
    let sx = 0, sy = 0
    for (const d of arr) { sx += Math.cos(d * DEG); sy += Math.sin(d * DEG) }
    return Math.atan2(sy / arr.length, sx / arr.length) / DEG
  }
  // 圆周标准差（度）
  const circStd = (arr, mean) => {
    let s = 0
    for (const d of arr) {
      let dd = d - mean
      while (dd > 180) dd -= 360
      while (dd < -180) dd += 360
      s += dd * dd
    }
    return Math.sqrt(s / arr.length)
  }

  const anList = [], awList = []
  for (const s of stars) {
    let azMech = (-s.X) % 360
    if (azMech < 0) azMech += 360
    const dAz = azMech - s.az            // ≈ AN（降阶：倾角项 ≈ 0）
    const dAlt = s.Y - s.alt             // ≈ AW
    anList.push(dAz)
    awList.push(dAlt)
  }

  const AN = circMean(anList)
  const AW = awList.reduce((a, b) => a + b, 0) / awList.length
  const anSpread = circStd(anList, AN)
  const awSpread = Math.sqrt(awList.reduce((s, d) => s + (d - AW) * (d - AW), 0) / awList.length)

  // 两星一致性：spread 大 → 底座倾斜显著，降阶模型兜不住，提示上全模型
  const spread = Math.max(anSpread, awSpread)
  let quality
  if (spread < 0.3) quality = '良好（底座水平）'
  else if (spread < 1.0) quality = '可用（建议四星全模型更准）'
  else quality = '两星偏差大 —— 底座可能不平，建议四星校准'

  return {
    params: { IA: 0, IE: 0, AN, AW, chi: 0 },
    anSpread, awSpread, quality,
    error: null
  }
}

// 输入校验：检查星数据是否合法
export function validateStar (s) {
  if (!s) return '星数据为空'
  if (typeof s.az !== 'number' || !isFinite(s.az)) return 'az 无效'
  if (typeof s.alt !== 'number' || !isFinite(s.alt)) return 'alt 无效'
  if (typeof s.gimbalX !== 'number' || !isFinite(s.gimbalX)) return 'gimbalX 无效'
  if (typeof s.gimbalY !== 'number' || !isFinite(s.gimbalY)) return 'gimbalY 无效'
  if (s.alt < -10 || s.alt > 85) return '高度超出 [-10°, 85°]，建议重选（避开天顶和地平线）'
  if (s.gimbalY < -30 || s.gimbalY > 120) return '云台 Y 读数异常'
  return null
}

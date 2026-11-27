/* =====================================================================
 * SkyView · 星座数据 —— 88 星座缩写中文表 + 24 希腊字母 + 星座提取
 * ---------------------------------------------------------------------
 * 数据来源: 冷湖天文 apps/web-frontend/src/utils/astro-utils.js（IAU 标准）
 * 星表条目内嵌星座缩写：bayer '* alf CMa'（尾部）、flamsteed 'CMa 9'（头部）
 * ===================================================================== */
window.SkyConstellations = (function () {
  'use strict'

  // IAU 3 字母缩写 → 中文（88 星座）
  const ABBR = Object.freeze({
    And: '仙女座', Ant: '唧筒座', Aps: '天燕座', Aql: '天鹰座', Aqr: '宝瓶座', Ara: '天坛座',
    Ari: '白羊座', Aur: '御夫座', Boo: '牧夫座', Cae: '雕具座', Cam: '鹿豹座', Cap: '摩羯座',
    Car: '船底座', Cas: '仙后座', Cen: '半人马座', Cep: '仙王座', Cet: '鲸鱼座', Cha: '蝘蜓座',
    Cir: '圆规座', CMa: '大犬座', CMi: '小犬座', Cnc: '巨蟹座', Col: '天鸽座', Com: '后发座',
    CrA: '南冕座', CrB: '北冕座', Crt: '巨爵座', Cru: '南十字座', Crv: '乌鸦座', CVn: '猎犬座',
    Cyg: '天鹅座', Del: '海豚座', Dor: '剑鱼座', Dra: '天龙座', Equ: '小马座', Eri: '波江座',
    For: '天炉座', Gem: '双子座', Gru: '天鹤座', Her: '武仙座', Hor: '时钟座', Hya: '长蛇座',
    Hyi: '水蛇座', Ind: '印第安座', Lac: '蝎虎座', Leo: '狮子座', Lep: '天兔座', Lib: '天秤座',
    LMi: '小狮座', Lup: '豺狼座', Lyn: '天猫座', Lyr: '天琴座', Men: '山案座', Mic: '显微镜座',
    Mon: '麒麟座', Mus: '苍蝇座', Nor: '矩尺座', Oct: '南极座', Oph: '蛇夫座', Ori: '猎户座',
    Pav: '孔雀座', Peg: '飞马座', Per: '英仙座', Phe: '凤凰座', Pic: '绘架座', PsA: '南鱼座',
    Psc: '双鱼座', Pup: '船尾座', Pyx: '罗盘座', Ret: '网罟座', Scl: '玉夫座', Sco: '天蝎座',
    Sct: '盾牌座', Ser: '巨蛇座', Sex: '六分仪座', Sge: '天箭座', Sgr: '人马座', Tau: '金牛座',
    Tel: '望远镜座', TrA: '南三角座', Tri: '三角座', Tuc: '杜鹃座', UMa: '大熊座', UMi: '小熊座',
    Vel: '船帆座', Vir: '室女座', Vol: '飞鱼座', Vul: '狐狸座'
  })

  // 希腊字母 3 字母缩写 → 符号（Bayer 名前缀）
  const GREEK = Object.freeze({
    alf: 'α', bet: 'β', gam: 'γ', del: 'δ', eps: 'ε', zet: 'ζ', eta: 'η', the: 'θ',
    iot: 'ι', kap: 'κ', lam: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omi: 'ο', pi: 'π',
    rho: 'ρ', sig: 'σ', tau: 'τ', ups: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', ome: 'ω'
  })

  /** 星表条目 → 星座缩写（bayer 尾部 / flamsteed 头部），无则 null */
  function abbrOf (star) {
    if (!star) return null
    let s = ''
    if (star.bayer) {
      const m = String(star.bayer).match(/([A-Za-z]{2,3})$/)
      if (m) s = m[1]
    }
    if (!s && star.flamsteed) {
      const m = String(star.flamsteed).match(/^([A-Za-z]{2,3})/)
      if (m) s = m[1]
    }
    return s || null
  }

  /** 星表条目 → 星座中文名（如 '天鹰座'），无法识别返回 null */
  function of (star) {
    const a = abbrOf(star)
    if (!a) return null
    return ABBR[a] || null
  }

  return { ABBR: ABBR, GREEK: GREEK, abbrOf: abbrOf, of: of }
})()

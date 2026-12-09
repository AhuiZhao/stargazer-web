/* =====================================================================
 * SkyView · 星空指星 —— 独立可嵌入星图组件
 * ---------------------------------------------------------------------
 * 引擎: stellarium-web-engine (WASM, AGPL-3.0)
 * 数据: skydata/ (EPH 瓦片) + data/stars-extra.json (5188 颗中文星表)
 * 嵌入: iframe + postMessage，或直接 window.SkyView API
 * 协议: 见 README.md
 * ===================================================================== */
(function () {
  'use strict'

  const $ = s => document.querySelector(s)
  const params = new URLSearchParams(location.search)
  let stel = null
  let engineStarted = false
  let starTable = []
  let starIndex = {}          // 名字 → 星
  let searchOpen = false

  /* ---------------- 工具 ---------------- */

  function mjdNow () {
    const d = new Date()
    return d.getTime() / 864e5 - 2400000.5 + 2440587.5
  }

  /* ★★ 引擎时钟必须持续推进（2026-09-14 修复）★★
   * setupObserver() 只在页面加载时给 observer.utc 赋一次值，之后引擎不会自己走钟。
   * 后果：天球被冻结在"打开星图那一刻"，azAltOf()/identify() 算出的 star az/alt
   * 按 15°/小时 漂移 —— 表现就是"云台指向的高度角和星星对不上"，且开得越久偏得越多。
   * 这里在每次取坐标前对齐时钟，并由 500ms 定时器持续同步。
   * 仅当偏差 > 1 秒才写入，避免无谓触发引擎重算。 */
  function syncClock (force) {
    if (!stel || !stel.core || !stel.core.observer) return
    const now = mjdNow()
    /* ★ force=true：无条件写入（2026-09-30）。
     *   起因：用户问"为什么总是我点了一下星图才开始刷新，是懒刷新吗" ——
     *   查下来确实如此：本集成里**没有持续的渲染循环**，引擎是**按需重绘**；
     *   而 `observer.utc` 的写入只是**标记**，真正的重算/重绘发生在引擎的下一个更新时机
     *   （这正是之前"同步循环里改 utc 不生效"的原因，也是"点一下才动"的原因）。
     *   所以 500ms 那一拍必须**每次都写**，才能让天球真的按 2Hz 走钟（移动量很小，
     *   肉眼平滑；不写就只会在你碰它的时候才动一下）。 */
    if (force || Math.abs(now - stel.core.observer.utc) > 1 / 86400) {
      stel.core.observer.utc = now
    }
  }

  function normAz (a) { a = a % 360; if (a < 0) a += 360; return a }
  function fmtRa (h) {
    h = ((h % 24) + 24) % 24
    const hh = Math.floor(h), mm = Math.floor((h - hh) * 60), ss = Math.round(((h - hh) * 60 - mm) * 60)
    return hh + 'h ' + mm + 'm ' + ss + 's'
  }
  function fmtDec (d) {
    const sign = d < 0 ? '-' : '+', a = Math.abs(d)
    const dd = Math.floor(a), mm = Math.floor((a - dd) * 60), ss = Math.round(((a - dd) * 60 - mm) * 60)
    return sign + dd + '° ' + mm + "' " + ss + '"'
  }
  function fmtDeg (v, suffix) { return v.toFixed(1) + '°' + (suffix || '') }
  /** 球面角距（度）：ra/dec 均为度（球面余弦定理） */
  function angularDist (ra1, dec1, ra2, dec2) {
    const r1 = ra1 * Math.PI / 180, d1 = dec1 * Math.PI / 180
    const r2 = ra2 * Math.PI / 180, d2 = dec2 * Math.PI / 180
    const c = Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(r1 - r2)
    return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI
  }
  /** 恒星三段式显示名：通俗星名-星官名-英文名（如 牛郎星-河鼓二-Altair） */
  function displayName (s) {
    if (!s) return ''
    const en = s.name || ''
    if (en) {
      const full = zhFull(en)
      if (full !== en) return full
    }
    const zh = s.name_zh || ''
    if (zh) return zh
    if (en) return en
    if (s.flamsteed) return s.flamsteed
    if (s.bayer) return s.bayer.replace(/\*/g, '').trim()
    if (s.hip) return 'HIP ' + s.hip
    return ''
  }

  /* ---------------- 引擎初始化 ---------------- */

  function initEngine () {
    if (engineStarted) return
    engineStarted = true
    window.StelWebEngine({
      wasmFile: 'lib/stellarium-web-engine.wasm',
      canvas: $('#skycanvas'),
      /* ★ 星图文字中文化入口。skycultures.c:749-751 会把中文星官的 "Added"
       *   单独送进来翻译。 */
      translateFn: function (domain, str) {
        if (domain === 'skyculture' && str === 'Added') return '增'
        return zhName(str)
      },
      /* ★ 2026-11-28：声明界面语言 = 中文。
       *   引擎 skycultures.c:739 用 `strncmp(sys_get_lang(),"zh",2)==0` 决定
       *   带编号星名的编号用汉字还是罗马数字。此前 pre.js 从不注册 get_lang
       *   回调 ⇒ 恒为 "en" ⇒ 屏幕上出现「北斗 III」。
       *   现在 pre.js 支持 Module.lang，这里传 'zh'，编号就会转成「三」。
       *   （C 侧配套新增了 sys_set_lang_function 导出，见 system.c。） */
      lang: 'zh',
      onReady: function (s) {
        stel = s
        addDataSources()
        setupFonts()
        setupObserver()
        setupChange()
        loadStarTable()
        loadPhotoIndex()      // 天体照片索引（独立于星表，失败不影响主流程）
        bindUI()
        hideLoading()
        /* ★ 点星自检（2026-10-10，诊断用，真机 logcat 可见）★
         *   星图回传给宿主的是**三段式显示名**（"木星-岁星-Jupiter"）——
         *   若 starFacts 认不出它，宿主就只剩本地要点：**卡片上的事实一条都念不到** ✗。
         *   真机上正是靠这类日志定位到根因的。
         *   打两次：立刻（系内天体不依赖星表）+ 5 秒后（恒星要等星表加载完）。
         *   ★ 立刻那次"天狼星"为 null 属正常（星表还没到），看 5 秒那次为准。 */
        const checkStarFacts = () => {
          try {
            const out = []
            for (const nm of ['木星-岁星-Jupiter', '月球-太阴-Moon', '天狼星-天狼-Sirius']) {
              const f = window.SkyView ? window.SkyView.starFacts(nm) : null
              const desc = f
                ? (f.kind + (f.xingguan ? '·星官' + f.xingguan : '') + (f.mansion ? '·' + f.mansion : '') +
                  (f.facts && f.facts.length ? '·' + f.facts.length + '项事实' : '') +
                  '·星等' + (typeof f.mag === 'number' ? f.mag.toFixed(2) : '—'))
                : 'null✗认不出'
              out.push(nm + '→' + desc)
            }
            console.log('[自检] starFacts ' + out.join(' ｜ '))
          } catch (e) { }
        }
        checkStarFacts()
        setTimeout(checkStarFacts, 5000)
        post('ready', { engine: true, stars: starTable.length })
      }
    })
  }

  /* 当前星空文化：'chinese' 中国星官（默认）| 'western' 88 星座。
   * 由宿主按设置经 iframe URL 的 ?culture= 传入（见 SkyCtl.setSkyCulture）。 */
  let cultureKey = 'chinese'

  function addDataSources () {
    const base = 'data/skydata/'
    const core = stel.core
    cultureKey = (params.get('culture') === 'western') ? 'western' : 'chinese'
    core.stars.addDataSource({ url: base + 'stars' })
    /* ★ 两套文化都挂上（各 130~200KB，本地读取、无网络成本）——切换只需改
     *   current_id，不必重载星图（重载要重跑引擎初始化，几秒白屏）。 */
    core.skycultures.addDataSource({ url: base + 'skycultures/western', key: 'western' })
    core.skycultures.addDataSource({ url: base + 'skycultures/chinese', key: 'chinese' })
    core.dsos.addDataSource({ url: base + 'dso' })
    core.landscapes.addDataSource({ url: base + 'landscapes/guereins', key: 'guereins' })
    /* 零地平线（2026-11-12 用户要求「加上地面」）：引擎内置 shape，不需要数据文件
     * （landscape.c:211-225 里 key='zero' 走的是 circle 而非 HiPS）。
     * 默认地景选它而不是 guereins：那张是 360° 实拍全景，抬头时会把草地铺满
     * 天顶挡住星空（实测 85° 仰角满屏草地）；zero 只在地平线以下铺一层深色，
     * 以上完全透明，适合观星。guereins 保留，可随时用 current_id 切换。 */
    core.landscapes.addDataSource({ url: '', key: 'zero' })
    /* 冷湖实景地景（2026-11-27）：真实全景，天空部分已做透明
     * （脚本 scripts/gen-landscape-hips.py 只留地平线以下），所以抬头不会挡星。
     * ★ 2026-12-03 用户定案：默认就用冷湖地形（lenghu），不再用零地平线。
     *   zero / guereins 仍保留为可切换数据源。 */
    core.landscapes.addDataSource({ url: base + 'landscapes/lenghu-gobi-v2', key: 'lenghu' })
    core.landscapes.current_id = 'lenghu'
    /* 银河层：`surveys/milkyway`（Stellarium 官方包，只有 order0）。
     *
     * ★ 2026-11-26 曾换成自建 `surveys/milkyway-hi`（NASA 8k 切片，order0..1），
     *   实测后**回退**，原因不是画质而是**层级不够会反向变差**：
     *   引擎按 hips.c 的 hips_get_render_order 逐视场取层级（f=1/tan(fov/2)、
     *   winH=720、tile=512）：
     *     fov 40° → 需 order1   （8k 切到 order1，刚好够）
     *     fov 20° → 需 order2   （8k 只到 order1 → 放大 2 倍，面片边界露出硬边）
     *     fov 10° → 需 order3   （但此区间已由 dss.c:39 的 DSS 层接管）
     *   即 8k 正好卡在"最常用的 20° 视场"上，反而把接缝放大出来了。
     *   取证：docs/evidence/ 与 MILKYWAY_QUALITY.md 第 3 章；
     *        逐档视场截图见 probe-seam-fov.js（10° 无接缝、20° 明显）。
     * ★ 要用自建层，必须一次切到 **order0..3（32k 源图，91 px/deg）**，
     *   覆盖 fov≥10° 全区间；到那时把本行改回 `surveys/milkyway-hi` 并把
     *   properties 的 hips_order 改成 3 即可，无需改代码逻辑。
     * ★ 坐标系务必用**赤道**版（文件名不带 _gal）：引擎忽略 hips_frame
     *   （hips.c:106 恒 FRAME_ASTROM），拿银道版整层会旋转 62.9°。
     *   判定工具：scripts/check-starmap-frame.py（银心亮度对比，实测 11.5 倍区分度）。 */
    core.milkyway.addDataSource({ url: base + 'surveys/milkyway' })
    /* DSS 巡天影像（2026-11-10 接入）：本地 order3/4 全天空 + 8 个热门天区
     * 到 order7。引擎的 hips->order_min 默认 3（hips.c:104），与本 survey
     * 实际最低层级一致；properties 里的 hips_order=9 只作上界用，不必改。
     * dss.c:39 的 smoothstep(20°,10°) 决定它只在 fov<20° 时显示，
     * 低倍率由银河层接替 —— 这是引擎既定行为，不是缺数据。 */
    core.dss.addDataSource({ url: base + 'surveys/dss' })
    core.minor_planets.addDataSource({ url: base + 'mpcorb.dat', key: 'mpc_asteroids' })
    /* 行星纹理（2026-11-11）：此前只注册 moon/sun，其余全部落到 `default`→moon，
     * 所以水星/火星/木星都贴着月球图 —— 与判例 001 是同一个错误（把「没注册」当默认）。
     * 官方 data.stellarium.org/surveys 的 7 颗行星 HiPS 已归档到
     * engine-src/design-docs/upstream/surveys/ 并同步进运行时目录；
     * planets.c 的 addDataSource(key) 对 planet->name 生效（见 CHARTER 附录）。
     * ★ 删除 `default`→moon：宁可没有纹理，也不能拿月球冒充水星。 */
    for (const k of ['moon', 'sun', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune']) {
      core.planets.addDataSource({ url: base + 'surveys/sso/' + k, key: k })
    }
    core.comets.addDataSource({ url: base + 'CometEls.txt', key: 'mpc_comets' })
    /* ★ 这里**不能**立刻设 current_id —— 文化数据是异步加载的，此时还没到，
     *   切过去只会得到"空文化"（星图上既没有连线也没有名字，实测确认）。
     *   真正的切换放在 loadCultureLabels() 读通同一个文件之后（见 applyCultureToEngine）。 */
  }

  /** 加载中文字体（带重试）。
   *  ★ 2026-11-28：**不能在 onReady 里立刻调**。
   *   实测：onReady 第一行就 setupFonts 时，core_add_font 里 rend->vg 还没建好，
   *   nvgCreateFontMem(NULL, ...) 直接 "memory access out of bounds"，
   *   子集与全量双双失败 ⇒ 界面上一个汉字都没有（罗马数字还在，因为那是
   *   引擎用默认字体画的）。
   *   而同一个 setFont 在页面加载 17 秒后手动调用**完全成功**
   *   （实测 fetch 200 / 787488 字节 / 无异常）。
   *   ⇒ 问题是时机，不是字体本身。改为延后 + 失败重试。 */
  function setupFonts () {
    let tries = 0
    const MAX = 8
    const attempt = function () {
      tries++
      /* ★★ 2026-11-28：字体文件名带内容哈希（NotoSansSC-Subset-d664e3f9.ttf）。
       *
       * 为什么必须换名而不能沿用 NotoSansSC-Subset.ttf：
       *   之前 _headers 给 /skyview/fonts/* 设了 `immutable, max-age=1年`，
       *   用户访问过一次就把当时那份**缺字的旧字体**永久缓存了。
       *   后来修好字体、重新部署，浏览器**不会回源**，屏幕上中文全变 ⊠（豆腐块）。
       *   响应头已经改掉，但旧记录已经写进用户磁盘，改头救不回来 ——
       *   唯一可靠的办法是**让 URL 变化**：文件名带内容哈希。
       *   以后每次重新生成字体，这个哈希都会变（见 scripts/subset-font.py 的提示）。 */
      /* ★ 2026-11-28 二次换名：新增希腊字母（π α β…）与拉丁扩展字母。
       *   旧子集一个希腊字母都没有，而星名的 Bayer 记号就是希腊字母
       *   （π Cephei / α UMa / β Ori），于是那些星标签只显示方框；
       *   放大后引擎改用拉丁拼写（Pi Cephei）就变英文 —— 用户报的
       *   「方框，点击/放大之后变英文」正是这个原因。 */
      /* ★ 2026-11-30 三次换名：补上补充平面生僻字（𫓧 U+2B4E7，钅+夫）。
       *   星官「𫓧钺」「𫓧锧」里有它，但旧子集的字符收集只认 BMP 汉字区
       *   （0x3400–0x9FFF），这个字在扩展 C 区（0x2B4E7）被过滤掉 ⇒ 方框。
       *   全量字体里本来就有这个字形，属于子集生成规则漏了，不是字体缺点。 */
      const font = 'fonts/NotoSansSC-Subset-3d5c6570.ttf'
      stel.setFont('regular', font, 1.38)
        .then(() => stel.setFont('bold', font, 1.38))
        .then(() => { post('font-ok', { font: font, tries: tries }) })
        .catch(function (e1) {
          const msg = String((e1 && e1.message) || e1)
          if (tries < MAX) {
            console.warn('[font] 第 ' + tries + ' 次失败（' + msg + '），' + (tries < MAX ? '重试' : '放弃'))
            setTimeout(attempt, 600 * tries)
            return
          }
          console.warn('[font] 子集 ' + MAX + ' 次均失败，回退全量：' + msg)
          post('font-fail', { font: font, err: msg })
          /* ★ 2026-11-28：全量字体（16.9MB）在**网页版**里是可选文件 ——
           *   build-web.js 会把它剔除以减小部署体积。所以这里先探一下
           *   文件在不在，不在就直接放弃，不要留下一条 404 噪音。 */
          fetch('fonts/NotoSansSC-VF.ttf', { method: 'HEAD' })
            .then(function (r) {
              if (!r.ok) throw new Error('无全量字体（HTTP ' + r.status + '）')
              return stel.setFont('regular', 'fonts/NotoSansSC-VF.ttf', 1.38)
                .then(() => stel.setFont('bold', 'fonts/NotoSansSC-VF.ttf', 1.38))
            })
            .then(() => { post('font-ok', { font: 'NotoSansSC-VF.ttf(fallback)' }) })
            .catch(function (e2) {
              console.error('[font] 全量字体也不可用，界面将无中文：' + ((e2 && e2.message) || e2))
              post('font-fail', { font: 'NotoSansSC-VF.ttf', err: String((e2 && e2.message) || e2) })
            })
        })
    }
    /* 首次稍等，让渲染器把 vg 建好 */
    setTimeout(attempt, 350)
  }

  function setupObserver () {
    const obs = stel.core.observer
    const lat = parseFloat(params.get('lat'))
    const lng = parseFloat(params.get('lng'))
    obs.latitude = (isFinite(lat) ? lat : 36.65) * Math.PI / 180   // 默认济南
    obs.longitude = (isFinite(lng) ? lng : 117.0) * Math.PI / 180
    obs.utc = mjdNow()
    /* ★★ 2026-11-09：地面/大气/星座显示改为**由宿主设置驱动** ✓
     *   旧版把 atmosphere/landscapes 硬关（默认干净星空 ✓）。现在保留"默认关"，
     *   但可由宿主经 SkyView.setView 显式打开 ✓（用户要求：要有地面开关 ✓）。
     *   ★ 仍保留延迟二次确认（引擎 onReady 后会把 visible 重置回默认 ✓）——
     *   只是重放的是**用户当前设置**（window.__viewOpts），不再无脑 false ✓ */
    /* 默认显示状态（★ 2026-11-11 实测更正）：
     *   引擎 constellations.c:985-988 把 lines/labels/images/bounds **全部初始化为
     *   false**，不是 true。所以"没下发"不能等同于"保持引擎默认"——保持默认就等于
     *   整片天空没有星座连线、没有星名（真机上表现为"中文星名没了"）。
     *   ★ 2026-12-09 用户定案：默认不画星座连线，星名保留，艺术图/边界关。
     *   宿主显式下发的值优先。 */
    const VIEW_DEFAULTS = { landscape: true, atmosphere: false,
                            lines: false, labels: true, images: false, bounds: false }
    const applyView = function () {
      const v = window.__viewOpts || {}
      const pick = (k) => (k in v) ? !!v[k] : VIEW_DEFAULTS[k]
      try {
        stel.core.atmosphere.visible = pick('atmosphere')
        stel.core.landscapes.visible = pick('landscape')
        const c = stel.core.constellations
        if (c) {
          c.lines_visible = pick('lines')
          c.labels_visible = pick('labels')
          c.images_visible = pick('images')
          c.bounds_visible = pick('bounds')
          /* 只画视野中心那一个星座图形的开关（引擎默认 true）必须关掉，
           * 否则看起来像"星座连线不全"。见 TOOL_PROPS 里的同一条说明。 */
          if (c.lines_visible) c.show_only_pointed = false
        }
      } catch (e) { /* ignore */ }
    }
    window.__applyView = applyView
    applyView()
    setTimeout(applyView, 1500)
    setTimeout(applyView, 4000)
    // 初始视野：北天 20° 低空（能看到地平线与戈壁地形）
    lookAtAzAlt(params.get('az') != null ? parseFloat(params.get('az')) : 0,
                params.get('alt') != null ? parseFloat(params.get('alt')) : 20, 0.1)
    stel.zoomTo(80 * Math.PI / 180, 0.5)
    $('#loc-label').textContent = '📍 ' + (Math.abs(obs.latitude) * 180 / Math.PI).toFixed(2) + '°N'
  }

  function hideLoading () {
    setTimeout(() => $('#loading').classList.add('done'), 300)
  }

  /* ---------------- 视野 / GOTO ---------------- */

  /** az/alt(度) → 引擎视角（lookAt 期望 OBSERVED 系方向向量） */
  function lookAtAzAlt (azDeg, altDeg, duration) {
    if (!stel) return
    const v = stel.s2c(azDeg * Math.PI / 180, altDeg * Math.PI / 180)
    stel.lookAt([v[0], v[1], v[2]], duration === undefined ? 0.5 : duration)
  }

  /** 按 RA/Dec(小时/度) 定位（ICRF → OBSERVED 转换后 lookAt） */
  function lookAtRaDec (raH, decDeg, duration) {
    if (!stel) return
    const v = stel.s2c(raH * 15 * Math.PI / 180, decDeg * Math.PI / 180)
    const obs = stel.convertFrame(stel.core.observer, 'ICRF', 'OBSERVED', [v[0], v[1], v[2], 1])
    stel.lookAt([obs[0], obs[1], obs[2]], duration === undefined ? 0.5 : duration)
  }

  function zoomToFov (fovDeg, duration) {
    if (!stel) return
    stel.zoomTo(Math.max(0.05, fovDeg) * Math.PI / 180, duration === undefined ? 0.6 : duration)
  }

  /* ---------------- 指星联动（云台跟随星图） ---------------- */

  // 指星联动开关（星图中心 = 云台目标）。
  // ★ 默认开（2026-09-11）：旧逻辑只在「已有校准参数」时才打开，未校准时
  //   星图点击 / AI 对话的 GOTO 全被 _mountSync 首行静默丢弃，表现为
  //   「只有校准面板里的 jog 能转，AI 和星图点了没反应」。
  //   未校准时 _mountSync 会退化为发原始坐标（gotoAzAltRaw），可用只是精度低。
  let linkOn = true
  let calStars = []           // 校准观测 [{name, ra, dec, az, alt, X, Y, gimbalX, gimbalY}]
  let calParams = null        // 5 参数 {IA, IE, AN, AW, chi}
  let calActive = false       // 校准进行中

  /** ra(小时)/dec(度) → 引擎当前天文 az/alt（度），引擎未就绪或异常返回 null */
  function azAltOf (raH, decDeg) {
    if (!stel) return null
    syncClock()          // ★ 取坐标前先把引擎时钟对齐到当前时刻（否则按 15°/h 漂移）
    try {
      const obs = stel.core.observer
      const v = stel.s2c(raH * 15 * Math.PI / 180, decDeg * Math.PI / 180)
      const pos = stel.convertFrame(obs, 'ICRF', 'OBSERVED', v)
      if (!pos) return null
      const sph = stel.c2s(pos)
      return { az: normAz(stel.anp(sph[0]) * 180 / Math.PI), alt: stel.anpm(sph[1]) * 180 / Math.PI }
    } catch (e) { return null }
  }

  /** 星表条目 → 引擎当前天文 az/alt */
  function starAzAlt (star) {
    return azAltOf(star.ra, star.dec)
  }

  /* ---------- 太阳系天体的当前地平坐标（2026-09-24 补）----------
   * identify 此前只认识恒星，于是"把云台指到金星/太阳上"只会得到「附近无亮星」。
   * 取法优先用**引擎对象**（与 gotoObject 同一来源）：保证"指向栏说的"与"星图上画的、
   * 星图居中的"是同一个东西；引擎取不到时退到 SkyAstro 星历（gotoObject 的兜底同法）。 */
  function solarAzAlt (en) {
    if (!stel) return null
    try {
      const obj = stel.getObj('NAME ' + en)
      if (obj) { const a = selAzAlt(obj); if (a) return a }
    } catch (e) { /* 引擎没有该对象：退星历 */ }
    try {
      if (window.SkyAstro) {
        const q = window.SkyAstro.geoEquatorial(en)
        if (q) return azAltOf(q.ra, q.dec)
      }
    } catch (e) { /* ignore */ }
    return null
  }

  /* 太阳系天体清单（星等为典型值，仅用于**分档/推荐排序**；
   * 金星、火星本身有相位变化，±1 档内不影响结论）。 */
  const SOLAR_LIST = [['太阳', 'Sun', -26.7], ['月亮', 'Moon', -12.7], ['金星', 'Venus', -4.4],
                      ['木星', 'Jupiter', -2.5], ['水星', 'Mercury', -0.5], ['火星', 'Mars', 0.5],
                      ['土星', 'Saturn', 0.8], ['天王星', 'Uranus', 5.7], ['海王星', 'Neptune', 7.8]]

  /** 当前**在地平线以上**的太阳系天体 → [{zh,en,mag,az,alt}]（供宿主"推荐"用）。
   *  ★ 只报"能不能看见"，**不管白天黑夜** —— 白天该不该推、推什么，由宿主按
   *    SkyTime.session() 决定（例如白天推太阳、而太阳绝不能自动驱动云台，见宿主注释）。 */
  function visibleSolar (minAlt) {
    const out = []
    const lim = (minAlt == null) ? 10 : parseFloat(minAlt)
    for (let i = 0; i < SOLAR_LIST.length; i++) {
      const zh = SOLAR_LIST[i][0], en = SOLAR_LIST[i][1], mag = SOLAR_LIST[i][2]
      const pos = solarAzAlt(en)
      if (!pos || pos.alt < lim) continue
      out.push({ zh: zh, en: en, mag: mag, az: pos.az, alt: pos.alt })
    }
    return out
  }

  /** 引擎选中对象(sel) → 引擎当前天文 az/alt（与 updateSelection 同法读引擎 OBSERVED）。
   *  太阳系天体（Sun/Moon/行星）应从这里取 az/alt，保证云台指向 = 星图居中的那个天体。 */
  function selAzAlt (sel) {
    if (!stel || !sel) return null
    syncClock()          // ★ 同上：太阳系天体坐标也依赖引擎时钟
    try {
      const radec = sel.getInfo('radec')   // ICRF 笛卡尔向量
      if (!radec) return null
      const obs = stel.core.observer
      const pos = stel.convertFrame(obs, 'ICRF', 'OBSERVED', radec)
      const sph = pos ? stel.c2s(pos) : null
      if (!sph) return null
      return { az: stel.anp(sph[0]) * 180 / Math.PI, alt: stel.anpm(sph[1]) * 180 / Math.PI }
    } catch (e) { return null }
  }

  /** 星表条目 → 星座中文名（如 '天鹰座'），数据文件未加载或无法识别返回 null */
  function constellationOf (star) {
    return window.SkyConstellations ? window.SkyConstellations.of(star) : null
  }

  /** 星图动作 → 云台同步（联动开 + 已连接时生效）
   *  与宿主 GOTO 同口径：目标在地平线下(alt<0)不可见则不驱动，仅星图跟随。 */
  async function _mountSync (az, alt) {
    if (!linkOn || !window.SkyBLE || !SkyBLE.isConnected()) return
    if (alt == null || alt < 0) {
      if (window.SkyHost && SkyHost.mountHint) { try { SkyHost.mountHint('该目标在地平线以下，现在看不到——云台不动'); } catch (e) { /* ignore */ } }
      return
    }
    /* ★ 宿主接管时不再自行下发（2026-09-20 排查后修）。
     *   宿主注入 window.SkyBLE 后，下面这次 goto 写的是**真实 BLE**；而 _mountSync
     *   的每个调用方紧接着还会 post('goto') → 宿主 driveMount 再写一次。结果一次
     *   定位向云台发两条 GOTO，且宿主那套去重/节流拦不住这里的直写——表现为云台
     *   重复转动，甚至覆盖用户刚做的手动 jog。宿主接管时只回传状态，下发交给宿主。 */
    if (window.__hostDrivesMount) {
      post('mount', { az, alt, mode: calParams ? 'calibrated' : 'raw' })
      return
    }
    try {
      if (calParams) {
        const g = CalMath.skyToGimbal(az, alt, calParams)
        await SkyBLE.gotoGimbal(g.X, g.Y)
        post('mount', { az, alt, mode: 'calibrated' })
      } else {
        await SkyBLE.gotoAzAltRaw(az, alt)
        post('mount', { az, alt, mode: 'raw' })
      }
    } catch (e) {
      console.warn('云台 goto 失败:', e)
    }
  }

  /* ---------------- 目标标记（goto 后标出目标星） ---------------- */

  let targetVec = null      // ICRF 向量 [x, y, z]
  let targetLabel = ''

  function setTarget (icrfVec, label) {
    targetVec = icrfVec
    targetLabel = label || ''
    updateMarker()
  }

  function clearTarget () {
    targetVec = null
    $('#marker').classList.add('hidden')
  }

  /** 每帧把目标星从 ICRF 投影到屏幕（视野中心切平面 + 透视），更新标记位置 */
  function updateMarker () {
    const el = $('#marker')
    if (!stel || !targetVec) { el.classList.add('hidden'); return }
    try {
      const tree = stel.core.getTree()
      const azalt = tree && tree.observer ? tree.observer.azalt : null
      if (!azalt || !tree.fov) { el.classList.add('hidden'); return }
      const obs = stel.core.observer
      const tv = stel.convertFrame(obs, 'ICRF', 'OBSERVED', [targetVec[0], targetVec[1], targetVec[2], 1])
      const tlen = Math.hypot(tv[0], tv[1], tv[2])
      if (tlen < 1e-9) return
      const tx = tv[0] / tlen, ty = tv[1] / tlen, tz = tv[2] / tlen
      const cx = azalt[0], cy = azalt[1], cz = azalt[2]
      // 屏幕水平轴（东向）与垂直轴（北向分量）：以视野中心为极的切平面
      let ex = -cy, ey = cx, ez = 0                       // cross(up=[0,0,1], center)
      const elen = Math.hypot(ex, ey, ez)
      if (elen < 1e-9) { el.classList.add('hidden'); return }  // 视野中心在天顶
      ex /= elen; ey /= elen; ez /= elen
      let nx = cy * ez - cz * ey, ny = cz * ex - cx * ez, nz = cx * ey - cy * ex   // cross(center, east)
      const nlen = Math.hypot(nx, ny, nz)
      if (nlen < 1e-9) { el.classList.add('hidden'); return }
      nx /= nlen; ny /= nlen; nz /= nlen
      const dotC = tx * cx + ty * cy + tz * cz
      if (dotC <= 0.05) { el.classList.add('hidden'); return }   // 目标在视野外/身后
      const horiz = Math.atan2(tx * ex + ty * ey + tz * ez, dotC)   // 屏幕 x 方向角
      const vert = Math.atan2(tx * nx + ty * ny + tz * nz, dotC)    // 屏幕 y 方向角
      const fovV = tree.fov
      const aspect = window.innerWidth / window.innerHeight
      const fovH = 2 * Math.atan(Math.tan(fovV / 2) * aspect)
      const sx = window.innerWidth / 2 + horiz / (fovH / 2) * (window.innerWidth / 2)
      const sy = window.innerHeight / 2 - vert / (fovV / 2) * (window.innerHeight / 2)
      if (sx < -80 || sx > window.innerWidth + 80 || sy < -80 || sy > window.innerHeight + 80) { el.classList.add('hidden'); return }
      el.style.left = sx + 'px'
      el.style.top = sy + 'px'
      el.querySelector('.marker-label').textContent = targetLabel
      el.classList.remove('hidden')
    } catch (e) { el.classList.add('hidden') }
  }

  /** 搜索星 → 对准 + 显示信息（name 可为名字字符串或星表对象） */
  function gotoStar (name, zoomDeg) {
    const star = findStar(name)
    if (!star) return false
    // ★ 用引擎原生 pointAndLock 对准（与 gotoObject/信息卡"对准"一致，可确认视角真实转动）；
    //   引擎对象常需瓦片异步解析才能 getObj，命中前先用 RA/Dec 粗对准，避免视野毫无变化。
    if (stel && (star.name || star.hip)) {
      try {
        const id = star.name || ('HIP ' + star.hip)
        const obj = stel.getObj(id)
        if (obj) {
          stel.core.selection = obj
          if (stel.pointAndLock) stel.pointAndLock(obj, 0.6)   // 原生对准（可靠转动视角）
        } else {
          // ★ 瓦片未就绪 getObj 失败：先用 RA/Dec 把视野转过去（别让星图毫无反应），
          //   同时延迟重试引擎对象，拿到即原生 pointAndLock 跟上
          lookAtRaDec(star.ra, star.dec, 0.6)
          setTimeout(function () {
            try {
              const o2 = stel.getObj(id)
              if (o2 && !stel.core.selection) {
                stel.core.selection = o2
                if (stel.pointAndLock) stel.pointAndLock(o2, 0.6)
              }
            } catch (e2) { /* ignore */ }
          }, 3500)
        }
      } catch (e) {
        lookAtRaDec(star.ra, star.dec, 0.6)   // getObj 抛错也保证视野至少转过去
      }
    } else {
      lookAtRaDec(star.ra, star.dec, 0.6)     // 无引擎/无编号 → 直接 RA/Dec 对准
    }
    if (zoomDeg) zoomToFov(zoomDeg, 0.6)
    showStarInfo(star)
    clearTarget()
    const p = starAzAlt(star)
    if (p) _mountSync(p.az, p.alt)
    // 回传 az/alt：宿主 GOTO 输入框据此直接下发云台（宿主无 ra/dec→az/alt 换算）
    post('goto', { name: displayName(star), ra: star.ra, dec: star.dec,
                   az: p ? p.az : null, alt: p ? p.alt : null })
    return true
  }

  /** 外部 postMessage 入口：goto az alt */
  function gotoAzAlt (az, alt, zoomDeg) {
    lookAtAzAlt(az, alt, 0.6)
    if (zoomDeg) zoomToFov(zoomDeg, 0.6)
    _mountSync(az, alt)
    // 目标标记：az/alt → ICRF
    if (stel) {
      const v = stel.s2c(az * Math.PI / 180, alt * Math.PI / 180)
      const icrf = stel.convertFrame(stel.core.observer, 'OBSERVED', 'ICRF', v)
      setTarget([icrf[0], icrf[1], icrf[2]], '目标 ' + az.toFixed(0) + '° / ' + alt.toFixed(0) + '°')
    }
    post('goto', { az, alt })
  }

  /* ---------------- 太阳系天体定位（火星/月球/太阳/行星） ----------------
   * 引擎构建仅带 moon/sun 渲染数据（sso survey），且搜索/列举绑定不可用
   * （core_search 不含太阳系、listObjs 全模块返回空对象）：
   * 统一 = SkyAstro 简化星历算真实坐标 → 对准 → 借引擎命中检测选中心天体
   * （引擎渲染过的天体 → 命中 → 系统准星跟手；无渲染/未命中 → 不设标记，
   *  遵循"系统没有的不指"）。
   */
  const PLANET_MAP = {
    '火星': 'Mars', '月球': 'Moon', '月亮': 'Moon', '太阴': 'Moon',
    '太阳': 'Sun', '金星': 'Venus', '木星': 'Jupiter', '水星': 'Mercury',
    '土星': 'Saturn', '天王星': 'Uranus', '海王星': 'Neptune', '冥王星': 'Pluto',
    '地球': 'Earth'
  }

  function gotoObject (name) {
    const en = PLANET_MAP[name] || name
    if (!stel) return false
    // 预算观测坐标（az/alt 回传宿主，供云台 GOTO 下发）
    let p = null
    if (window.SkyAstro) {
      try {
        const pos0 = window.SkyAstro.geoEquatorial(en)
        if (pos0) p = azAltOf(pos0.ra, pos0.dec)
      } catch (e) { /* ignore */ }
    }
    // ★ 引擎原生对象优先（designation 是 'NAME Mars'）：直接系统准星（跟手），无需 astro/模拟点击
    try {
      const obj = stel.getObj('NAME ' + en)
      if (obj) {
        stel.core.selection = obj
        if (stel.pointAndLock) {
          stel.pointAndLock(obj, 0.6)
        }
        stel.zoomTo(45 * Math.PI / 180, 0.6)
        clearTarget()
        // 云台用引擎对象的当前地平坐标（单一来源 = 星图居中的那个天体），
        // 别用 SkyAstro 另算的 ra/dec —— 否则云台指向可能与星图显示不一致。
        const pa = selAzAlt(obj) || p
        post('goto', { name: name, az: pa ? pa.az : null, alt: pa ? pa.alt : null })
        return true
      }
    } catch (e) { /* ignore */ }
    if (!window.SkyAstro) return false
    try {
      const pos = window.SkyAstro.geoEquatorial(en)
      if (!pos) return false
      lookAtRaDec(pos.ra, pos.dec, 0.6)
      stel.zoomTo(45 * Math.PI / 180, 0.6)
      clearTarget()
      // 对准后借引擎命中检测选中心天体（引擎渲染过 → 命中 → 系统准星跟手）
      setTimeout(function () {
        try {
          const cv = $('#skycanvas')
          const r = cv.getBoundingClientRect()
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2
          const opts = { clientX: cx, clientY: cy, bubbles: true, cancelable: true, view: window }
          cv.dispatchEvent(new MouseEvent('mousedown', opts))
          cv.dispatchEvent(new MouseEvent('mouseup', opts))
        } catch (e) { /* ignore */ }
      }, 1200)
      post('goto', { name: name, az: p ? p.az : null, alt: p ? p.alt : null })
      return true
    } catch (e) { /* ignore */ }
    return false
  }

  /* ---------------- 星座定位（代表星方案） ----------------
   * 星座 → 该星座最亮/标志性恒星（星表/俗名可定位），对准 + 放大视野看星座轮廓。
   */
  const CST_STAR_MAP = {
    '猎户座': '参宿四', '猎户': '参宿四',
    '天琴座': '织女星', '天琴': '织女星',
    '天鹰座': '牛郎星', '天鹰': '牛郎星',
    '天鹅座': '天津四', '天鹅': '天津四',
    '大犬座': '天狼星', '大犬': '天狼星',
    '小犬座': '南河三', '小犬': '南河三',
    '天蝎座': '心宿二', '天蝎': '心宿二',
    '金牛座': '毕宿五', '金牛': '毕宿五',
    '狮子座': '轩辕十四', '狮子': '轩辕十四',
    '双子座': '北河三', '双子': '北河三',
    '御夫座': '五车二', '御夫': '五车二',
    '小熊座': '北极星', '小熊': '北极星',
    '牧夫座': '大角星', '牧夫': '大角星',
    '室女座': '角宿一', '室女': '角宿一',
    '南鱼座': '北落师门', '南鱼': '北落师门',
    '半人马座': '南门二', '半人马': '南门二',
    '英仙座': '大陵五', '英仙': '大陵五',
    '蛇夫座': '侯', '蛇夫': '侯',
    '天龙座': '右枢', '天龙': '右枢',
    '天秤座': '氐宿四', '天秤': '氐宿四',
    '仙王座': '造父一', '仙王': '造父一',
    '武仙座': '帝座', '武仙': '帝座',
    '仙后座': '王良一', '仙后': '王良一',
    '大熊座': '北斗一', '大熊': '北斗一'
  }

  /* ---------------- 星群（跨星座星官：北斗七星/夏季大三角…） ----------------
   * 星群不是单一对象 → 定位到成员几何中心 + 宽视野看整体图案。
   */
  const STAR_GROUP_ZH = {
    '北斗七星': ['天枢', '天璇', '天玑', '天权', '玉衡', '开阳', '摇光'],
    '北斗': ['天枢', '天璇', '天玑', '天权', '玉衡', '开阳', '摇光'],
    '夏季大三角': ['织女星', '牛郎星', '天津四'],
    '夏夜大三角': ['织女星', '牛郎星', '天津四'],
    '冬季大三角': ['天狼星', '参宿四', '南河三'],
    '春季大三角': ['大角星', '角宿一', '轩辕十四'],
    '猎户腰带': ['参宿一', '参宿二', '参宿三'],
    '猎户的腰带': ['参宿一', '参宿二', '参宿三']
  }

  /* 取一组（星群 / 星官 / 宿 / 垣 / 象）的成员星。两个来源：
   *   · STAR_GROUP_ZH：跨星座的民间星群（北斗七星 / 夏季大三角 / 猎户腰带…），手写成员表；
   *   · xgHier（xingguan.json 生成）：传统星官体系 315 组，HIP → { g:星官, m:宿, e:象/垣 }，
   *     三档任一等于该名字即算成员 —— "看紫微垣 / 看参宿 / 看紫微左垣" 靠的就是它。
   * ★ 为什么必须按成员集合定位：这类组跨多个星座、没有单一所属对象，挑"第一颗成员星"
   *   就会指到一颗暗星（实测"我要看紫微垣"曾指到三公二、"带我去北斗"曾停在玉衡）。 */
  function groupMemberStars (name) {
    const out = []
    const listed = STAR_GROUP_ZH[name]
    if (listed) {
      for (let i = 0; i < listed.length; i++) { const s = findStar(listed[i]); if (s) out.push(s) }
    }
    if (out.length) return out
    for (const hip in xgHier) {
      const h = xgHier[hip]
      if (!h) continue
      if (h.g === name || h.m === name || h.e === name) {
        const s = starIndex['hip' + hip]
        if (s) out.push(s)
      }
    }
    return out
  }
  function gotoGroup (name) {
    if (!name || !stel) return false
    const stars = groupMemberStars(name)
    if (!stars.length) return false
    let sx = 0, sy = 0, sz = 0
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i]
      const ra = s.ra * 15 * Math.PI / 180
      const dec = s.dec * Math.PI / 180
      sx += Math.cos(dec) * Math.cos(ra)
      sy += Math.cos(dec) * Math.sin(ra)
      sz += Math.sin(dec)
    }
    const norm = Math.sqrt(sx * sx + sy * sy + sz * sz)
    if (!norm) return false
    // 成员方向平均 → 中心 RA/Dec（小时/度）
    const raH = Math.atan2(sy / norm, sx / norm) * 180 / Math.PI / 15
    const decD = Math.asin(sz / norm) * 180 / Math.PI
    /* 视野按成员张角自适应（旧版固定 70°）：取成员到中心的角距 p90 × 2.4 留边，
       夹在 [20°, 70°] —— 太小看不全整体图案，太大就丢掉了"看这一组"的意义。 */
    const c = [Math.cos(decD * Math.PI / 180) * Math.cos(raH * 15 * Math.PI / 180),
               Math.cos(decD * Math.PI / 180) * Math.sin(raH * 15 * Math.PI / 180),
               Math.sin(decD * Math.PI / 180)]
    const dists = stars.map(s => {
      const ra = s.ra * 15 * Math.PI / 180, dec = s.dec * Math.PI / 180
      const dot = Math.cos(dec) * Math.cos(ra) * c[0] + Math.cos(dec) * Math.sin(ra) * c[1] + Math.sin(dec) * c[2]
      return Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI
    }).sort((a, b) => a - b)
    const p90 = dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.9))] || 10
    const fov = Math.max(20, Math.min(70, p90 * 2.4))
    lookAtRaDec(raH, decD, 0.6)
    stel.zoomTo(fov * Math.PI / 180, 0.6)
    clearTarget()
    /* ★ 必须带上**组中心的地平坐标**（2026-09-28）：此前只 post {name, group}，
     *   宿主 mountGate 拿不到 az/alt → 直接判「目标位置未知」→ 云台纹丝不动。
     *   表现是"看北斗七星 / 带我去天琴座"星图转了、云台不转，还弹一句莫名其妙的
     *   「目标位置未知」——用户会认为"该指没指"。 */
    const pa = azAltOf(raH, decD)
    post('goto', { name: name, group: true, count: stars.length,
                   az: pa ? pa.az : null, alt: pa ? pa.alt : null })
    return true
  }

  /* 统一名字解析（2026-09-21）：把"用户说的到底是什么"一次判对。顺序：
   *   精确星名 → 星群/星官/宿/垣（成员几何中心）→ 子串模糊星名 → 西方星座。
   * ★ 为什么非在这里判、不能让宿主自己排：findStar 第 3 步是**子串模糊**，于是
   *   "紫微垣" 会命中「三公二(紫微垣)」、「北斗」会命中任意一颗北斗成员，
   *   而 "北斗七" 恰好是**摇光的别名** —— 所以"我要看北斗七星"曾经指到摇光、
   *   "我想看紫微垣"曾经指到一颗暗星。只有和星表 + 星官层级放在一起判才判得准。
   * @returns {{name:string, kind:'star'|'group'|'constellation'}|null} */
  /** 该名字是否为星表里的**精确**星名（不做子串模糊）。
   *  用途：宿主区分"织女星"(=Vega，一颗星) 与 "北斗七星"(=星群)。
   *  ★ 不能用 findStar 代替：它第 3 步是子串模糊，"北斗星""北斗七" 都会命中，
   *    正是"我要看北斗七星被指到摇光"的由来。 */
  /* ---------- 星名别名（2026-09-28 补）----------
   * 起因：用户说「紫微星」，星表里有「北极星/勾陈一/Polaris」但**没有这个叫法**，于是：
   *   ①「带我去紫微星」→ 候选被拆成 紫微星 / 紫微，前者查不到、后者落到 findStar 的
   *      **子串模糊**那一步，而模糊按 starIndex 遍历顺序返回**第一个**匹配者 ——
   *      实测指到了「少宰」（它的全名里含"紫微左垣"）。**指错星比不指更糟**。
   *   ②「紫微星在哪儿」→ 整句解析不出 → 星图一动不动（用户反馈的"不指"）。
   * 这里补的是**标准名/传统名**（不是新造词）：
   *   紫微星 ＝ 北辰 ＝ 北极星 ＝ 勾陈一 ＝ Polaris
   *   （《论语》"譬如北辰，居其所而众星共之"；紫微星即紫微垣中的帝星）。
   * ★ 与 CST_ALIAS 同一思路：别名只用于**解析**，屏幕仍显示标准名。
   * ★ 只做"整名精确匹配"，绝不做子串 —— 免得又制造出新的模糊误伤。 */
  const STAR_ALIAS = {
    '紫微星': 'Polaris', '紫微': 'Polaris', '北辰': 'Polaris'
  }
  /** 星名别名 → 星表对象（无此别名 / 星表里查不到 → null）。
   *  ★ 2026-11-28：查表前也做归一化。此前用**原始 key** 查 STAR_ALIAS，
   *    而调用方传进来的是 lowercase 后的（"北辰" 不受影响，但一旦别名里
   *    出现英文/空格就会漏），两处口径不一致。 */
  function starAliasOf (key) {
    const k = String(key || '').toLowerCase().replace(/[*\s()]/g, '')
    const t = STAR_ALIAS[k] || STAR_ALIAS[key]
    if (!t) return null
    /* ★ starIndex 的键一律是**小写去空格**（loadStarTable 的 addKey 这么存），
     *   所以这里必须先归一化再查 —— 直接用 'Polaris' 永远查不到。
     *   之前两个别名（紫微星/北辰）失效就是这个原因。 */
    const tk = String(t).toLowerCase().replace(/[*\s()]/g, '')
    return starIndex[tk] || starIndex[t] || null
  }
  function hasStar (name) {
    const k = String(name || '').toLowerCase().replace(/[*\s]/g, '')
    return !!(starIndex[k] || starIndex['hip' + k] || starAliasOf(k))
  }

  function gotoName (name) {
    if (!name || !stel) return null
    const k = String(name).toLowerCase().replace(/[*\s]/g, '')
    if (starIndex[k] || starIndex['hip' + k]) {          // 1) 精确星名（织女星/天狼星/心宿二）
      if (gotoStar(name)) return { name: displayName(starIndex[k] || starIndex['hip' + k]), kind: 'star' }
    }
    if (gotoGroup(name)) return { name: name, kind: 'group' }   // 2) 星群 / 星官 / 宿 / 垣 / 象
    if (gotoStar(name)) {                                 // 3) 子串模糊（"织女" → 织女一）
      const s = findStar(name)
      return { name: s ? displayName(s) : name, kind: 'star' }
    }
    if (gotoConstellation(name)) return { name: name, kind: 'constellation' }   // 4) 西方星座
    return null
  }

  /* ---------- 星座别名（2026-09-24 补）----------
   * 数据里每个星座只有**一个**标准中文名（IAU/大陆写法），而同一个星座在两岸/日语
   * 习惯里的另一种叫法同样常见 —— 用户说「射手座」，表里只有「人马座」，于是
   * gotoConstellation 直接判 false，用户的反馈就是"射手座找不到"。
   * 这里只做**名字解析**的别名，不动数据、不改屏幕显示（仍显示标准名）。
   * ★ 同时收「带座」与「不带座」两种写法：口语里"带我去人马""看看白羊"很常见，
   *   而旧版必须一字不差地说「人马座」。 */
  const CST_ALIAS = {
    '射手座': '人马座', '射手': '人马座',
    '处女座': '室女座', '处女': '室女座',
    '水瓶座': '宝瓶座', '水瓶': '宝瓶座',
    '山羊座': '摩羯座', '山羊': '摩羯座',
    '魔羯座': '摩羯座', '魔羯': '摩羯座',
    '天平座': '天秤座', '天平': '天秤座',
    '牡羊座': '白羊座', '牡羊': '白羊座',
    '十字座': '南十字座'
  }
  /** 别名 / 省略「座」的写法 → 标准中文名（仅用于解析，未命中原样返回）。 */
  function cstCanon (name) {
    const s = String(name || '').trim()
    if (!s) return ''
    if (CST_ALIAS[s]) return CST_ALIAS[s]
    if (!/座$/.test(s)) {                                  // 口语省略「座」：补一次再试
      if (CST_ALIAS[s + '座']) return CST_ALIAS[s + '座']
      const AB2 = (window.SkyConstellations && window.SkyConstellations.ABBR) || {}
      for (const a in AB2) if (AB2[a] === s + '座') return AB2[a]
    }
    return s
  }

  /* ---------- 近似名解析（2026-09-28，配合宿主"先问再指"）----------
   * 用途：STT 常把星名听成近音/近形字（"织女星"→"支女星"、"天狼星"→"天狼心"），
   * 此时直接说"星表中未找到"会让人以为库不对（用户明确要求别再出现这句）。
   * 这里只给出**最相似的候选**，由宿主**先问再指**（不猜、不自动跳到别的星）。
   * 判据：候选名（星名/别名/星官组/星座中英文）× 文本里的等长窗口，取最小编辑距离，
   *   只收差异 ≤1 个字的，选相似度最高者。★ 只在**所有定位都失败之后**才被调用，
   *   不进热路径，所以这点 O(候选 × 窗口) 的开销可以接受（实测几十毫秒）。 */
  let candCache = null
  function editDistance (a, b) {
    const m = a.length, n = b.length
    if (!m) return n
    if (!n) return m
    let prev = new Array(n + 1), cur = new Array(n + 1)
    for (let j = 0; j <= n; j++) prev[j] = j
    for (let i = 1; i <= m; i++) {
      cur[0] = i
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
                          prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1))
      }
      const t = prev; prev = cur; cur = t
    }
    return prev[n]
  }
  function candidateNames () {
    if (candCache) return candCache
    const out = [], seen = {}
    const push = s => {
      const t = String(s || '').trim()
      if (t.length < 2 || t.length > 6) return
      if (!/[\u3400-\u9FFF]/.test(t)) return          // 只收含中文的名（跳 HIP/英文 id）
      if (seen[t]) return
      seen[t] = 1
      out.push(t)
    }
    for (const s of starTable) {
      push(s.name_zh); push(s.name)
      if (s._names) for (const x of s._names) push(x)
    }
    for (const hip in xgHier) {                        // 星官/宿/垣/象名
      const h = xgHier[hip]
      if (!h) continue
      push(h.g); push(h.m); push(h.e)
    }
    const AB = (window.SkyConstellations && window.SkyConstellations.ABBR) || {}
    for (const k in AB) push(AB[k])
    for (const k in CST_ALIAS) push(k)
    candCache = out
    return out
  }
  /** @returns {{name:string, score:number}|null} 最相似的候选（差异 ≤1 字） */
  function nearestName (text) {
    const t = String(text || '').trim()
    if (t.length < 2) return null
    let best = null, bestScore = 0
    for (const n of candidateNames()) {
      const L = n.length
      let d = editDistance(n, t)
      for (let i = 0; i + L <= t.length; i++) {
        const w = t.substr(i, L)
        if (w === n) return { name: n, score: 1 }     // 完全命中（理论上到不了这里）
        const dd = editDistance(n, w)
        if (dd < d) d = dd
      }
      if (d > 1) continue
      /* ★ 覆盖度闸门：短名（2 字）在长句里做窗口匹配会乱命中 ——
       *   实测"我要看天马行空座"会反问"你想说「天狼」吗"（"天马"↔"天狼"差 1 字）。
       *   所以：2 字候选必须占文本一半以上（是"整句就在说这颗星"），3 字以上不限。
       *   代价是"我要看天狼心"这类若走到这里也不问了 —— 但它通常已被更早的
       *   模糊星名路径命中，且**问错比不问更烦人**。 */
      if (L === 2 && L / t.length < 0.5) continue
      const score = 1 - d / L
      if (score > bestScore) { bestScore = score; best = n }
    }
    return best ? { name: best, score: bestScore } : null
  }

  function gotoConstellation (name) {
    if (!stel) return false
    const cnm = cstCanon(name)          // ★ 先归一到标准名（别名 / 省略「座」）
    // ① 手写代表星表（少量、最快）——保持原行为
    const star = CST_STAR_MAP[cnm] || CST_STAR_MAP[name]
    if (star && gotoStar(star, 70)) { post('goto', { name: cnm, cst: true }); return true }
    /* ② 通用路径（2026-09-21 补）：旧版只查上面那张手写表，表外的西方星座
     *    （人马座 / 摩羯座 / 白羊座…）一律返回 false —— 表现就是"有些星座能指、
     *    有些指不了"。现在按 SkyConstellations.ABBR（88 个全覆盖）反查缩写，
     *    再取该缩写下全部恒星求**几何中心**，视野放到 70° 看轮廓。 */
    const SC = window.SkyConstellations
    const AB = (SC && SC.ABBR) || {}
    let ab = AB[cnm] ? cnm : null
    if (!ab) for (const a in AB) if (AB[a] === cnm) { ab = a; break }
    if (!ab || !SC.abbrOf) return false
    const pts = starTable.filter(s => SC.abbrOf(s) === ab)
    if (!pts.length) return false
    let sx = 0, sy = 0, sz = 0
    for (const s of pts) {
      const ra = s.ra * 15 * Math.PI / 180, dec = s.dec * Math.PI / 180
      sx += Math.cos(dec) * Math.cos(ra); sy += Math.cos(dec) * Math.sin(ra); sz += Math.sin(dec)
    }
    const nn = Math.sqrt(sx * sx + sy * sy + sz * sz)
    if (!nn) return false
    const raH2 = Math.atan2(sy / nn, sx / nn) * 180 / Math.PI / 15
    const decD2 = Math.asin(sz / nn) * 180 / Math.PI
    lookAtRaDec(raH2, decD2, 0.6)
    stel.zoomTo(70 * Math.PI / 180, 0.6)
    clearTarget()
    /* ★ 同上：带中心地平坐标，否则云台侧只报「目标位置未知」、不转。 */
    const pa2 = azAltOf(raH2, decD2)
    post('goto', { name: name, cst: true, count: pts.length,
                   az: pa2 ? pa2.az : null, alt: pa2 ? pa2.alt : null })
    return true
  }

  /* ---------------- 中文星名标签（translateFn 反查） ---------------- */

  let enZhMap = {}    // enLower -> 星官名
  let enPopMap = {}   // enLower -> 通俗星名（俗名）
  let enOrigMap = {}  // enLower -> 原始英文名（保持大小写）
  let enFullMap = {}  // enLower -> 三段式：通俗-星官-英文

  // 太阳系天体三段式：通俗星名-星官名-英文名（引擎渲染标签 + 信息卡通用）
  const PLANET_ZH = {
    'mars': '火星-荧惑-Mars', 'jupiter': '木星-岁星-Jupiter', 'venus': '金星-太白-Venus',
    'mercury': '水星-辰星-Mercury', 'saturn': '土星-镇星-Saturn',
    'uranus': '天王星-Uranus', 'neptune': '海王星-Neptune', 'pluto': '冥王星-Pluto',
    'moon': '月球-太阴-Moon', 'sun': '太阳-日-Sun', 'earth': '地球-Earth'
  }

  function buildZhMap () {
    enZhMap = {}
    enPopMap = {}
    enOrigMap = {}
    enFullMap = {}
    for (const s of starTable) {
      if (s.name) {
        enOrigMap[s.name.toLowerCase().replace(/[*\s]/g, '')] = s.name
        if (s.name_zh) enZhMap[s.name.toLowerCase().replace(/[*\s]/g, '')] = s.name_zh
      }
    }
    /* ---------------- 俗名表（enPopMap）----------------
     *
     * 三段式 = 俗名-星官名-英文。这里只决定"俗名"那一格填什么。
     *
     * 俗名的两个来源，优先级从低到高：
     *   ① window.SkyCommonNames（tools 生成，183 条）
     *      ★ 注意：它里面**混着星官名**，例如 "北斗一": "Dubhe"。
     *        北斗一是星官编号名、不是俗名，但上游就是这么混着写的。
     *   ② stars-extra.json 的 name_zh_alt（166 条真俗名：天枢/玉衡/摇光/北极星…）
     *      —— 更准，因此**必须覆盖** ① 的结果。
     */
    if (window.SkyCommonNames) {
      for (const [zh, en] of Object.entries(window.SkyCommonNames)) {
        const k = en.toLowerCase().replace(/[*\s]/g, '')
        if (!enPopMap[k]) enPopMap[k] = zh
        if (!enOrigMap[k]) enOrigMap[k] = en
        /* 星表 name 字段缺失的星（Megrez/Mizar 只存 bayer）：用俗名反查星表补星官名 */
        if (!enZhMap[k]) {
          const star = starIndex[k] || starIndex[zh]
          if (star && star.name_zh) enZhMap[k] = star.name_zh
        }
      }
    }

    /* name_zh_alt：星表自带的**真俗名**，覆盖上面那份（2026-11-28）。
     *
     * 挑第一个与**星官名不同**的别名。为什么要求不同：
     *   enFullMap 的拼装是 `俗名 + '-' + 星官名 + '-' + 英文`，
     *   若两者逐字相同就会得到「北斗一-北斗一-Dubhe」这种重复。
     *   注意这不是"把两个名字合并成一个" —— 俗名和星官名各自的**位置**都保留着，
     *   只是当它们恰好是同一个词时不该重复写两遍。 */
    for (const s of starTable) {
      const alts = s.name_zh_alt
      if (!alts || !alts.length) continue
      const en = s.name || ''
      if (!en) continue
      const k = en.toLowerCase().replace(/[*\s]/g, '')
      const zhName = enZhMap[k] || s.name_zh || ''
      const popPick = alts
        .map(function (a) { return String(a || '').trim() })
        .find(function (t) { return t && t !== zhName })
      if (popPick) enPopMap[k] = popPick

      /* 别名也要能被搜索命中（北极星/织女/牛郎/天枢…）。
       * 注册进 starIndex 而不是只加在 findStar 里 —— 按名查询的路径不止一条：
       * findStar / hasStar / findStarsInText / searchStars 共用这一个索引。 */
      for (const alt of alts) {
        const ak = String(alt || '').trim()
        if (ak && !starIndex[ak.toLowerCase().replace(/[*\s]/g, '')]) {
          starIndex[ak.toLowerCase().replace(/[*\s]/g, '')] = s
        }
      }
    }

    /* ---------------- 拼装三段式（enFullMap）----------------
     * 规则只有一条：有几段就写几段，只去掉**逐字相同**的相邻重复。
     *   Dubhe : 俗名"天枢"、星官名"北斗一" → 天枢-北斗一-Dubhe
     *   Sirius: 俗名"天狼星"、星官名"天狼" → 天狼星-天狼-Sirius
     *   某些星: 俗名"北斗一"、星官名"北斗一"（上游把星官名当俗名写的）
     *           → 北斗一-Dubhe（只写一次，因为确实是同一个词） */
    const allKeys = new Set([...Object.keys(enZhMap), ...Object.keys(enPopMap)])
    for (const k of allKeys) {
      const pop = enPopMap[k] || ''
      const zh = enZhMap[k] || ''
      const en = enOrigMap[k] || k
      const seg = []
      if (pop) seg.push(pop)
      if (zh && zh !== pop) seg.push(zh)
      if (en) seg.push(en)
      if (seg.length) enFullMap[k] = seg.join('-')
    }
    /* ★ 星名别名并入索引（2026-09-28）：紫微星/北辰 → 北极星。
     *   并入 starIndex 而不是只在 findStar 里加分支 —— 因为按名查询的路径不止一条：
     *   findStar（定位）、hasStar（宿主消歧）、findStarsInText（在句子里扫星名）、searchStars…
     *   只在某一条里加，就会出现"这句能认、那句不认"的半吊子状态。 */
    for (const zh of Object.keys(STAR_ALIAS)) {
      const s = starAliasOf(zh)
      if (s) starIndex[zh] = s
    }
    /* ★ 再补一次：starAliasOf 依赖 starIndex 里已有 Polaris，
     *   而上面这轮循环时 starIndex 可能还没填好（星表是异步加载的）。
     *   所以等星表就绪后（loadStarTable 末尾会再调 buildZhMap）这里就是最终状态。
     *   同时把这几个传统别名接进 enPopMap，让显示名优先用它们并不必要 ——
     *   「北极星-勾陈一-Polaris」已经由 name_zh_alt 给出，这里只保证可搜索。 */
  }

  /** 恒星三段式：通俗-星官-英文（无中文则原样） */
  function zhFull (str) {
    if (!str) return str
    try {
      const k = String(str).toLowerCase().replace(/[*\s]/g, '')
      return enFullMap[k] || str
    } catch (e) { return str }
  }

  /* ---------------- 星空文化标签中文化（2026-09-20）----------------
   * 引擎把**星图上的标签**统一走 translateFn(domain, str)。实测 domain='skyculture'
   * 时 str 是文化文件里的**英文**名，而且星座/星官与星名混在同一域：
   *   西方：Eagle / Scales / Little Bear / Vega / Altair
   *   中国：Heavenly Market Left Wall / Room / Tail / Great Horn
   * ★ native 字段两套文化含义不同：西方是拉丁名（Aquila），中国才是中文（天市左垣）
   *   —— 所以不能只看 native。改为按文化文件建两张表：
   *     · 星座/星官：english / native / 缩写 → 中文（native 是中文就用它，否则查 88 星座表）
   *     · 星名      ：english → 中文（用 HIP 回查我们自己的星表 name_zh）
   * 这样**不依赖引擎的 i18n 行为**（引擎一升级就可能失效），
   * 且 xingguanByHip 这份映射同时供「所属星官」显示与 AI 问答使用。 */
  let cstLabelZh = {}      // 小写英文/拉丁/缩写 → 中文（星座 · 星官）
  let starLabelZh = {}     // 小写英文 → 中文（星名）
  let xingguanByHip = {}   // HIP 号 → 星官中文名

  const hasCJK = s => /[\u3400-\u9FFF]/.test(String(s || ''))
  const mapKey = s => String(s || '').toLowerCase().replace(/[*\s]/g, '')

  function buildCultureMaps (j) {
    cstLabelZh = {}; starLabelZh = {}; xingguanByHip = {}
    const ABBR = (window.SkyConstellations && window.SkyConstellations.ABBR) || {}
    const byHip = {}
    for (const s of starTable) if (s.hip && s.name_zh) byHip[s.hip] = s

    for (const c of (j.constellations || [])) {
      const cn = c.common_name || {}
      const abbr = String(c.id || '').split(' ').pop()        // "CON western Aql" → Aql
      const zh = hasCJK(cn.native) ? cn.native : (ABBR[abbr] || null)
      if (!zh) continue
      cstLabelZh[mapKey(cn.english)] = zh
      if (cn.native) cstLabelZh[mapKey(cn.native)] = zh
      if (abbr) cstLabelZh[mapKey(abbr)] = zh
      for (const line of (c.lines || [])) {
        for (const hip of line) if (hip && !xingguanByHip[hip]) xingguanByHip[hip] = zh
      }
    }
    /* ---------------- 星名标签（starLabelZh）----------------
     *
     * 星名标签用三段式（2026-11-11 用户要求）。引擎送进来的是**文化文件里的英文**
     * （"Weaving Girl"），不是星表名（"Vega"），所以按英文名查 enFullMap 走不通；
     * 这里按 HIP 拿到星表记录、用 displayName() 生成三段式塞进映射。
     * 星座/星官标签（cstLabelZh）保持单段中文，两者不能混。
     *
     * ★ 带编号的名字要特殊处理（2026-11-28）。
     *   引擎 skycultures.c:746-749 的逻辑是：
     *     if (number) {                   // 名字以罗马数字结尾
     *         tmp = name 截到数字之前       // "Curved Array I" → "Curved Array"
     *         tr  = sys_translate(tmp)     // ★ 只把**基名**送进来
     *         out = tr + number            // 编号由引擎自己拼（中文下转成汉字）
     *     }
     *   所以带编号的名字，整串永远到不了我们这里 —— 必须**额外注册基名**。
     *
     *   基名映射到什么？只能映射到「星官名去掉编号」（勾陈），不能映射到
     *   含编号的完整名，否则引擎再拼一次编号就变成「勾陈六 I」。
     *   而 520 个带编号名字里 474 个基名重复（Northern Pole I..V 都叫
     *   Northern Pole），映射到纯星官名后，兄弟星天然共用基名 + 各自的编号，
     *   这正是想要的效果。
     *
     *   有俗名的星（北极星）走另一条路：它在文化数据里还有一个**不带编号**的
     *   名字（Northern Star），那个会走整串翻译，从而拿到完整三段式。
     *   见 scripts/fix-culture-name-order.py —— 负责把不带编号的名字提到首位。 */
    const ROMAN_TAIL = /\s+[IVX]+$/
    /* 中文编号字符（勾陈一、北极二…），只去尾部一个 */
    const stripZhNum = (s) => String(s || '').replace(/[一二三四五六七八九十]+$/, '')

    /* ---------------- 显示名怎么拼 ----------------
     *
     *   · 有俗名（天枢/玉衡/北极星…）
     *       → 俗名-星官名-英文名：「玉衡-北斗五-Alioth」
     *   · 没有俗名（勾陈三/紫微左垣六…）
     *       → 只显示星官名：「勾陈三」
     *         这类星在中国星官体系里占多数，它们的名字就是"星官名+序号"，
     *         本来没有别名。硬拼英文（勾陈三-eps UMi）只会把画面搞乱。
     *
     * 英文名优先专名（name），没有才退到 bayer。 */
    function nameOf (star) {
      const popZh = (star.name_zh_alt && star.name_zh_alt[0]) || ''
      const enName = star.name
        || String(star.bayer || '').replace(/^\*\s*/, '').replace(/\s+/g, ' ').trim()
        || ''
      if (popZh && popZh !== star.name_zh) {
        return [popZh, star.name_zh, enName].filter(Boolean).join('-')
      }
      return star.name_zh || ''
    }

    /* 注册一条文化名 → 显示名。带编号的同时注册基名用于回落。 */
    function registerName (raw, star) {
      const full = nameOf(star)
      if (!raw || !full) return
      starLabelZh[mapKey(raw)] = full
      if (ROMAN_TAIL.test(raw)) {
        const base = mapKey(String(raw).replace(ROMAN_TAIL, ''))
        const xgBase = stripZhNum(star.name_zh || '') || star.name_zh || ''
        if (xgBase && !starLabelZh[base]) starLabelZh[base] = xgBase
      }
    }

    /* ① 先按文化数据建（保证「引擎会送什么名字」能被命中） */
    for (const [k, arr] of Object.entries(j.common_names || {})) {
      const hip = (String(k).match(/(\d+)/) || [])[1]
      const star = hip ? byHip[hip] : null
      if (!star) continue
      for (const o of (arr || [])) {
        if (o && o.english) registerName(o.english, star)
        if (o && o.native && hasCJK(o.native)) registerName(o.native, star)
      }
    }

    /* ② ★ 2026-11-28 新增：**星表兜底**。
     *
     *   实测问题：切到「西方星座」后大量星没有名字。
     *   根因是两套文化的数据量差了 30 倍 ——
     *     chinese/index.json  common_names 有 3027 条
     *     western/index.json  common_names 只有   97 条
     *   而引擎只在**文化数据里有记录**时才把名字送进 translateFn，
     *   所以西方文化下几千颗星根本不会来问我们，自然没有中文名。
     *
     *   修法：把星表里所有「有中文名的星」都用**它自己的英文名/Bayer 名**
     *   注册一遍。这样无论当前是哪套文化，只要引擎送来 `alf UMa` / `Dubhe`，
     *   都能拿到中文三段式。两套文化下的命名表现从此一致。 */
    for (const s of starTable) {
      if (!s.name_zh) continue
      if (s.name) registerName(s.name, s)
      const bayer = String(s.bayer || '').replace(/^\*\s*/, '').trim()
      if (bayer) registerName(bayer, s)
      /* 带星号的原始 bayer 也注册（文化文件里有时原样写 "* alf UMa"） */
      if (s.bayer && String(s.bayer).trim() !== bayer) registerName(String(s.bayer).trim(), s)
    }

    /* 调试导出（只读）：让外部探针读到最终映射表。
     * 有个这玩意儿，判断"某条文化英文名能不能翻译回中文"就不用靠猜了。 */
    if (typeof window !== 'undefined') {
      window.__labelDbg = function () {
        return {
          star: starLabelZh, cst: cstLabelZh, full: enFullMap,
          why: function (en) {
            const k = mapKey(en)
            return { key: k, zh: enZhMap[k], pop: enPopMap[k], full: enFullMap[k] }
          }
        }
      }
    }
  }

  /** 把 cultureKey 真正切到引擎。★ 必须在文化数据加载完成之后调用：
   *  过早设 current_id 会得到一个空文化（没有连线、没有名字）——实测踩过。
   *  失败一律上报宿主（宿主提示 + 记日志 + 回退），绝不静默。 */
  function applyCultureToEngine () {
    try {
      stel.core.skycultures.current_id = cultureKey
      const back = String(stel.core.skycultures.current_id)
      if (back !== cultureKey) { post('culture-fail', { want: cultureKey, back: back }); return false }
      return true
    } catch (e) {
      post('culture-fail', { want: cultureKey, err: String((e && e.message) || e) })
      return false
    }
  }

  /** 加载当前文化的 index.json 建映射。失败只告警不阻断
   *  （星图照常可用，只是标签回落英文）——引擎容易出问题，这里绝不能连累主流程。
   *  ★ 成功即视为"该文化数据可用"，此刻才把引擎切过去。 */
  function loadCultureLabels () {
    return fetch('data/skydata/skycultures/' + cultureKey + '/index.json')
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json() })
      .then(j => {
        buildCultureMaps(j)
        const ok = applyCultureToEngine()
        post('culture-labels', { key: cultureKey, cst: Object.keys(cstLabelZh).length, xg: Object.keys(xingguanByHip).length, applied: ok })
      })
      .catch(e => {
        console.warn('星空文化标签表加载失败:', e)
        post('culture-labels-fail', { key: cultureKey, err: String((e && e.message) || e) })
      })
  }

  /** 运行期切换星空文化（2026-09-28 抽出）。
   *  ★ 抽出原因：宿主有两条入口 —— ①直调 `api.setCulture`（同步返回布尔）；②引擎未就绪时
   *    走 postMessage 兜底。此前**只有 ① 有实现**，postMessage 那条在消息分发器的 switch
   *    里没有 case、落进 default 静默丢弃 —— 表现为"切换指令发出去了却毫无反应"。
   *    现在两条入口共用这一个实现，不再可能漂移。
   *  @returns {boolean|null} true=已切 ｜ null=引擎未就绪 ｜ false=读回校验失败（已上报） */
  function switchCulture (key) {
    const want = (key === 'western') ? 'western' : 'chinese'
    if (!stel) return null
    cultureKey = want
    const ok = applyCultureToEngine()   // 运行期切换时两套数据都已在库，可直接切
    loadCultureLabels()                 // 标签映射跟着换（失败不影响切换本身）
    return ok
  }

  /* ---------- 星官层级（象/垣 → 宿 → 星官，2026-09-21）----------
   * 数据来自 tools/skyculture/ 的 .fab 生成物（刘春滨中文星名扩展包，CC BY-SA 4.0；
   * 据伊世同《中西对照恒星图表 1950.0》、潘鼐《中国恒星观测史》、《仪象考成》）。
   * 与"星空文化"（图上画哪套连线）解耦：它描述的是传统中国星官体系的归属，
   * 与当前星图连线无关。★ 它比文化文件从 lines 推断的归属更权威，故晚加载覆盖。 */
  let xgHier = {}          // HIP → { g:星官, m:宿, e:象/垣, n:[名字…] }
  let groupNames = []      // 全部 宿/垣/象/星官 名（供问句扫描）

  function loadXingguanHierarchy () {
    return fetch('data/xingguan.json')
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json() })
      .then(j => {
        xgHier = j || {}
        const gset = {}
        let nM = 0
        for (const hip of Object.keys(xgHier)) {
          const r = xgHier[hip]
          if (!r) continue
          if (r.g) { xingguanByHip[hip] = r.g; gset[r.g] = 1 }   // 传统体系为准
          if (r.e) gset[r.e] = 1
          if (r.m) { gset[r.m] = 1; nM++ }
          // 传统名字并入别名索引（提高"用户说传统名"的命中率）
          // ★ 键是 addKey 归一化后的形态：空白被剥掉，所以是 'hip54061' 而不是 'hip 54061'
          const star = starIndex['hip' + hip]
          if (star && r.n) {
            for (const nm of r.n) {
              const k = String(nm).toLowerCase().replace(/[*\s()]/g, '')
              if (k && !starIndex[k]) starIndex[k] = star
              if (!star._names) star._names = []
              if (star._names.indexOf(nm) < 0) star._names.push(nm)
            }
          }
        }
        groupNames = Object.keys(gset).sort((a, b) => b.length - a.length)
        post('xingguan-ready', { hips: Object.keys(xgHier).length, groups: groupNames.length, withMansion: nM })
      })
      .catch(e => {
        console.warn('星官层级表加载失败:', e)
        post('xingguan-fail', { err: String((e && e.message) || e) })
      })
  }

  function zhName (str) {
    if (!str) return str
    try {
      const k = String(str).toLowerCase().replace(/[*\s]/g, '')
      if (PLANET_ZH[k]) return PLANET_ZH[k]      // 行星：通俗-星官-英文
      const star = zhFull(str)                    // 恒星：三段式
      if (star !== str) return star
      // 恒星表没命中 → 文化里的星名/星官名。这就是星图上星座/星官标签的中文化入口
      return starLabelZh[k] || cstLabelZh[k] || str
    } catch (e) { return str }
  }

  /* ---------------- 本地星表与搜索 ---------------- */

  function loadStarTable () {
    fetch('data/stars-extra.json')
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json() })
      .then(data => {
        starTable = data
        const addKey = (k, s) => {
          const key = k.toLowerCase().replace(/[*\s()]/g, '')
          if (key && !starIndex[key]) starIndex[key] = s
        }
        for (const s of data) {
          const zh = s.name_zh || ''
          const en = s.name || ''
          addKey(en, s)
          addKey(zh, s)
          if (s.flamsteed) addKey(s.flamsteed, s)
          if (s.bayer) addKey(s.bayer, s)
          if (s.hip) addKey('hip ' + s.hip, s)
          // displayName 变体："河鼓二 (Altair)" / "河鼓二-Altair"
          if (zh && en) {
            addKey(zh + ' (' + en + ')', s)
            addKey(zh + '-' + en, s)
          }
          /* ★ 星表自带别名（2026-11-28）：勾陈一→北极星、织女一→织女、
           *   河鼓二→牛郎、心宿二→大火、北斗一→天枢 …（151 个此前是死数据）。
           *   必须在这里注册 —— 本函数会重建 starIndex，在别处注册会被冲掉。
           *   同时补三段式变体，让「北极星-勾陈一-Polaris」这种显示名也能被搜到。 */
          const alts = s.name_zh_alt
          if (alts && alts.length) {
            for (const alt of alts) {
              addKey(alt, s)
              if (en) addKey(alt + '-' + en, s)
              if (!s._names) s._names = []
              if (!s._names.includes(alt)) s._names.push(alt)
            }
          }
        }
        // 中文俗名映射（"牛郎星"→Altair 等 183 个）：按英文名挂到对应星
        if (window.SkyCommonNames) {
          for (const [zhName, enName] of Object.entries(window.SkyCommonNames)) {
            const enK = enName.toLowerCase().replace(/[*\s()]/g, '')
            const star = starIndex[enK] || starIndex[zhName]
            if (star) {
              addKey(zhName, star)
              if (!star._names) star._names = []
              if (!star._names.includes(zhName)) star._names.push(zhName)
            }
          }
        }
        /* 辰星故国中文星名（HIP → 俗名 + 别名，据《仪象考成》/《星空帝国》）
         *
         * ★ 这个文件里 `zh` 字段是**俗名**（玉衡/天枢/帝），不是星官名；
         *   星官名（北斗五/北斗一/北极二）在 `aliases` 里。
         *   所以**绝不能**拿 r.zh 覆盖 s.name_zh（2026-11-28 踩过）：
         *   那样 name_zh 变成「玉衡」、而 name_zh_alt 也是「玉衡」，
         *   三段式拼装时俗名与星官名同值被去重，变成「玉衡-Alioth」，
         *   星官名「北斗五」整个消失。
         *   正确做法：只把 r.zh 补进别名列表，name_zh 保持不动。 */
        return fetch('data/zh-star-names.json')
          .then(r => { if (!r.ok) throw new Error(r.status); return r.json() })
          .then(zh => {
            const zs = (zh && zh.stars) || {}
            for (const s of starTable) {
              const r = s.hip && zs[s.hip]
              if (!r) continue
              if (r.zh && r.zh !== s.name_zh) {
                /* 俗名：补进别名列表，不碰 name_zh */
                if (!s.name_zh_alt) s.name_zh_alt = []
                if (s.name_zh_alt.indexOf(r.zh) < 0 && r.zh !== s.name_zh) {
                  s.name_zh_alt.unshift(r.zh)
                }
                addKey(r.zh, s)
              }
              for (const al of (r.aliases || [])) {
                const a = String(al).trim()
                if (!a || a.length > 6 || /^[A-Za-z]/.test(a)) continue
                addKey(a, s)
                if (!s._names) s._names = []
                if (!s._names.includes(a)) s._names.push(a)
              }
            }
            /* ★ STAR_ALIAS（紫微星 / 紫微 / 北辰 → Polaris）也要进 _names，
             *   否则 searchStars 扫不到 —— 它只拼 name/name_zh/displayName/_names。
             *   实测：修好 starAliasOf 的大小写后，hasStar('北辰') 为 true 但
             *   search('北辰') 仍返回空，就是差这一步。 */
            for (const zh of Object.keys(STAR_ALIAS)) {
              const s = starAliasOf(zh)
              if (!s) continue
              addKey(zh, s)
              if (!s._names) s._names = []
              if (!s._names.includes(zh)) s._names.push(zh)
            }
          })
          .catch(e => console.warn('中文星名表加载失败:', e))
          .then(() => {
            post('stars-ready', { count: starTable.length })
            buildZhMap()
            // 星官/星座标签中文化（依赖 starTable 的 hip → 中文名）；完成后接层级表
            return loadCultureLabels()
          })
          .then(() => loadXingguanHierarchy())
      })
      .catch(e => console.warn('星表加载失败:', e))
  }

  /**
   * 按名字查星：支持星表对象直接传入、裸名（中文/英文/Bayer/Flamsteed/HIP）、
   * displayName 完整格式（"河鼓二 (Altair)"、"牛郎星-河鼓二 (Altair)"）
   */
  function findStar (q) {
    if (!q) return null
    if (typeof q === 'object') return (q.ra !== undefined && q.dec !== undefined) ? q : null
    const k = String(q).toLowerCase().replace(/[*\s]/g, '')
    // 1. 精确 key（含 displayName 变体）
    if (starIndex[k]) return starIndex[k]
    if (starIndex['hip' + k]) return starIndex['hip' + k]
    // 1.5 手工星名别名（紫微星/北辰 → 北极星）。放在模糊之前，先于任何猜测。
    const al = starAliasOf(k)
    if (al) return al
    // 2. "中文 (英文)" 格式 → 拆解：优先星官名/英文，其次"俗名-星官名"连字符片段
    const m = k.match(/^(.+?)\((.+?)\)$/)
    if (m) {
      const en = starIndex[m[2].replace(/[*\s]/g, '')]
      if (en) return en
      for (const part of m[1].split(/[-—]/)) {
        const p = part.toLowerCase().replace(/[*\s]/g, '')
        if (p && starIndex[p]) return starIndex[p]
      }
    }
    // 3. 尾部模糊（≥2 字）：中文名多字输入 / 不完整输入
    if (k.length >= 2) {
      /* ★ 2026-09-28 收紧：旧版是 key.includes(k) —— "谁的键里含这个片段就返回谁"，
       *   而遍历顺序是任意的，于是**星官名片段**会抓到随便一个成员：
       *   说「紫微」（星官名）实际指到「少宰」，说「太微」「天市」同理。
       *   改成"以查询开头"：合法的模糊输入（"织女"→织女一、"天狼"→天狼星）本来就是前缀，
       *   而"紫微""太微"这类片段不再是任何一颗星的开头 ⇒ 宁可**解析不出**（宿主会说
       *   "未找到"、并给出近音候选），也不指错一颗星。 */
      for (const key of Object.keys(starIndex)) {
        if (key.startsWith(k)) return starIndex[key]
      }
      for (const s of starTable) {
        const zh = (s.name_zh || '').toLowerCase().replace(/[*\s]/g, '')
        const en = (s.name || '').toLowerCase().replace(/[*\s]/g, '')
        if ((zh && k.includes(zh)) || (en && k.includes(en))) return s
      }
    }
    return null
  }

  function searchStars (q) {
    if (!q) return []
    const k = q.toLowerCase().replace(/[*\s()]/g, '')
    const hits = []
    for (const s of starTable) {
      const dn = displayName(s)
      const names = (s._names || []).join('')
      const name = (s.name || '') + (s.name_zh || '') + (dn || '') + names + (s.flamsteed || '') + ' hip' + (s.hip || '')
      if (name.toLowerCase().replace(/[*\s()]/g, '').includes(k)) {
        hits.push(s)
        if (hits.length >= 12) break
      }
    }
    return hits
  }

  /* ---------------- 读接口：identify / skyStatus（语音助手 / AI 伴学用） ---------------- */

  /**
   * identify(opts?) —— 识别"当前视野中心（或指定方向）最近亮星"
   * opts 为空：引擎有选中星则识别选中星，否则识别视野中心；
   * opts: { ra, dec } 指定 J2000 坐标（小时/度）；{ az, alt } 指定地平坐标（度）；
   *       { maxDist=3 } 匹配角距阈值（度），取阈值内最亮星（语音场景要"显眼的星"）
   * @returns { via, fov, ra, dec, raFormatted, decFormatted, az, alt,
   *            found, distance, star: { displayName, name, name_zh, hip, mag, ra, dec, constellation } | null }
   */
  function identify (opts) {
    if (!stel || !starTable.length) return null
    let target = null   // { ra: 小时, dec: 度 }
    let via = 'center'
    const o = opts || {}
    try {
      if (o.ra != null && o.dec != null) {
        target = { ra: parseFloat(o.ra), dec: parseFloat(o.dec) }
        via = 'radec'
      } else if (o.az != null && o.alt != null) {
        const v = stel.s2c(parseFloat(o.az) * Math.PI / 180, parseFloat(o.alt) * Math.PI / 180)
        const icrf = stel.convertFrame(stel.core.observer, 'OBSERVED', 'ICRF', v)
        if (icrf) {
          const sph = stel.c2s(icrf)
          target = { ra: stel.anp(sph[0]) * 12 / Math.PI, dec: stel.anpm(sph[1]) * 180 / Math.PI }
          via = 'azalt'
        }
      } else {
        // 引擎选中星优先（用户点选 / 搜索后 selection）
        const sel = stel.core.selection
        if (sel) {
          try {
            const radec = sel.getInfo('radec')
            if (radec) {
              const sph = stel.c2s(radec)
              target = { ra: stel.anp(sph[0]) * 12 / Math.PI, dec: stel.anpm(sph[1]) * 180 / Math.PI }
              via = 'selection'
            }
          } catch (e) { /* ignore */ }
        }
        if (!target) {
          // 视野中心：getTree().observer.azalt 是 OBSERVED 系方向向量
          const tree = stel.core.getTree()
          const azalt = tree && tree.observer ? tree.observer.azalt : null
          if (azalt) {
            const icrf = stel.convertFrame(stel.core.observer, 'OBSERVED', 'ICRF', [azalt[0], azalt[1], azalt[2], 1])
            if (icrf) {
              const sph = stel.c2s(icrf)
              target = { ra: stel.anp(sph[0]) * 12 / Math.PI, dec: stel.anpm(sph[1]) * 180 / Math.PI }
              via = 'center'
            }
          }
        }
      }
    } catch (e) { return null }
    if (!target) return null

    // 目标方向的地平坐标（太阳系天体与恒星要在同一坐标系里比角距）
    const p = azAltOf(target.ra, target.dec)

    /* ---------- 指向识别：**按亮度分级查找**（2026-09-24 重写）----------
     * 用户要求："附近的星要按亮度来排，没有高亮才排低亮"。
     * 旧规则是"在固定 3° 圆里挑最亮的一颗"，于是"5 等星离你 1°、天狼星离你 4°"时
     * 报的是那颗 5 等星 —— 现场看起来就是"指向栏认错了星"（人一眼看到的是亮星）。
     * 新规则：分三档，**越亮的允许偏开越多**；先把高亮档找完，没有才退到下一档：
     *   ① mag ≤ 1.5  半径 5°   一眼能认出的亮星（含 太阳/月亮/金星/木星）
     *   ② mag ≤ 3.5  半径 3°   星座主星
     *   ③ mag ≤ 6.5  半径 2°   低亮：要凑得很近才认
     * 每一档内仍取"最亮"，同亮取更近的。命中距离 > 2° 时标 near，界面显示「（附近）」
     * —— 偏差多少就报多少，只是措辞上让人知道"它在附近，不是正指着它"。 */
    // SOLAR_LIST 已提到模块作用域（visibleSolar 也要用），此处直接引用
    const TIERS = [{ maxMag: 1.5, radius: 5.0 }, { maxMag: 3.5, radius: 4.0 }, { maxMag: 6.5, radius: 3.0 }]
    /*                        ↑ 低亮档保持旧版的 3°：不能因为"优先亮星"就把暗星找得更难，
     *                          否则空白天区会更容易报「附近无亮星」（用户明确不喜欢"不显示"）。 */

    // 太阳系天体：一次算好各自的地平角距（引擎对象优先，退星历）
    const solars = []
    if (p) {
      try {
        const va = stel.s2c(p.az * Math.PI / 180, p.alt * Math.PI / 180)   // OBSERVED 系单位向量
        for (const [zh, en, mag] of SOLAR_LIST) {
          const pos = solarAzAlt(en)
          if (!pos) continue
          const vb = stel.s2c(pos.az * Math.PI / 180, pos.alt * Math.PI / 180)
          const dot = va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]
          solars.push({ zh: zh, en: en, mag: mag, alt: pos.alt, d: Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI })
        }
      } catch (e) { /* ignore */ }
    }

    let best = null, bestD = 0, solarHit = null
    for (const t of TIERS) {
      // ① 该亮度档的恒星：取最亮的（同亮取近）
      let sBest = null, sD = 0
      for (const s of starTable) {
        if (typeof s.mag !== 'number' || s.mag > t.maxMag) continue
        const d = angularDist(target.ra * 15, target.dec, s.ra * 15, s.dec)
        if (d > t.radius) continue
        if (!sBest || s.mag < sBest.mag || (s.mag === sBest.mag && d < sD)) { sBest = s; sD = d }
      }
      // ② 该亮度档的太阳系天体：同样取最亮
      let pBest = null
      for (const q of solars) {
        if (q.mag > t.maxMag || q.d > t.radius) continue
        if (!pBest || q.mag < pBest.mag || (q.mag === pBest.mag && q.d < pBest.d)) pBest = q
      }
      if (!sBest && !pBest) continue                       // 本档没有 → 退下一档
      // 同一档内恒星与天体比亮度（同亮时太阳系天体优先：它是用户更可能问的对象）
      if (pBest && (!sBest || pBest.mag <= sBest.mag)) solarHit = pBest
      else { best = sBest; bestD = sD }
      break
    }

    const hitD = solarHit ? solarHit.d : (best ? bestD : null)
    const out = {
      via: via,
      fov: (stel.core.fov || 0) * 180 / Math.PI,
      ra: target.ra, dec: target.dec,
      raFormatted: fmtRa(target.ra), decFormatted: fmtDec(target.dec),
      az: p ? p.az : null, alt: p ? p.alt : null,
      found: !!(solarHit || best),
      distance: hitD,
      near: hitD != null && hitD > 2.0,
      /* 太阳系天体单列一栏：它不是恒星，没有星等/星座/星官，
       * 界面不能按恒星那套渲染（否则会显示 undefined 或错标星官）。 */
      solar: solarHit ? { zh: solarHit.zh, en: solarHit.en, alt: solarHit.alt, near: hitD > 2.0 } : null,
      star: (!best || solarHit) ? null : {
        displayName: displayName(best), name: best.name || null, name_zh: best.name_zh || null,
        hip: best.hip || null, mag: best.mag, ra: best.ra, dec: best.dec,
        constellation: constellationOf(best),
        xingguan: xingguanByHip[best.hip] || null,   // 中国星官（与星座分列，避免混为一谈）
        /* ★ 宿与三垣/四象（2026-09-29 补）：信息卡那侧早就显示了，宿主这条却一直没带 ——
         *   于是指向条总是缺「宿 · 象/垣」（用户说的"信息缺少"），两处口径也不一致。
         *   starFacts 里本来就有这两项，这里只是接上（T15-6 就是因此才抓出来的）。 */
        mansion: (xgHier[best.hip] && xgHier[best.hip].m) || null,      // 所属二十八宿
        enclosure: (xgHier[best.hip] && xgHier[best.hip].e) || null,    // 所属三垣/四象
        near: hitD > 2.0
      }
    }
    post('identify', out)
    return out
  }

  /**
   * skyStatus(opts?) —— 当前地平线上方亮星列表（读接口）
   * opts: { minAlt=15(度), maxMag=3.5, limit=12(≤50), sort='alt'|'az'|'mag' }
   * @returns { at: {lat,lng,utc}, fov, minAlt, maxMag, visibleCount,
   *            stars: [{ displayName, name, name_zh, hip, mag, ra, dec, az, alt, constellation }] }
   */
  function skyStatus (opts) {
    if (!stel || !starTable.length) return null
    const o = opts || {}
    const minAlt = o.minAlt != null ? parseFloat(o.minAlt) : 15
    const maxMag = o.maxMag != null ? parseFloat(o.maxMag) : 3.5
    const limit = o.limit != null ? Math.min(50, Math.max(1, parseInt(o.limit) || 1)) : 12
    const sort = o.sort || 'alt'
    const rows = []
    for (const s of starTable) {
      if (typeof s.mag !== 'number' || s.mag > maxMag) continue
      const p = starAzAlt(s)
      if (!p || p.alt < minAlt) continue
      /* ★ 只放「原始事实」，把 displayName()/constellationOf() 推迟到 slice 之后
       *   （2026-09-20）。这两个都是拼字符串 + 查中文名表；旧版在循环里对**每颗**
       *   通过筛选的星都算一次，而最终只返回 limit(12~50) 条 —— maxMag 4.5 时
       *   要做上千次、其中绝大多数立刻被丢掉。 */
      rows.push({
        _s: s, name: s.name || null, name_zh: s.name_zh || null,
        hip: s.hip || null, mag: s.mag, ra: s.ra, dec: s.dec,
        az: Math.round(p.az), alt: Math.round(p.alt)
      })
    }
    if (sort === 'mag') rows.sort((a, b) => a.mag - b.mag)
    else if (sort === 'az') rows.sort((a, b) => a.az - b.az)
    else rows.sort((a, b) => b.alt - a.alt)
    const obs = stel.core.observer
    /* 只为真正要返回的那几条补齐显示名与星座（_s 是内部引用，不外发） */
    const picked = rows.slice(0, limit).map(r => {
      const s = r._s
      return {
        displayName: displayName(s), name: r.name, name_zh: r.name_zh, hip: r.hip,
        mag: r.mag, ra: r.ra, dec: r.dec, az: r.az, alt: r.alt,
        constellation: constellationOf(s)
      }
    })
    const out = {
      at: {
        lat: obs.latitude * 180 / Math.PI,
        lng: obs.longitude * 180 / Math.PI,
        utc: mjdNow()
      },
      fov: (stel.core.fov || 0) * 180 / Math.PI,
      minAlt: minAlt, maxMag: maxMag,
      visibleCount: rows.length,
      stars: picked
    }
    post('skyStatus', out)
    return out
  }

  function openSearch (q) {
    const box = $('#search-results')
    if (!q) { box.classList.remove('open'); box.innerHTML = ''; return }
    const hits = searchStars(q)
    searchOpen = true
    box.classList.add('open')
    if (!hits.length) {
      box.innerHTML = '<div class="sr-empty">没有匹配的星星（试试 HIP 编号）</div>'
      return
    }
    box.innerHTML = hits.map((s, i) =>
      '<div class="sr-item" data-i="' + i + '"><span>' + displayName(s) + '</span>' +
      '<span class="sr-mag">' + (typeof s.mag === 'number' ? '星等 ' + s.mag.toFixed(2) : '') + '</span></div>'
    ).join('')
    box.querySelectorAll('.sr-item').forEach(el => {
      el.addEventListener('mousedown', () => {
        gotoStar(hits[parseInt(el.dataset.i, 10)], 8)
        $('#search').value = displayName(hits[parseInt(el.dataset.i, 10)])
        box.classList.remove('open')
      })
    })
  }

  /* ---------------- 选中天体 ---------------- */

  /* ★ 选中态重算做「首帧立即 + 150ms 尾帧补发」节流（2026-09-20）。
   *   引擎的 change 回调极频繁（渲染/动画期间任何属性变化都会触发），而
   *   updateSelection 每次都做 getInfo('radec') + convertFrame + c2s + 星表反查。
   *   旧版无节流，拖动星图时这些重活会被高频执行。节流后拖动不卡，停下来仍会
   *   更新到最终选中态（尾帧补发，不会漏掉最后一次变化）。 */
  let selTimer = null, selPending = false
  function scheduleSelectionUpdate () {
    if (selTimer) { selPending = true; return }
    updateSelection()
    selTimer = setTimeout(function () {
      selTimer = null
      if (selPending) { selPending = false; scheduleSelectionUpdate() }
    }, 150)
  }

  /* 用户亲手在星图上点选的时间戳（2026-09-24）：用来把"用户点了某个天体"与
   * "引擎自己触发的选中态变化"区分开 —— 前者是显式指令（宿主按最高优先级处理，
   * 压住自动回传），后者只是自动来源。不做这个区分，就没法实现
   * "对话指星优先于点选/自动回传"这条优先级。 */
  let lastPickAt = 0
  /* 上一次因"用户重复点同一颗星"而补发 selection 的时间（2026-10-10），用于限流。 */
  let lastUserPostAt = 0

  function setupChange () {
    try {
      document.addEventListener('pointerdown', function () { lastPickAt = Date.now() }, true)
    } catch (e) { /* ignore */ }
    stel.change(function (obj, attr) {
      if (attr === 'hovered') return
      scheduleSelectionUpdate()
    })
  }

  /* ---------- 天体身份解析与统一渲染（2026-09-29）----------
   * 起因（用户）："信息卡经常信息缺少或者对不上，同一颗星信息也不统一。"
   * 两个病分开治：
   *   ① 对不上 = 旧版拿**坐标**猜星表条目（容差 1.2°×1°，还取"第一个命中"）——
   *      行星会被隔壁暗星顶掉（火星→水位增六），恒星也会被叫成邻星；
   *   ② 不统一 = 卡片、搜索点选各走一套取名与字段（#info-const 一直是空的）。
   * 现在统一为：**先认身份（HIP → 名字 → 收紧的坐标兜底），再按同一份事实渲染**。 */
  const INFO_COORD_TOL_ARCSEC = 0.3 * 3600;   // 坐标兜底允许的最大角距：0.3°（约 18 角分）
  /** 引擎对象 → 本地星表条目（附"靠什么认出来的"，便于诊断）。
   *  @returns {{star:object, via:string}|null} */
  function localStarOf (sel, raH, decD) {
    const ds = (sel && sel.designations) ? (sel.designations() || []) : []
    // ① HIP：引擎对象的身份，最可靠（本地星表按 hip 建过索引）
    for (const d of ds) {
      const m = /HIP\s*(\d+)/i.exec(String(d))
      if (m) { const s = starIndex['hip' + m[1]]; if (s) return { star: s, via: 'hip' + m[1] } }
    }
    // ② 名字精确匹配（英文专名 / 中文俗名 / 星官传统名 / 手工别名）
    for (const d of ds) {
      const nm = String(d).replace(/^NAME\s+/i, '').trim()
      if (!nm || /^HIP/i.test(nm)) continue
      const k = nm.toLowerCase().replace(/[*\s]/g, '')
      const s = starIndex[k] || starAliasOf(k)
      if (s) return { star: s, via: 'name:' + nm }
    }
    // ③ 坐标兜底：**收紧到 0.3° 且取最近者**（旧版 1.2°×1° + 第一个命中）
    if (starTable.length && raH != null && decD != null) {
      let best = null, bd = Infinity
      for (const s of starTable) {
        if (typeof s.ra !== 'number' || typeof s.dec !== 'number') continue
        if (Math.abs(s.ra - raH) > 0.05 || Math.abs(s.dec - decD) > 0.6) continue
        const d = angularDist(s.ra * 15, s.dec, raH * 15, decD) * 3600
        if (d < bd) { bd = d; best = s }
      }
      if (best && bd <= INFO_COORD_TOL_ARCSEC) return { star: best, via: 'coord' + (bd / 60).toFixed(1) + "'" }
    }
    return null
  }
  /** 一颗星的**统一身份行**：星官（星官） · 宿 · 三垣/四象 · 星座。
   *  ★ 与宿主指向条（ui.js 的 pointInfo）**同口径同顺序** —— 两处不一致就是"同一颗星两套说法"。
   *  ★ 象/垣放中间：中国体系三项连在一起，最后才是西方星座，不把两套体系混着排。 */
  function starIdentityLine (star) {
    if (!star) return ''
    const h = xgHier[star.hip] || null
    const g = xingguanByHip[star.hip] || (h && h.g) || ''
    return [(g ? g + '（星官）' : ''), (h && h.m) || '', (h && h.e) || '',
      constellationOf(star) || ''].filter(Boolean).join(' · ')
  }
  /* ---------------- 天体真实影像（2026-11-11） ----------------
   * ① index.json：人工逐张核对过的单星特写（source/credit/license 齐全）。
   * ② fields.json：其余常用星的 DSS2 真实巡天底片，由 scripts/gen-star-fields.js
   *    按 HIP/RA/Dec 从 APK 里已在用的全天 HiPS 瓦片生成，圆环标出该星位置。
   * ★ 不做"自动搜图"：实测按星名全文搜索会撞同名杂物（Shaula→巡逻艇、
   *   Alioth→1891 年发动机、Dubhe→救生艇），Commons/Wikipedia 图床还会 429。
   *   恒星本来就是点源，稳定全覆盖、许可清楚的是它所在天区的真实底片。 */
  let photoIndex = {}
  let fieldIndex = {}
  let fieldMeta = null
  let photoLoaded = false
  function loadPhotoIndex () {
    if (photoLoaded) return
    photoLoaded = true
    fetch('data/stars/photos/index.json')
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json() })
      .then(arr => {
        for (const p of (arr || [])) if (p && p.hip) photoIndex[p.hip] = p
        console.log('[photo] 特写索引就绪：' + Object.keys(photoIndex).length + ' 条')
      })
      .catch(e => console.warn('[photo] 特写索引加载失败:', e.message))
    fetch('data/stars/photos/fields.json')
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json() })
      .then(j => {
        fieldMeta = (j && j._meta) || null
        for (const f of ((j && j.stars) || [])) if (f && f.hip) fieldIndex[f.hip] = f
        console.log('[photo] 星野索引就绪：' + Object.keys(fieldIndex).length + ' 条')
      })
      .catch(e => console.warn('[photo] 星野索引加载失败:', e.message))
  }

  let curPhotoSrc = ''
  /** 切换卡片顶部影像：特写优先 → DSS 真实星野 → 都没有则整块隐藏（不留空框）
   *  ★ 新图预加载完成才替换 src：旧图一直可见，换星不再黑一帧 / 不再重播淡入；
   *    圆环位置随新图一起生效，不会先消失再冒出来。 */
  function setInfoPhoto (star) {
    const wrap = $('#info-photo-wrap')
    const img = $('#info-photo')
    const cred = $('#info-photo-credit')
    const ring = $('#info-photo-ring')
    if (!wrap || !img) return
    const hip = star && star.hip
    const p = hip ? photoIndex[hip] : null
    const f = (!p && hip) ? fieldIndex[hip] : null
    if (!p && !f) {
      curPhotoSrc = ''
      wrap.classList.add('hidden')
      wrap.classList.remove('field')
      img.classList.remove('on')
      img.removeAttribute('src')
      img.removeAttribute('alt')
      // 别把上一颗星的模式/圆环坐标/署名留在这里，免得被读屏或下次复用
      if (ring) { ring.classList.remove('on'); ring.style.left = ''; ring.style.top = '' }
      if (cred) cred.textContent = ''
      return
    }
    const isField = !!f
    const src = isField ? f.tile : 'data/stars/photos/' + p.file
    const apply = function () {
      if (curPhotoSrc !== src) return          // 快速连点：丢弃过期的预加载
      img.onload = null; img.onerror = null
      wrap.classList.toggle('field', isField)
      wrap.classList.remove('hidden')
      img.alt = isField
        ? (f.zh + ' 所在天区的 DSS2 真实巡天底片，圆环标出该星')
        : (p.caption || p.zh || '')
      if (cred) cred.textContent = isField
        ? ((fieldMeta && fieldMeta.credit) || 'DSS2 · STScI/NASA, colored & HiPS by CDS')
        : (p.credit || '')
      img.src = src
      img.classList.add('on')
      if (ring) {
        if (isField) {
          // fields.json 的 cx/cy 是瓦片内归一化像素坐标，容器 1:1 铺满才不会错位
          ring.style.left = (f.cx * 100) + '%'
          ring.style.top = (f.cy * 100) + '%'
          ring.classList.add('on')
        } else ring.classList.remove('on')
      }
    }
    curPhotoSrc = src
    if (img.getAttribute('src') === src) { apply(); return }   // 同图：只同步文字/圆环
    const pre = new Image()
    pre.onload = apply
    pre.onerror = function () { /* 新图坏了就保留旧图，别把整张卡片闪没 */ }
    pre.src = src
  }

  let lastCardKey = ''

  /** 统一填充信息卡：卡片 / 搜索点选 / goto 共用这一份渲染，
   *  杜绝"同一颗星在两条路径上两套说法"。
   *  ★ setupChange() 按帧回调（见 updateSelection 里 1788 行注释的实测），
   *    每帧都切图 + 重播淡入会让卡片一直闪。按天体身份去重：同一颗星只刷
   *    会随时间变化的 az/alt 数值，真的换星才动图片与动画。 */
  function fillInfoCard (o) {
    const key = (o.name || '') + '|' +
      (o.raH == null ? '' : Number(o.raH).toFixed(3)) + '|' +
      (o.decD == null ? '' : Number(o.decD).toFixed(3))
    const same = key === lastCardKey
    lastCardKey = key
    $('#info-name').textContent = o.name || '未知天体'
    /* 恒星 → 身份行（星官·宿·象·星座）；系内天体 → 观测事实行（由调用方给 o.sub）。
     * 两条都走这一个字段，保证"同一种对象在同一处、同一种口径"。 */
    $('#info-const').textContent = o.star ? starIdentityLine(o.star) : (o.sub || '')
    $('#info-mag').textContent = (typeof o.mag === 'number') ? o.mag.toFixed(2) : '—'
    $('#info-radec').textContent = (o.raH != null && o.decD != null) ? (fmtRa(o.raH) + ' / ' + fmtDec(o.decD)) : '—'
    $('#info-azalt').textContent = (o.az != null) ? (fmtDeg(normAz(o.az)) + ' / ' + fmtDeg(o.alt)) : '—'
    /* ★ 「可见时段」（升起/中天/落下）暂**不上卡片**（2026-09-29 自查后撤下）：
     *   用"太阳中天必须≈当地正午"这条硬判据一验，算出来的是**深夜** —— 时基不可信。
     *   给公开演示算错的"几点能看到"，比不显示糟得多。等 riseTransitSet 改成
     *   用引擎采样（与已经可信的 az/alt 同一条路径）并验过太阳之后，再放上来。
     *   ★ 在那之前，宁可这一行不存在。 */
    if (!same) {
      setInfoPhoto(o.star)
      const card = $('#info-card')
      card.classList.remove('hidden')
      card.classList.remove('swap')
      void card.offsetWidth
      card.classList.add('swap')
    }
  }

  /** 系内天体的**扩展事实**（2026-09-29）：能取到才填，取不到就不写 ——
   *  引擎各版本对 StelObject 信息键的支持不完全一致，绝不能凭猜写死。
   *  键义（Stellarium 约定）：distance = 地心距(AU)、angularSize = 视直径(弧度)、
   *  phase / illumination = 被照亮比例(0~1)。 */
  /* 各天体的物理半径（km）与天文单位 —— 引擎不给视直径时自己算：
   * 视直径 = 2·atan(R / 地心距)。数值取自 IAU/NASA 常用值，量级用途足够。 */
  const BODY_RADIUS_KM = {
    sun: 696340, moon: 1737.4, mercury: 2439.7, venus: 6051.8, mars: 3389.5,
    jupiter: 69911, saturn: 58232, uranus: 25362, neptune: 24622, pluto: 1188.3
  }
  const AU_KM = 149597870.7
  function solarFacts (sel, key) {
    const g = k => { try { const v = sel.getInfo(k); return (typeof v === 'number' && isFinite(v)) ? v : null } catch (e) { return null } }
    const out = []
    const distAu = g('distance')
    if (distAu != null) {
      /* ★ 自适应单位（2026-09-30 用户实测："地月地心距 0.00AU？"）：
       *   月球的地心距约 0.0026 AU —— 按 AU 保留两位就是 0.00，等于没给。
       *   近的用「万公里」（月球 ≈ 38.4 万公里，现场也习惯这么讲），远的仍用 AU。 */
      out.push(distAu < 0.05
        ? '地心距 ' + (distAu * AU_KM / 10000).toFixed(1) + ' 万公里'
        : '地心距 ' + distAu.toFixed(2) + ' AU')
    }
    /* 视直径：本版引擎没有 angularSize（键名换了几个都不给），于是**自己算**。
     * ★ 兜底保护：算出来的角径若超过 1°（月球/太阳都在 0.5° 左右），说明
     *   引擎给的 distance 单位不是 AU —— 宁可不出，也不印一个荒唐的数。 */
    const firstNum = (...keys) => { for (const k of keys) { const v = g(k); if (v != null) return v } return null }
    let angRad = firstNum('angularSize', 'angular_size', 'angularDiameter', 'size', 'diameter')
    if ((angRad == null || !(angRad > 0)) && distAu != null && key && BODY_RADIUS_KM[key]) {
      const a = 2 * Math.atan(BODY_RADIUS_KM[key] / (distAu * AU_KM))
      if (a > 0 && a < Math.PI / 180) angRad = a
    }
    if (angRad != null && angRad > 0) {
      const asec = angRad * 180 / Math.PI * 3600
      out.push('视直径 ' + (asec >= 60 ? (asec / 60).toFixed(1) + "'" : asec.toFixed(1) + '"'))
    }
    const lit = (g('phase') != null) ? g('phase') : g('illumination')
    /* ★ 只在"看得出来缺相"时才显示（2026-09-30 用户问："海王星照亮 100% 是什么意思"）：
     *   外行星从地球上几乎永远看是"满相"—— 海王星的相位角最大不到 2°，
     *   照亮比例 ≥ 99.9%，所以"100%"是**对的**、却是**没有信息量**的一栏，
     *   摆在公开演示里只会让人起疑。内行星（水星/金星）与火星在方照前后会明显缺相，
     *   那才值得显示。（月球的距离/相位引擎不给，另说。） */
    if (lit != null && lit < 0.995) out.push('照亮 ' + Math.round(lit * 100) + '%')
    /* ★ 月球的距离与相位本引擎不提供（实测 distance/angularSize/phase 全为空），
     *   所以月球那行目前只有「太阳系天体」四个字。
     *   月相本来可以用几何精确算出来（日地距 ≫ 地月距 ⇒ 照亮 =(1−cos 日月角距)/2），
     *   我实现过一版，但**在无头环境里验不出来**（引擎对象的 radec 取不到）——
     *   按本项目规矩：验不了就不上线。留作待办，在平板上做（那里引擎状态是真实的）。 */
    return out
  }

  /** 升起 / 中天 / 落下（当地时钟 HH:MM），从"现在"起算 24 小时。
   *  做法：只用已有的 jdToLst + raDecToAltAz 扫一遍高度曲线（4 分钟一步，穿越处细化），
   *  不依赖引擎的升落接口 —— 实测各版本键名不一致，拿不到。
   *  @returns {{rise:number|null, transit:number, set:number|null, text:string}|null}
   *    时刻为"距现在多少分钟"；恒显 / 恒隐 / 今天不升 时相应字段为 null。 */
  function riseTransitSet (raH, decD) {
    if (raH == null || decD == null || !stel || !stel.core || !stel.core.observer) return null
    const obs = stel.core.observer
    const lat = obs.latitude * 180 / Math.PI, lon = obs.longitude * 180 / Math.PI
    const jd0 = mjdNow()                       // ★ 注意：mjdNow() 实际返回的是 JD
    /* ★★ 为什么用本地公式、而不是"临时改 observer.utc 再问引擎"（2026-09-30 实测）★★
     *   一开始就是本地公式；后来怀疑它不准，于是改成"拨引擎时钟 + 逐点问引擎"。
     *   实测**行不通**：那版扫出来的高度曲线是平的（太阳"整夜在地平线上"、中天=现在）——
     *   原因是 `stel.core.observer.utc` 的写入**不会在同步循环里生效**，引擎只在它自己的
     *   更新 tick 里读这个值。同步紧循环里改它，等于没改。
     *   所以升落只能自己算（本函数），而且**本地公式与引擎是两套独立实现** ——
     *   校准它们要靠外部判据（太阳中天≈当地正午），不能拿引擎的"当前方位"去对，
     *   因为无头环境下引擎时刻本身就可能是错的（本次实测差了好几个月）。 */
    const altAt = tMin => raDecToAltAz(raH, decD, lat, 0, jdToLst(jd0 + tMin / 1440, lon) - raH * 15).alt
    const STEP = 2                                  // 2 分钟一步：演示够用
    let maxAlt = -999, tMax = 0, rise = null, set = null
    let prev = altAt(0)
    if (prev > maxAlt) { maxAlt = prev; tMax = 0 }
    for (let t = STEP; t <= 24 * 60; t += STEP) {
      const a = altAt(t)
      if (a > maxAlt) { maxAlt = a; tMax = t }
      if (prev < 0 && a >= 0 && rise == null) rise = t - STEP
      if (prev >= 0 && a < 0 && set == null) set = t - STEP
      prev = a
    }
    const HHMM = tMin => {
      const d = new Date(Date.now() + tMin * 60000)
      return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2)
    }
    let text
    if (maxAlt <= 0) text = '今天不升起（现在在地平线下）'
    else if (rise != null && set != null) text = '升 ' + HHMM(rise) + ' · 中天 ' + HHMM(tMax) + ' · 落 ' + HHMM(set)
    else if (rise != null) text = '升 ' + HHMM(rise) + ' · 中天 ' + HHMM(tMax) + '（24 小时内不落）'
    else if (set != null) text = '已在地平线上 · 中天 ' + HHMM(tMax) + ' · 落 ' + HHMM(set)
    else text = '整夜在地平线上 · 中天 ' + HHMM(tMax)
    return { rise, transit: tMax, set, text }
  }

  /** '火星' / '月亮' / 'Mars' → 引擎用的英文键（'mars' / 'moon'…），认不出返回 ''。 */
  function solarEnOf (q) {
    const s = String(q || '').trim()
    if (!s) return ''
    const k = s.toLowerCase().replace(/[*\s]/g, '')
    if (PLANET_ZH[k]) return k                       // 直接给英文名
    if (s === '月亮' || s === '月球') return 'moon'
    if (s === '太阳' || s === '日') return 'sun'
    for (const en of Object.keys(PLANET_ZH)) {
      const first = PLANET_ZH[en].split('-')[0]
      if (first === s) return en
    }
    return ''
  }

  let manualInfo = false   // 手动 goto 的信息卡（不被引擎无 selection 回调抹掉）
  let lastSelKey = ''      // ★ 上次回传的选中键：引擎 change 回调极频繁，无去重会刷爆宿主

  function updateSelection () {
    const sel = stel && stel.core ? stel.core.selection : null
    if (!sel) {
      lastSelKey = ''
      lastCardKey = ''      // 卡片隐藏过，下次选中同一颗也要重新显示（不能命中去重）
      if (!manualInfo) $('#info-card').classList.add('hidden')
      return
    }
    manualInfo = false
    try {
      const radec = sel.getInfo('radec')
      if (!radec) return
      const obs = stel.core.observer
      const pos = stel.convertFrame(obs, 'ICRF', 'OBSERVED', radec)
      const sph = pos ? stel.c2s(pos) : null
      const az = sph ? stel.anp(sph[0]) * 180 / Math.PI : null
      const alt = sph ? stel.anpm(sph[1]) * 180 / Math.PI : null
      // radec 是 ICRF 笛卡尔向量 → c2s 转 J2000 球坐标（信息卡显示 + 星表匹配用）
      let raH = null, decD = null
      try {
        const sph0 = stel.c2s(radec)
        raH = stel.anp(sph0[0]) * 12 / Math.PI
        decD = stel.anpm(sph0[1]) * 180 / Math.PI
      } catch (e) { /* ignore */ }
      /* ★★ 定名：**先认身份，再按同一份事实渲染**（2026-09-29）★★
       * 太阳系天体按 PLANET_ZH 定名、绝不参与星表匹配（否则会被隔壁暗星顶掉，
       * 实测火星曾被叫成「水位增六」）；其余交给 localStarOf() 按
       * HIP → 名字 → 收紧后的坐标兜底 认身份；认到的条目由 fillInfoCard() 统一渲染。 */
      const names = sel.designations ? sel.designations() : []
      let raw = ''
      for (const n of names) { if (!/^NAME /.test(n) && !/^HIP/.test(n)) { raw = n; break } }
      if (!raw && names.length) raw = names[0].replace(/^NAME /, '')
      const vmag = sel.getInfo('vmag')
      const isSolarObj = !!PLANET_ZH[String(raw).toLowerCase().replace(/[*\s]/g, '')]
      let name = raw, star = null, sub = ''
      if (isSolarObj) {
        name = zhName(raw)                     // 火星-荧惑-Mars
        /* ★ 系内天体也要有"扩展卡"（2026-09-29 用户提出）：
         *   恒星那条身份行放的是星官·宿·象·星座；行星没有这些，就放**观众最常问、
         *   而且真的能核对的观测事实**（地心距 / 视直径 / 照亮比例）。
         *   太阳另外挂滤光警示 —— 指向条有、信息卡以前没有，这是现场最不能缺的一句。 */
        const isSunObj = /^(太阳|日)/.test(name) || /^sun$/i.test(String(raw))
        const sf = solarFacts(sel, String(raw).toLowerCase().replace(/[*\s]/g, ''))
        sub = (isSunObj ? '⚠ 严禁裸眼，须用巴德膜/太阳滤光镜' : '太阳系天体') +
          (sf.length ? ' · ' + sf.join(' · ') : '')
      } else {
        const hit = localStarOf(sel, raH, decD)
        if (hit) {
          star = hit.star
          name = displayName(star)
          post('name-resolve', { name, via: hit.via })     // 诊断：靠什么认出来的
        } else {
          name = zhName(raw)                   // 认不出身份：保留引擎/文化给的名字
        }
      }
      fillInfoCard({ name, star, raH, decD, az, alt, mag: vmag, sub })
      // ★ 只有"选中的天体/位置真的变了"才回传宿主。
      //   setupChange() 对引擎任何属性变化都会调到这里，不去重的话宿主
      //   driveMount 会被持续触发 → 云台被反复 GOTO，且界面被反复切回操作页
      //   （表现为"对话页 1~2 秒后被弹走"）。
      /* ★★ 键必须用**天体身份**（名 + J2000 赤道坐标），不能用 az/alt（2026-09-24）：
       *   地平坐标随时间漂移，键一变就重发 —— 于是"没人操作"也会周期性回传，
       *   把刚说出口的"带我去金星"在几秒内拉回旧选中天体。改成身份键后，
       *   只有**真的换了天体**才回传，用户点选照常生效（点选会换天体 → 键变）。 */
      const selKey = (name || '') + '|' +
        (raH == null ? '' : raH.toFixed(3)) + '|' + (decD == null ? '' : decD.toFixed(3))
      /* 是否"用户亲手点的"（1.5s 内有点击）—— 宿主据此把点选按显式优先级处理。 */
      const byUser = (Date.now() - lastPickAt < 1500)
      /* ★ 2026-10-10：**用户亲手点**的这一次也要上报，即使与上一次是同一个天体 ——
       *   否则"再点一遍同一颗星"完全没有反应（点星即讲就永远只响第一次）。
       *   ★ 但必须**限流**：选中态变化在动画期间是按帧触发的，只按 1.5s 窗口放宽
       *     会让一次点击发出几十条 selection（真机上实测到了，白白占带宽/电量）。
       *     规则：换了天体一律发；同一颗星由用户再点，最多每 800ms 补发一条。
       *   是否重复**出声**由宿主按时间窗去重（assistant.js 的 TELL_DEDUP_MS）。 */
      const repeatByUser = byUser && (Date.now() - lastUserPostAt < 800)
      if ((selKey !== lastSelKey || byUser) && !repeatByUser) {
        lastSelKey = selKey
        if (byUser) lastUserPostAt = Date.now()
        post('selection', {
          name, ra: radec[0] * 12 / Math.PI, dec: radec[1] * 180 / Math.PI,
          mag: typeof vmag === 'number' ? vmag : null,
          az: az != null ? normAz(az) : null, alt: alt != null ? alt : null,
          /* 是否"用户亲手点的"（1.5s 内有点击）—— 宿主据此把点选按显式优先级处理，
           * 而没有点击的自动回传只能排在显式指令之后（见 main.js 的 _explicitUntil）。 */
          user: byUser
        })
      }
    } catch (e) { /* ignore */ }
  }

  function showStarInfo (star) {
    manualInfo = true
    const jd = mjdNow()
    const lst = jdToLst(jd, stel.core.observer.longitude * 180 / Math.PI)
    const ha = lst - star.ra * 15
    const lat = stel.core.observer.latitude * 180 / Math.PI
    const p = raDecToAltAz(star.ra, star.dec, lat, 0, ha)
    /* ★ 与 updateSelection 共用同一份渲染（2026-09-29）：同一条星表记录，
     *   无论从"选中引擎对象"进来还是从"搜索 / 点星表"进来，卡片必须一模一样 ——
     *   这正是用户说的"同一颗星信息不统一"（旧版这里 #info-const 恒为空）。 */
    fillInfoCard({ name: displayName(star), star, raH: star.ra, decD: star.dec,
                   az: normAz(p.az), alt: p.alt, mag: star.mag })
  }

  /* ---------------- 纯 JS 地平坐标（信息卡 Az/Alt 用，快速版） ---------------- */
  function jdToLst (jd, lonDeg) {
    const T = (jd - 2451545.0) / 36525.0
    let g = 280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - T * T * T / 38710000
    g = g % 360; if (g < 0) g += 360
    return (g + lonDeg) % 360
  }
  function raDecToAltAz (raH, decDeg, latDeg, lonDeg, haDeg) {
    const d = decDeg * Math.PI / 180, l = latDeg * Math.PI / 180, h = haDeg * Math.PI / 180
    const sinAlt = Math.sin(d) * Math.sin(l) + Math.cos(d) * Math.cos(l) * Math.cos(h)
    const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)))
    const cosAz = (Math.sin(d) - Math.sin(l) * sinAlt) / (Math.cos(l) * Math.cos(alt) + 1e-10)
    let az = Math.acos(Math.max(-1, Math.min(1, cosAz)))
    if (Math.sin(h) > 0) az = 2 * Math.PI - az
    return { az: az * 180 / Math.PI, alt: alt * 180 / Math.PI }
  }

  /* ---------------- 工具栏 ---------------- */

  const TOOL_PROPS = {
    'cst-lines': m => {
      m.core.constellations.lines_visible = !m.core.constellations.lines_visible
      /* ★ 2026-09-21：引擎默认 core.constellations.show_only_pointed = true ——
       * 语义是「只画视野中心那一个星座的图形」。后果非常隐蔽：切到**西方星座**后
       * 整片天空只出现一个图形（实测"西方星座连线不全"的根因，看着像数据缺失，
       * 其实 88 个星座的 lines + 顶层 edges 数据都完整）；而中国星官文化的连线走
       * 另一条绘制路径、不受这个开关影响，所以两套文化的表现差异很难联想到它。
       * 打开连线时一并关掉：连线开关的语义就是"给我看整体图案"。 */
      if (m.core.constellations.lines_visible) m.core.constellations.show_only_pointed = false
      m.core.constellations.labels_visible = m.core.constellations.lines_visible
    },
    'cst-art': m => { m.core.constellations.art_visible = !m.core.constellations.art_visible },
    'atmosphere': m => { m.core.atmosphere.visible = !m.core.atmosphere.visible },
    'landscape': m => { m.core.landscapes.visible = !m.core.landscapes.visible },
    'azimuthal-grid': m => { m.core.lines.azimuthal.visible = !m.core.lines.azimuthal.visible },
    'equatorial-grid': m => { m.core.lines.equatorial_jnow.visible = !m.core.lines.equatorial_jnow.visible },
    'dsos': m => { m.core.dsos.visible = !m.core.dsos.visible }
  }
  const TOOL_STATE = {
    'cst-lines': m => !!m.core.constellations.lines_visible,
    'cst-art': m => !!m.core.constellations.art_visible,
    'atmosphere': m => !!m.core.atmosphere.visible,
    'landscape': m => !!m.core.landscapes.visible,
    'azimuthal-grid': m => !!m.core.lines.azimuthal.visible,
    'equatorial-grid': m => !!m.core.lines.equatorial_jnow.visible,
    'dsos': m => !!m.core.dsos.visible
  }

  /** 全屏：必须由星图自己的文档发起。
   *  ★ 2026-12-09：跨域 iframe 由父页面调 `iframe.requestFullscreen()` 会被浏览器
   *   以 "Permissions check failed" 拒绝（实测），所以全屏按钮必须放在星图内部，
   *   在 iframe 文档里调 requestFullscreen；父页面只提供 allow="fullscreen"。 */
  function toggleFullscreen () {
    const el = document.documentElement
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement
    if (fsEl) {
      if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
        document.webkitExitFullscreen()
      } else if (document.exitFullscreen) {
        const p = document.exitFullscreen()
        if (p && p.catch) p.catch(function () { /* 保持原状 */ })
      }
      return
    }
    /* ★ 2026-12-09：IDE 内嵌浏览器（Electron）会以 "Permissions check failed"
     *   拒绝标准 requestFullscreen，且拒绝后 user activation 已丢失，再回调前缀也无效。
     *   只在 Electron 里优先用 webkit 前缀；Android WebView / 桌面 Chrome 仍走标准 API。 */
    if (/Electron/i.test(navigator.userAgent) && el.webkitRequestFullscreen) {
      try { el.webkitRequestFullscreen(); return } catch (e) { /* 继续试标准 API */ }
    }
    if (el.requestFullscreen) {
      const p = el.requestFullscreen()
      if (p && p.catch) p.catch(function () { /* 保持原状 */ })
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen()
    }
  }

  function bindUI () {
    // 工具栏
    document.querySelectorAll('.tool-btn[data-key]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.key
        if (key === 'fullscreen') { toggleFullscreen(); return }
        if (TOOL_PROPS[key]) {
          TOOL_PROPS[key](stel)
          refreshToolState()
          post('tool', { key, on: TOOL_STATE[key](stel) })
        }
      })
    })
    // 星图设置面板：放在星图内部，真全屏后依然能改开关
    const panel = $('#settings-panel')
    const syncPanel = function () {
      if (!panel || !window.SkyView) return
      panel.querySelectorAll('input[data-tool]').forEach(function (input) {
        const on = window.SkyView.toolState(input.dataset.tool)
        if (on != null) input.checked = on
      })
      const lg = window.SkyView.getLandscape ? window.SkyView.getLandscape() : null
      panel.querySelectorAll('[data-landscape]').forEach(function (b) {
        b.classList.toggle('on', b.dataset.landscape === lg)
      })
    }
    $('#settings-btn').addEventListener('click', function () {
      panel.classList.toggle('hidden')
      if (!panel.classList.contains('hidden')) syncPanel()
    })
    $('#settings-close').addEventListener('click', function () { panel.classList.add('hidden') })
    panel.querySelectorAll('input[data-tool]').forEach(function (input) {
      input.addEventListener('change', function () {
        window.SkyView.setTool(input.dataset.tool, input.checked)
        syncPanel()
      })
    })
    panel.querySelectorAll('[data-landscape]').forEach(function (b) {
      b.addEventListener('click', function () {
        window.SkyView.setLandscape(b.dataset.landscape)
        syncPanel()
      })
    })
    $('#settings-full').addEventListener('click', toggleFullscreen)
    $('#fullscreen-btn').addEventListener('click', toggleFullscreen)
    // 搜索
    $('#search').addEventListener('input', e => openSearch(e.target.value))
    $('#search').addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.value) {
        if (!gotoStar(e.target.value, 8)) openSearch(e.target.value)
        else $('#search-results').classList.remove('open')
      }
      if (e.key === 'Escape') { $('#search-results').classList.remove('open'); e.target.blur() }
    })
    document.addEventListener('click', e => {
      if (!e.target.closest('#searchwrap')) $('#search-results').classList.remove('open')
    })
    // 信息卡"对准"
    $('#info-goto').addEventListener('click', () => {
      const sel = stel.core.selection
      if (sel) { stel.pointAndLock(sel, 0.6); stel.zoomTo(15 * Math.PI / 180, 0.6) }
    })
    // FOV 角标 + 目标标记（每 500ms 刷新）
    setInterval(() => {
      /* ★ force=true（2026-09-30）：见 syncClock 注释 —— 引擎按需重绘，
       *   这一拍必须无条件写入 utc，天球才会真的持续走钟，而不是等你点它一下。 */
      syncClock(true)    // ★ 让星图持续走钟（否则天球冻结在打开页面的瞬间）
      if (stel && stel.core) {
        const fov = stel.core.fov ? stel.core.fov * 180 / Math.PI : 0
        if (fov) $('#fov-label').textContent = 'FOV ' + fov.toFixed(1) + '°'
      }
      updateMarker()
    }, 500)

    // 指星校准面板（连接/校准/联动）
    bindCalPanel()
    restoreCalibration()
  }

  function refreshToolState () {
    document.querySelectorAll('.tool-btn[data-key]').forEach(btn => {
      const key = btn.dataset.key
      if (TOOL_STATE[key]) btn.classList.toggle('on', TOOL_STATE[key](stel))
    })
  }

  /* ---------------- postMessage 双向通信 ---------------- */

  function post (type, data) {
    try {
      window.parent.postMessage(Object.assign({ source: 'skyview', type: type }, data || {}), '*')
    } catch (e) { /* ignore */ }
  }

  window.addEventListener('message', function (ev) {
    const msg = ev.data
    if (!msg || typeof msg !== 'object' || (msg.source && msg.source !== 'host')) return
    switch (msg.type) {
      case 'goto':
        gotoAzAlt(parseFloat(msg.az), parseFloat(msg.alt), msg.zoom != null ? parseFloat(msg.zoom) : null)
        break
      case 'gotoStar':
        gotoStar(msg.name, msg.zoom != null ? parseFloat(msg.zoom) : 8)
        break
      case 'gotoName':
        // 统一解析（精确星名 → 星群/星官/宿/垣 → 模糊星名 → 西方星座）
        if (window.SkyView && window.SkyView.gotoName) window.SkyView.gotoName(msg.name)
        break
      case 'setView':
      /* 星图显示开关（2026-11-09）：宿主经 postMessage 下发 ✓
         （同源直调走 SkyView.setView；这条兜住 iframe 未就绪/纯 postMessage 场景 ✓） */
      if (window.SkyView && window.SkyView.setView) window.SkyView.setView(msg.opts || {})
      break
      case 'setTool':
        // 工具栏开关（宿主用直调，这个分支供纯 postMessage 场景）
        if (window.SkyView && window.SkyView.setTool) window.SkyView.setTool(msg.key, msg.on)
        break
      case 'setLandscape':
        if (window.SkyView && window.SkyView.setLandscape) window.SkyView.setLandscape(msg.key)
        break
      case 'gotoRaDec':
        // RA(小时)/DEC(度) 直接定位（宿主 GOTO 输入的数字对格式）
        {
          const ra = parseFloat(msg.ra), dec = parseFloat(msg.dec)
          if (isFinite(ra) && isFinite(dec)) {
            lookAtRaDec(ra, dec, 0.6)
            if (msg.zoom != null) zoomToFov(parseFloat(msg.zoom), 0.6)
            const p = azAltOf(ra, dec)
            if (p) _mountSync(p.az, p.alt)
            if (stel) {
              const v = stel.s2c(ra * 15 * Math.PI / 180, dec * Math.PI / 180)
              const icrf = stel.convertFrame(stel.core.observer, 'ICRF', 'OBSERVED', [v[0], v[1], v[2], 1])
              setTarget([icrf[0], icrf[1], icrf[2]], 'RA ' + ra.toFixed(2) + 'h · DEC ' + dec.toFixed(1) + '°')
            }
            post('goto', { ra: ra, dec: dec, az: p ? p.az : null, alt: p ? p.alt : null })
          }
        }
        break
      case 'zoomTo':
        zoomToFov(parseFloat(msg.fov), 0.6)
        break
      case 'pointTo':           // 仅移动视野中心（不指星）
        lookAtAzAlt(parseFloat(msg.az), parseFloat(msg.alt), 0.6)
        break
      case 'setCalibration':    // 宿主校准完成后注入参数（否则本帧联动永远走未校准粗指向）
        if (window.SkyView && window.SkyView.setCalibration) window.SkyView.setCalibration(msg.params)
        break
      case 'setLocation':
        if (stel && stel.core && stel.core.observer) {
          stel.core.observer.latitude = parseFloat(msg.lat) * Math.PI / 180
          stel.core.observer.longitude = parseFloat(msg.lng) * Math.PI / 180
          post('location', { lat: parseFloat(msg.lat), lng: parseFloat(msg.lng) })
        }
        break
      case 'setTime':
        if (stel && stel.core && stel.core.observer && msg.utc != null) {
          stel.core.observer.utc = parseFloat(msg.utc)
        }
        break
      case 'getState':
        post('state', {
          ready: !!stel,
          fov: stel && stel.core.observer ? stel.core.fov * 180 / Math.PI : null
        })
        break
      /* ★ 2026-09-28 补：此前没有这个 case，宿主的 postMessage 兜底路径等于空转。
       *   与直调共用 switchCulture()；结果照旧经 culture-labels / culture-fail 上报。 */
      case 'setCulture':
        switchCulture(msg.key)
        break
      case 'identify':
        post('identify', identify(msg) || {})
        break
      case 'skyStatus':
        post('skyStatus', skyStatus(msg) || {})
        break
      default:
        break
    }
  })

  /* ---------------- 指星校准面板（右侧抽屉，不挡星图） ---------------- */

  const CAL_KEY = 'skyview-cal-v1'

  function calLoad () {
    try { return JSON.parse(localStorage.getItem(CAL_KEY)) } catch (e) { return null }
  }
  function calSave (p) {
    try { localStorage.setItem(CAL_KEY, JSON.stringify(p)) } catch (e) { console.warn('本地存储不可用:', e) }
  }

  /** 推荐下一颗校准星：亮星 + 高度 25-75° + 未录 + 方位尽量分散 */
  function calRecommend () {
    if (!stel || !starTable.length) return null
    const cands = []
    for (const s of starTable) {
      if (typeof s.mag !== 'number' || s.mag > 3.2) continue
      const p = starAzAlt(s)
      if (!p || p.alt < 25 || p.alt > 75) continue
      const dup = calStars.some(c => Math.abs(c.ra - s.ra) < 0.1 && Math.abs(c.dec - s.dec) < 1)
      if (dup) continue
      cands.push({ star: s, az: p.az, alt: p.alt })
    }
    if (!cands.length) return null
    // 优先选与已录星方位差最大的（分散）
    cands.sort((a, b) => {
      const da = calStars.length ? Math.min(...calStars.map(c => Math.min(Math.abs(c.az - a.az), 360 - Math.abs(c.az - a.az)))) : 360
      const db = calStars.length ? Math.min(...calStars.map(c => Math.min(Math.abs(c.az - b.az), 360 - Math.abs(c.az - b.az)))) : 360
      return db - da
    })
    return cands[0]
  }

  function calRenderRecommend () {
    const rec = calRecommend()
    const el = $('#cal-recommend')
    if (!rec) {
      el.innerHTML = '<div class="cal-muted">没有符合条件的亮星（当前时段可见星不足）。</div>'
      $('#cal-confirm').disabled = true
      return
    }
    el.innerHTML = '<div class="cal-rec">对准这颗星：<span class="cal-rec-name">' + displayName(rec.star) +
      '</span>（星等 ' + rec.star.mag.toFixed(1) + '，高度 ' + rec.alt.toFixed(0) + '°）<br>' +
      '<span class="cal-muted">用下方拨杆把激光移到它上面，然后确认。</span></div>'
    $('#cal-confirm').disabled = false
  }

  function calRenderList () {
    const el = $('#cal-list')
    if (!calStars.length) { el.textContent = ''; return }
    el.innerHTML = '已录 ' + calStars.length + ' 颗：' + calStars.map(c => displayName({ name: c.name })).join('、')
  }

  function calSolve () {
    if (!window.CalMath || calStars.length < 4) return
    const r = CalMath.solveCalibration(calStars, { minStars: 4, maxResidual: 1.0 })
    if (r.error) {
      $('#cal-residuals').innerHTML = '<div class="cal-muted">' + r.error + '</div>'
      return
    }
    calParams = r.params
    calLastRes = r.avgResidual
    // 残差列表
    let html = ''
    for (let i = 0; i < calStars.length; i++) {
      const c = calStars[i]
      const removed = r.removedStars && r.removedStars.some(x => x.star === c)
      html += '<div class="' + (removed ? 'res-bad' : 'res-ok') + '">' + (i + 1) + '. ' +
        (c.name || '星' + (i + 1)) + ' 残差 ' +
        (r.residuals && r.residuals[i] ? r.residuals[i].toFixed(2) : '—') + '°' +
        (removed ? '（已剔除）' : '') + '</div>'
    }
    html += '<div class="cal-muted">平均残差 ' + r.avgResidual.toFixed(2) + '° · ' + r.quality + '</div>'
    $('#cal-residuals').innerHTML = html
    $('#cal-params').innerHTML =
      'IA ' + r.params.IA.toFixed(2) + '° · IE ' + r.params.IE.toFixed(2) + '° · AN ' + r.params.AN.toFixed(2) +
      '° · AW ' + r.params.AW.toFixed(2) + '° · χ ' + r.params.chi.toFixed(2) + '°'
    $('#cal-result').classList.remove('hidden')
  }

  function calConfirm () {
    if (calBusy) return
    const rec = calRecommend()
    const tel = window.SkyBLE ? SkyBLE.getTelemetry() : null
    if (!rec) return
    if (!SkyBLE.isConnected() || !tel) {
      $('#cal-status').textContent = '⚠️ 需要先连接云台并等遥测稳定'
      return
    }
    calBusy = true
    try {
      calStars.push({
        name: displayName(rec.star),
        ra: rec.star.ra,
        dec: rec.star.dec,
        az: rec.az,
        alt: rec.alt,
        X: -tel.az,          // 编码器原始（5 参模型输入，与 App 端一致）
        Y: tel.alt,
        gimbalX: tel.az,     // 天文同向机械方位（显示用）
        gimbalY: tel.alt
      })
      if (calStars.length >= 4) calSolve()
      calRenderList()
      $('#cal-confirm').textContent = '确认第 ' + (calStars.length + 1) + ' 星'
      if (calStars.length >= 4) {
        $('#cal-confirm').textContent = '再加一颗（' + calStars.length + ' 颗已录）'
      }
      calRenderRecommend()
    } finally {
      calBusy = false
    }
  }

  function calFinish () {
    if (!calParams) return
    calSave(calParams)
    calActive = false
    $('#cal-step').classList.add('hidden')
    $('#cal-done').classList.remove('hidden')
    $('#cal-done-info').innerHTML =
      '<div class="cal-muted" style="margin-bottom:6px;">校准已保存（' + calStars.length + ' 颗星，平均残差 ' +
      (window.CalMath && calLastRes != null ? calLastRes.toFixed(2) + '°' : '—') + '）。' +
      '勾选「指星联动」后，星图对准哪颗星云台就跟到哪。</div>'
    $('#cal-link').checked = true
    linkOn = true
    post('calibration', { params: calParams, stars: calStars.length })
  }

  let calBusy = false
  let calLastRes = null

  function bindCalPanel () {
    const panel = $('#cal-panel')
    const fab = $('#cal-fab')

    fab.addEventListener('click', () => {
      panel.classList.toggle('hidden')
      fab.classList.toggle('on')
      panel.setAttribute('aria-hidden', panel.classList.contains('hidden') ? 'true' : 'false')
    })
    $('#cal-close').addEventListener('click', () => {
      panel.classList.add('hidden'); fab.classList.remove('on')
    })

    $('#cal-connect').addEventListener('click', async () => {
      try {
        $('#cal-status').textContent = '正在请求蓝牙…'
        const info = await SkyBLE.connect('StarPointer')
        $('#cal-status').textContent = '已连接：' + info.name + '（遥测读取中…）'
        $('#cal-connect').classList.add('hidden')
        $('#cal-disconnect').classList.remove('hidden')
        $('#cal-telemetry').classList.remove('hidden')
        if (calParams) $('#cal-status').textContent = '已连接：' + info.name + '（校准参数已加载 ✓）'
      } catch (e) {
        $('#cal-status').textContent = '连接失败：' + (e.message || e)
      }
    })
    $('#cal-disconnect').addEventListener('click', async () => {
      try { await SkyBLE.disconnect() } catch (e) {}
      $('#cal-connect').classList.remove('hidden')
      $('#cal-disconnect').classList.add('hidden')
      $('#cal-telemetry').classList.add('hidden')
      $('#cal-status').textContent = '已断开'
    })

    SkyBLE.onTelemetry(t => {
      if (!panel.classList.contains('hidden')) {
        $('#cal-telemetry').textContent =
          '遥测：Az ' + t.az.toFixed(1) + '° / Alt ' + t.alt.toFixed(1) + '°' +
          (t.moving ? ' · 转动中' : ' · 已到位') + (t.hasCal ? ' · 固件已校准' : '')
      }
    })
    SkyBLE.onDisconnect(() => {
      if (!$('#cal-disconnect').classList.contains('hidden')) {
        $('#cal-connect').classList.remove('hidden')
        $('#cal-disconnect').classList.add('hidden')
        $('#cal-status').textContent = '连接已断开'
      }
    })

    // 拨杆 jog（天文相对量，ble.js 自动处理 Az 取反）
    let jogStep = 5
    document.querySelectorAll('.cal-jog-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!SkyBLE.isConnected()) { $('#cal-status').textContent = '⚠️ 未连接云台'; return }
        const d = btn.dataset.jog
        if (d === 'up') SkyBLE.jogSky('alt', jogStep)
        else if (d === 'down') SkyBLE.jogSky('alt', -jogStep)
        else if (d === 'left') SkyBLE.jogSky('az', -jogStep)
        else if (d === 'right') SkyBLE.jogSky('az', jogStep)
      })
    })
    document.querySelectorAll('.cal-jog-step-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        jogStep = parseInt(btn.dataset.step, 10)
        document.querySelectorAll('.cal-jog-step-btn').forEach(b => b.classList.toggle('on', b === btn))
      })
    })

    $('#cal-start').addEventListener('click', () => {
      calStars = []
      calParams = null
      calActive = true
      $('#cal-step').classList.remove('hidden')
      $('#cal-done').classList.add('hidden')
      $('#cal-result').classList.add('hidden')
      $('#cal-residuals').innerHTML = ''
      $('#cal-params').textContent = ''
      $('#cal-confirm').textContent = '确认第 1 星'
      $('#cal-start').classList.add('hidden')
      calRenderRecommend()
    })
    $('#cal-confirm').addEventListener('click', calConfirm)
    $('#cal-save').addEventListener('click', calFinish)

    $('#cal-restart').addEventListener('click', () => {
      calStars = []
      calParams = null
      calActive = true
      $('#cal-step').classList.remove('hidden')
      $('#cal-done').classList.add('hidden')
      $('#cal-result').classList.add('hidden')
      $('#cal-start').classList.add('hidden')
      $('#cal-confirm').textContent = '确认第 1 星'
      calRenderRecommend()
    })
    $('#cal-link').addEventListener('change', e => { linkOn = e.target.checked })
  }

  /** 启动时恢复已保存的校准参数 */
  function restoreCalibration () {
    const p = calLoad()
    if (p && p.IA !== undefined) {
      calParams = p
      $('#cal-done').classList.remove('hidden')
      $('#cal-done-info').innerHTML =
        '<div class="cal-muted" style="margin-bottom:6px;">已加载校准参数（IA ' + p.IA.toFixed(2) +
        '° / IE ' + p.IE.toFixed(2) + '° / AN ' + p.AN.toFixed(2) + '° / AW ' + p.AW.toFixed(2) +
        '° / χ ' + p.chi.toFixed(2) + '°）。勾选「指星联动」开始使用。</div>'
      $('#cal-link').checked = true
      linkOn = true
    } else {
      $('#cal-start').classList.remove('hidden')
      // 未校准也允许联动（_mountSync 会退化为发原始坐标），并同步开关 UI
      linkOn = true
      const lk = $('#cal-link'); if (lk) lk.checked = true
    }
  }

  /* ---------------- 对外 API（宿主可直接调用，无需 postMessage） ---------------- */

  window.SkyView = {
    get ready () { return !!stel },
    gotoAzAlt: gotoAzAlt,
    gotoStar: gotoStar,
    zoomTo: zoomToFov,
    pointTo: function (az, alt) { lookAtAzAlt(az, alt, 0.6) },
    setLocation: function (lat, lng) {
      if (!stel) return false
      stel.core.observer.latitude = parseFloat(lat) * Math.PI / 180
      stel.core.observer.longitude = parseFloat(lng) * Math.PI / 180
      return true
    },
    setTime: function (mjdOrDate) {
      if (!stel) return false
      stel.core.observer.utc = typeof mjdOrDate === 'number' ? mjdOrDate : mjdOrDate.getTime() / 864e5 - 2400000.5 + 2440587.5
      return true
    },
    search: function (q) { return searchStars(q).map(displayName) },
    // 定位扩展：恒星 → 行星/月球/太阳 → 星座代表星（panel 桥接层调用）
    gotoObject: gotoObject,
    gotoConstellation: gotoConstellation,
    gotoGroup: gotoGroup,
    /** 统一名字解析（精确星名 → 星群/星官/宿/垣 → 模糊星名 → 西方星座）。
     *  宿主/AI 别自己排优先级，否则会像旧版那样把"北斗七星"截成"北斗七"（=摇光的别名）。 */
    gotoName: gotoName,
    /** 是否星表里的精确星名（见 hasStar 注释）。宿主用它消歧"组名+星/序号"的构词。 */
    hasStar: hasStar,
    /** 近似名解析（差异 ≤1 字）→ {name,score}｜null。供宿主"先问再指"，
     *  只在定位全部失败之后调用；宿主必须**只问不猜**（VAGUE_RE 挡泛指句）。 */
    nearestName: nearestName,
    /** 地平线以上的太阳系天体 → [{zh,en,mag,az,alt}]。供宿主"推荐"用
     *  （推荐不能只看恒星 —— 白天/夜晚最合适的目标往往是太阳、月亮、行星）。 */
    visibleSolar: visibleSolar,
    /** 88 个西方星座的中文名（供宿主在问句里扫名定位，如"能看天琴座吗"）。
     *  ★ 含别名：宿主是拿这份名单去扫问句的，不给别名就扫不到「射手座」——
     *    表现为"说了射手座星图一动也不动"。 */
    constellationNames: function () {
      const AB = (window.SkyConstellations && window.SkyConstellations.ABBR) || {}
      return Object.keys(AB).map(k => AB[k]).concat(Object.keys(CST_ALIAS))
    },
    /** 工具栏开关（星座/星官连线、图案、大气、网格…）。on 省略即取反，返回开关后的状态。
     *  ★ 此前这些开关只有星图内那个按钮能碰，宿主与 AI 完全够不到 ——
     *    "要看北斗七星，顺手把连线画出来"这件事因此在结构上就做不到。 */
    /** 星图显示开关（由宿主设置驱动）✓ 2026-11-09
     *  opts: { landscape, atmosphere, lines, labels, images, bounds }（布尔）
     *  ★ 只覆盖显式给出的键（未给的保持原样 ✓）⇒ 逐个开关都能独立生效 ✓ */
    setView: function (opts) {
      window.__viewOpts = Object.assign({}, window.__viewOpts || {}, opts || {})
      if (window.__applyView) window.__applyView()
      return true
    },
    setTool: function (key, on) {
      if (!stel || !TOOL_PROPS[key] || !TOOL_STATE[key]) return null
      const cur = !!TOOL_STATE[key](stel)
      const want = (on === undefined) ? !cur : !!on
      if (cur !== want) {
        TOOL_PROPS[key](stel)
        refreshToolState()
        post('tool', { key: key, on: !!TOOL_STATE[key](stel) })
      }
      return !!TOOL_STATE[key](stel)
    },
    toolState: function (key) {
      return (stel && TOOL_STATE[key]) ? !!TOOL_STATE[key](stel) : null
    },
    zhName: zhName,   // 中文星名反查（调试/外部用）
    engine: function () { return stel },
    // === 读接口（语音助手 / AI 伴学用） ===
    identify: identify,
    skyStatus: skyStatus,
    // === 指星校准 API ===
    ble: function () { return window.SkyBLE || null },
    get calibrationParams () { return calParams },
    get calibrationActive () { return calActive },
    startCalibration: function () {
      calStars = []
      calParams = null
      calActive = true
      $('#cal-start').classList.add('hidden')
      $('#cal-step').classList.remove('hidden')
      $('#cal-done').classList.add('hidden')
      $('#cal-confirm').textContent = '确认第 1 星'
      calRenderRecommend()
    },
    /** 宿主注入校准参数（同一份参数由宿主统一持久化，本帧只做内存同步）。
     *  传入 null 表示清除校准。 */
    setCalibration: function (p) {
      calParams = (p && p.AN !== undefined) ? p : null
      try {
        const done = $('#cal-done')
        const info = $('#cal-done-info')
        if (calParams) {
          if (done) done.classList.remove('hidden')
          if (info) {
            info.innerHTML = '<div class="cal-muted" style="margin-bottom:6px;">已同步宿主校准参数（AN ' +
              calParams.AN.toFixed(2) + '° / AW ' + calParams.AW.toFixed(2) + '°）。指星联动按已校准指向。</div>'
          }
          linkOn = true
          const lk = $('#cal-link'); if (lk) lk.checked = true
        } else {
          calStars = []
        }
      } catch (e) { /* 面板未就绪：仅内存同步即可 */ }
      return !!calParams
    },
    setLinkMount: function (on) { linkOn = !!on; $('#cal-link').checked = !!on },
    /** 只读：供宿主解释"回零后会不会被联动指回去"。宿主不应替用户改开关。 */
    get linkMountOn () { return linkOn },
    /* ---------- 星空文化（2026-09-20）----------
     * 两套数据在初始化时就都挂上了，所以切换只是改指针 + 读回校验，**不重载星图**。
     * @returns {boolean|null} true=已切换 ｜ null=引擎未就绪 ｜ false=校验失败（宿主应提示） */
    setCulture: function (key) { return switchCulture(key) },
    /** HIP 号 → 所属星官中文名（宿主信息卡 / AI 问答用）。映射未就绪返回 null。 */
    xingguanOfHip: function (hip) { return xingguanByHip[hip] || null },
    /* ---------- 供宿主 AI 问答取"确定事实"（2026-09-20）----------
     * ★ 背景：宿主此前只给模型一个星名字符串，星表里 5188 颗星的别名/星等/坐标/
     *   星座/所属星官一颗都没喂进去。实测模型会把中国星官与西方星座混着说
     *   （"织女星…属于天琴座的织女星官"）。这两个接口把可查证的字段交出去。 */
    /** 按名字查天体的结构化事实（恒星 / 行星 / 太阳 / 月亮）。查不到返回 null。
     *  ★ 2026-09-29 扩展（用户："AI 讲解也要丰富起来"）：旧版只认星表里的**恒星** ——
     *    于是 AI 问到「火星」时一条事实都拿不到，只能凭模型记忆讲（还可能讲错）。
     *    现在系内天体也返回事实：地心距/视直径/照亮 + 升落时刻。
     *  ★ 只读：不移动视野（与 gotoObject 不同），问一句就把星图转走是不行的。 */
    /** ★ 内部实现：只按**一个准确的名字**查。外部请用 starFacts()（它负责多路回退）。 */
    _starFactsOne: function (q) {
      /* ★★ 2026-10-10 修：**系内天体必须先认**（实测两处严重错认 ✗✗，全是探针 dump 出来的）
       *   '太阳' → findStar 的模糊匹配抓到恒星「太阳守」（大熊座，3.69 等）✗✗✗
       *      ⇒ 助手会当场说"太阳：中国星官属「太阳守」，西方属大熊座" —— 现场最容易出丑的一句；
       *   '月球' → 抓到恒星「月」（金牛座，4.34 等）✗✗ ⇒ 把月亮说成 4.34 等。
       *   卡片那条路径（updateSelection）本来就写着"太阳系天体绝不参与星表匹配" ✓，
       *   这个接口没照做 ✗ ⇒ 顺序反过来：**先 solarEnOf，再 findStar** ✓。
       *   （solarEnOf 认的是精确名/别名，不做模糊，所以不会反过来抢走恒星。） */
      const en0 = solarEnOf(q)
      if (en0 && stel) {
        try {
          const obj = stel.getObj('NAME ' + en0.charAt(0).toUpperCase() + en0.slice(1))
          if (obj) {
            const radec = obj.getInfo('radec')
            const sph = radec ? stel.c2s(radec) : null
            const raH = sph ? stel.anp(sph[0]) * 12 / Math.PI : null
            const decD = sph ? stel.anpm(sph[1]) * 180 / Math.PI : null
            const pa = (raH != null && decD != null) ? azAltOf(raH, decD) : null
            let vmag = null
            try { const v = obj.getInfo('vmag'); if (typeof v === 'number' && isFinite(v)) vmag = v } catch (e) { }
            return {
              kind: 'solar', displayName: zhName(en0), en: en0,
              name: en0, name_zh: zhName(en0), hip: null,
              mag: vmag, ra: raH, dec: decD,
              constellation: null, xingguan: null, mansion: null, enclosure: null,
              az: pa ? pa.az : null, alt: pa ? pa.alt : null,
              facts: solarFacts(obj, en0)                // 地心距 / 视直径 / 照亮
            }
          }
        } catch (e) { /* 系内天体取不到 → 落到恒星路径 */ }
      }
      const s = findStar(q)
      if (s) {
        const p = starAzAlt(s)
        return {
          kind: 'star',
          displayName: displayName(s),
          name: s.name || null,
          name_zh: s.name_zh || null,
          hip: s.hip || null,
          mag: (typeof s.mag === 'number') ? s.mag : null,
          ra: (typeof s.ra === 'number') ? s.ra : null,
          dec: (typeof s.dec === 'number') ? s.dec : null,
          constellation: constellationOf(s),           // 西方星座（中文）
          xingguan: xingguanByHip[s.hip] || null,      // 中国星官
          mansion: (xgHier[s.hip] && xgHier[s.hip].m) || null,      // 所属二十八宿
          enclosure: (xgHier[s.hip] && xgHier[s.hip].e) || null,    // 所属三垣/四象
          az: p ? p.az : null,
          alt: p ? p.alt : null
        }
      }
      return null
    },
    /** 按名字查天体事实（恒星 / 行星 / 太阳 / 月亮）。
     *  ★★ 2026-10-10 真机取证（logcat）★★
     *   星图回传给宿主的选中名是**三段式显示名**："木星-岁星-Jupiter"、"天狼星-天狼-Sirius"。
     *   旧版拿它**直接**查 ⇒ _starFactsOne 认不出（solarEnOf 只认精确名/别名；
     *   findStar 的前缀也对不上）⇒ **返回 null** ⇒ 宿主只剩本地要点、
     *   **卡片上的事实（星等/地心距/视直径/赤经赤纬/方位高度）一条都念不到** ✗✗。
     *   真机铁证：点木星时日志"朗读 71 字"（正好等于要点），而整条应是 166 字。
     *   noteOf 早就为这件事做了"逐段回退"，这里补上同样的做法：
     *   原样 → 逐段（通俗名 / 星官名 / 英文名）。恒星与系内天体都受益。 */
    starFacts: function (q) {
      const one = s => { try { return window.SkyView._starFactsOne(s) } catch (e) { return null } }
      if (typeof q === 'string' && q.indexOf('-') >= 0) {
        /* ★★ 三段式名必须**逐段先查**（2026-10-10 真机自检发现）★★
         *   若先拿整串去查：星表**加载之后**，"月球-太阴-Moon" 会被 findStar 的模糊匹配
         *   （`查询串.includes(星名的中文)` ⇒ '月球-太阴-moon'.includes('月') 成立 ✗）
         *   抢到恒星「月」⇒ 月亮被说成 4.34 等、还带上星座 ✗✗；
         *   而星表**加载之前**它是对的（solar）⇒ 结果随加载时机变 ✗。
         *   所以对带 '-' 的名字：只逐段查（通俗名 / 星官名 / 英文名，精确命中），
         *   每一段都认不出就返回 null —— 宁可查不到，也不拿整串去模糊猜一颗错星 ✗。 */
        for (const seg of q.split('-')) {
          const s2 = seg.trim()
          if (!s2 || s2 === q) continue
          const r = one(s2)
          if (r) return r
        }
        return null
      }
      return one(q)
    },
    /** 从一段话里找出提到的「宿 / 垣 / 象 / 星官」名（最多 2 个，长的优先）。 */
    findGroupsInText: function (text) {
      const t = String(text || '')
      if (!t || !groupNames.length) return []
      const hits = []
      for (const g of groupNames) {
        if (g.length < 2) continue
        if (t.indexOf(g) >= 0 && hits.indexOf(g) < 0) hits.push(g)
      }
      return hits.slice(0, 2);
    },
    /** 切换地景（2026-11-27 新增）。key: 'zero' | 'lenghu' | 'guereins'
     *  lenghu = 冷湖实景全景（天空已透明，抬头不挡星；默认）
     *  zero  = 只在地平线以下铺一层深色（最干净）
     *  返回是否切换成功。 */
    setLandscape: function (key) {
      if (!stel) return false
      try {
        stel.core.landscapes.current_id = String(key || 'zero')
        return stel.core.landscapes.current_id === String(key || 'zero')
      } catch (e) { return false }
    },
    /** 当前地景 key（未就绪返回 null） */
    getLandscape: function () {
      if (!stel) return null
      try { return stel.core.landscapes.current_id } catch (e) { return null }
    },
    /** 所有「可定位的组名」——纯查询，**不移动星图**（2026-11-27 新增）。
     *
     *  背景：宿主的搜索框要能搜到「北斗七星」「夏季大三角」这类组名，
     *  但 search() 只查恒星表（实测搜不到北斗七星），而 gotoName() 是
     *  "边查边定位"——搜索框每敲一个字星图就会跟着跳，副作用太大。
     *  所以把组名表单独暴露出来，宿主自己做匹配即可。
     *
     *  来源与 groupMemberStars 一致：STAR_GROUP_ZH（手写民间星群）
     *  + xgHier 里的星官/宿/垣/象（315 组）。返回去重后的名字数组。 */
    groupNameList: function () {
      const set = {}
      for (const k in STAR_GROUP_ZH) set[k] = 1
      for (const g of groupNames) set[g] = 1
      return Object.keys(set)
    },
    /** 按「宿 / 垣 / 象 / 星官」名反查成员（AI 讲解"某宿有哪些星官/星"用）。
     *  @returns {object|null} { kind, name, xingguan:[{name,count}], stars:[{displayName,hip,mag}], total } */
    groupInfo: function (q) {
      const key = String(q || '').trim().replace(/[\[\]]/g, '')
      if (!key) return null
      let kind = null
      for (const hip of Object.keys(xgHier)) {
        const r = xgHier[hip]
        if (!r) continue
        if (r.m === key) { kind = 'mansion'; break }
        if (r.e === key) { kind = 'enclosure'; break }
        if (r.g === key) { kind = 'xingguan'; break }
      }
      if (!kind) return null
      const xgCount = {}, stars = []
      let total = 0
      for (const hip of Object.keys(xgHier)) {
        const r = xgHier[hip]
        if (!r) continue
        const hit = kind === 'mansion' ? (r.m === key) : kind === 'enclosure' ? (r.e === key) : (r.g === key)
        if (!hit) continue
        total++
        if (r.g) xgCount[r.g] = (xgCount[r.g] || 0) + 1
        const s = starIndex['hip' + hip]     // 同上：键的空白已归一化
        if (s) stars.push({ displayName: displayName(s), hip: s.hip, mag: s.mag })
      }
      /* ★ 按星等排序（亮星在前）再截断。旧版按 JSON 键序收集并提前截断，
       *   实测"参宿"先冒出来的是「玉井增一」这类弱星，而 AI 讲某宿时真正要的是
       *   参宿四/参宿七。星等缺失的排到最后。 */
      stars.sort((a, b) => (a.mag == null ? 99 : a.mag) - (b.mag == null ? 99 : b.mag))
      return {
        kind: kind, name: key, total: total,
        xingguan: Object.keys(xgCount).sort((a, b) => xgCount[b] - xgCount[a]).map(g => ({ name: g, count: xgCount[g] })),
        stars: stars.slice(0, 60)
      }
    },
    /** 从一段话里找出提到的天体名（给 AI 问答喂事实用）。
     *  只认"有正经名字"的星（中名或 ≥3 字母西名），避免把常用字误判成星名；
     *  取最长匹配、最多 2 个。 */
    findStarsInText: function (text) {
      const t = String(text || '')
      if (!t) return []
      const hits = []
      const seen = {}
      for (const k of Object.keys(starIndex)) {
        if (k.length < 2 || k.length > 8) continue
        if (!t.includes(k)) continue
        const s = starIndex[k]
        if (!s) continue
        const proper = s.name_zh || (s.name && s.name.length >= 3)
        if (!proper) continue
        const id = s.hip || s.name || k
        if (seen[id]) continue
        seen[id] = 1
        hits.push({ key: k, len: k.length })
      }
      hits.sort((a, b) => b.len - a.len)
      return hits.slice(0, 2).map(h => h.key)
    }
  }

  /* ---------------- 启动 ---------------- */

  // 引擎是 ES module（<script type="module"> 异步），就绪后触发初始化
  if (window.StelWebEngine) {
    initEngine()
  } else {
    window.addEventListener('skyview-engine-ready', () => { initEngine() }, { once: true })
    setTimeout(() => { if (!stel && window.StelWebEngine) initEngine() }, 800)
  }
})()

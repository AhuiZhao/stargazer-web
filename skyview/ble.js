/* =====================================================================
 * SkyBLE · Web Bluetooth 直连 ESP32 寻星云台（NUS 协议）
 * ---------------------------------------------------------------------
 * 协议对齐固件 star_pointer_phase2_ble.ino（v2.1，机械坐标版）：
 *   下发：goto <az> <alt>   （az=编码器原始 0-360，alt=机械高度）
 *         az ±deg / alt ±deg（机械相对量）
 *         s（停止）/ zero（归零）
 *   遥测：{"type":"telemetry","az":..,"alt":..,"moving":..,"hasCal":..}
 *         az 为编码器原始读数（天文同向需取反）
 * NUS: 6e400001-...（服务）/ 6e400003（TX notify）/ 6e400002（RX 写）
 *   ★ 收发方向以固件为准：...0003 = NOTIFY|READ（固件推遥测），
 *     ...0002 = WRITE|WRITE_NR（App 下发命令）。反了会把 notify 开在
 *     只写特征上 → startNotifications 直接失败。
 *
 * 2026-09-14 鲁棒性重构（与宿主 ble.js 同口径：宽容优先 / 失败降级 / 自动恢复）：
 *   S1 先 addEventListener 再 startNotifications —— 反了会丢掉固件连上后
 *      立刻推的首批遥测。
 *   S2 分片重组：一条 JSON 会被固件按 MTU 切成多片，必须按 '\n' 累积；
 *      同时容忍 \r\n、行首噪声、以及无换行但已是完整 JSON 的帧。
 *   S3 gatt.connect() 失败自动重试一次。
 *   S4 写指令串行队列 + 无响应写失败回退到有响应写（避免 201/busy 与
 *      "该特征不支持 WRITE_NR" 时整条下发链断掉）。
 *   S5 意外断开自动重连（同一 device 对象，无需再弹选择器，最多 3 次退避）。
 *   S6 设备过滤放宽：namePrefix 与 NUS 服务二者取或，避免改名后搜不到。
 *   S7 断开/重连时统一摘除旧监听，避免重复收帧。
 * ===================================================================== */
(function () {
  'use strict'

  const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
  const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'   // notify（固件→App 遥测）
  const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'   // write（App→固件命令）

  const state = {
    device: null,
    server: null,
    rxChar: null,
    txChar: null,
    connected: false,
    telemetry: null,      // 最近遥测（az/alt 已转天文同向 0-360）
    _telCbs: [],
    _discCbs: [],
    _manualClose: false,
    _reconnectTimer: null,
    _reconnectTries: 0,
    _rxBuf: ''
  }

  function enc (s) {
    const buf = new ArrayBuffer(s.length)
    const view = new Uint8Array(buf)
    for (let i = 0; i < s.length; i++) view[i] = s.charCodeAt(i)
    return view
  }

  function normAz (a) { a = a % 360; if (a < 0) a += 360; return a }
  function sleep (ms) { return new Promise(r => setTimeout(r, ms)) }

  async function connect (namePrefix) {
    if (!navigator.bluetooth) {
      throw new Error('此浏览器不支持 Web Bluetooth（需 Chrome/Edge，且 HTTPS 或 localhost）')
    }
    state._manualClose = false
    clearTimeout(state._reconnectTimer)
    state._reconnectTries = 0

    // S6：namePrefix 与 NUS 服务取或，任一命中即可选
    const filters = namePrefix
      ? [{ namePrefix: namePrefix }, { services: [NUS_SERVICE] }]
      : [{ services: [NUS_SERVICE] }]
    state.device = await navigator.bluetooth.requestDevice({
      filters: filters,
      optionalServices: [NUS_SERVICE]
    })
    await attach()
    return { name: state.device.name || 'StarPointer' }
  }

  /** 建立 GATT 连接 + 订阅（已选设备后调用；自动重连也复用它） */
  async function attach () {
    const dev = state.device
    if (!dev) throw new Error('尚未选择云台设备')

    // S3：连接失败重试一次
    let server = null, lastErr = null
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        server = await dev.gatt.connect()
        lastErr = null
        break
      } catch (e) {
        lastErr = e
        try { if (dev.gatt.connected) dev.gatt.disconnect() } catch (e2) { /* ignore */ }
        if (attempt < 2) await sleep(500)
      }
    }
    if (lastErr) throw lastErr
    state.server = server

    const svc = await server.getPrimaryService(NUS_SERVICE)
    state.rxChar = await svc.getCharacteristic(NUS_RX)
    state.txChar = await svc.getCharacteristic(NUS_TX)

    // S1：先挂监听再开通知 —— 顺序反了会丢首批遥测
    state.txChar.addEventListener('characteristicvaluechanged', onNotify)
    dev.removeEventListener('gattserverdisconnected', onDisconnected)
    dev.addEventListener('gattserverdisconnected', onDisconnected)
    await state.txChar.startNotifications()

    state._rxBuf = ''
    state.connected = true
  }

  /** S2：按 '\n' 累积成完整行再解析；无换行的完整 JSON 也直接吃掉 */
  function onNotify (ev) {
    try {
      const value = ev.target.value
      let text = ''
      for (let i = 0; i < value.byteLength; i++) text += String.fromCharCode(value.getUint8(i))
      state._rxBuf += text
      if (state._rxBuf.length > 8192) state._rxBuf = state._rxBuf.slice(-4096)
      let idx
      while ((idx = state._rxBuf.indexOf('\n')) >= 0) {
        const line = state._rxBuf.slice(0, idx)
        state._rxBuf = state._rxBuf.slice(idx + 1)
        parseLine(line)
      }
      const tail = state._rxBuf.trim()
      if (tail.length > 1 && tail.charAt(0) === '{' && tail.charAt(tail.length - 1) === '}') {
        try { JSON.parse(tail); state._rxBuf = ''; parseLine(tail) } catch (e) { /* 不完整：留着 */ }
      }
    } catch (e) { /* ignore */ }
  }

  function parseLine (raw) {
    let t = String(raw).replace(/[\r\0]/g, '').trim()
    if (!t) return
    const b = t.indexOf('{')
    const e = t.lastIndexOf('}')
    if (b < 0 || e <= b) return
    t = t.slice(b, e + 1)
    let msg
    try { msg = JSON.parse(t) } catch (err) { return }
    if (msg.type === 'telemetry' && msg.az !== undefined && msg.alt !== undefined) {
      /* ★ 编码器读失败帧必须可见（2026-09-20 与宿主 services/ble.js 对齐）：
       *   固件读不到编码器时会把 az/alt 强制为 0 并带 err:"read"。旧版直接当有效
       *   读数用，会画出一根指向 0° 的**假遥测**——比不显示更容易误导现场。 */
      if (msg.err) {
        console.warn('[SkyBLE] 编码器读取失败：' + (msg.diag || ('err=' + msg.err)))
        state._telCbs.forEach(cb => { try { cb({ err: msg.err, diag: msg.diag, stale: true }) } catch (e) {} })
        return
      }
      // az 取反 → 天文同向机械方位（0-360），与 App 端一致
      state.telemetry = {
        az: normAz(-msg.az),
        alt: msg.alt,
        moving: !!msg.moving,
        hasCal: !!msg.hasCal
      }
      state._telCbs.forEach(cb => { try { cb(state.telemetry) } catch (e) {} })
    } else if (msg.type === 'ack' || msg.type === 'err') {
      state._telCbs.forEach(cb => { try { cb(msg) } catch (e) {} })
    }
  }

  function onDisconnected () {
    const wasConnected = state.connected
    state.connected = false
    if (state.txChar) { try { state.txChar.removeEventListener('characteristicvaluechanged', onNotify) } catch (e) {} }
    if (wasConnected) state._discCbs.forEach(cb => { try { cb() } catch (e) {} })
    scheduleReconnect()
  }

  /** S5：意外断开自动重连（复用同一 device 对象，不再弹选择器） */
  function scheduleReconnect () {
    if (state._manualClose || !state.device) return
    if (state._reconnectTries >= 3) return
    state._reconnectTries++
    const n = state._reconnectTries
    clearTimeout(state._reconnectTimer)
    state._reconnectTimer = setTimeout(async () => {
      if (state.connected || state._manualClose) return
      try {
        await attach()
        state._reconnectTries = 0
      } catch (e) {
        scheduleReconnect()
      }
    }, 800 * n)
  }

  /* S4：写指令串行 + 无响应写失败回退到有响应写 */
  let writeChain = Promise.resolve()
  function write (text) {
    const run = async () => {
      if (!state.connected || !state.rxChar) throw new Error('云台未连接')
      const cmd = text.endsWith('\n') ? text : text + '\n'
      const data = enc(cmd)
      try {
        await state.rxChar.writeValueWithoutResponse(data)
      } catch (e) {
        await state.rxChar.writeValue(data)   // 特征不支持 WRITE_NR 时回退
      }
    }
    writeChain = writeChain.then(run, run)
    return writeChain
  }

  /** goto：机械坐标（az=编码器原始 0-360，alt=机械高度） */
  async function gotoGimbal (azRaw, alt) {
    await write('goto ' + quant(azRaw) + ' ' + quant(alt))
  }

  /** goto：天文 az/alt（自动取反 + 归一化）——未校准时的粗指向 */
  async function gotoAzAltRaw (azSky, alt) {
    await write('goto ' + quant(normAz(-azSky)) + ' ' + quant(alt))
  }

  /** jog：机械相对量（deg 为机械角） */
  async function jogRaw (axis, deg) {
    await write(axis + ' ' + quant(deg))
  }

  /** jog：天文相对量（az 取反、alt 同向） */
  async function jogSky (axis, deg) {
    await write(axis + ' ' + quant(axis === 'az' ? -deg : deg))
  }

  async function stop () { await write('s') }
  async function zero () { await write('zero') }

  async function disconnect () {
    state._manualClose = true
    clearTimeout(state._reconnectTimer)
    if (state.device && state.device.gatt && state.device.gatt.connected) {
      try { await state.device.gatt.disconnect() } catch (e) {}
    }
    state.connected = false
  }

  function onTelemetry (cb) { state._telCbs.push(cb) }
  function onDisconnect (cb) { state._discCbs.push(cb) }
  function getTelemetry () { return state.telemetry }
  function isConnected () { return state.connected }
  function quant (v) { return Math.round(v * 20) / 20 }

  window.SkyBLE = {
    connect: connect,
    disconnect: disconnect,
    write: write,
    gotoGimbal: gotoGimbal,
    gotoAzAltRaw: gotoAzAltRaw,
    jogRaw: jogRaw,
    jogSky: jogSky,
    stop: stop,
    zero: zero,
    onTelemetry: onTelemetry,
    onDisconnect: onDisconnect,
    getTelemetry: getTelemetry,
    isConnected: isConnected
  }
})()

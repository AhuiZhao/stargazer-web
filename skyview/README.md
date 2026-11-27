# SkyView · 星空指星（独立可嵌入星图组件）

从「冷湖天文」App 抽取的**可复用星图渲染层**：stellarium-web-engine (WASM) 引擎 + 本地星表 + 原生 UI，
**零构建依赖**（无 npm / webpack / Vue），打开即用，任何技术栈的宿主都能嵌入。

## 目录结构

```
skyview/
├── index.html          # 入口
├── skyview.js          # 主逻辑：引擎初始化 + 交互 + 搜索 + postMessage + API
│                       # ★ 2590 行、15 个分区，是项目唯一巨石；能力边界见
│                       #   engine-src/design-docs/REFACTOR_PLAN.md 第 1 章
├── skyview.css         # 暗色 UI
├── lib/                # 引擎（stellarium-web-engine.js + .wasm，AGPL-3.0）
├── data/
│   ├── skydata/        # EPH 瓦片数据源（星/星座/深空/地景/银河/行星）
│   ├── stars-extra.json# 5188 颗本地星表（含中文星官名/Bayer/Flamsteed）
│   ├── common-names.js # 中文俗名映射（"牛郎星"→Altair 等 183 个）
│   └── constellations.js # 88 星座缩写中文表 + 希腊字母（identify/skyStatus 用）
├── fonts/              # NotoSansSC（中文）+ Roboto
└── icons/              # 工具栏图标
```

## 运行

WASM 需要 http 协议（`file://` 不行）：

```bash
cd skyview
python -m http.server 8123
# 或: npx serve -l 8123
```

打开 http://localhost:8123

URL 参数：`?lat=36.65&lng=117.0&az=0&alt=45`（观测地 + 初始视野，默认济南）

## 嵌入宿主（iframe + postMessage）

```html
<iframe src="http://localhost:8123/?lat=36.65&lng=117" id="sky" style="width:100%;height:100%;border:0"></iframe>
```

### 宿主 → SkyView（发消息给 iframe）

```js
const sky = document.getElementById('sky')
function send (msg) { sky.contentWindow.postMessage(msg, '*') }

send({ type: 'goto',     az: 120, alt: 45, zoom: 30 })   // 视野对准 Az/Alt
send({ type: 'gotoStar', name: '织女星', zoom: 8 })       // 搜索并定位到星
send({ type: 'zoomTo',   fov: 15 })                        // 缩放（度）
send({ type: 'pointTo',  az: 0, alt: 45 })                 // 仅移动视野中心
send({ type: 'setLocation', lat: 36.65, lng: 117.0 })      // 改观测地
send({ type: 'setTime',  utc: 61100 })                     // 改时间（MJD）
send({ type: 'getState' })                                 // 查状态
send({ type: 'identify' })                                 // 识别视野中心/选中星（读接口）
send({ type: 'skyStatus', minAlt: 15, maxMag: 3.5, limit: 12 }) // 当前可见亮星列表（读接口）
```

### SkyView → 宿主（监听 iframe 消息）

```js
window.addEventListener('message', e => {
  const m = e.data
  if (!m || m.source !== 'skyview') return
  switch (m.type) {
    case 'ready':      // 引擎就绪
    case 'stars-ready':// 星表加载完成 {count}
    case 'selection':  // 点选天体 {name, ra, dec, mag, az, alt}
    case 'identify':   // identify 应答（见下方读接口）
    case 'skyStatus':  // skyStatus 应答（见下方读接口）
    case 'goto':       // goto 完成 {az, alt} 或 {name, ra, dec}
    case 'tool':       // 工具栏切换 {key, on}
    case 'location':   // 位置变更 {lat, lng}
  }
})
```

## 同进程直接调用（window.SkyView）

```js
SkyView.gotoAzAlt(120, 45, 30)
SkyView.gotoStar('河鼓二 (Altair)', 8)   // displayName 完整格式
SkyView.gotoStar('河鼓二', 8)            // 中文星官名
SkyView.gotoStar('Altair', 8)            // 英文专名
SkyView.gotoStar('HIP 97649', 8)         // HIP 编号
SkyView.gotoStar('牛郎星-河鼓二 (Altair)', 8) // 俗名-星官名 组合也可解析（App 校准列表格式）
SkyView.zoomTo(15)
SkyView.pointTo(0, 45)
SkyView.setLocation(36.65, 117.0)
SkyView.setTime(new Date())
SkyView.search('织女')   // → ['织女一 (Vega)', ...]
SkyView.engine()          // → 原始引擎实例（高级用法）
```

## 读接口（语音助手 / AI 伴学预留）

两个纯读接口，语义化输出，可直接作为 LLM function calling 工具：

```js
// 识别"当前视野中心 / 选中星"最近亮星；也可指定坐标
SkyView.identify()                    // 引擎有选中星 → 识别选中星，否则视野中心
SkyView.identify({ az: 120, alt: 45 })// 指定地平方向（度）
SkyView.identify({ ra: 18.6, dec: 38.8 }) // 指定 J2000 坐标（小时/度）
// → { via: 'center'|'selection'|'azalt'|'radec', fov, ra, dec, az, alt,
//     found, distance(°), star: { displayName:'织女一 (Vega)', name:'Vega',
//       name_zh:'织女一', hip, mag, ra, dec, constellation:'天琴座' } | null }

// 当前地平线上方亮星列表（可见天区概览）
SkyView.skyStatus()                          // 默认 alt≥15°、mag≤3.5、按高度排序取 12
SkyView.skyStatus({ minAlt: 20, maxMag: 2.5, limit: 5, sort: 'mag' })
// → { at: {lat, lng, utc}, fov, minAlt, maxMag, visibleCount,
//     stars: [{ displayName, constellation, mag, az, alt, ra, dec, hip }] }
```

- 两者都以引擎（convertFrame）为准计算地平坐标，与星图一致；引擎未就绪返回 `null`
- `identify` 在角距阈值（默认 3°，`maxDist` 可配）内取**最亮**星、只查 mag≤6.5；`skyStatus` 全星表遍历（默认 mag≤3.5 约百颗，毫秒级）
- 若把 SkyView 嵌入 iframe，读接口也可通过 postMessage 触发（`identify` / `skyStatus` 命令，应答事件同名）

## 指星联动（预留接口）

SkyView 只负责「看」；云台控制（BLE goto/jog/校准）由宿主侧 SDK 负责：
宿主收到 `selection` 或发起 `goto` 后，把 az/alt 交给 `star-pointer-ble.js`（冷湖天文 App 已有），
驱动 ESP32 双轴云台。Web 端可改用 Web Bluetooth 直连（同 NUS 协议）。

## 指星校准（Web Bluetooth，右侧抽屉不挡星图）

点击右侧「指星」按钮展开校准抽屉（半透明玻璃拟态，星图始终全屏可见）：

1. **连接云台**：Chrome/Edge 弹蓝牙选择框 → 连 `StarPointer-XXXX`（NUS 协议），实时遥测显示 Az/Alt/moving
2. **开始校准**：系统推荐亮星（高度 25-75°、方位分散、已录不重）→ 拨杆 jog（1°/5° 步进）把激光对准 → 「确认第 N 星」
3. **录 4~6 颗**：每颗配对（引擎天文坐标 ↔ 遥测机械读数），≥4 颗自动解算 5 参（Taki 模型，含野值剔除）
4. **残差反馈**：每星残差列表 + 平均残差 + 质量；>1° 星自动剔除提示
5. **保存**：参数存浏览器本地存储（重开恢复）+ 可下发固件 `cal` 命令（NVS 备份）
6. **指星联动**：勾选后，星图对准/搜索任意星 → 云台自动 goto（已校准用 5 参反算机械目标，未校准发原始坐标）

协议（对齐固件 star_pointer_phase2_ble.ino v2.1，机械坐标）：
```
下发：goto <az> <alt>（az=编码器原始 0-360）｜az ±deg ｜alt ±deg ｜s ｜zero
遥测：{"type":"telemetry","az":..,"alt":..,"moving":..,"hasCal":..}（az 取反成天文同向）
```

> 注：Web Bluetooth 需 HTTPS 或 localhost；蓝牙鉴权弹窗必须由用户手势触发。

## 已实现功能

- 星空渲染（WASM，含大气/折射/岁差，与冷湖天文同引擎同数据）
- 拖拽/滚轮缩放/点选（引擎原生）
- 工具栏：星座连线/图案、大气、地景、方位网格、赤道网格、深空、全屏
- 本地星表搜索（中文俗名"牛郎星"、星官名"河鼓二"、英文/Bayer/Flamsteed/HIP 全支持）
- **目标准星**：goto/搜索后四角括号准星标出目标星（瓦片就绪时用引擎原生选中高亮，未就绪用 DOM 准星兜底，随视野实时投影）
- 选中天体信息卡（名称/星等/RA·Dec/Az·Alt）
- postMessage 双向协议 + window.SkyView API
- **读接口 identify / skyStatus**（视野中心/选中星识别 + 可见亮星列表，语音助手/AI 伴学预留，含星座中文名）
- **指星校准面板**（Web Bluetooth 直连 + 5 参多星校准 + 指星联动 + 参数持久化）

## 数据来源

- 引擎与 skydata：`stellarium-web-engine` 仓库（AGPL-3.0，本工程仅静态引用编译产物）
- 星表：EPH 瓦片导出（`tools/extract-eph-stars.py`）+ stellarium 中文星官名（`star_names.zh_CN.fab`）
- 中文俗名：`tools/extract-common-names.js` 从冷湖天文 STAR_CATALOG 提取 183 个（"牛郎星"→Altair 等）

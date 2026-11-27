# SkyView 星图组件 · 逻辑文档

> 版本：2026-08-17 ｜ 组件目录：`banxue/web/skyview/`（完全自包含，可独立备份/部署）
> 组件配套主项目引擎：`stellarium-web-engine`（C 源码在 `C:/apk/stellarium-web-engine/`，wasm 构建产物在 `lib/`）

---

## 1. 组件定位

**SkyView** 是一个零构建（原生 JS + 单文件 HTML）的天文星图组件，封装了 Stellarium Web Engine（wasm），提供：

- 全天星空渲染（恒星/行星/深空/星座线/星座艺术图）
- 中文星名标签（三段式：通俗名-星官名-英文名）
- 语音/文字指令定位（指星五级链路）
- 中心识别（identify：告诉你星图中心是什么星）
- 可见亮星统计（skyStatus）
- ESP32 寻星云台直连（Web Bluetooth）

**完全自包含**：所有引用均为相对路径（`skyview.js / astro.js / ble.js / data/ / lib/`），无跨目录依赖，单独拷贝任意位置即可运行。

---

## 2. 目录结构

```
skyview/
├── index.html        入口（星图 UI：画布 + 工具栏 + 信息卡）
├── skyview.css       样式
├── skyview.js        核心逻辑（≈1300 行，见 §4）
├── astro.js          天文计算（J2000 星历、坐标换算、行星位置）
├── ble.js            ESP32 寻星云台 Web Bluetooth（NUS 协议）
├── data/
│   ├── stars-extra.json      5188 颗 HIP 亮星（name/中文名/星等/坐标）
│   ├── zh-star-names.json    辰星故国 1376 星（中文星官名/别名/英文）
│   ├── common-names.js       通俗星名映射（织女星→Vega 等）
│   ├── constellations.js     星座数据
│   └── skydata/              引擎渲染数据（HiPS 星表/DSO/天空文化）
├── lib/
│   ├── stellarium-web-engine.wasm   引擎二进制（构建产物）
│   ├── stellarium-web-engine.js     引擎 JS 绑定
│   └── calibration-math.js          云台校准数学
├── icons/ fonts/ _screenshots/ tools/
```

---

## 3. 核心链路

### 3.1 初始化

```
index.html 加载 → 创建引擎（lib js + wasm）→ 设置渲染参数
→ buildZhMap() 构建中文名索引 → SkyView.ready = true → 通知宿主
```

### 3.2 指星定位（五级链路，`gotoStarSmart` 在宿主 panel.html）

```
语音/文字"带我去看织女星"
  → 宿主 postMessage {cmd:'point', name}
  → SkyView 五级尝试（按序，命中即返回）：
    1. gotoStar(name)         恒星（中文/英文名 → 星表坐标定位）
    2. gotoObject(name)       行星/太阳/月球（引擎 NAME 前缀对象，系统准星）
    3. gotoConstellation(name)星座（代表星方案：CST_STAR_MAP → 亮星定位 + 宽视野）
    4. gotoGroup(name)        星群（北斗七星等：成员方向平均 → 中心定位 + fov 70°）
    5. searchStars(name)      模糊搜索兜底
  → 全失败 → 返回 goto-fail
```

### 3.3 中文星名标签（三段式）

```
引擎渲染英文名 → translateFn(英文名) 反查中文
  数据源：zh-star-names（星官名）+ common-names（通俗名）+ stars-extra（中文名）
  输出格式：「织女星-织女一-Vega」「北极星-勾陈一-Polaris」
```

### 3.4 识别（identify）

```
宿主问"这是什么星" → SkyView.identify()
  → 星图中心坐标（yaw/pitch → RA/Dec）→ 引擎命中检测（core_get_obj_at）
  → 返回 {star: 中文名, via: 'center'}
```

### 3.5 宿主通信（postMessage）

| 事件 | 方向 | 说明 |
|---|---|---|
| `point {name}` | 宿主→组件 | 定位指令（五级链路） |
| `identify` | 宿主→组件 | 识别星图中心 |
| `skyStatus` | 宿主→组件 | 当前可见亮星统计 |
| `goto {name}` | 组件→宿主 | 定位完成通知 |
| `identify_res {star}` | 组件→宿主 | 识别结果 |

---

## 4. skyview.js 关键函数

| 函数 | 行号 | 职责 |
|---|---|---|
| `lookAtRaDec(raH, decDeg, dur)` | 145 | 视野转向 RA/Dec（J2000→当前帧） |
| `zoomToFov(fovDeg, dur)` | 152 | 缩放到指定视场角 |
| `gotoStar(name, zoomDeg)` | 261 | 恒星定位（findStar 查星表 → 定位 + 缩放） |
| `gotoObject(name)` | 326 | 行星/太阳/月球（引擎 `NAME 前缀` 对象 → 系统准星跟手） |
| `gotoGroup(name)` | 411 | 星群定位（成员方向平均 + 宽视野） |
| `gotoConstellation(name)` | 438 | 星座定位（CST_STAR_MAP 代表星） |
| `buildZhMap()` | 463 | 构建中文名三段式索引 |
| `findStar(q)` | 587 | 星表查找（中文/英文/别名） |
| `searchStars(q)` | 618 | 模糊搜索 |
| `identify(opts)` | 644 | 中心识别 |
| `post(type, data)` | 955 | 向宿主发消息 |

## 5. 数据流示例（"带我去看北斗七星"）

```
语音 → 宿主 intent sky_go → point{name:'北斗七星'}
→ gotoStarSmart：gotoStar ✗ → gotoObject ✗ → gotoConstellation ✗
→ gotoGroup ✓：成员[天枢..摇光] findStar → 单位向量平均 → 中心 RA/Dec
→ lookAtRaDec(中心) + zoomTo(70°) → 整北斗入视野
→ post goto → 宿主显示"带你去看了北斗七星！"
```

## 6. 备份与部署

- **独立备份**：拷贝 `web/skyview/` 整个目录（26MB，含引擎与星表），或使用压缩包
- **部署**：任意静态服务器托管 `index.html` 即可独立运行；宿主页面通过 `<iframe>` 嵌入
- **引擎升级**：替换 `lib/stellarium-web-engine.{js,wasm}`（构建流程见主项目 `tools/build-wasm.sh`）

## 7. 已知约定

- 行星 designation 带 `NAME ` 前缀（`getObj('NAME Mars')` 才命中）
- 恒星搜索依赖引擎外部名表（主项目 `star_names_extra` 5526 条，覆盖全天空 5188 星 + 别名）
- 星群不是单对象：`STAR_GROUP_ZH` 定义成员，定位用几何中心

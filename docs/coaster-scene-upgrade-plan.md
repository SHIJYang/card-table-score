# 涂鸦过山车 · 场景系统升级任务计划书

> 状态：阶段一、阶段二（P1~P3）已完成并验证通过；P4 已量化评估、结论为暂不做；P5 已调研，结论为无需施工
> 最后更新：2026-12-14
> 相关目录：`src/views/games/coaster/`、`src/views/games/DoodleCoaster.vue`

---

## 一、背景与目标

### 1.1 起因

`howlkeep`（E:/card-table-score/howlkeep）是一个 MIT 许可的轻量 3D 游戏，其场景系统全部由代码程序化生成，没有任何模型/贴图资源。本项目「涂鸦过山车」的 3D 第一人称视图（`coaster/scene3d.js`）存在几处明显未完成的部分：

- 地形是 3 层正弦叠加，没有真实地形感
- 远山是一圈等高的竖直圆柱墙，从第一人称看像"围墙"
- 天空是 4×256 渐变贴图兜底 + 一张 HDR，云是死的
- 野花是 900 个贴在地面的静态彩色方块
- 渲染是纯 PBR，与 2D 手绘界面（页面名字就叫"涂鸦"）风格割裂

### 1.2 目标

把 howlkeep 的场景生成思路移植进本项目，逐项补齐上述"不成熟"的部分，**不改变游戏玩法与交互**。

### 1.3 许可边界（重要）

| 内容 | 能否复用 | 说明 |
|---|---|---|
| 地形 / 植被 / 天空 / 渲染风格（代码） | ✅ 可以 | howlkeep 采用 MIT（Copyright © 2026 4Nz），允许复制、修改、商用，义务是保留版权声明 |
| 城堡本体造型（`castle.js` / `vessel.js`） | ❌ 不要 | README 明确说明城堡灵感来自《哈尔的移动城堡》，是**非官方同人**，MIT 不覆盖原作及第三方素材 |

已复用的三个新文件均已在文件头注明出处。**后续若继续复用，需保持同样的署名注释。**

---

## 二、当前状态

### 2.1 已完成（阶段一）

| 模块 | 新增/修改文件 | 行数 | 替代了什么 |
|---|---|---|---|
| 地形高度场 | `coaster/terrain.js`（新） | 204 | 3 层正弦 → 三层值噪声 + 4 座高斯丘 |
| 环形远山 | `coaster/terrain.js` | 同上 | 竖直圆柱墙 → 内坡/脊线/外坡三角剖面 + 雪线 |
| 确定性随机 | `coaster/terrain.js` | 同上 | `Math.random()` → LCG 种子随机（同一条轨道永远是同一片森林） |
| 手绘描边 | `coaster/scene3d.js` 的 `INK` 常量 | +90 | 纯 PBR → 深度轮廓线 + 纸纹颗粒 + 暗角 |
| 程序化天空 | `coaster/sky.js`（新） | 150 | 渐变贴图 → 流动云层 + 日/暮过渡 |
| 草地与野花 | `coaster/grass.js`（新） | 193 | 贴地彩色方块 → 会摆动的草叶 + 五瓣花 |
| UI 开关 | `DoodleCoaster.vue` | +16 | HUD 第 7 个按钮：描边开关 |
| 状态接线 | `coaster/index.js` | +9 | `showInk` / `setInk()` / `state` 字段 |

`scene3d.js` 由 1179 行增至 1287 行（净 +108，含删除旧代码）。

### 2.2 阶段二已完成（P1~P3）

| 任务 | 改动 | 关键点 |
|---|---|---|
| P1 树的风动 | `scene3d.js`：`TREE_WIND_VERTEX` + `applyTreeWind()`，三个实例网格各挂一个 `aWind` 实例属性（地面高度、树高） | 整棵树绕地面一起弯（权重 = 离地高度/树高 的平方），树梢最多偏 ~1.5°；相位/阵风公式和 `grass.js` 一致，树和草被同一阵风吹动。阴影走默认深度材质，不跟着摆 |
| P2 低配环境兜底 | `scene3d.js`：`buildFallbackEnvironment()` | 64×32 半浮点等距柱状渐变（天顶蓝 → 地平线雾色 → 地面绿）+ 太阳方向 HDR 亮斑 → `PMREMGenerator`；成本几乎为零，钢轨/车体仍有带方向的反光 |
| P3 配色统一 | 新增 `coaster/palette.js`（`PAPER` / `INK` / `ACCENT` / `linearRGB()`），`scene2d.js` 与 `scene3d.js` 引用 | 3D 描边：`mix(c * 墨色色相, 墨色, smoothstep(0.35, 0.7, 亮度))` —— 亮表面（天空、云、远山）收拢到墨色本身，暗表面只按墨色色相压暗。钢轨红改用 `ACCENT` |

**顺带修掉的既有缺陷**：低配没有 `OutputPass`，天空球（自写着色器）直出屏幕时没走色调映射/sRGB，天色比高配深一大截。`sky.js` 片元末尾补了 `#include <tonemapping_fragment>` 和 `#include <colorspace_fragment>`：低配生效，高配（线性渲染目标）是空操作，高配截图逐像素零差异。

**踩过的坑**：P3 第一版直接用纯墨色（`min(c * 色相, 墨色)`），结果钢轨被描成黑块、草地糊成一片（任务书风险表里预警过）。按亮度分档混合是折中结果 —— 2D 里红色轨道是主角，3D 不能把它描没了。

### 2.3 验证记录

- `npm run build` ✅ 通过（约 2~6 秒）
- 地形数值自检：高度范围 −8～+16m、轨道沿线地面恒为 0、同种子重复调用误差 0、换种子累计差异 2180
- 山体剖面实测：`r=1.12R → −40m` 爬升到 `r=1.36R → +46m` 再回落，脊线高度沿圆周在 32～48m 起伏
- 视觉验证：headless Chrome + SwiftShader 截图，覆盖纯平地面（查假边）、真实高度场远景（查等高线干扰）、近景 DPR 1.75（查线宽）、草地开/关描边对比
- P1：冻结云层后取 `t=0` / `t=2.5` 两帧做差分，地平线以上有 9779 个强差异像素（树冠位移），控制台无着色器报错
- P2：`q=low` 截图里钢轨、压杆有金属反光；同一条路此前因 `linearRGB()` 收到数字而非字符串直接抛错（已修）
- P3：描边最强的像素实测 (44,63,80)~(57,73,86)，调色板墨色 `#2d3e4f` = (45,62,79)；2D/3D 拼接图见 `docs/verify-2d-3d-ink.png`
- P5：`/trees` 截图背景实测 (22,2,2)，按 three 的 ACES 矩阵手算 `ACES+sRGB(0x2c0e0e)` 也是 (22,2,2)，证明缺 `OutputPass` 不影响输出正确性

---

## 三、技术方案与关键决策

### 3.1 为什么是"拆开复用"而不是整体搬

howlkeep 的渲染管线是自建 `WebGLRenderer` + 自定义 `ShaderMaterial` + 自绘阴影 RT + 深度描边后期，与本项目的 TresJS / PBR / ACES 是两套体系。因此只取**几何生成**部分，重写成与现有材质兼容的纯数据：

- `terrain.js`：只产出高度函数和三角形顶点色，不涉及材质
- `sky.js`：独立天空球，自带 ShaderMaterial（唯一一个自写着色器，因为它不参与光照）
- `grass.js`：几何生成 + `onBeforeCompile` 注入，材质仍是 `MeshStandardMaterial`

### 3.2 五个必须知道的坑（血泪教训）

**① 描边不能用深度一阶差**
草地从脚下铺到地平线，掠射角下相邻像素的深度差本来就很大，用一阶差会画出满屏斜线假边。必须用「曲率 / 坡度」比值：

```glsl
float slope = abs(zr - zl) + abs(zu - zd);
float curve = abs(zr + zl - 2.0 * z0) + abs(zu + zd - 2.0 * z0);
float line = smoothstep(0.2, 0.8, curve / max(slope, z0 * 1e-4));
```

线性斜坡比值 ≈ 0，只有真正的深度断裂才接近 1。

**② 描边的深度纹理不能两个 buffer 共用**
`EffectComposer` 的两个 ping-pong buffer 逐帧交换。共用一张 `DepthTexture` 会导致"正在写入的 framebuffer 的深度附件"和"正在采样的深度纹理"是同一张，触发反馈环。正确做法：两个 RT 各挂一张独立深度图，再包一层 `inkPass.render`，按当前 `readBuffer.depthTexture` 设 uniform。

**③ 走 ACES 的色值要重算**
howlkeep 的色值是按"直接输出 sRGB"调的，照搬过来会惨白。线性值必须比"最终想要的颜色"更暗更饱和；云的亮部要给到 1.7（HDR）才压得住深蓝天。

**④ 双面材质背面法线会翻转**
草叶用 `DoubleSide`，three 会把背面法线翻成朝下，整片草一半是黑的。修法是在 `normal_fragment_begin` 之后注入 `normal.y = abs(normal.y)`。

**⑤ 相机是 seat 的子节点**
`camera.position` 恒为 (0,0,0)，取世界坐标必须用 `render()` 里算好的 `eye` 数组，不能用 `camera.position`。

### 3.3 参数速查

| 参数 | 位置 | 当前值 | 调大会怎样 |
|---|---|---|---|
| 描边强度 | `INK.uniforms.ink` | 1 | 线更黑 |
| 描边阈值 | `INK` 片元 `smoothstep(0.2, 0.8, …)` | 0.2 / 0.8 | 调高 → 线更少更干净（0.25/0.9 可消除山脊等高线） |
| 纸纹颗粒 | `INK.uniforms.grain` | 0.03 | 噪点更明显 |
| 描边距离衰减 | `INK` 片元 `smoothstep(320, 700, z0)` | 320 / 700 | 调小 → 远处不描边 |
| 云量 | `sky.js` 片元 `smoothstep(0.5, 0.56, n)` | 0.5 / 0.56 | 阈值调低 → 云更多 |
| 云速 | `sky.js` 片元 `time * 0.0035` | 0.0035 | 云飘得更快 |
| 草密度 | `grass.js` `perSection` 的 `/1.5` | 每 1.5m² 一丛 | 数值调小 → 更密更吃性能 |
| 草带宽度 | `scene3d.js` `buildGrassGeometry({ outer })` | 24m | 草覆盖更远，顶点数线性上升 |

---

## 四、剩余任务（阶段二）

按性价比排序。每项都给了验收标准，做完可以直接照着验。
P1~P3 已完成（见 2.2 / 2.3），P5 已调研且结论为无需施工（见 P5 小节），下面保留原文并标注结论。**只剩 P4 未定**。

### P1. 树干与树冠的风动 ✅

- **现状**：树是 `InstancedMesh`（树干六棱柱 / 针叶锥 / 阔叶多面体），完全静止。草已经在摆了，树不动反而更突兀。
- **做法**：`mats.crown` 与 `mats.treeTrunk` 各加一个 `onBeforeCompile`，用实例矩阵的世界位置做相位，按 `uv.y` 或实例高度加权做低频摆动（幅度要小，1~2° 就够）。
- **注意**：`InstancedMesh` 的顶点着色器里可以用 `instanceMatrix[3].xyz` 取实例位置。
- **涉及文件**：`scene3d.js`（`buildMaterials`）
- **验收**：截图对比两个时间点的树冠位置；帧率无明显下降。
- **结论**：已按「整棵树绕地面弯」实现（`aWind` 实例属性给地面高度和树高，比按 `uv.y` 加权更连贯 —— 树干和树冠不会各摆各的）。两个时间点差分验证通过；帧率只多了几个顶点 ALU，没实测（无头 Chrome 是软件渲染，量不出真实帧率）。

### P2. 天空的低配兜底 ✅

- **现状**：低画质也走天空球（可接受），但 `scene.environment` 在低配为空，金属件（钢轨、车体）没有环境倒影，会显得发闷。
- **做法**：低配用一个极小的程序化环境贴图（比如 64×32 的渐变 → `PMREMGenerator`），成本几乎为零。
- **涉及文件**：`scene3d.js`（`buildMaterials` 的 `quality === 'low'` 分支）
- **验收**：切到 low 画质，钢轨仍有反光而不是纯色块。
- **结论**：`buildFallbackEnvironment()` 已加，验收通过。顺带修了低配天空没走色调映射/sRGB 的问题（见 2.2）。

### P3. 2D 手绘层与 3D 的配色统一 ✅

- **现状**：2D 侧视图的线条色、纸色是独立定义的，3D 描边用的是另一套（冷灰紫）。两边色温不一致。
- **做法**：抽一份共用的调色常量（纸色、墨色、强调红），2D canvas 绘制与 3D 的 `INK` 都引用它。
- **涉及文件**：新增 `coaster/palette.js`，改 `scene2d.js` 与 `scene3d.js`
- **验收**：截一张 2D/3D 拼接图，墨线颜色肉眼一致。
- **结论**：验收图 `docs/verify-2d-3d-ink.png`，线色实测 (44,63,80)~(57,73,86) vs 调色板 (45,62,79)。注意 3D 侧不是无脑用纯墨色，而是按亮度分档（见 2.2 的踩坑记录）。

#### 后续微调：树和石块的墨线压淡（2026-12-14）

反馈是「树木、石块的描边太明显」。原因是曲率判据在**多面体内部每一道棱**上都会触发：树冠是 `flatShading` 的多面体、树干是六棱柱、石块是小方块，于是整棵树被描成一团黑线。

做法是给材质加「描边权重」，写进颜色缓冲的 alpha 通道，`INK` 片元读它决定这条边画多深：

- `scene3d.js` 的 `applyInkWeight(mat, weight)`：在 `dithering_fragment` 之后写 `gl_FragColor.a = weight`。必须自己写 `customProgramCacheKey` —— 权重是闭包变量，three 默认只按 `onBeforeCompile` 的源码做键，不同权重的材质会串到同一个程序上。
- `INK` 片元：`line > 0.001` 时才额外采 4 个邻居的 alpha，取 **5 个采样里的最小值**（轮廓线两侧只要有一边是低权重物体，整条边都跟着变淡），再乘到 `line` 上；输出 alpha 固定为 1。
- 当前权重：树冠 `0.3`、树干 `0.45`、石块（`decor`）`0.35`，其余材质仍是 1。

验证：同一机位前后截图差分，变化像素只落在树丛和石块上（天空、钢轨、地面 0 差异）；树丛区域被描边的像素平均加深从 40 降到 22.6。要更淡/更重就改 `buildMaterials()` 里那三个数。

### P4. 草地按块流式加载（性能优化，可选）

- **现状**：整条草带一次性生成，长轨道下顶点数偏高（约 30 万～60 万）。
- **做法**：按 24m 方格分块，只保留相机周围 5×5 块（howlkeep 的 `wildflowers()` 就是这个思路）。
- **风险**：过山车 30m/s，切块瞬间可能卡顿，需要预建下一块。
- **建议**：先用 `stats.html` 看实际帧率，不卡就不要做。
- **现状结论**：未做，但已用 Node 实测把「值不值得做」量化了（`buildGrassGeometry` + `createHeightField` 真实调用，`outer=26 / inner=3.6 / step=0.25 / density=1`）：

  | 轨道长度 | 三角形 | 顶点 | 顶点缓冲 | 构建耗时 |
  |---|---|---|---|---|
  | 200 m | 33,366 | 100,098 | 4.6 MB | 41 ms |
  | 400 m | 68,309 | 204,927 | 9.4 MB | 53 ms |
  | 800 m | 138,994 | 416,982 | 19.1 MB | 87 ms |
  | 1200 m | 209,485 | 628,455 | 28.8 MB | 130 ms |

  即约 **167 顶点/米、1 个 draw call、构建 ≤0.13 秒**。构建卡顿和内存都不是问题（`gh()` 每个草丛只调一次，且内部按 `path.length/220` 抽稀），所以流式加载要解决的只剩「每帧顶点吞吐」：整条草带是一个 `frustumCulled = false` 的 mesh，最坏情况 60 万顶点/帧全走一遍顶点着色器（约 3600 万顶点/秒 @60fps）—— 独显和近几年的核显都吃得下，但长轨道 + 低端机有风险。
- **结论**：**暂不做**。真机帧率仍未知（无头 Chrome 是软件渲染，量不出；仓库里的 `stats.html` 是 rollup-visualizer 的打包体积报告，不是帧率面板），而按上表，常见长度（100~400 m）只有 10~20 万顶点，不构成瓶颈。
- **如果将来真卡了，先做这个而不是流式加载**：把草带按 24 m 切成若干个 mesh 并打开 `frustumCulled`（每个 chunk 自带 boundingSphere）。全部 chunk 始终存在，所以**没有切块瞬间的卡顿和 popping**，只有视锥外的 chunk 不提交；改动约 30 行，不涉及预建下一块。5×5 流式加载留到「切块 + 视锥剔除」仍不够时再上。
- **更该先怀疑的开销**：三个全屏 pass（描边 5 次深度采样 + 径向模糊 + OutputPass）在 DPR 1.75 下约 630 万像素/遍，以及 2048² 阴影贴图 —— 它们随分辨率涨，不随轨道长度涨。

#### 顺带做的改动：草的疏密场与边缘渐隐（2026-12-14）

反馈是「草太均匀」「边缘线还是太明显」。原来 `buildGrassGeometry` 是恒定密度的白噪声撒点，外缘只变矮不变稀，26 m 处有一条看得见的边。现在：

- 候选点先过一遍**疏密场**：两层值噪声（波长约 33 m + 11 m）叠出成片的茂密区和稀疏区，稀疏处保留 20% 密度；
- 再乘**边缘渐隐** `1 - smooth01(outer*0.5, outer, |u|)`，密度从 13 m 起向外一路降到 0，边界靠「变稀」收掉；
- 候选数乘 2.45 补回被筛掉的部分，**总顶点数和改之前基本一样**（200 m：100,023 → 100,098），所以上面 P4 的结论不受影响。

调参都在 [grass.js](file:///E:/card-table-score/src/views/games/coaster/grass.js) 的 `buildGrassGeometry` 里：`patch` 的 `smooth01(-0.3, 0.3, n)` 窗口越窄斑块越硬，`0.2` 是稀疏处的保底密度，`perSection` 的 `2.45` 是候选倍率。

### P5. 其他页面的同类问题 ✅（已调研，无需施工）

- **调研对象**：`/trees`（圣诞树）、`/harbor`（果冻港湾）、`/garden`（江南园林）
- **结论**：三页都不属于"背景是纯色/渐变、缺少环境"的同类问题，**不需要按过山车的思路改造**。

| 页面 | 是否同类问题 | 证据 | 判断 |
|---|---|---|---|
| `/trees` 圣诞树 | 否 | `Trees.vue:607` 纯色背景 + `:608` `FogExp2(theme.bg)`，但这是 11 套主题（`:180-213`）的"摄影棚"设计；`:636` 有 `RoomEnvironment` PMREM 环境；`:630-632` composer 只有 `RenderPass` + `UnrealBloomPass`、**没有 `OutputPass`**，不过 `UnrealBloomPass` 末帧是用 `MeshBasicMaterial` 把读缓冲画到屏幕，材质自带 `tonemapping_fragment` / `colorspace_fragment`，色调映射与 sRGB 编码都在 | 实测渲染背景 (22,2,2) 与 `ACES+sRGB(0x2c0e0e)` 逐通道精确吻合（真缺输出处理会是 (6,1,1)）。唯一差异：ACES 把主题底色压暗约一半（44→22），属观感取舍 |
| `/harbor` 果冻港湾 | 否 | WebGPU 自绘（`jelly/engine.js` 4342 行）：`:2127` `envColor(r)` 解析式环境色，`:2645` 用于反射；`:3431` / `:3494` `clearValue` 固定纸色 (0.95,0.91,0.84) | 纸色背景是"材质研究"的刻意风格，外层还叠了 CSS 颗粒与暗角；环境是解析式的，不缺 |
| `/garden` 江南园林 | 否（比过山车更完整） | `unused/garden/sky.js` 程序化天空穹顶（昼夜/星空/月亮）+ PMREM；`unused/garden/index.js:41-42` `SkySystem` + `DayNightSystem`；`:61` `buildTerrain`；`:97-101` composer 含 `OutputPass` | 场景系统比过山车还全；`src/router/index.js:85` 标了 `defaultEnabled: false, legacy: true`，已停用 |

- **顺带排除的疑点**：`Trees.vue` 没有 `OutputPass`，乍看像过山车低配天空那个 bug 的同类（见 2.2），实测证明不是 —— 见上表第一行。
- **唯一可选的后续**：若想让 `/trees` 的主题底色"所见即所得"（44 而不是 22），得把背景排除在 ACES 之外（自定义清屏或把 bg 预先反向补偿）。这是调色取舍，不是缺陷，未改。

---

## 五、验证方法

### 5.1 构建

```bash
npm run build          # 必须通过，约 3 秒
```

### 5.2 视觉验证（预览面板拿不到 WebGL 时用这招）

本机 Chrome 路径：`C:/Program Files/Google/Chrome/Application/chrome.exe`

```bash
# 1. 把测试页用 esbuild 打成单文件（避免 file:// 的 ESM 跨域限制）
./node_modules/.bin/esbuild .tmp-test.js --bundle --format=iife --outfile=.tmp-bundle.js

# 2. 把 bundle 内联进 html，然后用无头 Chrome 截图
"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new \
  --enable-unsafe-swiftshader --hide-scrollbars \
  --window-size=960,540 --virtual-time-budget=9000 \
  --screenshot="E:/card-table-score/.tmp-shot.png" \
  "file:///E:/card-table-score/.tmp-test.html"
```

测试页要点：**必须用和 `Scene3D.init()` 完全一致的接线**（两张 `DepthTexture`、同 render 包裹、同 pass 顺序），并且连渲 4 帧以上跨过 ping-pong 的奇偶，否则验证不到真实问题。

**更省事的做法（阶段二就是这么验的）**：本机通常已经有一个 vite dev server 在跑（`npm run dev`），直接在项目根放一个 `.tmp-test.html` + `.tmp-test.js`，用 `import { Scene3D } from './src/views/games/coaster/scene3d.js'` 现场接线，然后截 `http://localhost:<端口>/.tmp-test.html?...`。好处是贴图和 HDR 都能真的加载（file:// 下它们全是 404，地面会退回顶点色），而且不用 esbuild 打包。测试页要支持的开关：画质档位、冻结时间 `t`（覆盖 `performance.now`）、`yaw`/`pitch`、`s`（骑乘位置）、`inkv=0`（只关描边、保留颗粒暗角，方便做差分量线色）、`freesky=1`（不更新天空 uniform，做时间差分时只剩树和草在动）。

**量线色的办法**：同一帧渲两次（`inkv=1` / `inkv=0`），按像素差分找出被描边的像素，再看这些像素在 `inkv=1` 下的颜色 —— 直接对着调色板的 `INK` 比。

### 5.3 数值自检

`terrain.js` 是纯函数，可以直接在 Node 里跑（用 esbuild 打包后 import）：

- 高度范围是否合理（不应出现 ±50m 的尖刺）
- 轨道沿线地面是否恒为 0（走廊压平是否生效）
- 同种子两次调用是否完全一致（确定性）
- 山体剖面是否"内坡 → 脊线 → 外坡"

---

## 六、风险与回滚

| 风险 | 影响 | 应对 |
|---|---|---|
| 低端机帧率下降 | 卡顿 | 密度已按画质分档；必要时把 `outer` 从 24 降到 18 |
| 描边在草地上产生噪点 | 观感脏 | 已用距离衰减 + 按亮度分档的墨色缓解；调阈值到 0.25/0.9 试过，作用有限 |
| 山脊出现等高线 | 观感脏 | 曲率判据的固有特性，同上调阈值 |
| 天空球与雾色不匹配 | 地平线有硬边 | `sky.js` 里已按 `fogColor` 混合，改雾色时要同步改 `uniforms.fogColor` |
| 3D 描边吃掉钢轨的红色 | 轨道变成黑块 | 墨色按亮度分档（亮表面收拢到墨色、暗表面只压暗），别退回"一律纯墨色" |

**回滚**：四个新文件（`terrain.js` / `sky.js` / `grass.js` / `palette.js`）是独立的，`scene3d.js` 的改动集中在几处（import、`buildMaterials` 的材质与低配环境、`build()` 的地形/山体/草地/树的 `aWind`、`render()` 的天空与风动更新）。需要退回时按 `git diff src/views/games/coaster/scene3d.js` 逐段还原即可，不影响 2D 侧视图与玩法。

---

## 七、给下一位接手者的提示

1. **先读** `terrain.js` 的 `createHeightField()`，它是整个场景的地基，树、支柱、草、石头都调它贴地。
2. **不要**把 `INK` 改成自建 renderer —— 它现在挂在现有 `EffectComposer` 上，动一处会牵动径向模糊和 OutputPass 的顺序。
3. 天空球的位置**必须**跟着相机（用 `eye`），否则云的投影平面会错位。
4. 所有"每次刷新都不一样"的随机，都应该换成 `createRng(seed)`，seed 由轨道几何派生（见 `scene3d.js` 里 `const seed = …`）。
5. 改完务必跑 `npm run build`，这个项目用 rolldown-vite，某些写法（如顶层 await、非标准的 import）会在构建期报错而不是运行期。

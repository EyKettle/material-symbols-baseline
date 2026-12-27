# 字形度量与基线校准

[English][en-doc] | 中文

Material Symbols Baseline 发布按 `mixed` 预设（`scale = 1.2`、`targetCy = 362 / 960 ≈ 0.3771 em`）校准的静态 WOFF2 字体，使行内图标在无包裹容器、无 CSS 偏移补偿的前提下，与 CJK/Latin 混排文本共享一致的视觉中心与笔画权重。
面向单一语种排版或自定义字体体系的消费端可通过 Vite 插件的 `metrics` 选项选择 `'cjk'`、`'latin'` 或 `{ scale, targetCy }`；插件直接在 TrueType 二进制表上派生目标度量，无需重编码 `gvar` 可变差值，也无需在包内分发多套字体文件。

- [ 项目概览 ][readme]

[readme]: ../../README.zh-Hans.md
[en-doc]: ../en/glyph-metrics.md
[ot-baselinetags]: https://learn.microsoft.com/en-us/typography/OpenType/spec/baselinetags
[ot-recom]: https://learn.microsoft.com/en-us/typography/OpenType/spec/recom
[gf-cjk-metrics]: https://googlefonts.github.io/gf-guide/metrics.html
[w3c-clreq]: https://www.w3.org/TR/clreq/
[w3c-css-inline]: https://www.w3.org/TR/css-inline-3/
[apple-sf-symbols]: https://developer.apple.com/design/human-interface-guidelines/sf-symbols

## 坐标系与静态变换

上游 Material Symbols 可变字体将所有图标绘制在 `960` `unitsPerEm`（`UPM`）画布上，对应 `24dp` 设计网格（`1dp = 40` 字体单位，`0.5dp = 20` 字体单位）。
图标活区占据两轴中央的 `[80, 880]`（`800 × 800` 单位，几何中心 `(480, 480)`）：`20dp` 圆形与徽章图标（如 `info`、`circle`）跨 `800` 单位（`scale = 1.0` 时为 `0.8333 em`），`18dp` 方形图标（如 `square`、`home`）跨 `[120, 840]`（`720` 单位，`0.7500 em`），上游全局垂直度量则为 `ascent = 1056`、`descent = -96`、`capHeight = 960`。

`scripts/correct-font.py` 在 `960` UPM 坐标系中根据目标缩放比 $s$ 与目标垂直视觉中心 $c_y$（相对西文基线 $y = 0$ 的 `em` 高度）对非组件图标字形执行仿射变换：

$$\text{advance} = \text{round}(800 s), \quad d_x = \text{round}\!\left(\frac{\text{advance}}{2} - 480 s\right), \quad d_y = \text{round}(960 c_y - 480 s)$$

$$(x', y') = (\text{round}(s x + d_x), \; \text{round}(s y + d_y))$$

静态构建由四项结构不变量约束：

- **GSUB 连字组件排除：** 42 个控制与连字输入字形（`.notdef`、`CR`、`space`、`uni00A0`、`period` 以及 `GSUB` 连字子表引用的全部输入字形，如 `a`–`z`、`digit_zero`–`digit_nine`、`underscore`）保持原始坐标不变。
  按 `GSUB` 覆盖集而非 Unicode 字符表排除，可防止 `digit_zero`、`underscore` 等字形名与单字符不一致时被误移到基线下方。
- **`gvar` 差值同步缩放：** 当 $s \neq 1.0$ 时，同步按 $s$ 缩放 `gvar` 中的轮廓点差值，并保留末尾 4 个 OpenType phantom 点不变，使全部 6,651 个图标字形的 `FILL`、`GRAD`、`opsz`、`wght` 四条可变轴插值无损工作。
- **垂直度量自洽：** `hhea` 与 `OS/2` 排版度量对齐变换后的活区上下界（`ascent = round(880s + dy)`、`descent = round(80s + dy)`、`lineGap = 0`）。
  `sCapHeight` 与 `sxHeight` 设为 $2 \times (480s + d_y)$，使 `0.5 * x-height` 恰好落在变换后的图标视觉中心上。
  `usWinAscent` 与 `usWinDescent` 包络 `outlined`、`rounded`、`sharp` 三变体的实测轮廓极值（上游 `y ∈ [-14, 985]` $\rightarrow$ `mixed` 下 `[-231, 968]`），防止锐角字形在 Windows GDI/DirectWrite 下被裁切。
- **确定性二进制产物：** `TTFont(..., recalcTimestamp=False)` 保留上游 `head.modified` 时间戳，同一上游字体始终生成字节完全一致的 WOFF2 资产。

## 参考文字基线与 CSS 机制约束

拉丁文字与汉字在西文基线 $y = 0$ 之上具有不同的墨迹跨度与视觉中心：

| 文字基线 | 参考规范与字体 | 垂直墨迹区间 (`em`) | 视觉中心 $c_y$ (`em`) | 常规字重平均笔画粗细 (`em`, `wght = 400`) |
| --- | --- | --- | --- | --- |
| 拉丁大写字母（`A`, `H`） | [OpenType `OS/2.sCapHeight`][ot-recom]（`Noto Sans`） | `[0.000, +0.717]`（`0.717 em`） | `+0.3585` | `0.088` |
| 拉丁小写字母（`x`） | [OpenType `OS/2.sxHeight`][ot-recom]（`Noto Sans`） | `[0.000, +0.536]`（`0.536 em`） | `+0.2680` | `0.084` |
| 汉字表意字身框（Em-Box） | [OpenType `ideo`..`idtp`][ot-baselinetags] · [Google Fonts CJK][gf-cjk-metrics] | `[-0.120, +0.880]`（`1.000 em`） | `+0.3800` | — |
| 汉字实际字面框（`icfb`..`icft`） | [W3C `clreq`][w3c-clreq] · `Noto Sans CJK SC`（747 常用字） | `[-0.076, +0.836]`（高：中位数 `0.918 em`，均值 `0.903 em`） | `+0.3800` | `0.068` |

纯 CSS 手段无法在不引入副作用的前提下跨语种对齐图标坐标：

- **`vertical-align: middle`：** 按 [W3C CSS Inline Layout][w3c-css-inline] 规范，`middle` 将行内盒中心对齐到父元素基线加上拉丁 `x-height` 的一半（`≈ +0.268 em`），比汉字字面中心（`+0.380 em`）低 `0.11 em`，比拉丁大写中心（`+0.359 em`）低 `0.09 em`。
- **`@font-face` 度量覆盖描述符：** `ascent-override` 与 `descent-override` 只改变行盒高度，不移动字形轮廓相对 $y = 0$ 的基线坐标；`size-adjust` 以基线原点 $y = 0$ 为中心缩放字形，`size-adjust: 120%` 会把 `+0.359 em` 的中心一并抬高到 `+0.431 em`（上漂 `+0.051 em`）。
- **行内 `font-size` 缩放：** 在图标元素上设置 `font-size: 1.2em; line-height: 0; vertical-align: ...` 会改变浏览器自动传入可变字体 `opsz` 光学字号轴的字号，并迫使消费端选择器维护额外样式规则。

直接在字体表内烘焙校准坐标，才能让行内图标保持 `font-size: 1em`、零容器约束与零 CSS 补偿。

## 校准预设与约束依据

三档具名预设分别对应上述文字排版目标（与 [Apple SF Symbols][apple-sf-symbols] 的 `Medium` 默认档及 `Small` 紧凑档语义同构）：

| 预设 | `scale` | 目标 $c_y$ (`em`) | 实际 $c_y$ (`em`) | `960`-UPM `(dx, dy, advance)` | `18dp` 方框 (`em`) | `20dp` 圆框 (`em`) | `hhea` / typo `(ascent, descent)` | `usWin` `(ascent, descent)` | 适用排版场景 |
| --- | ---: | ---: | ---: | --- | ---: | ---: | --- | --- | --- |
| `mixed`（默认） | `1.2` | `0.3771` (`362/960`) | `0.377083` | `(-96, -214, 960)` | `0.900` | `1.000` | `(842, -118)` | `(968, 231)` | CJK/Latin 混排界面与通用正文 |
| `cjk` | `1.2` | `0.3802` (`365/960`) | `0.380208` | `(-96, -211, 960)` | `0.900` | `1.000` | `(845, -115)` | `(971, 228)` | 对齐 `+0.380 em` 中心的纯中文密集排版 |
| `latin` | `1.0` | `0.3594` (`345/960`) | `0.359375` | `(-80, -135, 800)` | `0.750` | `0.833` | `(745, -55)` | `(850, 149)` | 对齐拉丁大写中心的紧凑纯西文界面（`0.1.x` 基线） |

垂直度量列按 `960` UPM 等效值列出；在 `latin` 实际产出的 `unitsPerEm = 1152` 字体表中，`hhea`/typo 为 `(894, -66)`、`usWin` 为 `(1020, 179)`。

四项约束使 `mixed`（`scale = 1.2`、`dy = -214`）优于邻近的非规律连续比例：

1. **`6/5` 精确保持键线整数网格：** 上游 Material Symbols 在 `960` UPM 中将直笔画与关键对齐线放在 `20` 单位（`0.5dp`）整数倍上。
   乘以 $1.2 = 6/5$ 将每个 `20` 单位步长精确映射为 `24` 单位整数（`80u` 留白 $\rightarrow$ `96u`、`40u` 笔画 $\rightarrow$ `48u`、`800u` 活区宽 $\rightarrow$ `960u = 1.000 em`），消除了平行笔画四舍五入不等宽抖动，在 Chromium Skia 下保持与未缩放字体同级的边缘锐利度（`0.536` vs `scale = 1.0` 的 `0.537`，显著高于 `1.155` 或 `1.188` 等非网格比例下的 `0.504`–`0.515`）。
2. **墨水质心底重补偿与抗 hinting 下坠：** 在 30 个常用 UI 图标基准集上，矢量包围盒中心位于画布中点（`0.500`），但按像素不透明度加权的墨水质心因底座、屋檐与底线结构（如 `home`、`download`、`notifications`）略微偏下（`0.497`）。
   在常用 UI 字号（`12px`–`32px` × `1.0x`–`2.0x` DPR）发生像素网格取整时，图标低于汉字视觉中心会产生明显的不对称视觉下坠感。
   取 `dy = -214`（`effectiveCy = 362 / 960 = 0.377083 em`，比 `cjk` 的 `365 / 960` 低 `3` 个字体单位）同时平衡 CJK/Latin 视觉质心，并将 CJK 混排 90 分位栅格下坠压入亚像素区间（`0.738 px`，而 `latin` 为 `1.190 px`）。
   避免以单个全包围国字框汉字（如 `'国'`，高 `0.875 em`、`cy = 0.3575 em`，处于常用汉字中心分布第 10 百分位）作为校准锚点，否则面对其余 90% 汉字会系统性偏低。
3. **零行高膨胀：** `mixed` 的排版度量跨度 `[-118, +842]`（`[-0.1229 em, +0.8771 em]`，总高 `1.000 em`）贴合汉字表意字身框 `[-0.120 em, +0.880 em]`（偏差 `< 0.003 em`）且完全容纳于常规 `line-height: 1.5` 半行距内，混排段落行高增量为 `0 px`。
4. **`1em` 全角前进宽：** `advance = 960`（`1.000 em`）在中文行内具有自然的全角字身节奏，并在纵向图标列表中保持固定列宽对齐。

## 运行时度量改写机制

若在包内按预设分发多套完整 WOFF2 字体，每增加一档预设将使包体积膨胀约 `13 MB`。
因此 `assets/` 仅存储一套 `mixed` 静态 WOFF2 字体（`UPM = 960`、`baseScale = 1.2`、`baseCenterY = 362`），由 `src/metrics.js` 直接在 TrueType 字节流上派生任意 `{ scale, targetCy }`：

$$\text{newUpm} = \text{round}\!\left(\frac{960 \times 1.2}{\text{scale}}\right) = \text{round}\!\left(\frac{1152}{\text{scale}}\right)$$

$$\text{targetCenterUnits} = \text{round}(\text{targetCy} \times \text{newUpm}), \quad \Delta y = \text{targetCenterUnits} - 362$$

改写 `head.unitsPerEm` 可按比例统一缩放所有字形轮廓、水平前进宽、左侧留白与 `gvar` 变体差值在 `em` 空间中的尺寸，无需解析或重编码 `gvar` 表（例如 `'latin'` 解算为 `newUpm = 1152, deltaY = +52`，精确还原 `advance = 960 / 1152 = 5/6 em` 与 `square = 864 / 1152 = 0.75 em`，极端可变轴组合下轮廓偏差 `<= 0.001 em`）。
由于 `gvar` 记录的是相对位移增量而非绝对基线坐标，对基础 `glyf` 轮廓做垂直平移 $\Delta y$ 与 `gvar` 完全正交。

`normalizeMetricsOption` 与 `applyMetricsToTtf` 在配置入口与二进制边界覆盖全部四类输入：

| 输入类别 | 输入形态 | 处理方式与边界行为 |
| --- | --- | --- |
| Known（已知合法） | `'mixed'`、`'cjk'`、`'latin'`，或满足 `scale ∈ [0.25, 4]`、`targetCy ∈ [-0.5, 1.5]`、`newUpm ∈ [16, 16384]` 的 `{ scale, targetCy }` | 在 `normalizeOptions` 中归一化。当 `newUpm === 960 && deltaY === 0` 时恒等短路，原样返回静态字节；否则原地改写 `head`、`hhea`、`OS/2` 与非跳过简单字形 `glyf`/`loca`，并重算 SFNT 表校验和。 |
| Unknown（未识别） | 未定义的预设字符串（如 `'compact'`）或 `{ scale, targetCy }` 对象上的额外属性 | 未定义预设字符串在 `normalizeOptions` 抛出配置错误；合法 `{ scale, targetCy }` 上的额外字段在归一化时被丢弃，仅存储 `{ scale, targetCy }`。 |
| Invalid（非法输入） | 非字符串/非普通对象（`null`、数组、数字、布尔）、非有限数或越界的 `scale` / `targetCy`，或缺失必需表（`head`、`hhea`、`OS/2`、`maxp`、`loca`、`glyf`、`cmap`）的 TTF 缓冲 | 在 Vite 配置解析期或字体转换期同步抛出 `Error`（`fontReducer: ...`），绝不输出残缺字体字节。 |
| Empty（缺省/空集） | `metrics` 省略或为 `undefined`，或在用变体未命中任何图标（空子集） | 省略 `metrics` 默认归为 `'mixed'`（走恒等短路）。零图标引用的空子集（仅含 `.notdef`）仍同步更新 `head`、`hhea` 与 `OS/2` 度量表，保证字体级垂直度量一致。 |

三项实现规则保障二进制正确性与开发服务器响应速度：

- **子集 TTF 中的跳过字形识别：** 在静态 `assets/*.woff2` 中，42 个非图标跳过字形与 `mixed` 图标字形的 `advance` 同为 `960`，不能凭字宽区分。
  三变体全部 42 个非图标字形精确满足 `gid === 0`（`.notdef`）或由 `cmap` 中 `<= 0xA0` 的码点映射，而图标码点全部位于私用区 `U+E000..U+FFFFD`（`.fill` 字形无 `cmap` 映射）。
  `parseSkipGlyphIds` 解析 `cmap` Format 4 与 Format 12 子表并跳过 `gid === 0` 与 `cp <= 0xA0`，从而精确平移所有基础图标与 `.fill` 轮廓，且不触碰 ASCII 连字输入字符。
- **构建期与开发期传输路径：** 生产构建在 `subsetFont` 内部对体积很小的子集 TTF 执行一次 `applyMetricsToTtf` 后再压缩为 WOFF2。
  在 `vite` 开发模式中，若用单线程 WASM Brotli 将全量 6,693 字形 TTF 重新压回 WOFF2 会阻塞首次字体请求超过 30 秒；因此当 `metrics` 为非恒等配置时，开发模式将 `@font-face` 的源改写为 `/@msb-font/material-symbols-<variant>.ttf` 与 `format("truetype")`，在 `0.3 s` 内直接返回按变体缓存的 TTF（默认恒等 `mixed` 仍直接返回静态 `.woff2`）。
- **无插件纯 CSS 回退变体（仅限未使用构建插件的场景）：** 直接导入 `material-symbols-baseline/<variant>.css` 而不启用 Vite 插件的项目会加载静态 `mixed` 字体。
  若此类纯静态项目需要退回 `latin` 紧凑尺寸，可在图标样式中使用行内字号缩放——注意改变 `font-size` 会同步改变浏览器自动传入的 `opsz` 轴数值，需显式固定 `opsz`：

```css
.icon-latin-fallback {
  font-size: calc(1em / 1.2);
  line-height: 0;
  vertical-align: -0.021em;
  font-variation-settings: "opsz" 24;
}
```

## 可复现量化基准

`tools/calibrator/benchmark.py`（`pnpm benchmark`）在固定 30 个常用 UI 图标样本集（`home`、`settings`、`search`、`info`、`square`、`circle`、`bolt`、`menu`、`favorite`、`download`、`person`、`check_circle`、`cancel`、`delete`、`edit`、`save`、`add`、`close`、`arrow_back`、`arrow_forward`、`expand_more`、`chevron_right`、`notifications`、`help`、`visibility`、`lock`、`share`、`content_copy`、`filter_list`、`sort`）上复现全部测量：包含 `1em` 矢量包围盒、高分辨率不透明度加权墨水质心、Crofton 四方向形态学笔画粗细，以及 `12px`–`32px` CSS 字号 × `1.0x`–`2.0x` DPR 加权下的 90 分位栅格下坠量：

```sh
pnpm benchmark --preset mixed,cjk,latin,upstream --variant outlined --format markdown
pnpm benchmark --scale 1.2 --target-cy 0.377 --format json
```

在 `outlined` 变体上对 `Noto Sans` 与 `Noto Sans CJK SC` 的基准测量值：

| 候选档位 | `scale` | `targetCy` | `effectiveCy` | 平均高度 (`em`) | 平均宽度 (`em`) | 平均光学中心 (`em`) | 平均笔画粗细 (`em`) | CJK 下坠 P90 (`px`) | Latin 下坠 P90 (`px`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mixed` | `1.2` | `0.377083` | `0.377083` | `0.8496` | `0.8575` | `0.3786` | `0.1009` | `0.7380` | `0` |
| `cjk` | `1.2` | `0.380208` | `0.380208` | `0.8496` | `0.8575` | `0.3826` | `0.1009` | `0.6078` | `0` |
| `latin` | `1.0` | `0.359375` | `0.359375` | `0.7080` | `0.7146` | `0.3615` | `0.0841` | `1.1897` | `0` |
| `upstream` | `1.0` | `0.500000` | `0.500000` | `0.7080` | `0.7146` | `0.5012` | `0.0841` | `0` | `0` |

如需通过 `1em` 矢量显微镜与 CJK/Latin 混排实时 DOM 沙盒进行可视化交互微调，可运行 `pnpm calibrate`（`python3 tools/calibrator/server.py`）。

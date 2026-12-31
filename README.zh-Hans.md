# material-symbols-baseline

[English](README.md) | 中文

[![npm version][version-badge]][npm] [![npm downloads][downloads-badge]][npm] [![license][license-badge]][license]

修正 Material Symbols 字体，与 CJK/Latin 混排文本及大写字高对齐。
使得行内图标无需容器纪律或 CSS 补偿即可对齐。

[字形度量与基线校准][glyph-metrics] · [更新日志][changelog]

[glyph-metrics]: ./docs/zh-Hans/glyph-metrics.md
[changelog]: ./CHANGELOG.md
[version-badge]: https://img.shields.io/npm/v/material-symbols-baseline.svg
[downloads-badge]: https://img.shields.io/npm/dm/material-symbols-baseline.svg
[license-badge]: https://img.shields.io/npm/l/material-symbols-baseline.svg
[npm]: https://www.npmjs.com/package/material-symbols-baseline
[license]: ./LICENSE

## 原版的问题

上游 Material Symbols 把图标墨迹放在行盒中央，没有对齐到基线，因此在居中的 flex 容器里看起来是对齐的，与行内文本排在一起时却会偏移。
在 64px 字号下，`info` 的墨迹顶部比大写 `N` 的顶部高 14.5px，底边高出基线 6px。

Google 官方设计指南建议把符号基线下移约字号的 11.5%；Google 自己的页面借助带 `align-items: center` 和 `min-height: fit-content` 的 flex 容器对齐。

但这种方式在行内文本中对不齐。

上游度量、CSS 机制分析和实测偏移见[字形度量与基线校准][glyph-metrics]。

## MSB 的改进

本项目通过 `fontTools` 调整图标字形的位置与大小，使其与等大文本保持对应关系。
调整后的图标字体可直接当作普通文本使用，不需要再顾虑图标对齐问题。

Vite 插件在构建时从随包字体派生 `cjk`、`latin` 或自定义 `{ scale, targetCy }` 度量，不增加字体文件，也不重新编码 `gvar` 差值。

坐标公式、预设表、GSUB 组件排除与基准测量见[字形度量与基线校准][glyph-metrics]。

## 使用

通过你熟悉的包管理器安装：

```sh
npm install material-symbols-baseline
# or
pnpm add material-symbols-baseline
```

> [!NOTE]
> Vite 插件支持 Vite 6、7、8，运行环境需要 Node.js 22.12 或更高版本。

本包提供三个修正字体的 CSS 样式，以及一个在构建时做子集化的 Vite 插件。

每个 CSS 子路径加载对应变体的完整修正字体。

| 变体 | CSS 子路径 | 类名 |
| --- | --- | --- |
| `outlined` | `material-symbols-baseline/outlined.css` | `material-symbols-outlined` |
| `rounded` | `material-symbols-baseline/rounded.css` | `material-symbols-rounded` |
| `sharp` | `material-symbols-baseline/sharp.css` | `material-symbols-sharp` |

```js
import "material-symbols-baseline/outlined.css"
```

```html
<span class="material-symbols-outlined">home</span>
```

## Vite 插件

Vite 插件在构建时按源码实际引用的图标对修正字体做子集化：

```js
import fontReducer from "material-symbols-baseline"

export default {
  plugins: [
    fontReducer({
      root: "src",
      scan: (s) => [
        ...s.files("**/*.jsx", s.jsx("Icon").attr("id").variantFrom("variant")),
        ...s.files("**/*.css", s.css(".icon::before").property("content")),
      ],
    }),
  ],
}
```

也可以通过以下方式导入探针函数，调用即计数，同时获得图标名补全能力：

```ts
import { icon } from "material-symbols-baseline"
// Use in your components
icon("home")
```

`icon` 函数将参数限定为 `IconName` 类型——字体的 4326 个连字名的联合类型——编写过程即可判断图标是否存在。
该函数原样返回传入的名称——`icon("home")` 返回 `"home"`。

插件会自动统计 `icon` 导出的调用情况，无需手动补充扫描规则。

> [!TIP]
> `icon` 函数所使用的 `IconName` 联合类型可以通过 `import { IconName } from "material-symbols-baseline"` 导入，方便组件开发。

### 选项

| 选项 | 类型 | 默认 | 作用 |
| --- | --- | --- | --- |
| `root` | `string` | 必填 | 扫描 glob 的基准目录。 |
| `logLevel` | `'silent' \| 'error' \| 'warn' \| 'info'` | `'warn'` | 过滤警告与构建汇总；配置错误与依赖缺失始终抛错。 |
| `warnings` | `boolean` | `true` | 启用非致命警告；设为 `false` 可关闭。配置错误与依赖缺失仍抛错。 |
| `defaultVariant` | `Variant` | `'outlined'` | 引用未指定变体来源时使用的变体。 |
| `variants` | `Variant[]` | 空 | 无需 CSS 导入也视为在用的变体。 |
| `scan` | `(s) => ScanEntry[] \| void` | 无 | 自定义扫描规则；未提供时只由内置 `icon` 探针收集引用。 |
| `metrics` | `'mixed' \| 'cjk' \| 'latin' \| { scale: number; targetCy: number }` | `'mixed'` | 用于构建时子集和开发模式字体的图标缩放比例与垂直视觉中心（基线上方的 `em` 高度）；详见[字形度量与基线校准][glyph-metrics]。 |

### 扫描规则

扫描规则由锚点、值位置与变体来源组成：

- 锚点：`s.jsx(tag)`、`s.css(selector)`、`s.call(module, exportName)`。
- 值位置：`.attr(name)`、`.text()`、`.property(name)`、`.arg(index)`。
- 变体来源：`.variant(const)`、`.variantFrom(name)`。
- `s.files(glob, ...rules)` 把规则绑定到相对 `root` 的 glob。

所有引用按 `(variant, name)` 去重。

#### JSX 锚点

JSX 锚点匹配标签名（`JSXIdentifier`）为 `tag`、且属性名精确匹配的元素。

值必须是 JS 字符串字面量、静态模板字面量或静态文本子节点。

属性展开会静态解析为内联对象字面量、同文件 const 对象或导入的 const 对象，并去掉外层 TypeScript 断言（`as`、`satisfies`、非空断言）。

导入的对象会沿具名重新导出、`export *` 和默认导出继续追踪，并在其定义模块自身的作用域内求值。

后面的属性和展开会覆盖前面的值；其他展开表达式不做解析。
如果匹配属性之后出现无法解析的展开，该属性值会被视为无法解析，除非后续属性又覆盖了它。

#### CSS 锚点

CSS 锚点在规则的选择器列表中，匹配与锚点选择器 AST 相等的任意选择器。

属性名不区分大小写；嵌套规则会先解析父选择器，再进行匹配。

##### @scope 解析

`@scope` 按 CSS Cascade 6 §2.5.1–§2.5.5、CSS Nesting §3.1/§3.3.1/§4 与 Selectors 4 §8.4 解析。

在 `@scope` 内的样式规则中，普通选择器和以组合器开头的选择器会加上作用域根前缀；不以组合器开头但包含 `&` 或 `:scope` 的选择器属于非相对选择器，其中的标记会替换为作用域根。

`<scope-start>` 中的 `&` 解析为最近祖先样式规则的完整选择器；`:scope` 解析为最近外层 `@scope` 的作用域根，没有外层时则为 `:root`。

嵌套 `<scope-start>` 的相对选择器以嵌套上下文为基准解析；省略 `<scope-start>` 时保留字面量 `:scope`。

扫描器未覆盖的 `@scope` 约束见[已知限制](#已知限制)。

##### CSS content 取值

CSS `content` 会取 `/` 之前的字符串 token，并解码 CSS 转义。
`none`、`normal` 和空字符串值会得到空文本，且不产生警告。

#### Call 锚点

Call 锚点通过 Vite 解析器追踪 import、具名重新导出、`export *`、命名空间成员、函数内局部别名，以及使用静态键的计算成员调用，直到找到目标导出。

仅类型的 import 与 export 会被忽略；局部声明会遮蔽导入；调用指向 CommonJS 目标模块也计为命中。

## 字体变体

在用变体由两部分共同决定：

- Vite 编译的 CSS 中针对包内字体族的 `@font-face` 规则（直接导入、嵌套 `@import` 链与 style 导出、预处理器源文件、HTML `<style>` 块、SFC `<style>` 块与 `?inline` 导入），
- 以及 `variants` 选项。

构建时，每个被导入的变体都会输出带内容哈希的字体文件；仅由 `variants` 指定而未导入的变体会输出到固定名称 `assets/material-symbols-<variant>.woff2`。

即：启用 Vite 插件时，完整字体不会输出，每个 `@font-face` 的 src 都指向子集字体。

构建时，对未在用变体的引用不计入统计，并会产生警告。
在用变体没有任何引用时，会输出合法的空子集（仅含 `.notdef`，保留四条轴），且不产生警告。

## 开发服务器

开发模式下，`@font-face` 的 src 会被改写为中间件端点，由它返回完整的修正字体：默认 `mixed` 度量直接返回静态 WOFF2；自定义非恒等 `metrics` 时则改写为 `format("truetype")`，返回按变体缓存的即时变换 TrueType 字体。

开发模式只报告单点即时诊断，不输出 `variant-not-in-use` 警告和按变体汇总；watcher 事件触发时，会重新扫描匹配文件，以及静态导入发生变化的已扫描文件。

## 诊断

插件只根据 `assets/icon-data-<variant>.json` 解析图标名；表中没有的名字就视为未知图标。

警告通过 Vite logger 输出，带有 `文件:行:列` 和原因；每个不同的错误行为（按类别、位置和消息区分，因此同一位置上的不同图标 ID 或变体会分别报告）在每个会话中只报告一次，同一错误重复刷新时不会重复输出。

当 `logLevel` 为 `'info'` 时，构建结束时会根据完整模块图按变体输出引用数量汇总。

警告不会使构建失败。

## 已知限制

扫描器无法解析：

- 非字面量表达式（变量、函数返回值、条件表达式）。
- 无法静态解析的 JSX 属性展开（条件表达式、函数返回值、参数）。
- 非精确 CSS 选择器、CSS-in-JS、非 JSX 模板输出，以及隐藏目标标签的组件包裹或别名。

`@scope` 匹配未实现 `<scope-end>`（`to (...)`）范围限制，也未实现 subject 必须位于作用域内的 DOM 成员约束。
实测 `lightningcss 1.33.0`（2026-12-27）无法解析 `@scope` 块内的直接声明；请把声明放进样式规则中。

## SSR 与 Node 导入

插件只对客户端环境生效：SSR 构建不会输出字体，仅在服务端出现的图标调用会被忽略。

在 Node 中导入本包时只会加载 `icon`；插件模块要等 Vite 调用默认导出时才会加载。

## 子集化原理

`src/subset.js` 用 harfbuzzjs 按 glyph ID 子集化修正字体，保留 `rlig`/`rclt`、四条变量轴与 `FeatureVariations`，并设置 `NO_LAYOUT_CLOSURE`，使 `FILL` 轴能从基础字形切到填充字形。

直接子集化会遇到两个问题：

- Material Symbols 的连字在 `rlig` 和 `rclt` 特性里，不在 `liga`。
  只保留 `liga` 会删掉全部连字规则，图标就退化成被拉伸的字母。
- 按文本做子集化并开启 layout closure，会把所有由相同字母拼成的图标一并带入（只取几个图标也会得到 2.2MB）。
  关掉 layout closure 又会丢失连字字形。
  按 glyph ID 子集化并配合 `NO_LAYOUT_CLOSURE`，就能同时避开这两个问题。

## 开发

### 重新生成字体与数据

本地重新生成：

```sh
pip install -r scripts/requirements.txt
python3 scripts/fetch-upstream.py /tmp/upstream
python3 scripts/correct-font.py outlined /tmp/upstream/outlined.woff2 assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/verify-font.py outlined assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/generate-icon-data.py assets src/types/icon-names.d.ts
```

对 `rounded` 和 `sharp` 重复上述步骤，再把打印出的上游版本号写入 `upstream-versions.json`。

修正脚本保留上游的 `head.modified` 时间戳，同一上游字体总是生成相同的 WOFF2 字节。

### 自动发布

`.github/workflows/release.yml` 每日定时运行并支持手动触发。

它拉取三个变体的上游 Google Fonts 样式表，将其 gstatic 版本号与 `upstream-versions.json` 比较；任一版本变化时用上面的脚本重新生成字体、图标数据与类型联合、递增 patch 版本、运行测试、提交结果，并通过可信发布发布到 npm。

当前包版本尚未发布到 npm 时直接发布该版本而不递增；没有任何变化时，版本检查后即结束。

自动同步字体的发版只递增 patch 版本，不创建 Git 标签，也不写入[更新日志][changelog]；Git 标签与[更新日志][changelog]只保留给包含包行为变动的版本。

### 校准与基准工具

如需交互校准字形尺寸与对齐，运行 `pnpm calibrate`（`python3 tools/calibrator/server.py`）。

它在 `http://127.0.0.1:4173/` 提供本地工作台：归一化 `1em` 矢量显微镜、真实浏览器 CJK/Latin 混排沙盒、实时参数联动和可导出的设置；传入 `--port 0` 可选择空闲端口。

界面提供中文（`zh-CN`）和英文（`en`）两版，可在页面顶部切换；初始语言依次按 `?lang=`、`?state=` JSON 的 `lang` 字段、`localStorage`、浏览器语言确定，导出的状态 JSON 会包含当前 `lang`。

校准工作台与可复现的量化基准脚本（`pnpm benchmark`，`python3 tools/calibrator/benchmark.py`）位于 `tools/calibrator/`，仅作仓库调试用途，不包含在 npm 发布包中（`files` 字段只包含 `src`、`assets` 和 `NOTICE`）。

## 许可证

Material Symbols 由 Google 以 Apache 2.0 发布。
`assets/` 里的修正字体是修改版，版权声明保留在字体 name 表中。
本仓库脚本同为 Apache 2.0。

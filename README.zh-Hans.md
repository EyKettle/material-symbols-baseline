# material-symbols-baseline

[![npm version][version-badge]][npm] [![npm downloads][downloads-badge]][npm] [![license][license-badge]][license]

[English](README.md) | 中文

把 Material Symbols 修正到与文本基线和 cap 高对齐。
不需要容器纪律，不需要 CSS 补偿。

- [更新日志][changelog]

[version-badge]: https://img.shields.io/npm/v/material-symbols-baseline.svg
[downloads-badge]: https://img.shields.io/npm/dm/material-symbols-baseline.svg
[license-badge]: https://img.shields.io/npm/l/material-symbols-baseline.svg
[npm]: https://www.npmjs.com/package/material-symbols-baseline
[license]: ./LICENSE
[changelog]: ./CHANGELOG.md

## 问题

Material Symbols 的字形画在 960 unitsPerEm 画布中央。
活区是中间 800x800，四边各留 80 单位内边距。
墨迹高度是字号的 83.3%，底边悬在基线之上 80 单位。
字体度量 ascent 1056、descent -96、cap-height 960。

墨迹在行盒里居中，不在基线上。
在居中行盒的 flex 容器里，图标看起来是对齐的。
混进行内文本就漂移：64px 下 `info` 的墨迹顶比大写字母 N 的顶高 14.5px，底边悬在基线之上 6px。
官方设计规范让设计师把符号基线下移约 11.5% 字号。
Google 自己的页面靠容器纪律：flex 包裹、`align-items: center`、`min-height: fit-content` 让盒子撑到行盒高度。
这在大部分情况下正常工作，但混排不行。

## 修正

`scripts/correct-font.py` 用 fontTools 直接改写字体文件。

- 每个图标字形平移 (-80, -135)，不缩放。
- 墨迹保持 800 单位高度，略大于 cap 高。
- 墨迹视觉中心与大写字母中心重合。
- advance 从 960 改为 800。
- 度量改齐到真实墨迹：ascent 745、descent -55、cap-height 690。
- `usWinAscent`/`usWinDescent` 覆盖伸进 padding 区的字形（825/149）。
- 连字组件字形从 GSUB 连字表读出后排除，不按字符集排除。
  组件字形名不是字符本身（`digit_zero`、`underscore`），按字符集排除会把数字和下划线一起沉到基线下。

变量轴（FILL、GRAD、opsz、wght）完整保留。
缩放系数 1.0 时 gvar 差值不需要改动。

64px 下对系统字体大写 A 测距（墨迹 46px，贴基线）： `info` 墨迹基线上 50px、基线下 4px，中心在基线上 23px，与 A 重合。
`article` 墨迹基线上 47px、基线下 1px，中心相同。

## 使用

修正字体和图标数据在 `assets/`，含 outlined、rounded、sharp 三变体。

不启用插件时，CSS 子路径直接指向完整修正字体：

```js
import "material-symbols-baseline/outlined.css"
```

```html
<span class="material-symbols-outlined">home</span>
```

启用 Vite 插件后，构建期按实际引用的图标子集化字体：

```js
import fontReducer, { icon } from "material-symbols-baseline"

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

`icon("home")` 原样返回名字，并把参数类型约束为 `IconName`——从字体生成的 4326 个连字名的联合类型。
插件在每个模块 `transform` 时解析调用，解析到本包 `icon` 导出的调用即计数，无需扫描规则。

选项：

| 选项 | 类型 | 默认 | 作用 |
| --- | --- | --- | --- |
| `root` | `string` | 必填 | 扫描 glob 的基准目录。 |
| `logLevel` | `'silent' \| 'error' \| 'warn' \| 'info'` | `'warn'` | 过滤警告与汇总；配置错误与依赖缺失始终抛错。 |
| `warnings` | `boolean` | `true` | 关闭非致命警告；配置错误与依赖缺失仍抛错。 |
| `defaultVariant` | `Variant` | `'outlined'` | 缺少变体来源的引用使用的变体。 |
| `variants` | `Variant[]` | 空 | 不依赖 CSS 导入的在用变体。 |
| `scan` | `(s) => Rule[]` | 无 | 自定义扫描规则；未提供时只有内置 `icon` 探针收集引用。 |

扫描规则由锚点、值位置、变体来源组成：

- 锚点：`s.jsx(tag)`、`s.css(selector)`、`s.call(module, export)`。
- 值位置：`.attr(name)`、`.text()`、`.property(name)`、`.arg(index)`。
- 变体来源：`.variant(const)`、`.variantFrom(name)`。
- `s.files(glob, ...rules)` 把规则绑定到相对 `root` 的 glob。

JSX 锚点要求标签是等于 `tag` 的 `JSXIdentifier`、属性名精确相等；值只接受 JS 字符串字面量、静态模板字面量或静态文本子节点。
JSX 属性展开会静态解析到内联对象字面量、同文件 const 对象或导入的 const 对象，并剥离 TypeScript 断言（`as`、`satisfies`、非空）；导入的对象会沿转导出、`export *` 和默认导出追踪，并在定义模块自身的作用域内求值；后面的属性与展开覆盖前面的；其他展开表达式不解析。
匹配属性之前存在无法解析的展开时，该属性值视为无法解析。
CSS 锚点在规则的每个选择器中匹配任意一个与锚点选择器 AST 语义相等的选择器；属性名比较不区分大小写；嵌套规则先解析父选择器再匹配；`content` 取 `/` 之前的字符串 token 并解码 CSS 转义，`none`/`normal` 得到空文本且不警告。
`call` 锚点经 Vite 解析器沿 import、具名转导出、`export *`、命名空间成员、函数内局部别名和静态键的计算成员调用追到目标导出。
纯类型 import 和 export 被忽略，局部声明会遮蔽导入，指向 CommonJS 目标模块的调用计为命中。

所有引用按 `(variant, name)` 合并去重。

### 变体

在用变体由 Vite 编译的 CSS 中包内字体族的 `@font-face` 规则（直接导入、嵌套 `@import` 链与 style 导出、预处理器源文件、HTML `<style>` 块、SFC `<style>` 块与 `?inline` 导入）和 `variants` 选项共同决定。
构建期为每个被导入的变体发出带内容哈希的字体；仅由 `variants` 指定而未被导入的变体按稳定名 `assets/material-symbols-<variant>.woff2` 发出；完整字体不发出，每个 `@font-face` 的 src 指向子集字体。
构建期引用未在用变体时不计数并警告。
在用变体没有引用时发出合法空子集（仅 `.notdef`、保留四条轴），不警告。

开发模式把 `@font-face` 的 src 改写到返回完整修正字体的中间件端点。
开发模式只输出单点即时诊断，不输出 `variant-not-in-use` 与按变体汇总；并在 watcher 事件时重扫匹配文件以及静态导入发生变化的已扫描文件。

### 子集化

`src/subset.js` 用 harfbuzzjs 按 glyph ID 子集化修正字体，保留 `rlig`/`rclt`、`NO_LAYOUT_CLOSURE`、四条变量轴与 `FeatureVariations`，使 `FILL` 轴能从基础字形切到填充字形。

两个事实让朴素子集化失效：

- Material Symbols 的连字在 `rlig` 和 `rclt` 特性里，不在 `liga`。
  只保留 `liga` 会删掉全部连字规则，图标退化为拉伸的字母。
- 按文本子集化开 layout closure 会带进所有同字母组成的图标（几个图标产物 2.2MB）。
  关掉 closure 又丢连字字形。
  按 glyph ID 子集化加 `NO_LAYOUT_CLOSURE` 两头都避开。

插件只读 `assets/icon-data-<variant>.json`：名字不在表中即未知图标。
警告经 Vite logger 输出，带 `文件:行:列`、原因与建议；每个具体错误行为（类别、位置与消息，因此同一位置的不同图标 ID 或变体各自独立）每会话只报告一次，同一错误重复刷新不重发；构建期结束时基于完整模块图按变体输出引用数汇总；警告不使构建失败。
已知未覆盖场景：非字面量表达式（变量、函数返回值、条件表达式）、无法静态解析的 JSX 属性展开（条件表达式、函数返回值、参数）、非精确 CSS 选择器与 CSS-in-JS、非 JSX 模板输出、隐藏目标标签的组件包裹或别名。

插件只作用于 client 环境：SSR 构建不发出字体，服务端独有的图标调用被忽略。
在 Node 中导入本包只加载 `icon`；插件模块在 Vite 调用默认导出时才加载。

## 重新生成与发版

`.github/workflows/release.yml` 每日定时运行并支持手动触发。
它拉取三个变体的上游 Google Fonts 样式表，将其 gstatic 版本号与 `upstream-versions.json` 比较；任一版本变化时用下列脚本重新生成字体、图标数据与类型联合、递增 patch 版本、运行测试、提交结果，并通过可信发布发布到 npm。
当前包版本尚未发布到 npm 时直接发布该版本而不递增；没有任何变化时，版本检查后即结束。
自动同步字体的发版只递增 patch 版本，不创建 Git 标签，也不写入[更新日志][changelog]；Git 标签与[更新日志][changelog]只保留给包含包行为变动的版本。
本地重新生成：

```sh
pip install -r scripts/requirements.txt
python3 scripts/fetch-upstream.py /tmp/upstream
python3 scripts/correct-font.py outlined /tmp/upstream/outlined.woff2 assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/verify-font.py outlined assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/generate-icon-data.py assets src/types/icon-names.d.ts
```

每个变体重复一遍（`rounded`、`sharp`），再把打印的上游版本号记入 `upstream-versions.json`。
修正脚本保留上游的 `head.modified` 时间戳，同一上游字体总是生成相同的 WOFF2 字节。

如需交互校准字形尺寸与对齐，运行 `pnpm calibrate`（`python3 tools/calibrator/server.py`）。
它在 `http://127.0.0.1:4173/` 提供本地工作台：归一化 `1em` 矢量显微镜、真实浏览器中英混排沙盒、实时参数联动与可导出的设置；传入 `--port 0` 可选择空闲端口。
界面提供中文（`zh-CN`）与 English（`en`）两版，可在页眉顶部实时切换；初始语言依次取 `?lang=`、`?state=` JSON 的 `lang` 字段、`localStorage` 或浏览器语言，导出的状态 JSON 会包含当前 `lang`。
校准工具位于 `tools/calibrator/`，仅作仓库调试用途，不包含在 npm 发布包中（`files` 只列出 `src`、`assets` 与 `NOTICE`）。

## 许可证

Material Symbols 由 Google 以 Apache 2.0 发布。
`assets/` 里的修正字体是修改版，版权声明保留在字体 name 表中。
本仓库脚本同为 Apache 2.0。

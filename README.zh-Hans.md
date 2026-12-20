# material-symbols-baseline

[English](README.md) | 中文

把 Material Symbols 修正到与文本基线和 cap 高对齐。
不需要容器纪律，不需要 CSS 补偿。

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

64px 下对系统字体大写 A 测距（墨迹 46px，贴基线）：
`info` 墨迹基线上 50px、基线下 4px，中心在基线上 23px，与 A 重合。
`article` 墨迹基线上 47px、基线下 1px，中心相同。

## 使用

修正字体和映射表在 `assets/`，含 outlined、rounded、sharp 三变体。

CSS 不需要任何对齐补偿：

```css
@font-face {
  font-family: "Material Symbols Baseline Outlined";
  font-weight: 100 700;
  font-display: block;
  src: url("/assets/icon-font.woff2") format("woff2");
}

span.icon {
  font-size: 1em;
  font-weight: inherit;
}
span.icon::before {
  content: attr(data-icon);
  font-family: "Material Symbols Baseline Outlined";
}
```

> [!WARNING]
> 不要照抄官方类。
> 它的 `font-size: 24px` 破坏与文本的字号关系，`font-weight: normal` 压住字重继承，粗体文本旁的图标不粗。

## 子集化

`scripts/vite-plugin.mjs` 在构建时按 glyph ID 子集化修正字体，底层是 harfbuzzjs。
依赖：`harfbuzzjs`、`fontverter`。

两个事实让朴素子集化失效：

- Material Symbols 的连字在 `rlig` 和 `rclt` 特性里，不在 `liga`。
  只保留 `liga` 会删掉全部连字规则，图标退化为拉伸的字母。
- 按文本子集化开 layout closure 会带进所有同字母组成的图标（几个图标产物 2.2MB）。
  关掉 closure 又丢连字字形。
  按 glyph ID 子集化加 `NO_LAYOUT_CLOSURE` 两头都避开。

实测：9 个图标子集化产物 9836 字节，33 个字形，四条变量轴完整。
dev 模式在同一 URL 提供修正版全量字体，可以随便试任何图标，不需要先登记用法。

```js
import { iconFont } from "./scripts/vite-plugin.mjs"

export default {
  plugins: [
    iconFont({
      srcDir: "./src",
      fontPath: "./assets/material-symbols-outlined.woff2",
      glyphMapPath: "./assets/icon-glyphs-outlined.json",
    }),
  ],
}
```

插件默认扫描源码里的 `<Icon id="...">`。
用法形状不同时传自定义 `pattern`。

## 重新生成

```sh
pip install fonttools brotli
python3 scripts/fetch-upstream.py /tmp/upstream
python3 scripts/correct-font.py outlined /tmp/upstream/outlined.woff2 assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
python3 scripts/verify-font.py outlined assets/material-symbols-outlined.woff2 assets/icon-glyphs-outlined.json
```

每个变体重复一遍（`rounded`、`sharp`）。
拉取脚本会打印每个变体的上游 gstatic 版本号，随发版记录。

## 许可证

Material Symbols 由 Google 以 Apache 2.0 发布。
`assets/` 里的修正字体是修改版，版权声明保留在字体 name 表中。
本仓库脚本同为 Apache 2.0。

import { state } from "./state.js";
import { $, svgEl } from "./utils.js";
import { t } from "./i18n.js";

function addLine(svg, x1, y1, x2, y2, className, label, labelX, labelAnchor = "start") {
  svg.append(svgEl("line", { x1, y1, x2, y2, class: `ruler-line ${className}` }));
  if (label) {
    const text = svgEl("text", {
      x: labelX,
      y: y1 - 5,
      "font-size": "13",
      "text-anchor": labelAnchor,
    });
    text.textContent = label;
    svg.append(text);
  }
}

function drawLatinRulers(svg, latin, originX, baseline, scalePx, labelX) {
  const rulers = state.microscope.rulers;
  const metrics = latin?.fontMetrics;
  if (!metrics) return;
  const x1 = originX - 24;
  const x2 = originX + 0.98 * scalePx;
  if (rulers.cap && metrics.capHeight > 0) {
    const y = baseline - metrics.capHeight * scalePx;
    addLine(svg, x1, y, x2, y, "ruler-latin", t("microscope.labelCapHeight"), labelX);
  }
  if (rulers.x && metrics.xHeight > 0) {
    const y = baseline - metrics.xHeight * scalePx;
    addLine(svg, x1, y, x2, y, "ruler-latin", t("microscope.labelXHeight"), labelX);
  }
  if (rulers.middle && metrics.halfXHeight > 0) {
    const y = baseline - metrics.halfXHeight * scalePx;
    addLine(svg, x1, y, x2, y, "ruler-latin", t("microscope.labelMiddle"), labelX);
  }
}

function drawCjkRulers(svg, chinese, originX, baseline, scalePx, labelX) {
  if (!state.microscope.rulers.cjk || !chinese?.bounds) return;
  const bounds = chinese.bounds;
  const x1 = originX - 24;
  const x2 = originX + 0.98 * scalePx;
  const top = baseline - bounds.yMax * scalePx;
  const bottom = baseline - bounds.yMin * scalePx;
  const center = baseline - bounds.cy * scalePx;
  addLine(svg, x1, top, x2, top, "ruler-cjk", t("microscope.labelCjkTop"), labelX);
  addLine(svg, x1, bottom, x2, bottom, "ruler-cjk", t("microscope.labelCjkBottom"), labelX);
  addLine(svg, x1, center, x2, center, "ruler-cjk", t("microscope.labelCjkCenter"), labelX);
}

function drawIconRulers(svg, iconItem, fontMetrics, originX, baseline, scalePx, labelX) {
  const rulers = state.microscope.rulers;
  const x1 = originX - 24;
  const x2 = originX + Math.max(fontMetrics?.ascent || 0, 0.9) * scalePx;
  if (rulers.iconMetrics && fontMetrics) {
    const ascentY = baseline - fontMetrics.ascent * scalePx;
    const descentY = baseline - fontMetrics.descent * scalePx;
    addLine(svg, x1, ascentY, x2, ascentY, "ruler-icon", t("microscope.labelIconAscent"), labelX);
    addLine(svg, x1, descentY, x2, descentY, "ruler-icon", t("microscope.labelIconDescent"), labelX);
  }
  if (rulers.iconInk && iconItem?.bounds) {
    const bounds = iconItem.bounds;
    const rectX = originX + bounds.xMin * scalePx;
    const rectY = baseline - bounds.yMax * scalePx;
    const rect = svgEl("rect", {
      x: rectX,
      y: rectY,
      width: bounds.width * scalePx,
      height: bounds.height * scalePx,
      class: "ruler-box ruler-ink-box",
    });
    svg.append(rect);
    const centerY = baseline - bounds.cy * scalePx;
    addLine(svg, rectX - 8, centerY, rectX + bounds.width * scalePx + 8, centerY, "ruler-icon", t("microscope.labelInkCenter"), labelX);
  }
}

function drawCommonRulers(svg, item, originX, baseline, scalePx, labelX) {
  const rulers = state.microscope.rulers;
  const advance = item?.advance ?? 0.8333;
  if (rulers.baseline) {
    addLine(svg, originX - 24, baseline, originX + Math.max(advance, 1) * scalePx + 20, baseline, "ruler-baseline", t("microscope.labelBaseline"), labelX);
  }
  if (rulers.em) {
    svg.append(
      svgEl("rect", {
        x: originX,
        y: baseline - scalePx,
        width: scalePx,
        height: scalePx,
        class: "ruler-box ruler-em-box",
      }),
    );
  }
  if (rulers.advance) {
    svg.append(
      svgEl("rect", {
        x: originX,
        y: baseline - scalePx,
        width: advance * scalePx,
        height: scalePx,
        class: "ruler-box ruler-advance-box",
      }),
    );
  }
}

function appendGlyph(svg, item, kind, originX, baseline, scalePx, ghost = false) {
  if (!item || !item.path) return;
  const path = svgEl("path", {
    d: item.path,
    class: `glyph glyph-${kind}${ghost ? " overlay-ghost" : ""}`,
    transform: `translate(${originX} ${baseline}) scale(${scalePx} ${-scalePx})`,
  });
  svg.append(path);
}

export function renderMicroscope(data) {
  const svg = $("microscope-svg");
  if (!svg) return;
  svg.replaceChildren();
  if (!data) {
    const text = svgEl("text", { x: 550, y: 380, "text-anchor": "middle", "font-size": "20" });
    text.textContent = t("microscope.loading");
    svg.append(text);
    return;
  }
  const iconItem = data.icons.find((item) => item.name === state.activeIcon) || data.icons[0];
  const latin = data.reference?.latin;
  const chinese = data.reference?.chinese;
  const fontMetrics = data.font?.normalized;
  const overlay = state.microscope.mode === "overlay";

  if (overlay) {
    const baseline = 640;
    const scalePx = 460;
    const centerX = 550;
    const advance = iconItem?.advance ?? latin?.advance ?? 0.833;
    const originX = centerX - (advance / 2) * scalePx;
    const labelX = Math.min(originX + Math.max(advance, 1) * scalePx + 8, 1085);
    if (state.microscope.rulers.em || state.microscope.rulers.advance || state.microscope.rulers.baseline) {
      drawCommonRulers(svg, iconItem || latin || chinese, originX, baseline, scalePx, labelX);
    }
    drawLatinRulers(svg, latin, originX, baseline, scalePx, labelX);
    drawCjkRulers(svg, chinese, originX, baseline, scalePx, labelX);
    drawIconRulers(svg, iconItem, fontMetrics, originX, baseline, scalePx, labelX);
    appendGlyph(svg, latin, "latin", originX, baseline, scalePx, true);
    appendGlyph(svg, iconItem, "icon", originX, baseline, scalePx, true);
    appendGlyph(svg, chinese, "chinese", originX, baseline, scalePx, true);
    const legend = svgEl("text", { x: 24, y: 34, "font-size": "18" });
    const iconLabel = `${iconItem?.name || "—"}${iconItem?.fill ? " (.fill)" : ""}`;
    legend.textContent = t("microscope.overlayLegend", {
      latin: state.microscope.latin,
      icon: iconLabel,
      chinese: state.microscope.chinese,
    });
    svg.append(legend);
  } else {
    const baseline = 610;
    const scalePx = 280;
    const panels = [
      { kind: "latin", item: latin, centerX: 185, title: t("microscope.panelLatin", { char: state.microscope.latin }) },
      { kind: "icon", item: iconItem, centerX: 550, title: t("microscope.panelIcon", { name: iconItem?.name || "—" }) },
      {
        kind: "chinese",
        item: chinese,
        centerX: 915,
        title: t("microscope.panelChinese", { char: state.microscope.chinese }),
      },
    ];
    for (const panel of panels) {
      const advance = panel.item?.advance ?? 0.833;
      const originX = panel.centerX - (advance / 2) * scalePx;
      const labelX = originX + Math.max(advance, 0.9) * scalePx + 6;
      const title = svgEl("text", { x: panel.centerX, y: 34, "text-anchor": "middle", class: "panel-label" });
      title.textContent = panel.title;
      svg.append(title);
      drawCommonRulers(svg, panel.item, originX, baseline, scalePx, labelX);
      if (panel.kind === "latin") drawLatinRulers(svg, latin, originX, baseline, scalePx, labelX);
      if (panel.kind === "icon") drawIconRulers(svg, iconItem, fontMetrics, originX, baseline, scalePx, labelX);
      if (panel.kind === "chinese") drawCjkRulers(svg, chinese, originX, baseline, scalePx, labelX);
      appendGlyph(svg, panel.item, panel.kind, originX, baseline, scalePx, false);
    }
  }
}

import { state } from "./state.js";
import { $, formatNumber, formatSigned } from "./utils.js";
import { t } from "./i18n.js";

function readoutGroup(title) {
  const wrapper = document.createDocumentFragment();
  const heading = document.createElement("p");
  heading.className = "group-title";
  heading.textContent = title;
  wrapper.append(heading);
  const dl = document.createElement("dl");
  wrapper.append(dl);
  return { wrapper, dl };
}

function addReadoutRow(dl, label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  dl.append(dt, dd);
}

export function renderReadout(data) {
  const container = $("micro-readout");
  if (!container) return;
  container.replaceChildren();
  if (!data) {
    container.textContent = t("readout.waiting");
    return;
  }
  const iconItem = data.icons.find((item) => item.name === state.activeIcon) || data.icons[0];
  const latin = data.reference?.latin;
  const chinese = data.reference?.chinese;
  const fontSize = Number(data.fontSize) || state.sandbox.fontSize || 64;
  const upem = data.font?.unitsPerEm || 960;

  const sizeGroup = readoutGroup(t("readout.sizeGroup"));
  if (iconItem?.bounds) {
    const height = iconItem.bounds.height;
    const chineseHeight = chinese?.available && chinese.bounds ? chinese.height : null;
    const latinHeight = latin?.available && latin.bounds ? latin.height : null;
    addReadoutRow(
      sizeGroup.dl,
      t("readout.iconHeight"),
      `${formatNumber(height)} em · ${formatNumber(height * upem, 1)} units · ${formatNumber(height * fontSize, 2)} px`,
    );
    if (chineseHeight) {
      addReadoutRow(
        sizeGroup.dl,
        t("readout.iconChineseHeight"),
        t("readout.iconChineseDetail", {
          percent: formatNumber((height / chineseHeight) * 100, 2),
          height: formatNumber(chineseHeight),
        }),
      );
    }
    if (latinHeight) {
      addReadoutRow(
        sizeGroup.dl,
        t("readout.iconLatinHeight"),
        t("readout.iconLatinDetail", {
          percent: formatNumber((height / latinHeight) * 100, 2),
          height: formatNumber(latinHeight),
        }),
      );
    }
    addReadoutRow(sizeGroup.dl, t("readout.iconWidth"), `${formatNumber(iconItem.bounds.width)} em · advance ${formatNumber(iconItem.advance)} em`);
  }
  container.append(sizeGroup.wrapper);

  const centerGroup = readoutGroup(t("readout.centerGroup"));
  if (iconItem?.cy !== null && iconItem?.cy !== undefined) {
    const formatDelta = (delta) =>
      `${formatSigned(delta)} em · ${formatSigned(delta * upem, 1)} units · ${formatSigned(delta * fontSize, 2)} px`;
    if (chinese?.available && chinese.cy !== null && chinese.cy !== undefined) {
      addReadoutRow(centerGroup.dl, t("readout.iconMinusChinese"), formatDelta(iconItem.cy - chinese.cy));
    }
    if (latin?.available && latin.cy !== null && latin.cy !== undefined) {
      addReadoutRow(centerGroup.dl, t("readout.iconMinusLatin"), formatDelta(iconItem.cy - latin.cy));
    }
    addReadoutRow(centerGroup.dl, t("readout.iconCenterCy"), `${formatNumber(iconItem.cy)} em`);
  }
  container.append(centerGroup.wrapper);

  const metricsGroup = readoutGroup(t("readout.metricsGroup"));
  const normalized = data.font?.normalized;
  if (normalized) {
    addReadoutRow(metricsGroup.dl, t("readout.ascentDescent"), `${formatNumber(normalized.ascent)} / ${formatNumber(normalized.descent)} em`);
    addReadoutRow(metricsGroup.dl, t("readout.capXHeight"), `${formatNumber(normalized.capHeight)} / ${formatNumber(normalized.xHeight)} em`);
    addReadoutRow(metricsGroup.dl, t("readout.halfXHeight"), `${formatNumber(normalized.halfXHeight)} em`);
    addReadoutRow(metricsGroup.dl, t("readout.winAscentDescent"), `${formatNumber(normalized.winAscent)} / ${formatNumber(normalized.winDescent)} em`);
  }
  container.append(metricsGroup.wrapper);

  const glyphGroup = readoutGroup(t("readout.glyphGroup"));
  if (latin) {
    addReadoutRow(
      glyphGroup.dl,
      t("readout.latinGlyph", { char: latin.character }),
      latin.available
        ? t("readout.glyphDetail", {
            family: latin.font?.family || "—",
            height: formatNumber(latin.height),
            cy: formatNumber(latin.cy),
            advance: formatNumber(latin.advance),
          })
        : t("readout.unavailable", { reason: latin.reason || "missing" }),
    );
  }
  if (chinese) {
    addReadoutRow(
      glyphGroup.dl,
      t("readout.chineseGlyph", { char: chinese.character }),
      chinese.available
        ? t("readout.glyphDetail", {
            family: chinese.font?.family || "—",
            height: formatNumber(chinese.height),
            cy: formatNumber(chinese.cy),
            advance: formatNumber(chinese.advance),
          })
        : t("readout.unavailable", { reason: chinese.reason || "missing" }),
    );
  }
  if (iconItem) {
    addReadoutRow(
      glyphGroup.dl,
      t("readout.iconGlyph", { name: iconItem.name }),
      t("readout.iconGlyphDetail", {
        glyph: iconItem.glyph,
        fill: iconItem.fill ? t("readout.fillSuffix") : "",
        cy: formatNumber(iconItem.cy),
        advance: formatNumber(iconItem.advance),
      }),
    );
  }
  container.append(glyphGroup.wrapper);
}

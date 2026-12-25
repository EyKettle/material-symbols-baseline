import { state } from "./state.js";
import { $ } from "./utils.js";

export function serializeState() {
  return {
    lang: state.language,
    variant: state.variant,
    icons: [...state.icons],
    activeIcon: state.activeIcon,
    mode: state.mode,
    linked: { ...state.linked },
    axes: { ...state.axes },
    parameters: { ...state.parameters },
    microscope: {
      mode: state.microscope.mode,
      latin: state.microscope.latin,
      chinese: state.microscope.chinese,
      rulers: { ...state.microscope.rulers },
    },
    sandbox: {
      latinFontId: state.sandbox.latinFontId,
      chineseFontId: state.sandbox.chineseFontId,
      fontSize: state.sandbox.fontSize,
      customText: state.sandbox.customText,
    },
  };
}

export function buildSnippet(params) {
  return [
    "# scripts/correct-font.py calibration parameters",
    `SCALE = ${params.scale}`,
    `DX, DY = ${params.dx}, ${params.dy}`,
    `ADVANCE = ${params.advance}`,
    `ASCENT, DESCENT, LINE_GAP = ${params.ascent}, ${params.descent}, ${params.lineGap}`,
    `WIN_ASCENT, WIN_DESCENT = ${params.winAscent}, ${params.winDescent}`,
    `CAP_HEIGHT, X_HEIGHT = ${params.capHeight}, ${params.xHeight}`,
    "# glyph.coordinates: (round(raw_x * SCALE + DX), round(raw_y * SCALE + DY))",
    "# hmtx advance = ADVANCE; lsb = round(raw_lsb * SCALE + DX)",
  ].join("\n");
}

export function refreshOutputFields() {
  const stateJson = $("state-json");
  if (stateJson && document.activeElement !== stateJson) {
    stateJson.value = JSON.stringify(serializeState(), null, 2);
  }
  const snippetOut = $("snippet-out");
  if (snippetOut) snippetOut.value = buildSnippet(state.parameters);
}

export function stateUrl() {
  const encoded = encodeURIComponent(JSON.stringify(serializeState()));
  return `${window.location.origin}${window.location.pathname}?state=${encoded}`;
}

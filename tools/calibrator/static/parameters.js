import { AXIS_NAMES, BASE_PARAMS, DEFAULT_RULERS, PARAM_LIMITS, PARAM_NAMES, RULER_INPUTS } from "./constants.js";
import { state } from "./state.js";
import { $, findFontDescriptor } from "./utils.js";
import { clearFieldError, setFieldError, setStatus, userError } from "./feedback.js";
import { markChanged } from "./session.js";
import { updateOverlayToggles, scheduleOverlay } from "./overlay.js";
import { ensureReferenceFace, updateSandboxStyles } from "./fonts.js";
import { addBaselineProbes, renderCustomText, renderPreviewIcons } from "./icons.js";
import { isSupportedLanguage } from "./i18n.js";

let languageHandler = null;

export function setLanguageHandler(handler) {
  languageHandler = handler;
}

export function syncAxesControls() {
  for (const name of AXIS_NAMES) {
    const input = $(`axis-${name.toLowerCase()}`);
    const output = $(`axis-${name.toLowerCase()}-out`);
    if (input) input.value = String(state.axes[name]);
    if (output) output.textContent = String(state.axes[name]);
  }
}

export function syncTableInputs() {
  for (const name of PARAM_NAMES) {
    const input = $(`param-${name}`);
    if (!input) continue;
    input.value = String(state.parameters[name]);
    clearFieldError(input);
  }
}

export function targetCyFromParameters() {
  const scale = Number(state.parameters.scale);
  const dy = Number(state.parameters.dy);
  return Math.min(0.6, Math.max(0.2, (480 * scale + dy) / 960));
}

export function syncLinkedFromParameters() {
  state.linked.scale = Number(state.parameters.scale);
  state.linked.targetCy = targetCyFromParameters();
  state.linked.fixedAdvance = Number(state.parameters.advance);
  const scaleInput = $("linked-scale");
  const cyInput = $("linked-target-cy");
  const fixedInput = $("linked-fixed-advance");
  const strategy = $("linked-advance-strategy");
  if (scaleInput) scaleInput.value = String(state.linked.scale);
  if (cyInput) cyInput.value = String(state.linked.targetCy);
  if (fixedInput) fixedInput.value = String(state.linked.fixedAdvance);
  if (strategy) strategy.value = state.linked.strategy;
  updateLinkedDisplays();
}

export function updateLinkedDisplays() {
  const scaleOut = $("linked-scale-out");
  const cyOut = $("linked-target-cy-out");
  const fixedInput = $("linked-fixed-advance");
  const strategy = $("linked-advance-strategy");
  if (scaleOut) scaleOut.textContent = Number(state.linked.scale).toFixed(2);
  if (cyOut) cyOut.textContent = Number(state.linked.targetCy).toFixed(4);
  if (strategy) strategy.value = state.linked.strategy;
  if (fixedInput) {
    fixedInput.value = String(state.linked.fixedAdvance);
    fixedInput.disabled = state.linked.strategy !== "fixed";
  }
}

export function syncParameterModeControls() {
  const radios = document.querySelectorAll('input[name="param-mode"]');
  for (const radio of radios) radio.checked = radio.value === state.mode;
  $("linked-panel").hidden = state.mode !== "linked";
  $("table-panel").hidden = state.mode !== "table";
}

export function syncAllControls() {
  $("variant").value = state.variant;
  $("latin-char").value = state.microscope.latin;
  $("chinese-char").value = state.microscope.chinese;
  const referenceSize = $("reference-size");
  if (referenceSize) referenceSize.value = String(state.sandbox.fontSize);
  for (const radio of document.querySelectorAll('input[name="micro-mode"]')) {
    radio.checked = radio.value === state.microscope.mode;
  }
  for (const [name, id] of Object.entries(RULER_INPUTS)) {
    const input = $(id);
    if (input) input.checked = Boolean(state.microscope.rulers[name]);
  }
  syncAxesControls();
  syncTableInputs();
  syncLinkedFromParameters();
  syncParameterModeControls();
  const latinSelect = $("latin-font");
  const chineseSelect = $("chinese-font");
  if (latinSelect) latinSelect.value = state.sandbox.latinFontId || "";
  if (chineseSelect) chineseSelect.value = state.sandbox.chineseFontId || "";
  const customInput = $("custom-text");
  if (customInput) customInput.value = state.sandbox.customText;
  renderPreviewIcons();
  updateSandboxStyles();
  updateOverlayToggles();
}

export function solveLinkedParameters() {
  const scale = Number(state.linked.scale);
  const centerUnits = Number(state.linked.targetCy) * 960;
  const advance =
    state.linked.strategy === "proportional"
      ? Math.round(800 * scale)
      : Math.round(Number(state.linked.fixedAdvance));
  const dx = Math.round(advance / 2 - 480 * scale);
  const dy = Math.round(centerUnits - 480 * scale);
  const ascent = Math.round(880 * scale + dy);
  const descent = Math.round(80 * scale + dy);
  const winAscent = Math.round(985 * scale + dy);
  const winDescent = Math.round(14 * scale - dy);
  const verticalMetric = Math.round(centerUnits * 2);
  return {
    scale,
    dx,
    dy,
    advance,
    ascent,
    descent,
    lineGap: 0,
    capHeight: verticalMetric,
    xHeight: verticalMetric,
    winAscent,
    winDescent,
  };
}

export function applyLinkedSolve() {
  state.parameters = solveLinkedParameters();
  syncTableInputs();
  updateLinkedDisplays();
  markChanged({ font: true, metrics: true });
}

export function validateParameterValue(name, rawValue) {
  if (rawValue === "" || rawValue === null) return { valid: false, key: "validation.requiredNumber" };
  const value = Number(rawValue);
  if (!Number.isFinite(value)) return { valid: false, key: "validation.finiteNumber" };
  const [low, high] = PARAM_LIMITS[name];
  if (value < low || value > high) {
    return { valid: false, key: "validation.range", vars: { low, high } };
  }
  return { valid: true, value };
}

const PRESET_LINKS = {
  mixed: { scale: 1.2, targetCy: 362 / 960 },
  cjk: { scale: 1.2, targetCy: 365 / 960 },
  latin: { scale: 1, targetCy: 345 / 960 },
};

export function applyPreset(name) {
  let params;
  if (Object.hasOwn(PRESET_LINKS, name)) {
    state.linked = {
      ...state.linked,
      ...PRESET_LINKS[name],
      strategy: "proportional",
    };
    params = solveLinkedParameters();
  } else if (name === "upstream") {
    params = {
      scale: 1,
      dx: 0,
      dy: 0,
      advance: 960,
      ascent: 1056,
      descent: -96,
      lineGap: 0,
      capHeight: 960,
      xHeight: 960,
      winAscent: 1062,
      winDescent: 91,
    };
  } else if (name === "custom") {
    params = { ...state.customParams };
  } else {
    return;
  }
  state.parameters = { ...params };
  syncLinkedFromParameters();
  syncTableInputs();
  updateLinkedDisplays();
  markChanged({ font: true, metrics: true });
}

export function swapCustomParameters() {
  const current = { ...state.parameters };
  state.parameters = { ...state.customParams };
  state.customParams = current;
  syncLinkedFromParameters();
  syncTableInputs();
  updateLinkedDisplays();
  markChanged({ font: true, metrics: true });
  setStatus("status.abSwapped");
}

export function parseFiniteNumber(value, name, low, high) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw userError("validation.parseNumber", { name });
  if (number < low || number > high) throw userError("validation.outOfRange", { name, low, high });
  return number;
}

export function applyStateObject(payload, { announce = true, applyLanguage: updateLanguage = true } = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw userError("validation.stateObject");
  }
  if (payload.lang !== undefined && !isSupportedLanguage(payload.lang)) {
    throw userError("validation.unknownLanguage", { language: payload.lang });
  }
  const nextVariant = payload.variant ?? state.variant;
  if (!state.variants.includes(nextVariant)) throw userError("validation.unknownVariant", { variant: nextVariant });
  const nextParams = { ...BASE_PARAMS, ...(payload.parameters || {}) };
  for (const name of PARAM_NAMES) {
    const [low, high] = PARAM_LIMITS[name];
    nextParams[name] = parseFiniteNumber(nextParams[name], name, low, high);
  }
  const nextAxes = { ...state.axes, ...(payload.axes || {}) };
  const axisInfo = state.meta.axes;
  for (const name of AXIS_NAMES) {
    const info = axisInfo[name];
    nextAxes[name] = parseFiniteNumber(nextAxes[name], name, info.min, info.max);
  }
  let nextIcons = Array.isArray(payload.icons) ? payload.icons.filter((name) => state.iconSet.has(name)) : [...state.icons];
  if (nextIcons.length === 0) nextIcons = [...state.icons];
  nextIcons = [...new Set(nextIcons)].slice(0, 64);
  const nextActive = nextIcons.includes(payload.activeIcon) ? payload.activeIcon : nextIcons[0];
  const nextMicro = payload.microscope || {};
  const nextSandbox = payload.sandbox || {};
  const nextLatin = typeof nextMicro.latin === "string" && nextMicro.latin.length === 1 ? nextMicro.latin : state.microscope.latin;
  const nextChinese =
    typeof nextMicro.chinese === "string" && nextMicro.chinese.length === 1 ? nextMicro.chinese : state.microscope.chinese;
  const nextRulers = { ...DEFAULT_RULERS };
  if (nextMicro.rulers && typeof nextMicro.rulers === "object") {
    for (const key of Object.keys(DEFAULT_RULERS)) {
      if (key in nextMicro.rulers) nextRulers[key] = Boolean(nextMicro.rulers[key]);
    }
  }
  const nextLatinFontId =
    typeof nextSandbox.latinFontId === "string" && findFontDescriptor(nextSandbox.latinFontId)
      ? nextSandbox.latinFontId
      : state.sandbox.latinFontId;
  const nextChineseFontId =
    typeof nextSandbox.chineseFontId === "string" && findFontDescriptor(nextSandbox.chineseFontId)
      ? nextSandbox.chineseFontId
      : state.sandbox.chineseFontId;
  const nextFontSize = parseFiniteNumber(nextSandbox.fontSize ?? state.sandbox.fontSize, "fontSize", 1, 512);
  const nextCustomText =
    typeof nextSandbox.customText === "string" ? nextSandbox.customText.slice(0, 240) : state.sandbox.customText;

  state.variant = nextVariant;
  state.parameters = nextParams;
  state.axes = nextAxes;
  state.icons = nextIcons;
  state.activeIcon = nextActive;
  state.mode = payload.mode === "table" ? "table" : payload.mode === "linked" ? "linked" : state.mode;
  if (payload.linked && typeof payload.linked === "object") {
    if (Number.isFinite(Number(payload.linked.scale))) state.linked.scale = Number(payload.linked.scale);
    if (Number.isFinite(Number(payload.linked.targetCy))) state.linked.targetCy = Number(payload.linked.targetCy);
    if (payload.linked.strategy === "fixed" || payload.linked.strategy === "proportional") {
      state.linked.strategy = payload.linked.strategy;
    }
    if (Number.isFinite(Number(payload.linked.fixedAdvance))) {
      state.linked.fixedAdvance = Number(payload.linked.fixedAdvance);
    }
  }
  state.microscope.latin = nextLatin;
  state.microscope.chinese = nextChinese;
  state.microscope.mode = nextMicro.mode === "side" ? "side" : "overlay";
  state.microscope.rulers = nextRulers;
  state.sandbox.latinFontId = nextLatinFontId;
  state.sandbox.chineseFontId = nextChineseFontId;
  state.sandbox.fontSize = nextFontSize;
  state.sandbox.customText = nextCustomText;
  syncAllControls();
  renderCustomText();
  addBaselineProbes();
  ensureReferenceFace(state.sandbox.latinFontId);
  ensureReferenceFace(state.sandbox.chineseFontId);
  updateSandboxStyles();
  if (updateLanguage && payload.lang && payload.lang !== state.language && typeof languageHandler === "function") {
    languageHandler(payload.lang, { persist: announce });
  }
  markChanged({ font: true, metrics: true, immediate: true });
  scheduleOverlay();
  if (announce) setStatus("status.appliedState");
}

export async function applyJsonInput() {
  const textarea = $("state-json");
  try {
    const parsed = JSON.parse(textarea.value);
    applyStateObject(parsed);
    clearFieldError(textarea);
  } catch (error) {
    if (error && typeof error.i18nKey === "string") setFieldError(textarea, error);
    else setFieldError(textarea, "validation.jsonInvalid", { message: error?.message ?? String(error) });
    if ("reportValidity" in textarea) textarea.reportValidity();
    setStatus("status.jsonStateInvalid", { message: error }, true);
  }
}

export async function copyText(text, copiedKey) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      setStatus(copiedKey);
      return;
    }
  } catch {
    // Fall through to the selection fallback.
  }
  const scratch = document.createElement("textarea");
  scratch.value = text;
  scratch.setAttribute("readonly", "");
  scratch.style.position = "fixed";
  scratch.style.left = "-9999px";
  document.body.append(scratch);
  scratch.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  scratch.remove();
  if (ok) setStatus(copiedKey);
  else setStatus("status.copyFailed", {}, true);
}

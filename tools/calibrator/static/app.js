import { isSupportedLanguage, languageFromTag, setLanguage, t } from "./i18n.js";

const PARAM_NAMES = [
  "scale",
  "dx",
  "dy",
  "advance",
  "ascent",
  "descent",
  "lineGap",
  "capHeight",
  "xHeight",
  "winAscent",
  "winDescent",
];
const AXIS_NAMES = ["FILL", "GRAD", "opsz", "wght"];
const AXIS_CSS = {
  FILL: "--axis-fill",
  GRAD: "--axis-grad",
  opsz: "--axis-opsz",
  wght: "--axis-wght",
};
const PARAM_LIMITS = {
  scale: [0.25, 4],
  dx: [-2000, 2000],
  dy: [-2000, 2000],
  advance: [0, 4000],
  ascent: [-1000, 4000],
  descent: [-4000, 1000],
  lineGap: [-1000, 2000],
  capHeight: [0, 4000],
  xHeight: [0, 4000],
  winAscent: [0, 5000],
  winDescent: [0, 5000],
};
const BASE_PARAMS = {
  scale: 1,
  dx: -80,
  dy: -135,
  advance: 800,
  ascent: 745,
  descent: -55,
  lineGap: 0,
  capHeight: 690,
  xHeight: 690,
  winAscent: 825,
  winDescent: 149,
};
const DEMO_ICON_NAMES = [
  "home",
  "settings",
  "search",
  "info",
  "square",
  "bolt",
  "menu",
  "favorite",
  "download",
  "person",
];
const DEFAULT_RULERS = {
  baseline: true,
  cap: true,
  x: true,
  middle: true,
  cjk: true,
  iconMetrics: true,
  iconInk: true,
  em: true,
  advance: true,
};
const RULER_INPUTS = {
  baseline: "ruler-baseline",
  cap: "ruler-cap",
  x: "ruler-x",
  middle: "ruler-middle",
  cjk: "ruler-cjk",
  iconMetrics: "ruler-icon-metrics",
  iconInk: "ruler-icon-ink",
  em: "ruler-em",
  advance: "ruler-advance",
};

const state = {
  language: "zh-CN",
  meta: null,
  iconSet: new Set(),
  variants: [],
  variant: "outlined",
  icons: ["square", "info", "home"],
  activeIcon: "square",
  axes: { FILL: 0, GRAD: 0, opsz: 24, wght: 400 },
  parameters: { ...BASE_PARAMS },
  customParams: { ...BASE_PARAMS },
  mode: "linked",
  linked: {
    scale: 1,
    targetCy: 345 / 960,
    strategy: "proportional",
    fixedAdvance: 800,
  },
  microscope: {
    latin: "A",
    chinese: "国",
    mode: "overlay",
    rulers: { ...DEFAULT_RULERS },
  },
  sandbox: {
    latinFontId: null,
    chineseFontId: null,
    fontSize: 64,
    customText: "点击 :home: 返回首页，或打开 :settings: 设置。",
    showLineBoxes: true,
    showIconBoxes: true,
    showBaselines: true,
  },
  uploads: [],
  uploadedBuffers: new Map(),
  referenceFaces: new Map(),
  metrics: null,
  stateVersion: 0,
};

let currentCalibrationFace = null;
let requestCounter = 0;
let pendingFont = false;
let pendingMetrics = false;
let inFlight = false;
let refreshTimer = null;
let overlayFrame = null;
let overlaySignature = "";
let observerResize = null;
let observerMutation = null;
let pollTimer = null;
let observeOverlayTargets = null;

const $ = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";

let statusState = { key: "status.loadingMeta", vars: {}, isError: false };
const fieldErrors = new Map();
let lastIconResults = { names: null, query: "" };

function resolveTranslationValue(value) {
  if (value && typeof value === "object") {
    if (typeof value.i18nKey === "string") {
      return t(value.i18nKey, resolveTranslationVars(value.i18nVars || {}));
    }
    if (typeof value.message === "string") return value.message;
  }
  return value;
}

function resolveTranslationVars(vars) {
  const resolved = {};
  for (const [name, value] of Object.entries(vars || {})) {
    resolved[name] = resolveTranslationValue(value);
  }
  return resolved;
}

function renderStatus() {
  const status = $("global-status");
  if (!status) return;
  status.textContent = t(statusState.key, resolveTranslationVars(statusState.vars));
  status.classList.toggle("is-error", statusState.isError);
}

function setStatus(key, vars = {}, isError = false) {
  statusState = { key, vars, isError };
  renderStatus();
}

function userError(key, vars = {}) {
  const error = new Error(t(key, vars));
  error.i18nKey = key;
  error.i18nVars = vars;
  return error;
}

function setFieldError(element, key, vars = {}) {
  if (!element) return;
  let errorKey = key;
  let errorVars = vars;
  if (typeof key !== "string") {
    const error = key;
    if (error && typeof error.i18nKey === "string") {
      errorKey = error.i18nKey;
      errorVars = error.i18nVars || {};
    } else {
      errorKey = "validation.jsonInvalid";
      errorVars = { message: error?.message ?? String(error) };
    }
  }
  const entry = { key: errorKey, vars: errorVars };
  fieldErrors.set(element, entry);
  element.setCustomValidity(t(entry.key, resolveTranslationVars(entry.vars)));
}

function clearFieldError(element) {
  if (!element) return;
  fieldErrors.delete(element);
  element.setCustomValidity("");
}

function refreshFieldErrors() {
  for (const [element, entry] of fieldErrors) {
    element.setCustomValidity(t(entry.key, resolveTranslationVars(entry.vars)));
  }
}

function applyStaticTranslations() {
  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    node.setAttribute("placeholder", t(node.dataset.i18nPlaceholder));
  }
  for (const node of document.querySelectorAll("[data-i18n-aria-label]")) {
    node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel));
  }
}

function syncLanguageControl(language) {
  for (const radio of document.querySelectorAll('input[name="ui-lang"]')) {
    radio.checked = radio.value === language;
  }
}

function syncChipRemoveLabels() {
  const container = $("preview-icons");
  if (!container) return;
  for (const chip of container.querySelectorAll(".chip")) {
    const name = chip.dataset.icon;
    const button = chip.querySelector(".chip-remove");
    if (name && button) button.setAttribute("aria-label", t("sandbox.removeIconAria", { name }));
  }
}

function detectInitialLanguage() {
  const params = new URLSearchParams(window.location.search);
  const queryLanguage = params.get("lang");
  if (isSupportedLanguage(queryLanguage)) return queryLanguage;
  const rawState = params.get("state");
  if (rawState) {
    try {
      const parsed = JSON.parse(rawState);
      if (parsed && typeof parsed === "object" && isSupportedLanguage(parsed.lang)) return parsed.lang;
    } catch {
      // Invalid URL state is reported after metadata loads.
    }
  }
  try {
    const stored = window.localStorage.getItem("msb-calibrator-lang");
    if (isSupportedLanguage(stored)) return stored;
  } catch {
    // Storage may be unavailable (disabled or private mode).
  }
  return languageFromTag(navigator.language || "");
}

function persistLanguage(language) {
  try {
    window.localStorage.setItem("msb-calibrator-lang", language);
  } catch {
    // Storage may be unavailable (disabled or private mode).
  }
}

function applyLanguage(language, { persist = false } = {}) {
  if (!isSupportedLanguage(language)) return;
  setLanguage(language);
  state.language = language;
  document.documentElement.lang = language;
  document.title = t("app.title");
  applyStaticTranslations();
  syncLanguageControl(language);
  syncChipRemoveLabels();
  if (state.meta?.fonts) syncFontSelects();
  if (lastIconResults.names !== null) renderIconResults(lastIconResults.names, lastIconResults.query);
  renderMicroscope(state.metrics);
  renderReadout(state.metrics);
  renderStatus();
  refreshFieldErrors();
  refreshOutputFields();
  if (persist) persistLanguage(language);
}

function formatNumber(value, digits = 4) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  const fixed = number.toFixed(digits);
  return fixed.replace(/\.?0+$/, "") || "0";
}

function formatSigned(value, digits = 4) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  const rounded = number.toFixed(digits);
  const text = rounded.replace(/\.?0+$/, "") || "0";
  return number > 0 ? `+${text}` : text;
}

async function responseError(response) {
  let message = `HTTP ${response.status}`;
  let code = "http_error";
  try {
    const data = await response.json();
    if (data && data.error) {
      message = data.error.message || message;
      code = data.error.code || code;
    }
  } catch {
    // Keep the HTTP status fallback message.
  }
  const error = new Error(message);
  error.code = code;
  return error;
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw await responseError(response);
  return response.json();
}

function svgEl(tag, attributes = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

function findFontDescriptor(fontId) {
  if (!fontId) return null;
  const lists = [state.meta?.fonts?.latin || [], state.meta?.fonts?.cjk || [], state.uploads];
  for (const list of lists) {
    const match = list.find((item) => item.id === fontId);
    if (match) return match;
  }
  return null;
}

function fontAlias(fontId) {
  return `MSBRef_${String(fontId).replace(/[^a-zA-Z0-9_]/g, "_")}`;
}

function getRequestIcons() {
  const names = new Set();
  if (state.activeIcon && state.iconSet.has(state.activeIcon)) names.add(state.activeIcon);
  for (const name of state.icons) {
    if (state.iconSet.has(name)) names.add(name);
  }
  for (const name of DEMO_ICON_NAMES) {
    if (state.iconSet.has(name)) names.add(name);
  }
  const sampleRoot = $("sandbox-samples");
  if (sampleRoot) {
    for (const node of sampleRoot.querySelectorAll(".icon")) {
      const name = node.textContent.trim();
      if (state.iconSet.has(name)) names.add(name);
    }
  }
  const result = [...names];
  if (result.length === 0) return ["square"];
  return result.slice(0, 64);
}

function fontQuery(seq) {
  const params = new URLSearchParams();
  params.set("variant", state.variant);
  params.set("icons", getRequestIcons().join(","));
  for (const name of PARAM_NAMES) {
    params.set(name, String(state.parameters[name]));
  }
  params.set("_", String(seq));
  return params;
}

function metricsQuery(seq) {
  const params = fontQuery(seq);
  for (const name of AXIS_NAMES) {
    params.set(name, String(state.axes[name]));
  }
  params.set("latin", state.microscope.latin);
  params.set("chinese", state.microscope.chinese);
  if (state.sandbox.latinFontId) params.set("latinFont", state.sandbox.latinFontId);
  if (state.sandbox.chineseFontId) params.set("chineseFont", state.sandbox.chineseFontId);
  params.set("fontSize", String(state.sandbox.fontSize));
  return params;
}

function markChanged({ font = true, metrics = true, immediate = false } = {}) {
  state.stateVersion += 1;
  pendingFont = pendingFont || font;
  pendingMetrics = pendingMetrics || metrics;
  refreshOutputFields();
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    startRefresh();
  }, immediate ? 0 : 90);
}

function startRefresh() {
  if (inFlight) return;
  if (!pendingFont && !pendingMetrics) return;
  const needFont = pendingFont;
  const needMetrics = pendingMetrics;
  pendingFont = false;
  pendingMetrics = false;
  const version = state.stateVersion;
  const seq = ++requestCounter;
  inFlight = true;
  const tasks = [];
  if (needFont) tasks.push(loadCalibrationFont(version, seq));
  if (needMetrics) tasks.push(loadMetrics(version, seq));
  Promise.allSettled(tasks).finally(() => {
    inFlight = false;
    if (pendingFont || pendingMetrics) {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        startRefresh();
      }, 0);
    }
  });
}

async function loadCalibrationFont(version, seq) {
  try {
    const response = await fetch(`/api/font?${fontQuery(seq).toString()}`);
    if (!response.ok) throw await responseError(response);
    const buffer = await response.arrayBuffer();
    if (version !== state.stateVersion) return;
    const face = new FontFace("MSB Calibrator", buffer, {
      weight: "100 700",
      style: "normal",
      display: "block",
    });
    await face.load();
    if (version !== state.stateVersion) return;
    if (currentCalibrationFace) {
      document.fonts.delete(currentCalibrationFace);
    }
    document.fonts.add(face);
    currentCalibrationFace = face;
    await document.fonts.ready.catch(() => {});
    scheduleOverlay();
  } catch (error) {
    if (version === state.stateVersion) {
      setStatus("status.iconFontFailed", { message: error }, true);
    }
  }
}

async function loadMetrics(version, seq) {
  try {
    const data = await requestJson(`/api/metrics?${metricsQuery(seq).toString()}`);
    if (version !== state.stateVersion) return;
    state.metrics = data;
    renderMicroscope(data);
    renderReadout(data);
  } catch (error) {
    if (version === state.stateVersion) {
      setStatus("status.metricsFailed", { message: error }, true);
    }
  }
}

function updateSandboxStyles() {
  const stage = $("sandbox-stage");
  if (!stage) return;
  for (const name of AXIS_NAMES) {
    stage.style.setProperty(AXIS_CSS[name], String(state.axes[name]));
  }
  const stack = [];
  const latin = findFontDescriptor(state.sandbox.latinFontId);
  const chinese = findFontDescriptor(state.sandbox.chineseFontId);
  for (const descriptor of [latin, chinese]) {
    if (!descriptor) continue;
    const faceState = state.referenceFaces.get(descriptor.id);
    if (faceState && faceState.loaded) stack.push(`"${fontAlias(descriptor.id)}"`);
    if (descriptor.family) stack.push(`"${descriptor.family}"`);
  }
  stack.push("system-ui", "sans-serif");
  stage.style.setProperty("--sandbox-font-stack", stack.join(", "));
}

async function ensureReferenceFace(fontId) {
  if (!fontId) return;
  const descriptor = findFontDescriptor(fontId);
  if (!descriptor) return;
  const existing = state.referenceFaces.get(fontId);
  if (existing && existing.loaded) return;
  if (descriptor.source !== "upload") return;
  const alias = fontAlias(fontId);
  try {
    let bytes = state.uploadedBuffers.get(fontId);
    if (!bytes) {
      const response = await fetch(`/api/fonts/file?id=${encodeURIComponent(fontId)}`);
      if (!response.ok) throw await responseError(response);
      bytes = await response.arrayBuffer();
      state.uploadedBuffers.set(fontId, bytes);
    }
    const face = new FontFace(alias, bytes, { display: "swap" });
    await face.load();
    document.fonts.add(face);
    state.referenceFaces.set(fontId, { loaded: true, face });
    updateSandboxStyles();
    scheduleOverlay();
  } catch (error) {
    state.referenceFaces.set(fontId, { loaded: false, error: error.message });
    setStatus("status.referenceFaceFailed", { message: error }, true);
  }
}

async function selectReferenceFont(language, fontId) {
  if (language === "latin") {
    state.sandbox.latinFontId = fontId || null;
  } else {
    state.sandbox.chineseFontId = fontId || null;
  }
  updateSandboxStyles();
  await ensureReferenceFace(fontId);
  updateSandboxStyles();
  scheduleOverlay();
  markChanged({ font: false, metrics: true });
}

function populateFontSelect(select, fonts, currentId) {
  select.replaceChildren();
  if (fonts.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = t("options.noFonts");
    select.append(option);
    select.value = "";
    return "";
  }
  const counts = new Map();
  for (const font of fonts) {
    const base = `${font.family} · ${font.style}${font.source === "upload" ? t("options.uploadedSuffix") : ""}`;
    counts.set(base, (counts.get(base) || 0) + 1);
  }
  const seen = new Map();
  for (const font of fonts) {
    const base = `${font.family} · ${font.style}${font.source === "upload" ? t("options.uploadedSuffix") : ""}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    const option = document.createElement("option");
    option.value = font.id;
    option.textContent = counts.get(base) > 1 ? `${base} · ${count + 1}` : base;
    select.append(option);
  }
  const candidate = currentId && fonts.some((font) => font.id === currentId) ? currentId : fonts[0].id;
  select.value = candidate;
  return candidate;
}

function syncFontSelects() {
  const latinSelect = $("latin-font");
  const chineseSelect = $("chinese-font");
  const latin = state.meta.fonts.latin || [];
  const cjk = state.meta.fonts.cjk || [];
  state.sandbox.latinFontId = populateFontSelect(latinSelect, latin, state.sandbox.latinFontId);
  state.sandbox.chineseFontId = populateFontSelect(chineseSelect, cjk, state.sandbox.chineseFontId);
}

function appendBaselineProbe(target) {
  if (!target || target.querySelector(".baseline-probe")) return;
  const probe = document.createElement("span");
  probe.className = "baseline-probe";
  probe.setAttribute("aria-hidden", "true");
  const textContainer = target.matches(".sample-line, .custom-sample")
    ? target
    : target.querySelector(".sample-text") || (target.matches(".size-sample") ? target : null) || target;
  textContainer.append(probe);
}

function addBaselineProbes() {
  const samples = $("sandbox-samples");
  if (!samples) return;
  for (const target of samples.querySelectorAll("[data-overlay-target]")) {
    appendBaselineProbe(target);
  }
}

function buildIconSpan(name) {
  const span = document.createElement("span");
  span.className = "icon";
  span.setAttribute("aria-hidden", "true");
  span.textContent = name;
  return span;
}

function renderPreviewIcons() {
  const previewIcons = $("preview-icons");
  if (!previewIcons) return;
  previewIcons.replaceChildren();
  for (const name of state.icons) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.dataset.icon = name;
    const label = document.createElement("span");
    label.textContent = name;
    chip.append(label);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "chip-remove";
    remove.setAttribute("aria-label", t("sandbox.removeIconAria", { name }));
    remove.textContent = "×";
    remove.addEventListener("click", () => removeIcon(name));
    chip.append(remove);
    previewIcons.append(chip);
  }

  const previewRow = $("preview-row");
  if (previewRow) {
    previewRow.replaceChildren();
    for (const name of state.icons) {
      const item = document.createElement("span");
      item.className = "preview-item";
      item.append(buildIconSpan(name));
      const label = document.createElement("span");
      label.textContent = name;
      item.append(label);
      previewRow.append(item);
    }
  }

  const activeSelect = $("active-icon");
  if (activeSelect) {
    activeSelect.replaceChildren();
    for (const name of state.icons) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      activeSelect.append(option);
    }
    if (!state.icons.includes(state.activeIcon)) {
      state.activeIcon = state.icons[0];
    }
    activeSelect.value = state.activeIcon;
  }
}

function addIcon(name) {
  if (!state.iconSet.has(name)) {
    setStatus("status.unknownIcon", { name }, true);
    return;
  }
  if (state.icons.includes(name)) {
    state.activeIcon = name;
    renderPreviewIcons();
    renderMicroscope(state.metrics);
    renderReadout(state.metrics);
    refreshOutputFields();
    return;
  }
  const candidate = new Set(getRequestIcons());
  candidate.add(name);
  if (candidate.size > 64) {
    setStatus("status.tooManyIcons", {}, true);
    return;
  }
  state.icons.push(name);
  state.activeIcon = name;
  renderPreviewIcons();
  markChanged({ font: true, metrics: true });
  scheduleOverlay();
  setStatus("status.iconAdded", { name });
}

function removeIcon(name) {
  if (state.icons.length <= 1) {
    setStatus("status.keepOneIcon", {}, true);
    return;
  }
  state.icons = state.icons.filter((item) => item !== name);
  if (!state.icons.includes(state.activeIcon)) {
    state.activeIcon = state.icons[0];
  }
  renderPreviewIcons();
  markChanged({ font: true, metrics: true });
  scheduleOverlay();
}

function renderIconResults(names, query) {
  const container = $("icon-results");
  if (!container) return;
  lastIconResults = { names: [...names], query };
  container.replaceChildren();
  if (names.length === 0) {
    const note = document.createElement("span");
    note.className = "hint";
    note.textContent = t("status.noIconResults", { query });
    container.append(note);
    return;
  }
  for (const name of names) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.addEventListener("click", () => addIcon(name));
    container.append(button);
  }
}

let iconSearchTimer = null;
async function performIconSearch() {
  const input = $("icon-search");
  const query = input ? input.value.trim() : "";
  try {
    const data = await requestJson(`/api/icons?query=${encodeURIComponent(query)}&limit=24`);
    renderIconResults(data.icons || [], query);
  } catch (error) {
    setStatus("status.iconSearchFailed", { message: error }, true);
  }
}

function renderCustomText() {
  const container = $("custom-sample");
  if (!container) return;
  const unknown = new Set();
  const fragment = document.createDocumentFragment();
  const text = state.sandbox.customText || "";
  const pattern = /:([a-z0-9_]+):/g;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      fragment.append(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const name = match[1];
    if (state.iconSet.has(name)) {
      fragment.append(buildIconSpan(name));
    } else {
      unknown.add(name);
      fragment.append(document.createTextNode(match[0]));
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    fragment.append(document.createTextNode(text.slice(lastIndex)));
  }
  const probe = document.createElement("span");
  probe.className = "baseline-probe";
  probe.setAttribute("aria-hidden", "true");
  fragment.append(probe);
  container.replaceChildren(fragment);
  if (unknown.size > 0) {
    setStatus("status.customUnknownIcons", { names: [...unknown].join(", ") }, true);
  }
}

function syncAxesControls() {
  for (const name of AXIS_NAMES) {
    const input = $(`axis-${name.toLowerCase()}`);
    const output = $(`axis-${name.toLowerCase()}-out`);
    if (input) input.value = String(state.axes[name]);
    if (output) output.textContent = String(state.axes[name]);
  }
}

function syncTableInputs() {
  for (const name of PARAM_NAMES) {
    const input = $(`param-${name}`);
    if (!input) continue;
    input.value = String(state.parameters[name]);
    clearFieldError(input);
  }
}

function targetCyFromParameters() {
  const scale = Number(state.parameters.scale);
  const dy = Number(state.parameters.dy);
  return Math.min(0.6, Math.max(0.2, (480 * scale + dy) / 960));
}

function syncLinkedFromParameters() {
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

function updateLinkedDisplays() {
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

function syncParameterModeControls() {
  const radios = document.querySelectorAll('input[name="param-mode"]');
  for (const radio of radios) radio.checked = radio.value === state.mode;
  $("linked-panel").hidden = state.mode !== "linked";
  $("table-panel").hidden = state.mode !== "table";
}

function syncAllControls() {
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

function solveLinkedParameters() {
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
  const winAscent = Math.round(960 * scale + dy);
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

function applyLinkedSolve() {
  state.parameters = solveLinkedParameters();
  syncTableInputs();
  updateLinkedDisplays();
  markChanged({ font: true, metrics: true });
}

function validateParameterValue(name, rawValue) {
  if (rawValue === "" || rawValue === null) return { valid: false, key: "validation.requiredNumber" };
  const value = Number(rawValue);
  if (!Number.isFinite(value)) return { valid: false, key: "validation.finiteNumber" };
  const [low, high] = PARAM_LIMITS[name];
  if (value < low || value > high) {
    return { valid: false, key: "validation.range", vars: { low, high } };
  }
  return { valid: true, value };
}

function applyPreset(name) {
  let params;
  if (name === "baseline") {
    params = { ...BASE_PARAMS };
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
      winAscent: 1056,
      winDescent: 96,
    };
  } else if (name === "cjk") {
    const chinese = state.metrics?.reference?.chinese;
    const targetHeight = chinese?.available && chinese.height ? chinese.height : 0.875;
    const targetCenter = chinese?.available && chinese.cy !== null && chinese.cy !== undefined ? chinese.cy : 0.3575;
    const scale = Math.max(0.25, Math.min(4, targetHeight / 0.75));
    const centerUnits = targetCenter * 960;
    const advance = Math.round(800 * scale);
    const dx = Math.round(advance / 2 - 480 * scale);
    const dy = Math.round(centerUnits - 480 * scale);
    params = {
      scale: Number(scale.toFixed(4)),
      dx,
      dy,
      advance,
      ascent: Math.round(880 * scale + dy),
      descent: Math.round(80 * scale + dy),
      lineGap: 0,
      capHeight: Math.round(centerUnits * 2),
      xHeight: Math.round(centerUnits * 2),
      winAscent: Math.round(960 * scale + dy),
      winDescent: Math.round(14 * scale - dy),
    };
    state.linked.strategy = "proportional";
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

function swapCustomParameters() {
  const current = { ...state.parameters };
  state.parameters = { ...state.customParams };
  state.customParams = current;
  syncLinkedFromParameters();
  syncTableInputs();
  updateLinkedDisplays();
  markChanged({ font: true, metrics: true });
  setStatus("status.abSwapped");
}

function serializeState() {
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

function buildSnippet(params) {
  return [
    "# scripts/correct-font.py calibration parameters",
    `DX, DY = ${params.dx}, ${params.dy}`,
    `SCALE = ${params.scale}  # not present in the unpatched script: apply raw * SCALE + offset`,
    `ADVANCE = ${params.advance}`,
    `ASCENT, DESCENT, LINE_GAP = ${params.ascent}, ${params.descent}, ${params.lineGap}`,
    `WIN_ASCENT, WIN_DESCENT = ${params.winAscent}, ${params.winDescent}`,
    `CAP_HEIGHT, X_HEIGHT = ${params.capHeight}, ${params.xHeight}`,
    "# glyph.coordinates: (round(raw_x * SCALE + DX), round(raw_y * SCALE + DY))",
    "# hmtx advance = ADVANCE; lsb = round(raw_lsb * SCALE + DX)",
  ].join("\n");
}

function refreshOutputFields() {
  const stateJson = $("state-json");
  if (stateJson && document.activeElement !== stateJson) {
    stateJson.value = JSON.stringify(serializeState(), null, 2);
  }
  const snippetOut = $("snippet-out");
  if (snippetOut) snippetOut.value = buildSnippet(state.parameters);
}

function stateUrl() {
  const encoded = encodeURIComponent(JSON.stringify(serializeState()));
  return `${window.location.origin}${window.location.pathname}?state=${encoded}`;
}

function parseFiniteNumber(value, name, low, high) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw userError("validation.parseNumber", { name });
  if (number < low || number > high) throw userError("validation.outOfRange", { name, low, high });
  return number;
}

function applyStateObject(payload, { announce = true, applyLanguage: updateLanguage = true } = {}) {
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
  if (updateLanguage && payload.lang && payload.lang !== state.language) {
    applyLanguage(payload.lang, { persist: announce });
  }
  markChanged({ font: true, metrics: true, immediate: true });
  scheduleOverlay();
  if (announce) setStatus("status.appliedState");
}

async function applyJsonInput() {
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

async function copyText(text, copiedKey) {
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

function updateOverlayToggles() {
  const lineInput = $("show-line-boxes");
  const iconInput = $("show-icon-boxes");
  const baseInput = $("show-baselines");
  if (lineInput) lineInput.checked = state.sandbox.showLineBoxes;
  if (iconInput) iconInput.checked = state.sandbox.showIconBoxes;
  if (baseInput) baseInput.checked = state.sandbox.showBaselines;
}

function computeOverlaySignature() {
  const stage = $("sandbox-stage");
  const samples = $("sandbox-samples");
  if (!stage || !samples) return "";
  const stageRect = stage.getBoundingClientRect();
  const originLeft = stageRect.left + stage.clientLeft;
  const originTop = stageRect.top + stage.clientTop;
  const parts = [];
  const pushRect = (prefix, rect) => {
    parts.push(
      `${prefix}:${Math.round((rect.left - originLeft) * 2)},${Math.round((rect.top - originTop) * 2)},${Math.round(
        rect.width * 2,
      )},${Math.round(rect.height * 2)}`,
    );
  };
  for (const target of samples.querySelectorAll("[data-overlay-target]")) {
    pushRect("t", target.getBoundingClientRect());
    const probe = target.querySelector(".baseline-probe");
    if (probe) {
      const probeRect = probe.getBoundingClientRect();
      parts.push(`p:${Math.round((probeRect.bottom - originTop) * 2)}`);
    }
  }
  for (const icon of samples.querySelectorAll(".icon")) {
    pushRect("i", icon.getBoundingClientRect());
  }
  return parts.join("|");
}

function redrawOverlay() {
  overlayFrame = null;
  const stage = $("sandbox-stage");
  const overlay = $("sandbox-overlay");
  const samples = $("sandbox-samples");
  if (!stage || !overlay || !samples) return;
  const showLines = state.sandbox.showLineBoxes;
  const showIcons = state.sandbox.showIconBoxes;
  const showBaselines = state.sandbox.showBaselines;
  overlay.replaceChildren();
  if (!showLines && !showIcons && !showBaselines) {
    overlaySignature = computeOverlaySignature();
    return;
  }
  const stageRect = stage.getBoundingClientRect();
  const originLeft = stageRect.left + stage.clientLeft;
  const originTop = stageRect.top + stage.clientTop;
  const appendBox = (className, rect) => {
    const box = document.createElement("div");
    box.className = `ov-box ${className}`;
    box.style.left = `${rect.left - originLeft}px`;
    box.style.top = `${rect.top - originTop}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    overlay.append(box);
  };
  if (showLines) {
    for (const target of samples.querySelectorAll("[data-overlay-target]")) {
      const rect = target.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) appendBox("ov-line-box", rect);
    }
  }
  if (showBaselines) {
    for (const target of samples.querySelectorAll("[data-overlay-target]")) {
      const probe = target.querySelector(".baseline-probe");
      if (!probe) continue;
      const probeRect = probe.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      if (probeRect.height > 0 && probeRect.width > 0) continue;
      const line = document.createElement("div");
      line.className = "ov-baseline";
      line.style.left = `${targetRect.left - originLeft}px`;
      line.style.top = `${probeRect.bottom - originTop - 1}px`;
      line.style.width = `${Math.max(targetRect.width, 1)}px`;
      overlay.append(line);
    }
  }
  if (showIcons) {
    for (const icon of samples.querySelectorAll(".icon")) {
      const rect = icon.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) appendBox("ov-icon-box", rect);
    }
  }
  overlaySignature = computeOverlaySignature();
}

function scheduleOverlay() {
  if (overlayFrame !== null) return;
  overlayFrame = requestAnimationFrame(redrawOverlay);
}

function setupOverlayObservers() {
  const samples = $("sandbox-samples");
  if (!samples) return;
  if ("ResizeObserver" in window) {
    if (observerResize) observerResize.disconnect();
    observerResize = new ResizeObserver(() => scheduleOverlay());
    observerResize.observe(samples);
    observerResize.observe($("sandbox-stage"));
    observeOverlayTargets = () => {
      observerResize.disconnect();
      observerResize.observe(samples);
      observerResize.observe($("sandbox-stage"));
      for (const node of samples.querySelectorAll("[data-overlay-target], .icon")) {
        observerResize.observe(node);
      }
    };
    observeOverlayTargets();
  }
  if (observerMutation) observerMutation.disconnect();
  observerMutation = new MutationObserver(() => {
    if (typeof observeOverlayTargets === "function") observeOverlayTargets();
    scheduleOverlay();
  });
  observerMutation.observe(samples, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "style"],
    characterData: true,
  });
  window.addEventListener("resize", scheduleOverlay);
  if (pollTimer === null) {
    pollTimer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (!state.sandbox.showLineBoxes && !state.sandbox.showIconBoxes && !state.sandbox.showBaselines) return;
      const signature = computeOverlaySignature();
      if (signature !== overlaySignature) scheduleOverlay();
    }, 250);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleOverlay();
  });
  scheduleOverlay();
}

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

function renderMicroscope(data) {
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

function renderReadout(data) {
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

async function handleUploadFont() {
  const fileInput = $("font-upload");
  const indexInput = $("font-index");
  const file = fileInput?.files?.[0];
  if (!file) {
    setStatus("status.uploadChooseFile", {}, true);
    return;
  }
  const allowed = /\.(ttf|otf|ttc|woff2)$/i;
  if (!allowed.test(file.name)) {
    setStatus("status.uploadUnsupported", {}, true);
    return;
  }
  if (file.size > 32 * 1024 * 1024) {
    setStatus("status.uploadTooLarge", {}, true);
    return;
  }
  const index = Number(indexInput?.value || 0);
  if (!Number.isInteger(index) || index < 0 || index > 65535) {
    setStatus("status.uploadBadIndex", {}, true);
    return;
  }
  try {
    const buffer = await file.arrayBuffer();
    const response = await fetch(
      `/api/fonts?name=${encodeURIComponent(file.name)}&index=${encodeURIComponent(index)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: buffer,
      },
    );
    if (!response.ok) throw await responseError(response);
    const data = await response.json();
    const descriptor = data.font;
    state.uploads.push(descriptor);
    if (descriptor.hasLatin) state.meta.fonts.latin.push(descriptor);
    if (descriptor.hasCjk) state.meta.fonts.cjk.push(descriptor);
    const isCollection = /\.ttc$/i.test(file.name) || index > 0;
    if (!isCollection) state.uploadedBuffers.set(descriptor.id, buffer);
    state.sandbox.latinFontId = descriptor.hasLatin ? descriptor.id : state.sandbox.latinFontId;
    state.sandbox.chineseFontId = descriptor.hasCjk ? descriptor.id : state.sandbox.chineseFontId;
    syncFontSelects();
    await ensureReferenceFace(descriptor.id);
    updateSandboxStyles();
    scheduleOverlay();
    markChanged({ font: false, metrics: true });
    setStatus("status.uploaded", { family: descriptor.family });
  } catch (error) {
    setStatus("status.uploadFailed", { message: error }, true);
  }
}

function bindEvents() {
  for (const radio of document.querySelectorAll('input[name="ui-lang"]')) {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      applyLanguage(radio.value, { persist: true });
    });
  }

  for (const radio of document.querySelectorAll('input[name="micro-mode"]')) {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      state.microscope.mode = radio.value;
      renderMicroscope(state.metrics);
      refreshOutputFields();
    });
  }

  const latinInput = $("latin-char");
  latinInput.addEventListener("input", () => {
    const value = latinInput.value;
    if (value.length === 1 && !/\s/.test(value)) {
      clearFieldError(latinInput);
      state.microscope.latin = value;
      markChanged({ font: false, metrics: true });
    } else {
      setFieldError(latinInput, "validation.singleNonBlank");
    }
  });
  for (const button of document.querySelectorAll("[data-latin-char]")) {
    button.addEventListener("click", () => {
      latinInput.value = button.dataset.latinChar;
      clearFieldError(latinInput);
      state.microscope.latin = button.dataset.latinChar;
      markChanged({ font: false, metrics: true });
    });
  }

  const chineseInput = $("chinese-char");
  chineseInput.addEventListener("input", () => {
    const value = chineseInput.value;
    if (value.length === 1 && !/\s/.test(value)) {
      clearFieldError(chineseInput);
      state.microscope.chinese = value;
      markChanged({ font: false, metrics: true });
    } else {
      setFieldError(chineseInput, "validation.singleNonBlank");
    }
  });
  for (const button of document.querySelectorAll("[data-chinese-char]")) {
    button.addEventListener("click", () => {
      chineseInput.value = button.dataset.chineseChar;
      clearFieldError(chineseInput);
      state.microscope.chinese = button.dataset.chineseChar;
      markChanged({ font: false, metrics: true });
    });
  }

  $("reference-size").addEventListener("input", (event) => {
    const value = Number(event.target.value);
    if (Number.isFinite(value) && value >= 1 && value <= 512) {
      clearFieldError(event.target);
      state.sandbox.fontSize = value;
      markChanged({ font: false, metrics: true });
    } else {
      setFieldError(event.target, "validation.range", { low: 1, high: 512 });
    }
  });

  $("active-icon").addEventListener("change", (event) => {
    state.activeIcon = event.target.value;
    renderMicroscope(state.metrics);
    renderReadout(state.metrics);
    refreshOutputFields();
  });

  for (const [name, id] of Object.entries(RULER_INPUTS)) {
    const input = $(id);
    input.addEventListener("change", () => {
      state.microscope.rulers[name] = input.checked;
      renderMicroscope(state.metrics);
      refreshOutputFields();
    });
  }

  $("variant").addEventListener("change", (event) => {
    state.variant = event.target.value;
    markChanged({ font: true, metrics: true });
    setStatus("status.variantChanged", { variant: state.variant });
  });

  for (const name of AXIS_NAMES) {
    const input = $(`axis-${name.toLowerCase()}`);
    const output = $(`axis-${name.toLowerCase()}-out`);
    input.addEventListener("input", () => {
      const value = Number(input.value);
      state.axes[name] = value;
      output.textContent = String(value);
      updateSandboxStyles();
      markChanged({ font: false, metrics: true });
      scheduleOverlay();
    });
  }

  $("latin-font").addEventListener("change", (event) => {
    selectReferenceFont("latin", event.target.value);
  });
  $("chinese-font").addEventListener("change", (event) => {
    selectReferenceFont("chinese", event.target.value);
  });
  $("upload-font-btn").addEventListener("click", handleUploadFont);

  const searchInput = $("icon-search");
  $("icon-search-btn").addEventListener("click", performIconSearch);
  searchInput.addEventListener("input", () => {
    if (iconSearchTimer !== null) clearTimeout(iconSearchTimer);
    iconSearchTimer = window.setTimeout(() => {
      iconSearchTimer = null;
      performIconSearch();
    }, 160);
  });
  searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      performIconSearch();
    }
  });

  $("apply-custom-text").addEventListener("click", () => {
    const nextText = $("custom-text").value;
    const required = new Set([...state.icons, ...DEMO_ICON_NAMES]);
    for (const match of nextText.matchAll(/:([a-z0-9_]+):/g)) {
      if (state.iconSet.has(match[1])) required.add(match[1]);
    }
    if (required.size > 64) {
      setStatus("status.customTooManyIcons", {}, true);
      return;
    }
    state.sandbox.customText = nextText;
    renderCustomText();
    addBaselineProbes();
    setupOverlayObservers();
    markChanged({ font: true, metrics: true });
    scheduleOverlay();
    setStatus("status.customApplied");
  });

  $("show-line-boxes").addEventListener("change", (event) => {
    state.sandbox.showLineBoxes = event.target.checked;
    scheduleOverlay();
  });
  $("show-icon-boxes").addEventListener("change", (event) => {
    state.sandbox.showIconBoxes = event.target.checked;
    scheduleOverlay();
  });
  $("show-baselines").addEventListener("change", (event) => {
    state.sandbox.showBaselines = event.target.checked;
    scheduleOverlay();
  });

  for (const radio of document.querySelectorAll('input[name="param-mode"]')) {
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      state.mode = radio.value;
      if (state.mode === "linked") syncLinkedFromParameters();
      syncParameterModeControls();
      refreshOutputFields();
    });
  }

  $("linked-scale").addEventListener("input", (event) => {
    state.linked.scale = Number(event.target.value);
    updateLinkedDisplays();
    applyLinkedSolve();
  });
  $("linked-target-cy").addEventListener("input", (event) => {
    state.linked.targetCy = Number(event.target.value);
    updateLinkedDisplays();
    applyLinkedSolve();
  });
  $("linked-advance-strategy").addEventListener("change", (event) => {
    state.linked.strategy = event.target.value;
    updateLinkedDisplays();
    applyLinkedSolve();
  });
  $("linked-fixed-advance").addEventListener("input", (event) => {
    const value = Number(event.target.value);
    if (Number.isFinite(value) && value >= 0 && value <= 4000) {
      state.linked.fixedAdvance = value;
      clearFieldError(event.target);
      updateLinkedDisplays();
      applyLinkedSolve();
    } else {
      setFieldError(event.target, "validation.range", { low: 0, high: 4000 });
    }
  });

  for (const name of PARAM_NAMES) {
    const input = $(`param-${name}`);
    input.addEventListener("input", () => {
      const result = validateParameterValue(name, input.value);
      if (!result.valid) {
        setFieldError(input, result.key, result.vars);
        return;
      }
      clearFieldError(input);
      state.parameters[name] = result.value;
      if (name === "scale" || name === "dy") state.linked.targetCy = targetCyFromParameters();
      if (name === "scale") state.linked.scale = result.value;
      if (name === "advance") state.linked.fixedAdvance = result.value;
      updateLinkedDisplays();
      markChanged({ font: true, metrics: true });
    });
  }

  for (const button of document.querySelectorAll("[data-preset]")) {
    button.addEventListener("click", () => applyPreset(button.dataset.preset));
  }
  $("save-custom").addEventListener("click", () => {
    state.customParams = { ...state.parameters };
    refreshOutputFields();
    setStatus("status.customSaved");
  });
  $("ab-toggle").addEventListener("click", swapCustomParameters);

  $("copy-snippet").addEventListener("click", () => copyText(buildSnippet(state.parameters), "status.copiedSnippet"));
  $("copy-json").addEventListener("click", () => copyText(JSON.stringify(serializeState(), null, 2), "status.copiedJson"));
  $("copy-url").addEventListener("click", () => copyText(stateUrl(), "status.copiedUrl"));
  $("apply-json").addEventListener("click", applyJsonInput);
  $("state-json").addEventListener("input", (event) => clearFieldError(event.target));
}

function populateMetaControls() {
  const variantSelect = $("variant");
  variantSelect.replaceChildren();
  for (const variant of state.variants) {
    const option = document.createElement("option");
    option.value = variant;
    option.textContent = variant;
    variantSelect.append(option);
  }
  syncFontSelects();
  syncAxesControls();
  syncAllControls();
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  const explicitUrlLanguage = isSupportedLanguage(params.get("lang")) ? params.get("lang") : null;
  applyLanguage(detectInitialLanguage());
  bindEvents();
  try {
    state.meta = await requestJson("/api/meta");
  } catch (error) {
    setStatus("status.metaFailed", { message: error }, true);
    return;
  }
  state.variants = state.meta.variants || ["outlined", "rounded", "sharp"];
  state.iconSet = new Set(state.meta.icons || []);
  state.variant = state.meta.defaults?.variant || "outlined";
  state.icons = Array.isArray(state.meta.defaults?.icons) ? [...state.meta.defaults.icons] : ["square", "info", "home"];
  state.activeIcon = state.icons[0] || "square";
  state.axes = { ...(state.meta.defaults?.axes || state.axes) };
  state.parameters = { ...BASE_PARAMS, ...(state.meta.defaults?.parameters || {}) };
  state.customParams = { ...state.parameters };
  state.microscope.latin = state.meta.defaults?.latin || "A";
  state.microscope.chinese = state.meta.defaults?.chinese || "国";
  state.sandbox.fontSize = state.meta.defaults?.fontSize || 64;
  state.sandbox.customText = $("custom-text")?.value || state.sandbox.customText;
  populateMetaControls();
  syncLinkedFromParameters();
  renderCustomText();
  addBaselineProbes();
  setupOverlayObservers();

  const urlState = params.get("state");
  if (urlState) {
    try {
      applyStateObject(JSON.parse(urlState), { announce: false, applyLanguage: !explicitUrlLanguage });
    } catch (error) {
      setStatus("status.urlStateInvalid", { message: error }, true);
    }
  }

  refreshOutputFields();
  markChanged({ font: true, metrics: true, immediate: true });
  setStatus("status.ready");
}

init();

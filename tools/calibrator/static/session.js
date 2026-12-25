import { AXIS_NAMES, DEMO_ICON_NAMES, PARAM_NAMES } from "./constants.js";
import { state } from "./state.js";
import { $, requestJson, responseError } from "./utils.js";
import { setStatus } from "./feedback.js";
import { refreshOutputFields } from "./serialization.js";
import { scheduleOverlay } from "./overlay.js";
import { renderMicroscope } from "./microscope.js";
import { renderReadout } from "./readout.js";

let currentCalibrationFace = null;
let requestCounter = 0;
let pendingFont = false;
let pendingMetrics = false;
let inFlight = false;
let refreshTimer = null;

export function getRequestIcons() {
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

export function markChanged({ font = true, metrics = true, immediate = false } = {}) {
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

export function disposeSession() {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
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

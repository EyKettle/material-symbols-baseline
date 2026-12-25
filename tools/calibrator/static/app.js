import { isSupportedLanguage, setLanguage, t } from "./i18n.js";
import { AXIS_NAMES, BASE_PARAMS, DEMO_ICON_NAMES, PARAM_NAMES, RULER_INPUTS } from "./constants.js";
import { state } from "./state.js";
import { $, requestJson } from "./utils.js";
import { clearFieldError, refreshFieldErrors, renderStatus, setFieldError, setStatus } from "./feedback.js";
import { applyStaticTranslations, detectInitialLanguage, persistLanguage, syncLanguageControl } from "./localization.js";
import { disposeSession, markChanged } from "./session.js";
import { handleUploadFont, selectReferenceFont, syncFontSelects, updateSandboxStyles } from "./fonts.js";
import { addBaselineProbes, cancelIconSearch, performIconSearch, refreshIconResults, renderCustomText, scheduleIconSearch, syncChipRemoveLabels } from "./icons.js";
import { applyJsonInput, applyLinkedSolve, applyPreset, applyStateObject, copyText, setLanguageHandler, swapCustomParameters, syncLinkedFromParameters, syncParameterModeControls, syncAllControls, syncAxesControls, targetCyFromParameters, updateLinkedDisplays, validateParameterValue } from "./parameters.js";
import { buildSnippet, refreshOutputFields, serializeState, stateUrl } from "./serialization.js";
import { disposeOverlayObservers, scheduleOverlay, setupOverlayObservers } from "./overlay.js";
import { renderMicroscope } from "./microscope.js";
import { renderReadout } from "./readout.js";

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
  refreshIconResults();
  renderMicroscope(state.metrics);
  renderReadout(state.metrics);
  renderStatus();
  refreshFieldErrors();
  refreshOutputFields();
  if (persist) persistLanguage(language);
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
    scheduleIconSearch();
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
  setLanguageHandler(applyLanguage);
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


window.addEventListener("pagehide", () => {
  cancelIconSearch();
  disposeSession();
  disposeOverlayObservers();
});

window.addEventListener("pageshow", (event) => {
  if (event.persisted) setupOverlayObservers();
});

init();

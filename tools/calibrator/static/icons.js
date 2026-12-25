import { state } from "./state.js";
import { $, requestJson } from "./utils.js";
import { getRequestIcons, markChanged } from "./session.js";
import { refreshOutputFields } from "./serialization.js";
import { setStatus } from "./feedback.js";
import { scheduleOverlay } from "./overlay.js";
import { renderMicroscope } from "./microscope.js";
import { renderReadout } from "./readout.js";
import { t } from "./i18n.js";

let lastIconResults = { names: null, query: "" };

export function syncChipRemoveLabels() {
  const container = $("preview-icons");
  if (!container) return;
  for (const chip of container.querySelectorAll(".chip")) {
    const name = chip.dataset.icon;
    const button = chip.querySelector(".chip-remove");
    if (name && button) button.setAttribute("aria-label", t("sandbox.removeIconAria", { name }));
  }
}

export function appendBaselineProbe(target) {
  if (!target || target.querySelector(".baseline-probe")) return;
  const probe = document.createElement("span");
  probe.className = "baseline-probe";
  probe.setAttribute("aria-hidden", "true");
  const textContainer = target.matches(".sample-line, .custom-sample")
    ? target
    : target.querySelector(".sample-text") || (target.matches(".size-sample") ? target : null) || target;
  textContainer.append(probe);
}

export function addBaselineProbes() {
  const samples = $("sandbox-samples");
  if (!samples) return;
  for (const target of samples.querySelectorAll("[data-overlay-target]")) {
    appendBaselineProbe(target);
  }
}

export function buildIconSpan(name) {
  const span = document.createElement("span");
  span.className = "icon";
  span.setAttribute("aria-hidden", "true");
  span.textContent = name;
  return span;
}

export function renderPreviewIcons() {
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

export function addIcon(name) {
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

export function removeIcon(name) {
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

export function renderIconResults(names, query) {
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
let iconSearchSequence = 0;

export function scheduleIconSearch(delay = 160) {
  if (iconSearchTimer !== null) clearTimeout(iconSearchTimer);
  iconSearchTimer = window.setTimeout(() => {
    iconSearchTimer = null;
    performIconSearch();
  }, delay);
}

export function cancelIconSearch() {
  if (iconSearchTimer !== null) {
    clearTimeout(iconSearchTimer);
    iconSearchTimer = null;
  }
  iconSearchSequence += 1;
}

export function refreshIconResults() {
  if (lastIconResults.names !== null) renderIconResults(lastIconResults.names, lastIconResults.query);
}

export async function performIconSearch() {
  if (iconSearchTimer !== null) {
    clearTimeout(iconSearchTimer);
    iconSearchTimer = null;
  }
  const input = $("icon-search");
  const query = input ? input.value.trim() : "";
  const seq = ++iconSearchSequence;
  try {
    const data = await requestJson(`/api/icons?query=${encodeURIComponent(query)}&limit=24`);
    if (seq !== iconSearchSequence) return;
    renderIconResults(data.icons || [], query);
  } catch (error) {
    if (seq === iconSearchSequence) {
      setStatus("status.iconSearchFailed", { message: error }, true);
    }
  }
}

export function renderCustomText() {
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

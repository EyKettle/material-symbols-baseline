import { state } from "./state.js";
import { $ } from "./utils.js";

let overlayFrame = null;
let overlaySignature = "";
let observerResize = null;
let observerMutation = null;
let pollTimer = null;
let observeOverlayTargets = null;
let globalListenersAttached = false;
let handleWindowResize = null;
let handleVisibilityChange = null;

export function updateOverlayToggles() {
  const lineInput = $("show-line-boxes");
  const iconInput = $("show-icon-boxes");
  const baseInput = $("show-baselines");
  if (lineInput) lineInput.checked = state.sandbox.showLineBoxes;
  if (iconInput) iconInput.checked = state.sandbox.showIconBoxes;
  if (baseInput) baseInput.checked = state.sandbox.showBaselines;
}

export function measureOverlayGeometry(stage = $("sandbox-stage"), samples = $("sandbox-samples")) {
  if (!stage || !samples) return null;
  const stageRect = stage.getBoundingClientRect();
  const originLeft = stageRect.left + stage.clientLeft;
  const originTop = stageRect.top + stage.clientTop;
  const parts = [];
  const targets = [];
  const pushRect = (prefix, rect) => {
    parts.push(
      `${prefix}:${Math.round((rect.left - originLeft) * 2)},${Math.round((rect.top - originTop) * 2)},${Math.round(
        rect.width * 2,
      )},${Math.round(rect.height * 2)}`,
    );
  };
  for (const target of samples.querySelectorAll("[data-overlay-target]")) {
    const targetRect = target.getBoundingClientRect();
    const probe = target.querySelector(".baseline-probe");
    const probeRect = probe ? probe.getBoundingClientRect() : null;
    targets.push({ targetRect, probeRect });
    pushRect("t", targetRect);
    if (probeRect) {
      parts.push(`p:${Math.round((probeRect.bottom - originTop) * 2)}`);
    }
  }
  const icons = [];
  for (const icon of samples.querySelectorAll(".icon")) {
    const rect = icon.getBoundingClientRect();
    icons.push(rect);
    pushRect("i", rect);
  }
  return {
    originLeft,
    originTop,
    signature: parts.join("|"),
    targets,
    icons,
  };
}

export function computeOverlaySignature() {
  const geometry = measureOverlayGeometry();
  return geometry ? geometry.signature : "";
}

export function redrawOverlay() {
  overlayFrame = null;
  const stage = $("sandbox-stage");
  const overlay = $("sandbox-overlay");
  const samples = $("sandbox-samples");
  if (!stage || !overlay || !samples) return;
  const geometry = measureOverlayGeometry(stage, samples);
  if (!geometry) return;
  overlaySignature = geometry.signature;
  const { originLeft, originTop, targets, icons } = geometry;
  const showLines = state.sandbox.showLineBoxes;
  const showIcons = state.sandbox.showIconBoxes;
  const showBaselines = state.sandbox.showBaselines;
  if (!showLines && !showIcons && !showBaselines) {
    overlay.replaceChildren();
    return;
  }
  const fragment = document.createDocumentFragment();
  const appendBox = (className, rect) => {
    const box = document.createElement("div");
    box.className = `ov-box ${className}`;
    box.style.left = `${rect.left - originLeft}px`;
    box.style.top = `${rect.top - originTop}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    fragment.append(box);
  };
  if (showLines) {
    for (const { targetRect } of targets) {
      if (targetRect.width > 0 && targetRect.height > 0) appendBox("ov-line-box", targetRect);
    }
  }
  if (showBaselines) {
    for (const { targetRect, probeRect } of targets) {
      if (!probeRect || (probeRect.height > 0 && probeRect.width > 0)) continue;
      const line = document.createElement("div");
      line.className = "ov-baseline";
      line.style.left = `${targetRect.left - originLeft}px`;
      line.style.top = `${probeRect.bottom - originTop - 1}px`;
      line.style.width = `${Math.max(targetRect.width, 1)}px`;
      fragment.append(line);
    }
  }
  if (showIcons) {
    for (const rect of icons) {
      if (rect.width > 0 && rect.height > 0) appendBox("ov-icon-box", rect);
    }
  }
  overlay.replaceChildren(fragment);
}

export function scheduleOverlay() {
  if (overlayFrame !== null) return;
  overlayFrame = requestAnimationFrame(redrawOverlay);
}

export function setupOverlayObservers() {
  const samples = $("sandbox-samples");
  if (!samples) return;
  const stage = $("sandbox-stage");
  if ("ResizeObserver" in window) {
    if (observerResize) observerResize.disconnect();
    observerResize = new ResizeObserver(() => scheduleOverlay());
    observeOverlayTargets = () => {
      observerResize.disconnect();
      observerResize.observe(samples);
      if (stage) observerResize.observe(stage);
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
  if (!globalListenersAttached) {
    handleWindowResize = () => scheduleOverlay();
    handleVisibilityChange = () => {
      if (document.visibilityState === "visible") scheduleOverlay();
    };
    window.addEventListener("resize", handleWindowResize);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    globalListenersAttached = true;
  }
  if (pollTimer === null) {
    pollTimer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (!state.sandbox.showLineBoxes && !state.sandbox.showIconBoxes && !state.sandbox.showBaselines) return;
      const signature = computeOverlaySignature();
      if (signature !== overlaySignature) scheduleOverlay();
    }, 250);
  }
  scheduleOverlay();
}

export function disposeOverlayObservers() {
  if (overlayFrame !== null) {
    cancelAnimationFrame(overlayFrame);
    overlayFrame = null;
  }
  if (observerResize) {
    observerResize.disconnect();
    observerResize = null;
  }
  if (observerMutation) {
    observerMutation.disconnect();
    observerMutation = null;
  }
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (globalListenersAttached) {
    if (handleWindowResize) window.removeEventListener("resize", handleWindowResize);
    if (handleVisibilityChange) document.removeEventListener("visibilitychange", handleVisibilityChange);
    globalListenersAttached = false;
    handleWindowResize = null;
    handleVisibilityChange = null;
  }
  observeOverlayTargets = null;
}

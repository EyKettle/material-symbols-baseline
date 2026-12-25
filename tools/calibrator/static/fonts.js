import { AXIS_CSS, AXIS_NAMES, MAX_REFERENCE_FACES, MAX_UPLOADED_BUFFER_BYTES, MAX_UPLOADED_FONTS } from "./constants.js";
import { state } from "./state.js";
import { $, findFontDescriptor, fontAlias, responseError } from "./utils.js";
import { setStatus } from "./feedback.js";
import { markChanged } from "./session.js";
import { scheduleOverlay } from "./overlay.js";
import { t } from "./i18n.js";

function trimUploadedBuffers(keepId = null) {
  const totalBytes = () => {
    let total = 0;
    for (const buffer of state.uploadedBuffers.values()) total += buffer?.byteLength || 0;
    return total;
  };
  while (state.uploadedBuffers.size > 1 && totalBytes() > MAX_UPLOADED_BUFFER_BYTES) {
    const oldest = state.uploadedBuffers.keys().next().value;
    if (oldest === keepId) break;
    state.uploadedBuffers.delete(oldest);
  }
}

export function rememberUploadBuffer(fontId, buffer) {
  if (!fontId || !buffer) return;
  if (buffer.byteLength > MAX_UPLOADED_BUFFER_BYTES) return;
  state.uploadedBuffers.delete(fontId);
  state.uploadedBuffers.set(fontId, buffer);
  trimUploadedBuffers(fontId);
}

function trimReferenceFaces(keepId = null) {
  while (state.referenceFaces.size > MAX_REFERENCE_FACES) {
    const oldest = state.referenceFaces.keys().next().value;
    if (oldest === keepId) break;
    const entry = state.referenceFaces.get(oldest);
    if (entry?.face) document.fonts.delete(entry.face);
    state.referenceFaces.delete(oldest);
    state.uploadedBuffers.delete(oldest);
  }
}

export function forgetReferenceFont(fontId) {
  const entry = state.referenceFaces.get(fontId);
  if (entry?.face) document.fonts.delete(entry.face);
  state.referenceFaces.delete(fontId);
  state.uploadedBuffers.delete(fontId);
}

function trimUploads() {
  while (state.uploads.length > MAX_UPLOADED_FONTS) {
    const oldest = state.uploads.shift();
    if (!oldest) break;
    for (const list of [state.meta?.fonts?.latin || [], state.meta?.fonts?.cjk || []]) {
      const index = list.findIndex((item) => item.id === oldest.id);
      if (index >= 0) list.splice(index, 1);
    }
    forgetReferenceFont(oldest.id);
    if (state.sandbox.latinFontId === oldest.id) state.sandbox.latinFontId = null;
    if (state.sandbox.chineseFontId === oldest.id) state.sandbox.chineseFontId = null;
  }
}

export function updateSandboxStyles() {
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

export async function ensureReferenceFace(fontId) {
  if (!fontId) return;
  const descriptor = findFontDescriptor(fontId);
  if (!descriptor) return;
  const existing = state.referenceFaces.get(fontId);
  if (existing && existing.loaded) return;
  if (descriptor.source !== "upload") return;
  if (existing?.face) document.fonts.delete(existing.face);
  state.referenceFaces.delete(fontId);
  const alias = fontAlias(fontId);
  try {
    let bytes = state.uploadedBuffers.get(fontId);
    if (!bytes) {
      const response = await fetch(`/api/fonts/file?id=${encodeURIComponent(fontId)}`);
      if (!response.ok) throw await responseError(response);
      bytes = await response.arrayBuffer();
      rememberUploadBuffer(fontId, bytes);
    }
    const face = new FontFace(alias, bytes, { display: "swap" });
    await face.load();
    document.fonts.add(face);
    state.referenceFaces.set(fontId, { loaded: true, face });
    trimReferenceFaces(fontId);
    updateSandboxStyles();
    scheduleOverlay();
  } catch (error) {
    state.referenceFaces.set(fontId, { loaded: false, error: error.message });
    trimReferenceFaces(fontId);
    setStatus("status.referenceFaceFailed", { message: error }, true);
  }
}

export async function selectReferenceFont(language, fontId) {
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

export function populateFontSelect(select, fonts, currentId) {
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

export function syncFontSelects() {
  const latinSelect = $("latin-font");
  const chineseSelect = $("chinese-font");
  const latin = state.meta.fonts.latin || [];
  const cjk = state.meta.fonts.cjk || [];
  state.sandbox.latinFontId = populateFontSelect(latinSelect, latin, state.sandbox.latinFontId);
  state.sandbox.chineseFontId = populateFontSelect(chineseSelect, cjk, state.sandbox.chineseFontId);
}

export async function handleUploadFont() {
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
    if (!isCollection) rememberUploadBuffer(descriptor.id, buffer);
    trimUploads();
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

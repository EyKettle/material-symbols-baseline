import { SVG_NS } from "./constants.js";
import { state } from "./state.js";

export const $ = (id) => document.getElementById(id);

export function formatNumber(value, digits = 4) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  const fixed = number.toFixed(digits);
  return fixed.replace(/\.?0+$/, "") || "0";
}

export function formatSigned(value, digits = 4) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  const rounded = number.toFixed(digits);
  const text = rounded.replace(/\.?0+$/, "") || "0";
  return number > 0 ? `+${text}` : text;
}

export async function responseError(response) {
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

export async function requestJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw await responseError(response);
  return response.json();
}

export function svgEl(tag, attributes = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

export function findFontDescriptor(fontId) {
  if (!fontId) return null;
  const lists = [state.meta?.fonts?.latin || [], state.meta?.fonts?.cjk || [], state.uploads];
  for (const list of lists) {
    const match = list.find((item) => item.id === fontId);
    if (match) return match;
  }
  return null;
}

export function fontAlias(fontId) {
  return `MSBRef_${String(fontId).replace(/[^a-zA-Z0-9_]/g, "_")}`;
}

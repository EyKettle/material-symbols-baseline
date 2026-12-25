import { t } from "./i18n.js";
import { $ } from "./utils.js";

let statusState = { key: "status.loadingMeta", vars: {}, isError: false };
const fieldErrors = new Map();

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

export function renderStatus() {
  const status = $("global-status");
  if (!status) return;
  status.textContent = t(statusState.key, resolveTranslationVars(statusState.vars));
  status.classList.toggle("is-error", statusState.isError);
}

export function setStatus(key, vars = {}, isError = false) {
  statusState = { key, vars, isError };
  renderStatus();
}

export function userError(key, vars = {}) {
  const error = new Error(t(key, vars));
  error.i18nKey = key;
  error.i18nVars = vars;
  return error;
}

export function setFieldError(element, key, vars = {}) {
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

export function clearFieldError(element) {
  if (!element) return;
  fieldErrors.delete(element);
  element.setCustomValidity("");
}

export function refreshFieldErrors() {
  for (const [element, entry] of fieldErrors) {
    element.setCustomValidity(t(entry.key, resolveTranslationVars(entry.vars)));
  }
}

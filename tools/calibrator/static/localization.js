import { isSupportedLanguage, languageFromTag, t } from "./i18n.js";

export function applyStaticTranslations() {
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

export function syncLanguageControl(language) {
  for (const radio of document.querySelectorAll('input[name="ui-lang"]')) {
    radio.checked = radio.value === language;
  }
}

export function detectInitialLanguage() {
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

export function persistLanguage(language) {
  try {
    window.localStorage.setItem("msb-calibrator-lang", language);
  } catch {
    // Storage may be unavailable (disabled or private mode).
  }
}

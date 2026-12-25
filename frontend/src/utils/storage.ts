import type { ApiSettings, BilingualPrefs, ReadingTheme, ThemePrefs } from '../types/paper';

const API_SETTINGS_KEY = 'paperlens_api_settings_v1';
const SPOTLIGHT_RADIUS_KEY = 'paperlens_spotlight_radius_v1';
const SERVER_MODEL_KEY = 'paperlens_server_model_v1';
const SERVER_GLOSS_KEY = 'paperlens_use_server_gloss_v1';
const BILINGUAL_PREFS_KEY = 'paperlens_bilingual_prefs_v1';
const THEME_PREFS_KEY = 'paperlens_theme_prefs_v1';

export const DEFAULT_API_SETTINGS: ApiSettings = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  rememberInBrowser: false,
  useApiForGloss: false,
};

export function loadApiSettings(): ApiSettings {
  try {
    const raw = window.localStorage.getItem(API_SETTINGS_KEY);
    if (!raw) {
      return { ...DEFAULT_API_SETTINGS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_API_SETTINGS };
    }
    const rec = parsed as Record<string, unknown>;
    return {
      baseUrl: typeof rec.baseUrl === 'string' && rec.baseUrl.trim() ? rec.baseUrl : DEFAULT_API_SETTINGS.baseUrl,
      apiKey: '',
      model: typeof rec.model === 'string' && rec.model.trim() ? rec.model : DEFAULT_API_SETTINGS.model,
      rememberInBrowser: rec.rememberInBrowser === true,
      useApiForGloss: rec.useApiForGloss === true,
    };
  } catch {
    return { ...DEFAULT_API_SETTINGS };
  }
}

export function persistApiSettings(settings: ApiSettings): void {
  try {
    if (!settings.rememberInBrowser) {
      window.localStorage.removeItem(API_SETTINGS_KEY);
      return;
    }
    const { baseUrl, model, rememberInBrowser, useApiForGloss } = settings;
    window.localStorage.setItem(API_SETTINGS_KEY, JSON.stringify({ baseUrl, model, rememberInBrowser, useApiForGloss }));
  } catch {
    // Ignore storage quota / private mode failures cleanly
  }
}

export const MIN_SPOTLIGHT_RADIUS = 8;
export const MAX_SPOTLIGHT_RADIUS = 260;
export const DEFAULT_SPOTLIGHT_RADIUS = 60;

export function loadSpotlightRadius(): number {
  try {
    const raw = window.localStorage.getItem(SPOTLIGHT_RADIUS_KEY);
    if (!raw) {
      return DEFAULT_SPOTLIGHT_RADIUS;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      return DEFAULT_SPOTLIGHT_RADIUS;
    }
    return Math.min(MAX_SPOTLIGHT_RADIUS, Math.max(MIN_SPOTLIGHT_RADIUS, Math.round(parsed)));
  } catch {
    return DEFAULT_SPOTLIGHT_RADIUS;
  }
}

export function persistSpotlightRadius(radius: number): void {
  try {
    window.localStorage.setItem(SPOTLIGHT_RADIUS_KEY, String(radius));
  } catch {
    // Ignore storage failures
  }
}

export function loadSelectedServerModel(): string {
  try {
    return window.localStorage.getItem(SERVER_MODEL_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

export function persistSelectedServerModel(model: string): void {
  try {
    if (model.trim()) {
      window.localStorage.setItem(SERVER_MODEL_KEY, model.trim());
    } else {
      window.localStorage.removeItem(SERVER_MODEL_KEY);
    }
  } catch {
    // Ignore storage failures
  }
}

export function loadUseServerApiForGloss(): boolean {
  try {
    return window.localStorage.getItem(SERVER_GLOSS_KEY) === 'true';
  } catch {
    return false;
  }
}

export function persistUseServerApiForGloss(enabled: boolean): void {
  try {
    window.localStorage.setItem(SERVER_GLOSS_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage failures
  }
}

export const MIN_ZH_FONT_SIZE = 13;
export const MAX_ZH_FONT_SIZE = 22;

export const DEFAULT_BILINGUAL_PREFS: BilingualPrefs = {
  layout: 'pdf_split',
  granularity: 'paragraph',
  zhFlowMode: 'prose',
  swapSides: false,
  syncScroll: true,
  splitRatio: 0.5,
  cropMargins: true,
  zhFontSize: 15,
};

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return DEFAULT_BILINGUAL_PREFS.splitRatio;
  }
  return Math.max(0.28, Math.min(0.72, Number(ratio.toFixed(3))));
}

export function clampZhFontSize(size: number): number {
  if (!Number.isFinite(size)) {
    return DEFAULT_BILINGUAL_PREFS.zhFontSize;
  }
  return Math.max(MIN_ZH_FONT_SIZE, Math.min(MAX_ZH_FONT_SIZE, Math.round(size)));
}

export function loadBilingualPrefs(): BilingualPrefs {
  try {
    const raw = window.localStorage.getItem(BILINGUAL_PREFS_KEY);
    if (!raw) {
      return { ...DEFAULT_BILINGUAL_PREFS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_BILINGUAL_PREFS };
    }
    const rec = parsed as Record<string, unknown>;
    const layout =
      rec.layout === 'pdf_split' || rec.layout === 'row_aligned' || rec.layout === 'dual_pdf'
        ? rec.layout
        : DEFAULT_BILINGUAL_PREFS.layout;
    const granularity =
      rec.granularity === 'paragraph' || rec.granularity === 'sentence'
        ? rec.granularity
        : DEFAULT_BILINGUAL_PREFS.granularity;
    const zhFlowMode =
      rec.zhFlowMode === 'prose' || rec.zhFlowMode === 'sentence'
        ? rec.zhFlowMode
        : DEFAULT_BILINGUAL_PREFS.zhFlowMode;
    return {
      layout,
      granularity,
      zhFlowMode,
      swapSides: rec.swapSides === true,
      syncScroll: rec.syncScroll !== false,
      splitRatio:
        typeof rec.splitRatio === 'number'
          ? clampSplitRatio(rec.splitRatio)
          : DEFAULT_BILINGUAL_PREFS.splitRatio,
      cropMargins: rec.cropMargins !== false,
      zhFontSize:
        typeof rec.zhFontSize === 'number'
          ? clampZhFontSize(rec.zhFontSize)
          : DEFAULT_BILINGUAL_PREFS.zhFontSize,
    };
  } catch {
    return { ...DEFAULT_BILINGUAL_PREFS };
  }
}

export function persistBilingualPrefs(prefs: BilingualPrefs): void {
  try {
    window.localStorage.setItem(
      BILINGUAL_PREFS_KEY,
      JSON.stringify({
        layout: prefs.layout,
        granularity: prefs.granularity,
        zhFlowMode: prefs.zhFlowMode,
        swapSides: prefs.swapSides,
        syncScroll: prefs.syncScroll,
        splitRatio: clampSplitRatio(prefs.splitRatio),
        cropMargins: prefs.cropMargins,
        zhFontSize: clampZhFontSize(prefs.zhFontSize),
      }),
    );
  } catch {
    // Ignore storage failures
  }
}

export const DEFAULT_THEME_PREFS: ThemePrefs = {
  theme: 'paper',
  darkPdfInvert: true,
};

function isReadingTheme(value: unknown): value is ReadingTheme {
  return value === 'paper' || value === 'warm' || value === 'dark';
}

export function loadThemePrefs(): ThemePrefs {
  try {
    const raw = window.localStorage.getItem(THEME_PREFS_KEY);
    if (!raw) {
      return { ...DEFAULT_THEME_PREFS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_THEME_PREFS };
    }
    const rec = parsed as Record<string, unknown>;
    return {
      theme: isReadingTheme(rec.theme) ? rec.theme : DEFAULT_THEME_PREFS.theme,
      darkPdfInvert: rec.darkPdfInvert !== false,
    };
  } catch {
    return { ...DEFAULT_THEME_PREFS };
  }
}

export function persistThemePrefs(prefs: ThemePrefs): void {
  try {
    window.localStorage.setItem(
      THEME_PREFS_KEY,
      JSON.stringify({
        theme: isReadingTheme(prefs.theme) ? prefs.theme : DEFAULT_THEME_PREFS.theme,
        darkPdfInvert: prefs.darkPdfInvert,
      }),
    );
  } catch {
    // Ignore storage failures
  }
}

import { create } from "zustand";
import type { KubeconfigProfile } from "../types/k8s";
import {
  DEFAULT_LOG_BACKGROUND,
  LOG_THEME_OPTIONS,
  normalizeLogBackground,
  type LogThemeMode,
} from "../utils/logCanvasTheme";

export type ThemeMode = "system" | "light" | "dark";
export type LanguageMode = "system" | "zh-CN" | "en";
type LogFontPreset = "system" | "custom";
export type SettingsTab = "general" | "log_style" | "clusters" | "about";
export type ClusterDialogMode =
  | { kind: "add"; initialImport?: "system" | "file" }
  | { kind: "edit"; profile: KubeconfigProfile }
  | null;

export interface PersistedSettings {
  themeMode: ThemeMode;
  language: LanguageMode;
  autoOpenLastCluster: boolean;
  autoCheckUpdates: boolean;
  ignoredUpdateVersion: string | null;
  uiFontFamily: string;
  logFontPreset: LogFontPreset;
  logCustomFont: string;
  logFontSize: number;
  logLineHeight: number;
  logTheme: LogThemeMode;
  logBackground: string;
  logShowLineNumbers: boolean;
  logShowTimestamp: boolean;
}

const STORAGE_KEY = "podecho.settings.v1";
const LEGACY_LOG_FONTS = new Map([
  ["fira", "Fira Code"],
  ["jetbrains", "JetBrains Mono"],
  ["menlo", "Menlo"],
]);
const SYSTEM_LOG_FONT_STACK =
  'ui-monospace, "SF Mono", Menlo, Monaco, SFMono-Regular, monospace';

const DEFAULT_SETTINGS: PersistedSettings = {
  themeMode: "system",
  language: "system",
  autoOpenLastCluster: false,
  autoCheckUpdates: true,
  ignoredUpdateVersion: null,
  uiFontFamily: "",
  logFontPreset: "system",
  logCustomFont: "",
  logFontSize: 12,
  logLineHeight: 1.75,
  logTheme: "follow",
  logBackground: DEFAULT_LOG_BACKGROUND,
  logShowLineNumbers: true,
  logShowTimestamp: true,
};

function clampFontSize(val: number): number {
  return Math.min(18, Math.max(10, Math.round(val)));
}

function clampLineHeight(val: number): number {
  return Math.min(2.2, Math.max(1.35, Math.round(val * 20) / 20));
}

function loadSettings(): PersistedSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<
      Omit<PersistedSettings, "logFontPreset">
    > & { logFontPreset?: string };
    const legacyFont = LEGACY_LOG_FONTS.get(parsed.logFontPreset ?? "");
    return {
      themeMode:
        parsed.themeMode === "light" ||
        parsed.themeMode === "dark" ||
        parsed.themeMode === "system"
          ? parsed.themeMode
          : DEFAULT_SETTINGS.themeMode,
      language:
        parsed.language === "zh-CN" ||
        parsed.language === "en" ||
        parsed.language === "system"
          ? parsed.language
          : DEFAULT_SETTINGS.language,
      autoOpenLastCluster:
        typeof parsed.autoOpenLastCluster === "boolean"
          ? parsed.autoOpenLastCluster
          : DEFAULT_SETTINGS.autoOpenLastCluster,
      autoCheckUpdates:
        typeof parsed.autoCheckUpdates === "boolean"
          ? parsed.autoCheckUpdates
          : DEFAULT_SETTINGS.autoCheckUpdates,
      ignoredUpdateVersion:
        typeof parsed.ignoredUpdateVersion === "string"
          ? parsed.ignoredUpdateVersion
          : DEFAULT_SETTINGS.ignoredUpdateVersion,
      uiFontFamily:
        typeof parsed.uiFontFamily === "string"
          ? parsed.uiFontFamily.trim()
          : DEFAULT_SETTINGS.uiFontFamily,
      logFontPreset:
        legacyFont || parsed.logFontPreset === "custom" ? "custom" : "system",
      logCustomFont:
        legacyFont ??
        (typeof parsed.logCustomFont === "string" ? parsed.logCustomFont : ""),
      logFontSize:
        typeof parsed.logFontSize === "number"
          ? clampFontSize(parsed.logFontSize)
          : DEFAULT_SETTINGS.logFontSize,
      logLineHeight:
        typeof parsed.logLineHeight === "number"
          ? clampLineHeight(parsed.logLineHeight)
          : DEFAULT_SETTINGS.logLineHeight,
      logTheme:
        LOG_THEME_OPTIONS.find((option) => option === parsed.logTheme) ??
        DEFAULT_SETTINGS.logTheme,
      logBackground: normalizeLogBackground(parsed.logBackground) ?? DEFAULT_LOG_BACKGROUND,
      logShowLineNumbers:
        typeof parsed.logShowLineNumbers === "boolean"
          ? parsed.logShowLineNumbers
          : DEFAULT_SETTINGS.logShowLineNumbers,
      logShowTimestamp:
        typeof parsed.logShowTimestamp === "boolean"
          ? parsed.logShowTimestamp
          : DEFAULT_SETTINGS.logShowTimestamp,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(s: PersistedSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // ignore storage quota errors
  }
}

export function resolveLogFontStack(
  preset: LogFontPreset,
  customFont: string,
): string {
  return resolveFontStack(preset === "custom" ? customFont : "", SYSTEM_LOG_FONT_STACK);
}

function resolveFontStack(family: string, fallback: string): string {
  const name = family.trim().replace(/["\\]/g, "\\$&");
  return name ? `"${name}", ${fallback}` : fallback;
}

export function resolveUiFontStack(family: string): string {
  return resolveFontStack(family, "var(--system-interface-font-family)");
}

export function applyUiFontFamily(family: string) {
  document.documentElement.style.setProperty(
    "--interface-font-family",
    resolveUiFontStack(family),
  );
}

export function applyThemeMode(mode: ThemeMode) {
  const root = document.documentElement;
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolvedDark = mode === "dark" || (mode === "system" && prefersDark);

  root.style.colorScheme = mode === "system" ? "light dark" : mode;
  root.dataset.theme = resolvedDark ? "dark" : "light";
  root.classList.toggle("dark", resolvedDark);
}

interface SettingsStoreState extends PersistedSettings {
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  clusterDialog: ClusterDialogMode;

  setThemeMode: (mode: ThemeMode) => void;
  setLanguage: (lang: LanguageMode) => void;
  setAutoOpenLastCluster: (autoOpen: boolean) => void;
  setAutoCheckUpdates: (enabled: boolean) => void;
  setIgnoredUpdateVersion: (version: string | null) => void;
  setUiFontFamily: (family: string) => void;
  setLogFontFamily: (family: string) => void;
  setLogFontSize: (size: number) => void;
  setLogLineHeight: (lh: number) => void;
  setLogTheme: (theme: LogThemeMode) => void;
  setLogBackground: (color: string) => void;
  setLogShowLineNumbers: (show: boolean) => void;
  setLogShowTimestamp: (show: boolean) => void;
  resetLogStyle: () => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  openClusterDialog: (mode: Exclude<ClusterDialogMode, null>) => void;
  closeClusterDialog: () => void;
}

const initial = loadSettings();

function persistSnapshot(state: PersistedSettings) {
  saveSettings({
    themeMode: state.themeMode,
    language: state.language,
    autoOpenLastCluster: state.autoOpenLastCluster,
    autoCheckUpdates: state.autoCheckUpdates,
    ignoredUpdateVersion: state.ignoredUpdateVersion,
    uiFontFamily: state.uiFontFamily,
    logFontPreset: state.logFontPreset,
    logCustomFont: state.logCustomFont,
    logFontSize: state.logFontSize,
    logLineHeight: state.logLineHeight,
    logTheme: state.logTheme,
    logBackground: state.logBackground,
    logShowLineNumbers: state.logShowLineNumbers,
    logShowTimestamp: state.logShowTimestamp,
  });
}

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  ...initial,
  settingsOpen: false,
  settingsTab: "general",
  clusterDialog: null,

  setThemeMode: (themeMode) => {
    set({ themeMode });
    persistSnapshot(get());
  },
  setLanguage: (language) => {
    set({ language });
    persistSnapshot(get());
  },
  setAutoOpenLastCluster: (autoOpenLastCluster) => {
    set({ autoOpenLastCluster });
    persistSnapshot(get());
  },
  setAutoCheckUpdates: (autoCheckUpdates) => {
    set({ autoCheckUpdates });
    persistSnapshot(get());
  },
  setIgnoredUpdateVersion: (ignoredUpdateVersion) => {
    set({ ignoredUpdateVersion });
    persistSnapshot(get());
  },
  setUiFontFamily: (uiFontFamily) => {
    set({ uiFontFamily });
    persistSnapshot(get());
  },
  setLogFontFamily: (logCustomFont) => {
    set({ logFontPreset: logCustomFont ? "custom" : "system", logCustomFont });
    persistSnapshot(get());
  },
  setLogFontSize: (size) => {
    set({ logFontSize: clampFontSize(size) });
    persistSnapshot(get());
  },
  setLogLineHeight: (lh) => {
    set({ logLineHeight: clampLineHeight(lh) });
    persistSnapshot(get());
  },
  setLogTheme: (logTheme) => {
    set({ logTheme });
    persistSnapshot(get());
  },
  setLogBackground: (color) => {
    const logBackground = normalizeLogBackground(color);
    if (logBackground === null || logBackground === get().logBackground) return;
    set({ logBackground });
    persistSnapshot(get());
  },
  setLogShowLineNumbers: (logShowLineNumbers) => {
    set({ logShowLineNumbers });
    persistSnapshot(get());
  },
  setLogShowTimestamp: (logShowTimestamp) => {
    set({ logShowTimestamp });
    persistSnapshot(get());
  },
  resetLogStyle: () => {
    set({
      logFontPreset: DEFAULT_SETTINGS.logFontPreset,
      logCustomFont: DEFAULT_SETTINGS.logCustomFont,
      logFontSize: DEFAULT_SETTINGS.logFontSize,
      logLineHeight: DEFAULT_SETTINGS.logLineHeight,
      logTheme: DEFAULT_SETTINGS.logTheme,
      logBackground: DEFAULT_SETTINGS.logBackground,
      logShowLineNumbers: DEFAULT_SETTINGS.logShowLineNumbers,
      logShowTimestamp: DEFAULT_SETTINGS.logShowTimestamp,
    });
    persistSnapshot(get());
  },
  openSettings: (tab) =>
    set((s) => ({
      settingsOpen: true,
      settingsTab: tab ?? s.settingsTab,
    })),
  closeSettings: () => set({ settingsOpen: false }),
  openClusterDialog: (clusterDialog) => set({ clusterDialog }),
  closeClusterDialog: () => set({ clusterDialog: null }),
}));

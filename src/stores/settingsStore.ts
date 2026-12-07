import { create } from "zustand";
import type { KubeconfigProfile } from "../types/k8s";

export type ThemeMode = "system" | "light" | "dark";
export type LanguageMode = "system" | "zh-CN" | "en";
export type LogThemeMode = "follow" | "dark" | "light";
export type LogFontPreset =
  | "system"
  | "sf-mono"
  | "jetbrains"
  | "fira"
  | "menlo"
  | "custom";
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
  logFontPreset: LogFontPreset;
  logCustomFont: string;
  logFontSize: number;
  logLineHeight: number;
  logTheme: LogThemeMode;
  logShowLineNumbers: boolean;
  logShowTimestamp: boolean;
}

const STORAGE_KEY = "podecho.settings.v1";

const DEFAULT_SETTINGS: PersistedSettings = {
  themeMode: "system",
  language: "system",
  autoOpenLastCluster: false,
  autoCheckUpdates: true,
  ignoredUpdateVersion: null,
  logFontPreset: "system",
  logCustomFont: "",
  logFontSize: 12,
  logLineHeight: 1.75,
  logTheme: "follow",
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
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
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
      logFontPreset:
        parsed.logFontPreset === "system" ||
        parsed.logFontPreset === "sf-mono" ||
        parsed.logFontPreset === "jetbrains" ||
        parsed.logFontPreset === "fira" ||
        parsed.logFontPreset === "menlo" ||
        parsed.logFontPreset === "custom"
          ? parsed.logFontPreset
          : DEFAULT_SETTINGS.logFontPreset,
      logCustomFont:
        typeof parsed.logCustomFont === "string" ? parsed.logCustomFont : "",
      logFontSize:
        typeof parsed.logFontSize === "number"
          ? clampFontSize(parsed.logFontSize)
          : DEFAULT_SETTINGS.logFontSize,
      logLineHeight:
        typeof parsed.logLineHeight === "number"
          ? clampLineHeight(parsed.logLineHeight)
          : DEFAULT_SETTINGS.logLineHeight,
      logTheme:
        parsed.logTheme === "follow" ||
        parsed.logTheme === "dark" ||
        parsed.logTheme === "light"
          ? parsed.logTheme
          : DEFAULT_SETTINGS.logTheme,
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
  switch (preset) {
    case "sf-mono":
      return '"SF Mono", ui-monospace, Menlo, monospace';
    case "jetbrains":
      return '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace';
    case "fira":
      return '"Fira Code", ui-monospace, "SF Mono", Menlo, monospace';
    case "menlo":
      return 'Menlo, Monaco, ui-monospace, monospace';
    case "custom": {
      const cleaned = customFont.trim();
      return cleaned
        ? `"${cleaned.replace(/"/g, "")}", ui-monospace, "SF Mono", Menlo, monospace`
        : 'ui-monospace, "SF Mono", Menlo, Monaco, monospace';
    }
    case "system":
    default:
      return 'ui-monospace, "SF Mono", Menlo, Monaco, SFMono-Regular, monospace';
  }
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
  setLogFontPreset: (preset: LogFontPreset) => void;
  setLogCustomFont: (font: string) => void;
  setLogFontSize: (size: number) => void;
  setLogLineHeight: (lh: number) => void;
  setLogTheme: (theme: LogThemeMode) => void;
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
    logFontPreset: state.logFontPreset,
    logCustomFont: state.logCustomFont,
    logFontSize: state.logFontSize,
    logLineHeight: state.logLineHeight,
    logTheme: state.logTheme,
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
  setLogFontPreset: (logFontPreset) => {
    set({ logFontPreset });
    persistSnapshot(get());
  },
  setLogCustomFont: (logCustomFont) => {
    set({ logCustomFont });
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

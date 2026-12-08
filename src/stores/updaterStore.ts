/// <reference types="vite/client" />
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import {
  GITHUB_RELEASES_URL,
  cleanupBeforeRelaunch,
  openExternalUrl,
} from "../api/tauri";
import type { MessageKey } from "../i18n";
import { useSettingsStore } from "./settingsStore";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "error";

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
}

interface CheckUpdateOptions {
  silent?: boolean;
  openDialogOnResult?: boolean;
}

export type UpdateErrorKind =
  | "no_manifest"
  | "network"
  | "signature"
  | "permission"
  | "generic";

export function classifyUpdaterError(raw: string): UpdateErrorKind {
  if (/valid release json|404|not found/i.test(raw)) return "no_manifest";
  if (
    /timeout|timed out|dns|network|connection|error sending request|tls|ssl|proxy/i.test(
      raw,
    )
  ) {
    return "network";
  }
  if (/signature|pubkey|public key|minisign|base64/i.test(raw)) {
    return "signature";
  }
  if (/permission|read-only|access is denied|eperm|eacces/i.test(raw)) {
    return "permission";
  }
  return "generic";
}

export function getUpdateErrorMessageKey(
  kind: UpdateErrorKind | null,
): MessageKey {
  switch (kind) {
    case "no_manifest":
      return "update.error.noManifest";
    case "network":
      return "update.error.network";
    case "signature":
      return "update.error.signature";
    case "permission":
      return "update.error.permission";
    default:
      return "update.error.generic";
  }
}

interface UpdaterStoreState {
  currentVersion: string;
  status: UpdateStatus;
  dialogOpen: boolean;
  toastDismissed: boolean;
  updateInfo: UpdateInfo | null;
  downloadedBytes: number;
  totalBytes: number | null;
  errorKind: UpdateErrorKind | null;
  errorMessage: string | null;
  lastCheckedAt: number | null;

  initAppVersion: () => Promise<void>;
  checkForUpdates: (options?: CheckUpdateOptions) => Promise<void>;
  downloadUpdate: () => Promise<void>;
  retryUpdate: () => Promise<void>;
  installAndRelaunch: () => Promise<void>;
  ignoreCurrentUpdate: () => void;
  dismissToast: () => void;
  openDialog: () => void;
  closeDialog: () => void;
  openReleasesPage: () => Promise<void>;
}

let activeUpdate: Update | null = null;

async function releaseActiveUpdate() {
  if (!activeUpdate) return;
  const handle = activeUpdate;
  activeUpdate = null;
  await handle.close().catch(() => {});
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export const useUpdaterStore = create<UpdaterStoreState>((set, get) => ({
  currentVersion: "",
  status: "idle",
  dialogOpen: false,
  toastDismissed: false,
  updateInfo: null,
  downloadedBytes: 0,
  totalBytes: null,
  errorKind: null,
  errorMessage: null,
  lastCheckedAt: null,

  initAppVersion: async () => {
    try {
      const version = await getVersion();
      set({ currentVersion: version });
    } catch {
      // Ignore outside Tauri runtime
    }
  },

  checkForUpdates: async (options) => {
    const silent = options?.silent ?? false;
    const openDialogOnResult = !silent && (options?.openDialogOnResult ?? true);
    const currentStatus = get().status;

    if (
      currentStatus === "checking" ||
      currentStatus === "downloading" ||
      currentStatus === "downloaded" ||
      currentStatus === "installing"
    ) {
      if (openDialogOnResult) {
        set({ dialogOpen: true });
      }
      return;
    }

    if (silent && import.meta.env.DEV) {
      return;
    }

    set({
      status: "checking",
      errorKind: null,
      errorMessage: null,
      downloadedBytes: 0,
      totalBytes: null,
      ...(openDialogOnResult ? { dialogOpen: true } : {}),
    });

    try {
      await releaseActiveUpdate();
      const update = await check({ timeout: 15_000 });
      const now = Date.now();

      if (!update) {
        set({
          status: "up_to_date",
          updateInfo: null,
          lastCheckedAt: now,
        });
        return;
      }

      activeUpdate = update;
      const info: UpdateInfo = {
        version: update.version,
        currentVersion: update.currentVersion,
        date: update.date,
        body: update.body,
      };

      const settings = useSettingsStore.getState();
      if (!silent && settings.ignoredUpdateVersion === update.version) {
        settings.setIgnoredUpdateVersion(null);
      }

      const isIgnored = silent && settings.ignoredUpdateVersion === update.version;

      set({
        status: "available",
        updateInfo: info,
        lastCheckedAt: now,
        toastDismissed: isIgnored,
        ...(openDialogOnResult ? { dialogOpen: true } : {}),
      });
    } catch (err) {
      if (silent) {
        set({ status: "idle", errorKind: null, errorMessage: null });
        return;
      }
      const msg = formatErrorMessage(err);
      set({
        status: "error",
        errorKind: classifyUpdaterError(msg),
        errorMessage: msg,
        ...(openDialogOnResult ? { dialogOpen: true } : {}),
      });
    }
  },

  downloadUpdate: async () => {
    const { status } = get();
    if (!activeUpdate || (status !== "available" && status !== "error")) {
      return;
    }

    set({
      status: "downloading",
      downloadedBytes: 0,
      totalBytes: null,
      errorKind: null,
      errorMessage: null,
      toastDismissed: false,
    });

    try {
      await activeUpdate.download((event) => {
        if (event.event === "Started") {
          set({
            totalBytes: event.data.contentLength ?? null,
            downloadedBytes: 0,
          });
        } else if (event.event === "Progress") {
          set((state) => ({
            downloadedBytes: state.downloadedBytes + event.data.chunkLength,
          }));
        }
      });
      set({ status: "downloaded", toastDismissed: false });
    } catch (err) {
      const msg = formatErrorMessage(err);
      set({
        status: "error",
        errorKind: classifyUpdaterError(msg),
        errorMessage: msg,
        dialogOpen: true,
      });
    }
  },

  retryUpdate: async () => {
    if (activeUpdate) {
      await get().downloadUpdate();
      return;
    }
    await get().checkForUpdates({ silent: false, openDialogOnResult: true });
  },

  installAndRelaunch: async () => {
    const { status } = get();
    if (!activeUpdate || status !== "downloaded") {
      return;
    }

    set({ status: "installing", errorKind: null, errorMessage: null });
    try {
      await cleanupBeforeRelaunch();
      await activeUpdate.install();
      await relaunch();
    } catch (err) {
      const msg = formatErrorMessage(err);
      set({
        status: "error",
        errorKind: classifyUpdaterError(msg),
        errorMessage: msg,
      });
    }
  },

  ignoreCurrentUpdate: () => {
    const version = get().updateInfo?.version;
    if (version) {
      useSettingsStore.getState().setIgnoredUpdateVersion(version);
    }
    set({ dialogOpen: false, toastDismissed: true });
  },

  dismissToast: () => set({ toastDismissed: true }),

  openDialog: () => set({ dialogOpen: true }),

  closeDialog: () => {
    if (get().status === "installing") return;
    set({ dialogOpen: false });
  },

  openReleasesPage: async () => {
    const version = get().updateInfo?.version;
    const url = version
      ? `${GITHUB_RELEASES_URL}/tag/v${version.replace(/^v/, "")}`
      : GITHUB_RELEASES_URL;
    await openExternalUrl(url).catch(() => {});
  },
}));

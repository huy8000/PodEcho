import { useState } from "react";
import {
  AlertTriangle,
  FolderOpen,
  FolderSearch,
  RefreshCw,
  Settings,
  Sparkles,
} from "lucide-react";
import { chooseKubectlBinary } from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useSettingsStore } from "../../stores/settingsStore";
import { useUpdaterStore } from "../../stores/updaterStore";
import type { EnvironmentStatus } from "../../types/k8s";
import {
  defaultKubectlPlaceholder,
  isMacOS,
  isWindows,
} from "../../utils/platform";

interface EnvBannerProps {
  status: EnvironmentStatus;
  onSavePath: (path: string | null) => Promise<void>;
}

export function EnvBanner({ status, onSavePath }: EnvBannerProps) {
  const { t } = useI18n();
  const openSettings = useSettingsStore((s) => s.openSettings);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const [customPath, setCustomPath] = useState(status.kubectlPath ?? "");
  const [saving, setSaving] = useState(false);

  if (status.ok) return null;

  const platformHint = isWindows()
    ? t("env.winHint")
    : isMacOS()
      ? t("env.macHint")
      : t("env.linuxHint");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSavePath(customPath.trim() || null);
    } finally {
      setSaving(false);
    }
  };

  const handleBrowse = async () => {
    const picked = await chooseKubectlBinary().catch(() => null);
    if (picked) {
      setCustomPath(picked);
    }
  };

  const handleRecheck = async () => {
    setSaving(true);
    try {
      await onSavePath(customPath.trim() || null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto my-auto w-full max-w-xl rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-sm">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--status-danger)]" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              {t("env.checkFailed")}
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void checkForUpdates({
                    silent: false,
                    openDialogOnResult: true,
                  })
                }
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 text-[11px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Sparkles className="h-3 w-3" />
                {t("settings.about.checkNow")}
              </button>
              <button
                type="button"
                onClick={() => openSettings("general")}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 text-[11px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Settings className="h-3 w-3" />
                {t("settings.title")}
              </button>
            </div>
          </div>

          <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
            {t("env.missingDesc")}
          </p>
          <p className="mt-2 rounded-lg bg-[var(--bg-window)] px-3 py-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            {platformHint}
          </p>

          <form onSubmit={handleSubmit} className="mt-4 flex flex-wrap gap-2">
            <div className="relative min-w-[240px] flex-1">
              <FolderSearch className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
              <input
                type="text"
                value={customPath}
                spellCheck={false}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder={defaultKubectlPlaceholder()}
                className="font-mono-log h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] pl-8 pr-3 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleBrowse()}
              disabled={saving}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {t("env.browse")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-3.5 text-xs font-medium text-white transition hover:brightness-110 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${saving ? "animate-spin" : ""}`} />
              {saving ? t("env.saving") : t("env.saveAndRetry")}
            </button>
          </form>

          {status.searchedPaths.length > 0 && (
            <details className="mt-3 text-[11px] text-[var(--text-muted)]">
              <summary className="cursor-pointer select-none hover:text-[var(--text-secondary)]">
                {t("env.searchedPaths", { count: status.searchedPaths.length })}
              </summary>
              <div className="scroller mt-1.5 max-h-28 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-2 font-mono-log text-[10px] leading-relaxed">
                {status.searchedPaths.map((p, idx) => (
                  <div key={idx} className="truncate" title={p}>
                    {p}
                  </div>
                ))}
              </div>
            </details>
          )}

          {!customPath.trim() && (
            <div className="mt-2 flex justify-end">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleRecheck()}
                className="text-[11px] text-[var(--text-accent)] hover:underline disabled:opacity-50"
              >
                {t("env.recheck")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

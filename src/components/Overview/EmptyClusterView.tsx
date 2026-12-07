import { FileCode2, FolderInput, Import, Server } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSettingsStore } from "../../stores/settingsStore";

export function EmptyClusterView() {
  const { t } = useI18n();
  const openClusterAction = useSettingsStore((s) => s.openClusterAction);

  return (
    <main className="flex flex-1 flex-col bg-[var(--bg-window)]">
      <div data-tauri-drag-region className="h-10 shrink-0" />
      <div className="flex flex-1 items-center justify-center px-6 pb-12">
        <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-7 text-center shadow-xs">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--bg-selected)] text-[var(--text-accent)]">
            <Server className="h-5 w-5" />
          </div>
          <h1 className="mt-4 text-base font-semibold text-[var(--text-primary)]">
            {t("kubeconfig.emptyTitle")}
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            {t("kubeconfig.emptyDesc")}
          </p>

          <div className="mt-6 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => openClusterAction("import_system")}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--text-accent)] px-4 py-2.5 text-xs font-medium text-white transition hover:brightness-110"
            >
              <Import className="h-4 w-4" />
              <span>{t("kubeconfig.importSystem")}</span>
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => openClusterAction("import_file")}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
              >
                <FolderInput className="h-3.5 w-3.5" />
                <span>{t("kubeconfig.importFile")}</span>
              </button>
              <button
                type="button"
                onClick={() => openClusterAction("paste_yaml")}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
              >
                <FileCode2 className="h-3.5 w-3.5" />
                <span>{t("kubeconfig.pasteYaml")}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { FileCode2, FolderInput, Import, LoaderCircle, X } from "lucide-react";
import {
  addClusterFromYaml,
  chooseKubeconfigFile,
  getKubeconfigYaml,
  importClusters,
  inspectKubeconfigFile,
  inspectSystemKubeconfig,
  updateKubeconfig,
} from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";
import type { ImportableCluster } from "../../types/k8s";
import { requestCurrentScrollTop } from "../Workbench/logScroll";

type ImportItem = ImportableCluster & {
  selected: boolean;
  displayName: string;
};

export function ClusterConfigDialog() {
  const { t } = useI18n();
  const clusterDialog = useSettingsStore((s) => s.clusterDialog);
  const openClusterDialog = useSettingsStore((s) => s.openClusterDialog);
  const closeClusterDialog = useSettingsStore((s) => s.closeClusterDialog);

  const appScreen = useAppStore((s) => s.appScreen);
  const activeId = useAppStore((s) => s.preferences?.activeKubeconfigId ?? null);
  const apply = useAppStore((s) => s.applyKubeconfigPreferences);

  const dialogRef = useRef<HTMLDialogElement>(null);

  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [importItems, setImportItems] = useState<ImportItem[]>([]);
  const [name, setName] = useState("");
  const [yaml, setYaml] = useState("");
  const [initialYaml, setInitialYaml] = useState("");

  const loadSystem = useCallback(async (cancelled: () => boolean) => {
    setWorking(true);
    setError(null);
    setImportItems([]);
    setSourcePath(null);
    try {
      const discovered = await inspectSystemKubeconfig();
      if (cancelled()) return;
      setImportItems(
        discovered.map((item) => ({
          ...item,
          selected: true,
          displayName: item.contextName,
        })),
      );
    } catch (reason) {
      if (!cancelled()) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (!cancelled()) setWorking(false);
    }
  }, []);

  const loadFile = useCallback(
    async (cancelled: () => boolean) => {
      setWorking(true);
      setError(null);
      setImportItems([]);
      setSourcePath(null);
      try {
        const picked = await chooseKubeconfigFile();
        if (cancelled()) return;
        if (!picked) {
          closeClusterDialog();
          return;
        }
        const discovered = await inspectKubeconfigFile(picked);
        if (cancelled()) return;
        setSourcePath(picked);
        setImportItems(
          discovered.map((item) => ({
            ...item,
            selected: true,
            displayName: item.contextName,
          })),
        );
      } catch (reason) {
        if (!cancelled()) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      } finally {
        if (!cancelled()) setWorking(false);
      }
    },
    [closeClusterDialog],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!clusterDialog) {
      if (dialog.open) dialog.close();
      return;
    }

    if (!dialog.open) dialog.showModal();

    let dead = false;
    const isCancelled = () => dead;
    setError(null);

    if (clusterDialog.kind === "import_system") {
      void loadSystem(isCancelled);
    } else if (clusterDialog.kind === "import_file") {
      void loadFile(isCancelled);
    } else if (clusterDialog.kind === "paste_yaml") {
      setWorking(false);
      setName("");
      setYaml("");
      setInitialYaml("");
    } else if (clusterDialog.kind === "edit") {
      const { profile } = clusterDialog;
      setWorking(true);
      setName(profile.name);
      setYaml("");
      setInitialYaml("");
      void getKubeconfigYaml(profile.id)
        .then((content) => {
          if (dead) return;
          setYaml(content);
          setInitialYaml(content);
        })
        .catch((reason) => {
          if (!dead) {
            setError(reason instanceof Error ? reason.message : String(reason));
          }
        })
        .finally(() => {
          if (!dead) setWorking(false);
        });
    }

    return () => {
      dead = true;
    };
  }, [clusterDialog, loadFile, loadSystem]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    ) {
      closeClusterDialog();
    }
  };

  if (!clusterDialog) {
    return <dialog ref={dialogRef} className="hidden" />;
  }

  const isEdit = clusterDialog.kind === "edit";
  const isImport =
    clusterDialog.kind === "import_system" ||
    clusterDialog.kind === "import_file";
  const selectedItems = importItems.filter((item) => item.selected);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (working) return;
    setWorking(true);
    setError(null);
    try {
      const scrollTop = requestCurrentScrollTop();
      if (isImport) {
        if (selectedItems.length === 0) return;
        const updated = await importClusters(
          sourcePath,
          selectedItems.map((item) => ({
            contextName: item.contextName,
            name: item.displayName,
          })),
        );
        apply(updated, scrollTop);
        closeClusterDialog();
      } else if (clusterDialog.kind === "paste_yaml") {
        const updated = await addClusterFromYaml(name, yaml);
        apply(updated, scrollTop);
        closeClusterDialog();
      } else if (clusterDialog.kind === "edit") {
        const yamlChanged = yaml !== initialYaml;
        const updated = await updateKubeconfig(
          clusterDialog.profile.id,
          name,
          yamlChanged ? yaml : undefined,
        );
        apply(
          updated,
          scrollTop,
          yamlChanged &&
            appScreen === "workspace" &&
            activeId === clusterDialog.profile.id,
        );
        closeClusterDialog();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="cluster-dialog-title"
      onClose={closeClusterDialog}
      onPointerDown={handlePointerDown}
      className="w-[540px] max-w-[92vw]"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h1
            id="cluster-dialog-title"
            className="text-sm font-semibold text-[var(--text-primary)]"
          >
            {isEdit
              ? t("kubeconfig.editNamed", { name: clusterDialog.profile.name })
              : t("kubeconfig.newConnection")}
          </h1>
          <button
            type="button"
            onClick={closeClusterDialog}
            className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title={t("common.close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 添加模式下可切换导入方式 */}
        {!isEdit && (
          <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-window)] px-5 py-2.5 text-xs">
            <button
              type="button"
              disabled={working}
              onClick={() => openClusterDialog({ kind: "import_system" })}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                clusterDialog.kind === "import_system"
                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Import className="h-3.5 w-3.5" />
              <span>{t("kubeconfig.importSystem")}</span>
            </button>
            <button
              type="button"
              disabled={working}
              onClick={() => openClusterDialog({ kind: "import_file" })}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                clusterDialog.kind === "import_file"
                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <FolderInput className="h-3.5 w-3.5" />
              <span>{t("kubeconfig.importFile")}</span>
            </button>
            <button
              type="button"
              disabled={working}
              onClick={() => openClusterDialog({ kind: "paste_yaml" })}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                clusterDialog.kind === "paste_yaml"
                  ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <FileCode2 className="h-3.5 w-3.5" />
              <span>{t("kubeconfig.pasteYaml")}</span>
            </button>
          </div>
        )}

        {/* 主体 */}
        <div className="scroller max-h-[65vh] space-y-3 overflow-y-auto p-5 text-xs">
          {working && importItems.length === 0 && !yaml && (
            <div className="flex items-center gap-2 py-4 text-[var(--text-secondary)]">
              <LoaderCircle className="h-4 w-4 animate-spin" />
              <span>{t("kubeconfig.working")}</span>
            </div>
          )}

          {isImport && importItems.length > 0 && (
            <>
              <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {t("kubeconfig.importDesc")}
              </p>
              <ul className="space-y-2">
                {importItems.map((item, idx) => (
                  <li
                    key={item.contextName}
                    className="flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-2.5"
                  >
                    <input
                      type="checkbox"
                      checked={item.selected}
                      disabled={working}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setImportItems((cur) =>
                          cur.map((it, i) =>
                            i === idx ? { ...it, selected: checked } : it,
                          ),
                        );
                      }}
                      className="mt-1.5 h-3.5 w-3.5 shrink-0 accent-[var(--text-accent)]"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <input
                        type="text"
                        value={item.displayName}
                        required={item.selected}
                        maxLength={80}
                        disabled={working || !item.selected}
                        onChange={(e) => {
                          const val = e.target.value;
                          setImportItems((cur) =>
                            cur.map((it, i) =>
                              i === idx ? { ...it, displayName: val } : it,
                            ),
                          );
                        }}
                        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--text-accent)] focus:outline-none disabled:opacity-50"
                      />
                      <div className="truncate font-mono-log text-[11px] text-[var(--text-muted)]">
                        {item.contextName}
                        {item.server ? ` · ${item.server}` : ""}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}

          {(clusterDialog.kind === "paste_yaml" ||
            (isEdit && (!working || yaml.length > 0))) && (
            <>
              <div className="space-y-1.5">
                <label
                  htmlFor="cluster-dialog-name"
                  className="font-medium text-[var(--text-primary)]"
                >
                  {t("kubeconfig.name")}
                </label>
                <input
                  id="cluster-dialog-name"
                  value={name}
                  autoFocus
                  required
                  maxLength={80}
                  disabled={working}
                  autoComplete="off"
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--text-accent)] focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="cluster-dialog-yaml"
                  className="font-medium text-[var(--text-primary)]"
                >
                  {t("kubeconfig.yamlLabel")}
                </label>
                <textarea
                  id="cluster-dialog-yaml"
                  rows={9}
                  required
                  disabled={working}
                  spellCheck={false}
                  value={yaml}
                  placeholder={t("kubeconfig.yamlPlaceholder")}
                  onChange={(e) => setYaml(e.target.value)}
                  className="scroller font-mono-log w-full resize-y rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--text-accent)] focus:outline-none"
                />
              </div>
            </>
          )}

          {error && (
            <p role="alert" className="break-words text-[var(--status-danger)]">
              {error}
            </p>
          )}
        </div>

        {/* 底栏 */}
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
          <button
            type="button"
            disabled={working}
            onClick={closeClusterDialog}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={
              working ||
              (isImport
                ? selectedItems.length === 0 ||
                  selectedItems.some((item) => !item.displayName.trim())
                : !name.trim() || !yaml.trim())
            }
            className="rounded-lg bg-[var(--text-accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isImport
              ? t("kubeconfig.importConfirm", { count: selectedItems.length })
              : isEdit
                ? t("kubeconfig.save")
                : t("kubeconfig.addAndConnect")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

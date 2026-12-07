import { useCallback, useEffect, useState } from "react";
import { FileCode2, FolderInput, Import } from "lucide-react";
import {
  addClusterFromYaml,
  chooseKubeconfigFile,
  getKubeconfigYaml,
  importClusters,
  inspectKubeconfigFile,
  inspectSystemKubeconfig,
  removeKubeconfig,
  updateKubeconfig,
} from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { requestCurrentScrollTop } from "../Workbench/logScroll";
import type {
  AppPreferences,
  ImportableCluster,
  KubeconfigProfile,
} from "../../types/k8s";

const buttonClass =
  "shrink-0 rounded-md px-2 py-1.5 font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--text-accent)] disabled:opacity-50";
const inputClass =
  "w-full min-w-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2 text-[var(--text-primary)] focus:border-[var(--text-accent)] focus:outline-none";

type PanelMode =
  | {
      kind: "import";
      sourcePath: string | null;
      items: Array<
        ImportableCluster & { selected: boolean; displayName: string }
      >;
      closeOnSuccess: boolean;
    }
  | {
      kind: "paste";
      name: string;
      yaml: string;
      closeOnSuccess: boolean;
    }
  | {
      kind: "edit";
      id: number;
      name: string;
      yaml: string;
      initialYaml: string;
    };

export function KubeconfigSettings() {
  const { t } = useI18n();
  const preferences = useAppStore((state) => state.preferences);
  const apply = useAppStore((state) => state.applyKubeconfigPreferences);
  const switchKubeconfig = useAppStore((state) => state.switchKubeconfig);
  const switching = useAppStore((state) => state.switchingKubeconfig);
  const clusterAction = useSettingsStore((state) => state.clusterAction);
  const consumeClusterAction = useSettingsStore(
    (state) => state.consumeClusterAction,
  );
  const closeSettings = useSettingsStore((state) => state.closeSettings);

  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [removeId, setRemoveId] = useState<number | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const busy = working || switching !== null;
  const activeId = preferences?.activeKubeconfigId ?? null;
  const profiles = preferences?.kubeconfigs ?? [];

  const run = useCallback(async (operation: () => Promise<void>) => {
    setWorking(true);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setWorking(false);
    }
  }, []);

  const startSystemImport = useCallback(
    (closeOnSuccess: boolean) => {
      setRemoveId(null);
      void run(async () => {
        const discovered = await inspectSystemKubeconfig();
        setPanel({
          kind: "import",
          sourcePath: null,
          closeOnSuccess,
          items: discovered.map((item) => ({
            ...item,
            selected: true,
            displayName: item.contextName,
          })),
        });
      });
    },
    [run],
  );

  const startFileImport = useCallback(
    (closeOnSuccess: boolean) => {
      setRemoveId(null);
      void run(async () => {
        const filePath = await chooseKubeconfigFile();
        if (!filePath) return;
        const discovered = await inspectKubeconfigFile(filePath);
        setPanel({
          kind: "import",
          sourcePath: filePath,
          closeOnSuccess,
          items: discovered.map((item) => ({
            ...item,
            selected: true,
            displayName: item.contextName,
          })),
        });
      });
    },
    [run],
  );

  const startPasteYaml = useCallback((closeOnSuccess: boolean) => {
    setError(null);
    setRemoveId(null);
    setPanel({
      kind: "paste",
      name: "",
      yaml: "",
      closeOnSuccess,
    });
  }, []);

  useEffect(() => {
    if (!clusterAction) return;
    const action = clusterAction.kind;
    consumeClusterAction();
    if (action === "import_system") {
      startSystemImport(true);
    } else if (action === "import_file") {
      startFileImport(true);
    } else {
      startPasteYaml(true);
    }
  }, [
    clusterAction,
    consumeClusterAction,
    startFileImport,
    startPasteYaml,
    startSystemImport,
  ]);

  const startEdit = (profile: KubeconfigProfile) => {
    setRemoveId(null);
    void run(async () => {
      const yaml = await getKubeconfigYaml(profile.id);
      setPanel({
        kind: "edit",
        id: profile.id,
        name: profile.name,
        yaml,
        initialYaml: yaml,
      });
    });
  };

  const applyUpdate = (
    updated: AppPreferences,
    forceReload = false,
    shouldClose = false,
  ) => {
    const scrollTop = requestCurrentScrollTop();
    apply(updated, scrollTop, forceReload);
    setPanel(null);
    if (shouldClose) {
      closeSettings();
    }
  };

  const selectedImportItems =
    panel?.kind === "import" ? panel.items.filter((i) => i.selected) : [];

  return (
    <section aria-labelledby="kubeconfig-title" className="space-y-4">
      <div className="space-y-2.5">
        <div>
          <h2
            id="kubeconfig-title"
            className="font-semibold text-[var(--text-primary)]"
          >
            {t("kubeconfig.title")}
          </h2>
          <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">
            {t("kubeconfig.description")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy || !preferences}
            onClick={() => startSystemImport(false)}
            className={`${buttonClass} inline-flex items-center gap-1.5 border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]`}
          >
            <Import aria-hidden="true" className="h-3.5 w-3.5" />
            {t("kubeconfig.importSystem")}
          </button>
          <button
            type="button"
            disabled={busy || !preferences}
            onClick={() => startFileImport(false)}
            className={`${buttonClass} inline-flex items-center gap-1.5 border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]`}
          >
            <FolderInput aria-hidden="true" className="h-3.5 w-3.5" />
            {t("kubeconfig.importFile")}
          </button>
          <button
            type="button"
            disabled={busy || !preferences}
            onClick={() => startPasteYaml(false)}
            className={`${buttonClass} inline-flex items-center gap-1.5 border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]`}
          >
            <FileCode2 aria-hidden="true" className="h-3.5 w-3.5" />
            {t("kubeconfig.pasteYaml")}
          </button>
        </div>
      </div>

      {panel?.kind === "import" && (
        <form
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || selectedImportItems.length === 0) return;
            void run(async () => {
              const updated = await importClusters(
                panel.sourcePath,
                selectedImportItems.map((item) => ({
                  contextName: item.contextName,
                  name: item.displayName,
                })),
              );
              applyUpdate(updated, false, panel.closeOnSuccess);
            });
          }}
        >
          <div>
            <div className="font-medium text-[var(--text-primary)]">
              {t("kubeconfig.importTitle")}
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              {t("kubeconfig.importDesc")}
            </p>
          </div>

          <ul className="scroller max-h-56 space-y-2 overflow-y-auto pr-0.5">
            {panel.items.map((item, idx) => (
              <li
                key={item.contextName}
                className="flex items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
              >
                <input
                  type="checkbox"
                  checked={item.selected}
                  disabled={busy}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setPanel((cur) =>
                      cur?.kind === "import"
                        ? {
                            ...cur,
                            items: cur.items.map((it, i) =>
                              i === idx ? { ...it, selected: checked } : it,
                            ),
                          }
                        : cur,
                    );
                  }}
                  className="mt-1 h-3.5 w-3.5 shrink-0 accent-[var(--text-accent)]"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <input
                    type="text"
                    value={item.displayName}
                    required={item.selected}
                    maxLength={80}
                    disabled={busy || !item.selected}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPanel((cur) =>
                        cur?.kind === "import"
                          ? {
                              ...cur,
                              items: cur.items.map((it, i) =>
                                i === idx ? { ...it, displayName: val } : it,
                              ),
                            }
                          : cur,
                      );
                    }}
                    className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-window)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--text-accent)] focus:outline-none disabled:opacity-50"
                  />
                  <div className="truncate font-mono-log text-[11px] text-[var(--text-muted)]">
                    {item.contextName}
                    {item.server ? ` · ${item.server}` : ""}
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              disabled={busy}
              className={buttonClass}
              onClick={() => {
                setPanel(null);
                setError(null);
              }}
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={
                busy ||
                selectedImportItems.length === 0 ||
                selectedImportItems.some((i) => !i.displayName.trim())
              }
              className={`${buttonClass} bg-[var(--bg-selected)] text-[var(--text-accent)]`}
            >
              {t("kubeconfig.importConfirm", {
                count: selectedImportItems.length,
              })}
            </button>
          </div>
        </form>
      )}

      {(panel?.kind === "paste" || panel?.kind === "edit") && (
        <form
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) return;
            if (panel.kind === "paste") {
              void run(async () => {
                const updated = await addClusterFromYaml(
                  panel.name,
                  panel.yaml,
                );
                applyUpdate(updated, false, panel.closeOnSuccess);
              });
              return;
            }
            const yamlChanged = panel.yaml !== panel.initialYaml;
            void run(async () => {
              const updated = await updateKubeconfig(
                panel.id,
                panel.name,
                yamlChanged ? panel.yaml : undefined,
              );
              applyUpdate(updated, yamlChanged && activeId === panel.id, false);
            });
          }}
        >
          <div className="space-y-1">
            <label
              htmlFor="cluster-name-input"
              className="font-medium text-[var(--text-primary)]"
            >
              {t("kubeconfig.name")}
            </label>
            <input
              id="cluster-name-input"
              className={inputClass}
              value={panel.name}
              autoFocus
              required
              maxLength={80}
              disabled={busy}
              autoComplete="off"
              onChange={(e) => {
                const val = e.target.value;
                setPanel((cur) =>
                  cur && (cur.kind === "paste" || cur.kind === "edit")
                    ? { ...cur, name: val }
                    : cur,
                );
              }}
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="cluster-yaml-input"
              className="font-medium text-[var(--text-primary)]"
            >
              {t("kubeconfig.yamlLabel")}
            </label>
            <textarea
              id="cluster-yaml-input"
              rows={7}
              required
              disabled={busy}
              spellCheck={false}
              value={panel.yaml}
              placeholder={t("kubeconfig.yamlPlaceholder")}
              onChange={(e) => {
                const val = e.target.value;
                setPanel((cur) =>
                  cur && (cur.kind === "paste" || cur.kind === "edit")
                    ? { ...cur, yaml: val }
                    : cur,
                );
              }}
              className={`${inputClass} scroller font-mono-log resize-y text-[11px] leading-relaxed`}
            />
          </div>

          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              disabled={busy}
              className={buttonClass}
              onClick={() => {
                setPanel(null);
                setError(null);
              }}
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={busy || !panel.name.trim() || !panel.yaml.trim()}
              className={`${buttonClass} bg-[var(--bg-selected)] text-[var(--text-accent)]`}
            >
              {t(
                panel.kind === "paste"
                  ? "kubeconfig.addAndConnect"
                  : "kubeconfig.save",
              )}
            </button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="break-words text-[var(--status-danger)]">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-[var(--text-secondary)]">
          {t("kubeconfig.working")}
        </p>
      )}

      {profiles.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-strong)] px-3.5 py-5 text-center text-[var(--text-muted)]">
          {t("kubeconfig.emptyList")}
        </div>
      ) : (
        <ul
          aria-label={t("kubeconfig.title")}
          className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]"
        >
          {profiles.map((profile) => {
            const subtitle = profile.server || profile.contextName;
            return (
              <li key={profile.id} className="space-y-1 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                  <div className="min-w-0 flex-1 basis-44">
                    <div
                      className="truncate font-medium text-[var(--text-primary)]"
                      title={profile.name}
                    >
                      {profile.name}
                    </div>
                    {subtitle && (
                      <div
                        className="mt-0.5 truncate font-mono-log text-[11px] text-[var(--text-secondary)]"
                        title={subtitle}
                      >
                        {subtitle}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-0.5">
                    {activeId === profile.id ? (
                      <span className="px-2 font-medium text-[var(--text-accent)]">
                        {t("kubeconfig.active")}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        className={buttonClass}
                        aria-label={t("kubeconfig.useNamed", {
                          name: profile.name,
                        })}
                        onClick={() =>
                          void run(() =>
                            switchKubeconfig(
                              profile.id,
                              requestCurrentScrollTop(),
                            ),
                          )
                        }
                      >
                        {t("kubeconfig.use")}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      className={buttonClass}
                      aria-label={t("kubeconfig.editNamed", {
                        name: profile.name,
                      })}
                      onClick={() => startEdit(profile)}
                    >
                      {t("kubeconfig.edit")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className={buttonClass}
                      aria-label={t("kubeconfig.removeNamed", {
                        name: profile.name,
                      })}
                      onClick={() => {
                        setPanel(null);
                        setError(null);
                        setRemoveId(profile.id);
                      }}
                    >
                      {t("kubeconfig.remove")}
                    </button>
                  </div>
                </div>
                {removeId === profile.id && (
                  <div className="flex flex-wrap items-center justify-between gap-1 rounded-lg bg-[var(--bg-window)] px-2.5 py-1.5">
                    <p className="text-[var(--text-secondary)]">
                      {t(
                        activeId === profile.id
                          ? "kubeconfig.removeActiveNote"
                          : "kubeconfig.removeNote",
                      )}
                    </p>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        className={buttonClass}
                        onClick={() => setRemoveId(null)}
                      >
                        {t("common.cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className={`${buttonClass} text-[var(--status-danger)]`}
                        onClick={() =>
                          void run(async () => {
                            const scrollTop = requestCurrentScrollTop();
                            const updated = await removeKubeconfig(profile.id);
                            apply(updated, scrollTop);
                            setRemoveId(null);
                          })
                        }
                      >
                        {t("kubeconfig.confirmRemove")}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="leading-relaxed text-[var(--text-secondary)]">
        {t("kubeconfig.switchNote")}
      </p>
    </section>
  );
}

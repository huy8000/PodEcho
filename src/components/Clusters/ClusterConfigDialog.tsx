import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  FolderOpen,
  Import,
  LoaderCircle,
  Wifi,
  X,
} from "lucide-react";
import {
  addClusterFromYaml,
  addClusterManual,
  chooseKubeconfigFile,
  exportClusterPreview,
  getKubeconfigDetail,
  importClusters,
  inspectKubeconfigFile,
  inspectSystemKubeconfig,
  testClusterConnection,
  updateKubeconfig,
} from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";
import type { ImportableCluster, ParsedClusterConfig } from "../../types/k8s";
import { requestCurrentScrollTop } from "../Workbench/logScroll";

type ImportItem = ImportableCluster & {
  selected: boolean;
  displayName: string;
};

type ImportDraft = {
  sourcePath: string | null;
  items: ImportItem[];
};

const fieldCls =
  "h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]";
const textareaCls =
  "scroller font-mono-log w-full resize-y rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]";

export function ClusterConfigDialog() {
  const { t } = useI18n();
  const clusterDialog = useSettingsStore((s) => s.clusterDialog);
  const closeClusterDialog = useSettingsStore((s) => s.closeClusterDialog);

  const appScreen = useAppStore((s) => s.appScreen);
  const activeId = useAppStore((s) => s.preferences?.activeKubeconfigId ?? null);
  const apply = useAppStore((s) => s.applyKubeconfigPreferences);

  const dialogRef = useRef<HTMLDialogElement>(null);

  const [working, setWorking] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Shared metadata
  const [name, setName] = useState("");
  const [group, setGroup] = useState("");
  const [note, setNote] = useState("");

  // Mode & import state
  const [configMode, setConfigMode] = useState<"manual" | "yaml">("manual");
  const [importDraft, setImportDraft] = useState<ImportDraft | null>(null);

  // YAML state
  const [yaml, setYaml] = useState("");
  const [initialYaml, setInitialYaml] = useState("");
  const [yamlTouched, setYamlTouched] = useState(false);

  // Manual state
  const [server, setServer] = useState("");
  const [authType, setAuthType] = useState<"token" | "client_cert">("token");
  const [token, setToken] = useState("");
  const [clientCert, setClientCert] = useState("");
  const [clientKey, setClientKey] = useState("");
  const [caCert, setCaCert] = useState("");
  const [insecureSkipTls, setInsecureSkipTls] = useState(false);
  const [defaultNs, setDefaultNs] = useState("");
  const [manualTouched, setManualTouched] = useState(false);

  const applyParsedDetail = useCallback(
    (
      parsed: ParsedClusterConfig,
      opts?: { fillNameIfEmpty?: boolean; markModified?: boolean },
    ) => {
      if (opts?.fillNameIfEmpty) {
        setName((cur) => cur.trim() || parsed.contextName);
      }
      setServer(parsed.server);
      setAuthType(parsed.authType === "client_cert" ? "client_cert" : "token");
      setToken(parsed.token ?? "");
      setClientCert(parsed.clientCert ?? "");
      setClientKey(parsed.clientKey ?? "");
      setCaCert(parsed.caCert ?? "");
      setInsecureSkipTls(parsed.insecureSkipTlsVerify);
      setDefaultNs(parsed.defaultNamespace ?? "");
      setYaml(parsed.yaml);
      setConfigMode(parsed.authType ? "manual" : "yaml");
      setImportDraft(null);
      setTestResult(null);

      if (opts?.markModified) {
        setManualTouched(true);
        setYamlTouched(true);
      } else {
        setInitialYaml(parsed.yaml);
        setManualTouched(false);
        setYamlTouched(false);
      }
    },
    [],
  );

  const handleImportSource = useCallback(
    async (
      sourcePath: string | null,
      discovered: ImportableCluster[],
      cancelled?: () => boolean,
    ) => {
      if (discovered.length === 1) {
        const parsed = await exportClusterPreview(
          sourcePath,
          discovered[0].contextName,
        );
        if (cancelled?.()) return;
        applyParsedDetail(parsed, { fillNameIfEmpty: true, markModified: true });
        return;
      }
      setImportDraft({
        sourcePath,
        items: discovered.map((item) => ({
          ...item,
          selected: true,
          displayName: item.contextName,
        })),
      });
    },
    [applyParsedDetail],
  );

  const loadSystemImport = useCallback(
    async (cancelled?: () => boolean) => {
      setWorking(true);
      setError(null);
      setTestResult(null);
      try {
        const discovered = await inspectSystemKubeconfig();
        if (cancelled?.()) return;
        await handleImportSource(null, discovered, cancelled);
      } catch (reason) {
        if (!cancelled?.()) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      } finally {
        if (!cancelled?.()) setWorking(false);
      }
    },
    [handleImportSource],
  );

  const loadFileImport = useCallback(async () => {
    setWorking(true);
    setError(null);
    setTestResult(null);
    try {
      const picked = await chooseKubeconfigFile();
      if (!picked) return;
      const discovered = await inspectKubeconfigFile(picked);
      await handleImportSource(picked, discovered);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setWorking(false);
    }
  }, [handleImportSource]);

  const fillOneFromPicker = async (contextName: string) => {
    if (!importDraft || working) return;
    setWorking(true);
    setError(null);
    try {
      const parsed = await exportClusterPreview(
        importDraft.sourcePath,
        contextName,
      );
      applyParsedDetail(parsed, { fillNameIfEmpty: true, markModified: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setWorking(false);
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!clusterDialog) {
      if (dialog.open) dialog.close();
      return;
    }

    if (!dialog.open) dialog.showModal();

    let dead = false;
    setError(null);
    setTestResult(null);
    setImportDraft(null);
    setManualTouched(false);
    setYamlTouched(false);
    setServer("");
    setAuthType("token");
    setToken("");
    setClientCert("");
    setClientKey("");
    setCaCert("");
    setInsecureSkipTls(false);
    setDefaultNs("");

    if (clusterDialog.kind === "add") {
      setName("");
      setGroup("");
      setNote("");
      setYaml("");
      setInitialYaml("");
      setConfigMode("manual");
      setWorking(false);

      if (clusterDialog.initialImport === "system") {
        void loadSystemImport(() => dead);
      } else if (clusterDialog.initialImport === "file") {
        void loadFileImport();
      }
    } else {
      const { profile } = clusterDialog;
      setName(profile.name);
      setGroup(profile.group ?? "");
      setNote(profile.note ?? "");
      setYaml("");
      setInitialYaml("");
      setWorking(true);
      void getKubeconfigDetail(profile.id)
        .then((parsed) => {
          if (dead) return;
          applyParsedDetail(parsed, {
            fillNameIfEmpty: false,
            markModified: false,
          });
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
  }, [applyParsedDetail, clusterDialog, loadFileImport, loadSystemImport]);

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
  const selectedImportItems =
    importDraft?.items.filter((item) => item.selected) ?? [];

  const manualFieldsValid =
    server.trim().length > 0 &&
    (authType === "token"
      ? token.trim().length > 0
      : clientCert.trim().length > 0 && clientKey.trim().length > 0);

  const canTest =
    !working &&
    !testing &&
    !importDraft &&
    (configMode === "yaml" ? yaml.trim().length > 0 : manualFieldsValid);

  const canSubmit = (() => {
    if (working || testing) return false;
    if (importDraft) {
      return (
        selectedImportItems.length > 0 &&
        selectedImportItems.every((i) => i.displayName.trim().length > 0)
      );
    }
    if (!name.trim()) return false;
    if (configMode === "yaml") {
      return yaml.trim().length > 0;
    }
    if (isEdit && !manualTouched) {
      return true;
    }
    return manualFieldsValid;
  })();

  const currentManualConfig = () => ({
    server,
    authType,
    token: authType === "token" ? token : null,
    clientCert: authType === "client_cert" ? clientCert : null,
    clientKey: authType === "client_cert" ? clientKey : null,
    caCert: caCert.trim() || null,
    insecureSkipTlsVerify: insecureSkipTls,
    defaultNamespace: defaultNs.trim() || null,
  });

  const handleTestConnection = async () => {
    if (!canTest) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const res = await testClusterConnection(
        configMode === "yaml"
          ? { yaml }
          : {
              name: name.trim() || "cluster",
              manualConfig: currentManualConfig(),
            },
      );
      setTestResult({
        ok: true,
        message: res.serverVersion
          ? `${t("clusterForm.testOk")} · ${res.serverVersion} · ${res.latencyMs}ms`
          : `${t("clusterForm.testOk")} · ${res.latencyMs}ms`,
      });
    } catch (reason) {
      setTestResult({
        ok: false,
        message: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setWorking(true);
    setError(null);

    try {
      const scrollTop = requestCurrentScrollTop();
      const groupVal = group.trim() || null;
      const noteVal = note.trim() || null;

      if (importDraft) {
        const updated = await importClusters(
          importDraft.sourcePath,
          selectedImportItems.map((item) => ({
            contextName: item.contextName,
            name: item.displayName,
            group: groupVal,
            note: noteVal,
          })),
        );
        apply(updated, scrollTop);
        closeClusterDialog();
        return;
      }

      if (clusterDialog.kind === "add") {
        const updated =
          configMode === "yaml"
            ? await addClusterFromYaml(name, yaml, groupVal, noteVal)
            : await addClusterManual(
                name,
                currentManualConfig(),
                groupVal,
                noteVal,
              );
        apply(updated, scrollTop);
        closeClusterDialog();
        return;
      }

      const yamlChanged =
        configMode === "yaml" && yamlTouched && yaml !== initialYaml;
      const manualChanged = configMode === "manual" && manualTouched;
      const updated = await updateKubeconfig(clusterDialog.profile.id, {
        name,
        group: groupVal,
        note: noteVal,
        yaml: yamlChanged ? yaml : undefined,
        manualConfig: manualChanged ? currentManualConfig() : undefined,
      });
      const configChanged = yamlChanged || manualChanged;
      apply(
        updated,
        scrollTop,
        configChanged &&
          appScreen === "workspace" &&
          activeId === clusterDialog.profile.id,
      );
      closeClusterDialog();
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
      className="w-[560px] max-w-[94vw]"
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

        {/* 表单主体 */}
        <div className="scroller max-h-[68vh] space-y-4 overflow-y-auto p-5 text-xs">
          {/* 基本信息 */}
          <div className="space-y-3">
            {!importDraft && (
              <div className="space-y-1.5">
                <label
                  htmlFor="cluster-dialog-name"
                  className="block font-medium text-[var(--text-primary)]"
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
                  className={fieldCls}
                />
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="cluster-dialog-group"
                  className="block font-medium text-[var(--text-primary)]"
                >
                  {t("clusterForm.group")}
                </label>
                <input
                  id="cluster-dialog-group"
                  value={group}
                  maxLength={40}
                  disabled={working}
                  autoComplete="off"
                  onChange={(e) => setGroup(e.target.value)}
                  className={fieldCls}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="cluster-dialog-note"
                  className="block font-medium text-[var(--text-primary)]"
                >
                  {t("clusterForm.note")}
                </label>
                <input
                  id="cluster-dialog-note"
                  value={note}
                  maxLength={200}
                  disabled={working}
                  autoComplete="off"
                  onChange={(e) => setNote(e.target.value)}
                  className={fieldCls}
                />
              </div>
            </div>
          </div>

          <div className="border-t border-[var(--border-subtle)]" />

          {/* 连接配置区 */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {importDraft ? (
                <span className="font-medium text-[var(--text-primary)]">
                  {t("kubeconfig.importTitle")}
                </span>
              ) : (
                <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => setConfigMode("manual")}
                    className={`rounded-md px-2.5 py-0.5 transition ${
                      configMode === "manual"
                        ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {t("clusterForm.modeManual")}
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => setConfigMode("yaml")}
                    className={`rounded-md px-2.5 py-0.5 transition ${
                      configMode === "yaml"
                        ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    YAML
                  </button>
                </div>
              )}

              {!isEdit && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => void loadSystemImport()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    <Import className="h-3 w-3" />
                    <span>{t("kubeconfig.importSystem")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => void loadFileImport()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    <FolderOpen className="h-3 w-3" />
                    <span>{t("clusterForm.chooseFile")}</span>
                  </button>
                </div>
              )}
            </div>

            {working && !importDraft && isEdit && !yaml && (
              <div className="flex items-center gap-2 py-3 text-[var(--text-secondary)]">
                <LoaderCircle className="h-4 w-4 animate-spin" />
                <span>{t("kubeconfig.working")}</span>
              </div>
            )}

            {importDraft ? (
              <ul className="scroller max-h-56 space-y-2 overflow-y-auto pr-0.5">
                {importDraft.items.map((item, idx) => (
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
                        setImportDraft((cur) =>
                          cur
                            ? {
                                ...cur,
                                items: cur.items.map((it, i) =>
                                  i === idx
                                    ? { ...it, selected: checked }
                                    : it,
                                ),
                              }
                            : cur,
                        );
                      }}
                      className="mt-2 h-3.5 w-3.5 shrink-0 accent-[var(--text-accent)]"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={item.displayName}
                          required={item.selected}
                          maxLength={80}
                          disabled={working || !item.selected}
                          onChange={(e) => {
                            const val = e.target.value;
                            setImportDraft((cur) =>
                              cur
                                ? {
                                    ...cur,
                                    items: cur.items.map((it, i) =>
                                      i === idx
                                        ? { ...it, displayName: val }
                                        : it,
                                    ),
                                  }
                                : cur,
                            );
                          }}
                          className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--text-accent)] focus:outline-none disabled:opacity-50"
                        />
                        <button
                          type="button"
                          disabled={working}
                          onClick={() =>
                            void fillOneFromPicker(item.contextName)
                          }
                          className="shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        >
                          {t("clusterForm.fillForm")}
                        </button>
                      </div>
                      <div className="truncate font-mono-log text-[11px] text-[var(--text-muted)]">
                        {item.contextName}
                        {item.server ? ` · ${item.server}` : ""}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : configMode === "yaml" ? (
              <div className="space-y-1.5">
                <label
                  htmlFor="cluster-dialog-yaml"
                  className="block font-medium text-[var(--text-primary)]"
                >
                  kubeconfig YAML
                </label>
                <textarea
                  id="cluster-dialog-yaml"
                  rows={8}
                  required
                  disabled={working}
                  spellCheck={false}
                  value={yaml}
                  onChange={(e) => {
                    setYamlTouched(true);
                    setTestResult(null);
                    setYaml(e.target.value);
                  }}
                  className={textareaCls}
                />
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="cluster-manual-server"
                    className="block font-medium text-[var(--text-primary)]"
                  >
                    {t("clusterForm.server")}
                  </label>
                  <input
                    id="cluster-manual-server"
                    type="url"
                    value={server}
                    disabled={working}
                    spellCheck={false}
                    placeholder="https://127.0.0.1:6443"
                    onChange={(e) => {
                      setManualTouched(true);
                      setTestResult(null);
                      setServer(e.target.value);
                    }}
                    className={`${fieldCls} font-mono-log`}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <span className="block font-medium text-[var(--text-primary)]">
                      {t("clusterForm.authType")}
                    </span>
                    <div className="flex h-9 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => {
                          setManualTouched(true);
                          setTestResult(null);
                          setAuthType("token");
                        }}
                        className={`h-full flex-1 rounded-md transition ${
                          authType === "token"
                            ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        Bearer Token
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => {
                          setManualTouched(true);
                          setTestResult(null);
                          setAuthType("client_cert");
                        }}
                        className={`h-full flex-1 rounded-md transition ${
                          authType === "client_cert"
                            ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {t("clusterForm.clientCert")}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="cluster-manual-ns"
                      className="block font-medium text-[var(--text-primary)]"
                    >
                      {t("clusterForm.defaultNs")}
                    </label>
                    <input
                      id="cluster-manual-ns"
                      value={defaultNs}
                      disabled={working}
                      spellCheck={false}
                      placeholder="default"
                      onChange={(e) => {
                        setManualTouched(true);
                        setTestResult(null);
                        setDefaultNs(e.target.value);
                      }}
                      className={`${fieldCls} font-mono-log`}
                    />
                  </div>
                </div>

                {authType === "token" ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="cluster-manual-token"
                      className="block font-medium text-[var(--text-primary)]"
                    >
                      Bearer Token
                    </label>
                    <textarea
                      id="cluster-manual-token"
                      rows={3}
                      disabled={working}
                      spellCheck={false}
                      value={token}
                      onChange={(e) => {
                        setManualTouched(true);
                        setTestResult(null);
                        setToken(e.target.value);
                      }}
                      className={textareaCls}
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="cluster-manual-cert"
                        className="block font-medium text-[var(--text-primary)]"
                      >
                        {t("clusterForm.certData")}
                      </label>
                      <textarea
                        id="cluster-manual-cert"
                        rows={4}
                        disabled={working}
                        spellCheck={false}
                        value={clientCert}
                        onChange={(e) => {
                          setManualTouched(true);
                          setTestResult(null);
                          setClientCert(e.target.value);
                        }}
                        className={textareaCls}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="cluster-manual-key"
                        className="block font-medium text-[var(--text-primary)]"
                      >
                        {t("clusterForm.keyData")}
                      </label>
                      <textarea
                        id="cluster-manual-key"
                        rows={4}
                        disabled={working}
                        spellCheck={false}
                        value={clientKey}
                        onChange={(e) => {
                          setManualTouched(true);
                          setTestResult(null);
                          setClientKey(e.target.value);
                        }}
                        className={textareaCls}
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="cluster-manual-ca"
                      className="font-medium text-[var(--text-primary)]"
                    >
                      {t("clusterForm.caCert")}
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={insecureSkipTls}
                        disabled={working}
                        onChange={(e) => {
                          setManualTouched(true);
                          setTestResult(null);
                          setInsecureSkipTls(e.target.checked);
                        }}
                        className="accent-[var(--text-accent)]"
                      />
                      <span>{t("clusterForm.insecureTls")}</span>
                    </label>
                  </div>
                  {!insecureSkipTls && (
                    <textarea
                      id="cluster-manual-ca"
                      rows={3}
                      disabled={working}
                      spellCheck={false}
                      value={caCert}
                      onChange={(e) => {
                        setManualTouched(true);
                        setTestResult(null);
                        setCaCert(e.target.value);
                      }}
                      className={textareaCls}
                    />
                  )}
                </div>
              </div>
            )}
          </div>

          {testResult && (
            <div
              role="status"
              className={`flex items-center gap-2 rounded-lg px-3 py-2 text-[11px] ${
                testResult.ok
                  ? "bg-[var(--status-ok)]/12 text-[var(--status-ok)]"
                  : "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
              }`}
            >
              {testResult.ok && (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="min-w-0 flex-1 break-words">
                {testResult.message}
              </span>
            </div>
          )}

          {error && (
            <p role="alert" className="break-words text-[var(--status-danger)]">
              {error}
            </p>
          )}
        </div>

        {/* 底栏 */}
        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
          <div>
            {!importDraft && (
              <button
                type="button"
                disabled={!canTest}
                onClick={() => void handleTestConnection()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {testing ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wifi className="h-3.5 w-3.5" />
                )}
                <span>
                  {testing
                    ? t("clusterForm.testing")
                    : t("clusterForm.testConn")}
                </span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {importDraft && (
              <button
                type="button"
                disabled={working}
                onClick={() => {
                  setImportDraft(null);
                  setError(null);
                }}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                {t("clusterForm.prevStep")}
              </button>
            )}
            <button
              type="button"
              disabled={working || testing}
              onClick={closeClusterDialog}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="rounded-lg bg-[var(--text-accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {importDraft
                ? t("kubeconfig.importConfirm", {
                    count: selectedImportItems.length,
                  })
                : isEdit
                  ? t("kubeconfig.save")
                  : t("kubeconfig.addAndConnect")}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  Import,
  Info,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Terminal,
  X,
} from "lucide-react";
import {
  GITHUB_RELEASES_URL,
  chooseKubectlBinary,
  deleteClusterGroup,
  openExternalUrl,
  removeKubeconfig,
  saveClusterGroup,
} from "../../api/tauri";
import { defaultKubectlPlaceholder } from "../../utils/platform";
import {
  getUpdateErrorMessageKey,
  useUpdaterStore,
} from "../../stores/updaterStore";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import {
  resolveLogFontStack,
  useSettingsStore,
  type LanguageMode,
  type LogFontPreset,
  type LogThemeMode,
  type SettingsTab,
  type ThemeMode,
} from "../../stores/settingsStore";
import type { ClusterGroupColor } from "../../types/k8s";
import {
  GROUP_COLORS,
  GROUP_COLOR_STYLES,
  getGroupStyle,
  resolveClusterGroups,
} from "../../utils/groupColors";
import { SelectMenu } from "../ui/SelectMenu";
import { requestCurrentScrollTop } from "../Workbench/logScroll";

export function SettingsDialog() {
  const { t } = useI18n();
  const {
    settingsOpen,
    settingsTab,
    themeMode,
    language,
    autoOpenLastCluster,
    autoCheckUpdates,
    ignoredUpdateVersion,
    logFontPreset,
    logCustomFont,
    logFontSize,
    logLineHeight,
    logTheme,
    logShowLineNumbers,
    logShowTimestamp,
    openSettings,
    closeSettings,
    openClusterDialog,
    setThemeMode,
    setLanguage,
    setAutoOpenLastCluster,
    setAutoCheckUpdates,
    setIgnoredUpdateVersion,
    setLogFontPreset,
    setLogCustomFont,
    setLogFontSize,
    setLogLineHeight,
    setLogTheme,
    setLogShowLineNumbers,
    setLogShowTimestamp,
    resetLogStyle,
  } = useSettingsStore();

  const envStatus = useAppStore((s) => s.envStatus);
  const preferences = useAppStore((s) => s.preferences);
  const switching = useAppStore((s) => s.switchingKubeconfig);
  const openCluster = useAppStore((s) => s.openCluster);
  const applyKubeconfigPreferences = useAppStore(
    (s) => s.applyKubeconfigPreferences,
  );
  const updateKubectlPath = useAppStore((s) => s.updateKubectlPath);
  const {
    currentVersion,
    status: updateStatus,
    updateInfo,
    downloadedBytes: updateDownloadedBytes,
    totalBytes: updateTotalBytes,
    errorKind: updateErrorKind,
    errorMessage: updateErrorMessage,
    checkForUpdates,
    downloadUpdate,
    installAndRelaunch,
    openDialog: openUpdateDialog,
  } = useUpdaterStore();

  const customKubectlPath = preferences?.customKubectlPath ?? "";
  const profiles = useMemo(
    () => preferences?.kubeconfigs ?? [],
    [preferences],
  );
  const activeClusterId = preferences?.activeKubeconfigId ?? null;
  const groups = useMemo(() => resolveClusterGroups(preferences), [preferences]);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const [kubectlInput, setKubectlInput] = useState("");
  const [savingEnv, setSavingEnv] = useState(false);
  const [envFeedback, setEnvFeedback] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [clusterWorking, setClusterWorking] = useState(false);
  const [clusterError, setClusterError] = useState<string | null>(null);

  // Group management state
  const [groupDraft, setGroupDraft] = useState<{
    oldName: string | null;
    name: string;
    color: ClusterGroupColor;
  } | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<string | null>(
    null,
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (settingsOpen) {
      if (!dialog.open) {
        dialog.showModal();
        dialog.focus({ preventScroll: true });
      }
      setKubectlInput(customKubectlPath);
      setEnvFeedback(null);
      setConfirmDeleteId(null);
      setConfirmDeleteGroup(null);
      setGroupDraft(null);
      setClusterError(null);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [settingsOpen, customKubectlPath]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    const outside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (outside) {
      closeSettings();
    }
  };

  const fontOptions = useMemo(
    () => [
      { value: "system", label: t("settings.font.system") },
      { value: "sf-mono", label: "SF Mono" },
      { value: "jetbrains", label: "JetBrains Mono" },
      { value: "fira", label: "Fira Code" },
      { value: "menlo", label: "Menlo" },
      { value: "custom", label: t("settings.font.custom") },
    ],
    [t],
  );

  const resolvedFontFamily = useMemo(
    () => resolveLogFontStack(logFontPreset, logCustomFont),
    [logFontPreset, logCustomFont],
  );

  const previewThemeClass =
    logTheme === "dark"
      ? "log-theme-dark dark"
      : logTheme === "light"
        ? "log-theme-light"
        : "";

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "general",
      label: t("settings.tab.general"),
      icon: <Palette className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: "log_style",
      label: t("settings.tab.logStyle"),
      icon: <Terminal className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: "clusters",
      label: t("settings.tab.clusters"),
      icon: <Server className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: "about",
      label: t("settings.tab.about"),
      icon: <Info className="h-3.5 w-3.5 shrink-0" />,
    },
  ];

  const activeTitle =
    navItems.find((item) => item.id === settingsTab)?.label ??
    t("settings.title");

  const applyKubectlPath = async (nextPath: string | null) => {
    setSavingEnv(true);
    setEnvFeedback(null);
    try {
      await updateKubectlPath(nextPath);
      setEnvFeedback(t("settings.env.saved"));
    } catch (reason) {
      setEnvFeedback(
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      setSavingEnv(false);
    }
  };

  const handleSaveGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupDraft || clusterWorking) return;
    setClusterWorking(true);
    setClusterError(null);
    try {
      const updated = await saveClusterGroup(
        groupDraft.name,
        groupDraft.color,
        groupDraft.oldName,
      );
      applyKubeconfigPreferences(updated, requestCurrentScrollTop());
      setGroupDraft(null);
    } catch (reason) {
      setClusterError(
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      setClusterWorking(false);
    }
  };

  const handleDeleteGroup = async (name: string) => {
    if (clusterWorking) return;
    setClusterWorking(true);
    setClusterError(null);
    try {
      const updated = await deleteClusterGroup(name);
      applyKubeconfigPreferences(updated, requestCurrentScrollTop());
      setConfirmDeleteGroup(null);
    } catch (reason) {
      setClusterError(
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      setClusterWorking(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-labelledby="settings-dialog-title"
      onClose={closeSettings}
      onPointerDown={handlePointerDown}
      className="h-[540px] max-h-[85vh] w-[700px] max-w-[94vw] overflow-hidden outline-none"
    >
      <div className="flex h-full">
        {/* 左侧导航栏 */}
        <aside className="flex w-[168px] shrink-0 flex-col gap-1 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3 select-none">
          <h1
            id="settings-dialog-title"
            className="px-2.5 pb-2 pt-1 text-xs font-semibold text-[var(--text-muted)]"
          >
            {t("settings.title")}
          </h1>
          <nav className="space-y-0.5" aria-label={t("settings.title")}>
            {navItems.map((item) => {
              const active = settingsTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openSettings(item.id)}
                  aria-current={active ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs outline-none transition focus-visible:ring-2 focus-visible:ring-[var(--text-accent)]/45 ${
                    active
                      ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* 右侧内容区 */}
        <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-surface)]">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {activeTitle}
            </h2>
            <button
              type="button"
              onClick={closeSettings}
              className="rounded-md p-1 text-[var(--text-muted)] outline-none transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title={t("common.close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="scroller flex-1 overflow-y-auto p-5 text-xs">
            {settingsTab === "general" && (
              <div className="space-y-4">
                <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4">
                  <div className="py-3.5">
                    <SettingRow title={t("settings.appearance")}>
                      <SegmentedChoices<ThemeMode>
                        value={themeMode}
                        onChange={setThemeMode}
                        options={[
                          { value: "system", label: t("settings.theme.system") },
                          { value: "light", label: t("settings.theme.light") },
                          { value: "dark", label: t("settings.theme.dark") },
                        ]}
                      />
                    </SettingRow>
                  </div>

                  <div className="py-3.5">
                    <SettingRow title={t("settings.language")}>
                      <SegmentedChoices<LanguageMode>
                        value={language}
                        onChange={setLanguage}
                        options={[
                          { value: "system", label: t("settings.lang.system") },
                          { value: "zh-CN", label: t("settings.lang.zhCN") },
                          { value: "en", label: t("settings.lang.en") },
                        ]}
                      />
                    </SettingRow>
                  </div>

                  <div className="py-3.5">
                    <SettingRow title={t("settings.autoOpenLast")}>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoOpenLastCluster}
                        onClick={() =>
                          setAutoOpenLastCluster(!autoOpenLastCluster)
                        }
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                          autoOpenLastCluster
                            ? "bg-[var(--text-accent)]"
                            : "bg-[var(--border-strong)]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                            autoOpenLastCluster
                              ? "translate-x-4.5"
                              : "translate-x-1"
                          }`}
                        />
                      </button>
                    </SettingRow>
                  </div>
                </div>

                {/* 精简 kubectl CLI 配置 */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void applyKubectlPath(kubectlInput.trim() || null);
                  }}
                  className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium text-[var(--text-primary)]">
                      kubectl CLI
                    </span>
                    <div className="flex items-center gap-2 text-[11px]">
                      {envStatus?.kubectlVersion && (
                        <span className="font-mono-log text-[var(--text-muted)]">
                          {envStatus.kubectlVersion}
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                          envStatus?.ok
                            ? "bg-[var(--status-ok)]/15 text-[var(--status-ok)]"
                            : "bg-[var(--status-danger)]/15 text-[var(--status-danger)]"
                        }`}
                      >
                        {envStatus?.ok && <CheckCircle2 className="h-3 w-3" />}
                        {envStatus?.ok
                          ? t("settings.env.ready")
                          : t("settings.env.notReady")}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={kubectlInput}
                      disabled={savingEnv}
                      spellCheck={false}
                      onChange={(e) => setKubectlInput(e.target.value)}
                      placeholder={
                        envStatus?.kubectlPath ?? defaultKubectlPlaceholder()
                      }
                      className="font-mono-log h-8 min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
                    />
                    <button
                      type="button"
                      disabled={savingEnv}
                      onClick={() => {
                        void chooseKubectlBinary()
                          .then((picked) => {
                            if (picked) setKubectlInput(picked);
                          })
                          .catch(() => {});
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      {t("env.browse")}
                    </button>
                    {customKubectlPath && (
                      <button
                        type="button"
                        disabled={savingEnv}
                        onClick={() => {
                          setKubectlInput("");
                          void applyKubectlPath(null);
                        }}
                        className="h-8 shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        {t("settings.env.resetAuto")}
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={savingEnv}
                      className="h-8 shrink-0 rounded-lg bg-[var(--text-accent)] px-3 text-xs font-medium text-white hover:brightness-110 disabled:opacity-50"
                    >
                      {savingEnv
                        ? t("env.saving")
                        : t("settings.env.saveCheck")}
                    </button>
                  </div>

                  {envFeedback && (
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {envFeedback}
                    </p>
                  )}
                </form>
              </div>
            )}

            {settingsTab === "log_style" && (
              <div className="space-y-4">
                <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4">
                  <div className="py-3.5">
                    <SettingRow title={t("settings.logTheme")}>
                      <SegmentedChoices<LogThemeMode>
                        value={logTheme}
                        onChange={setLogTheme}
                        options={[
                          {
                            value: "follow",
                            label: t("settings.logTheme.follow"),
                          },
                          { value: "dark", label: t("settings.logTheme.dark") },
                          {
                            value: "light",
                            label: t("settings.logTheme.light"),
                          },
                        ]}
                      />
                    </SettingRow>
                  </div>

                  <div className="space-y-2 py-3.5">
                    <div className="flex items-center justify-between gap-4">
                      <span className="font-medium text-[var(--text-primary)]">
                        {t("settings.logFont")}
                      </span>
                      <SelectMenu
                        variant="compact"
                        align="right"
                        value={logFontPreset}
                        options={fontOptions}
                        onChange={(v) => setLogFontPreset(v as LogFontPreset)}
                        className="w-44"
                      />
                    </div>
                    {logFontPreset === "custom" && (
                      <input
                        type="text"
                        value={logCustomFont}
                        onChange={(e) => setLogCustomFont(e.target.value)}
                        placeholder={t("settings.customFontPlaceholder")}
                        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-4 py-3.5">
                    <label className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--text-primary)]">
                          {t("settings.fontSize")}
                        </span>
                        <span className="font-mono-log text-[11px] text-[var(--text-secondary)]">
                          {logFontSize}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={18}
                        step={1}
                        value={logFontSize}
                        onChange={(e) => setLogFontSize(Number(e.target.value))}
                        className="w-full accent-[var(--text-accent)]"
                      />
                    </label>

                    <label className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--text-primary)]">
                          {t("settings.lineHeight")}
                        </span>
                        <span className="font-mono-log text-[11px] text-[var(--text-secondary)]">
                          {logLineHeight.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1.4}
                        max={2.2}
                        step={0.05}
                        value={logLineHeight}
                        onChange={(e) =>
                          setLogLineHeight(Number(e.target.value))
                        }
                        className="w-full accent-[var(--text-accent)]"
                      />
                    </label>
                  </div>

                  <div className="py-3.5">
                    <SettingRow title={t("settings.displayFields")}>
                      <div className="flex items-center gap-4">
                        <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text-primary)]">
                          <input
                            type="checkbox"
                            checked={logShowLineNumbers}
                            onChange={(e) =>
                              setLogShowLineNumbers(e.target.checked)
                            }
                            className="accent-[var(--text-accent)]"
                          />
                          <span>{t("settings.showLineNumbers")}</span>
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text-primary)]">
                          <input
                            type="checkbox"
                            checked={logShowTimestamp}
                            onChange={(e) =>
                              setLogShowTimestamp(e.target.checked)
                            }
                            className="accent-[var(--text-accent)]"
                          />
                          <span>{t("settings.showTimestamp")}</span>
                        </label>
                      </div>
                    </SettingRow>
                  </div>
                </div>

                {/* 实时日志样式预览 */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-muted)]">
                    {t("settings.preview")}
                  </div>
                  <div
                    className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-3 ${previewThemeClass}`}
                    style={{
                      fontFamily: resolvedFontFamily,
                      fontSize: `${logFontSize}px`,
                      lineHeight: logLineHeight,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {[
                      {
                        id: 101,
                        ts: "13:16:40.102",
                        lvl: "INF",
                        lvlCls: "text-[var(--text-accent)]",
                        rowCls: "",
                        msg: 'GET /api/v1/orders 200 12ms request_id="req_8f2a"',
                      },
                      {
                        id: 102,
                        ts: "13:16:41.488",
                        lvl: "WRN",
                        lvlCls: "text-[var(--status-warn)]",
                        rowCls:
                          "border-l-2 border-[var(--status-warn)] bg-[var(--bg-log-warn)]",
                        msg: "Redis connection pool latency high (84ms)",
                      },
                      {
                        id: 103,
                        ts: "13:16:42.019",
                        lvl: "ERR",
                        lvlCls: "text-[var(--status-danger)]",
                        rowCls:
                          "border-l-2 border-[var(--status-danger)] bg-[var(--bg-log-error)]",
                        msg: "Upstream payment-svc timeout after 3000ms",
                      },
                    ].map((item) => (
                      <div
                        key={item.id}
                        className={`flex items-baseline gap-2.5 rounded px-2 py-0.5 text-[var(--text-primary)] ${item.rowCls}`}
                      >
                        {logShowLineNumbers && (
                          <span className="w-7 shrink-0 text-right text-[10px] text-[var(--text-muted)] opacity-55">
                            {item.id}
                          </span>
                        )}
                        {logShowTimestamp && (
                          <span className="shrink-0 text-[11px] text-[var(--text-muted)] opacity-60">
                            {item.ts}
                          </span>
                        )}
                        <span
                          className={`w-7 shrink-0 text-[10px] font-semibold ${item.lvlCls}`}
                        >
                          {item.lvl}
                        </span>
                        <span className="min-w-0 flex-1 truncate" title={item.msg}>
                          {item.msg}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={resetLogStyle}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{t("settings.resetLogStyle")}</span>
                  </button>
                </div>
              </div>
            )}

            {settingsTab === "clusters" && (
              <div className="space-y-5">
                {clusterError && (
                  <p role="alert" className="break-words text-[var(--status-danger)]">
                    {clusterError}
                  </p>
                )}

                {/* 分组管理 */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold text-[var(--text-primary)]">
                      {t("group.title")}
                    </h3>
                    <button
                      type="button"
                      disabled={clusterWorking}
                      onClick={() => {
                        setConfirmDeleteGroup(null);
                        setGroupDraft({
                          oldName: null,
                          name: "",
                          color: GROUP_COLORS[groups.length % 6],
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{t("group.new")}</span>
                    </button>
                  </div>

                  {groupDraft && (
                    <form
                      onSubmit={(e) => void handleSaveGroup(e)}
                      className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-3"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          value={groupDraft.name}
                          autoFocus
                          required
                          maxLength={40}
                          disabled={clusterWorking}
                          placeholder={t("group.namePlaceholder")}
                          onChange={(e) =>
                            setGroupDraft((cur) =>
                              cur ? { ...cur, name: e.target.value } : cur,
                            )
                          }
                          className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
                        />
                        <button
                          type="button"
                          disabled={clusterWorking}
                          onClick={() => setGroupDraft(null)}
                          className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          {t("common.cancel")}
                        </button>
                        <button
                          type="submit"
                          disabled={clusterWorking || !groupDraft.name.trim()}
                          className="h-8 rounded-lg bg-[var(--text-accent)] px-3 text-[11px] font-medium text-white hover:brightness-110 disabled:opacity-50"
                        >
                          {t("kubeconfig.save")}
                        </button>
                      </div>
                      <div className="flex items-center gap-2 px-0.5">
                        {GROUP_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() =>
                              setGroupDraft((cur) =>
                                cur ? { ...cur, color: c } : cur,
                              )
                            }
                            className={`h-4 w-4 rounded-full ${GROUP_COLOR_STYLES[c].dot} transition ${
                              groupDraft.color === c
                                ? "ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--bg-window)]"
                                : "opacity-70 hover:opacity-100"
                            }`}
                          />
                        ))}
                      </div>
                    </form>
                  )}

                  {groups.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--border-strong)] px-3.5 py-3 text-center text-[11px] text-[var(--text-muted)]">
                      {t("group.empty")}
                    </div>
                  ) : (
                    <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4">
                      {groups.map((grp) => {
                        const style = GROUP_COLOR_STYLES[grp.color];
                        const count = profiles.filter(
                          (p) => p.group === grp.name,
                        ).length;
                        const isConfirming = confirmDeleteGroup === grp.name;

                        return (
                          <li key={grp.name} className="space-y-1.5 py-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium ${style.badge}`}
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${style.dot}`}
                                  />
                                  <span>{grp.name}</span>
                                </span>
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  {count}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  disabled={clusterWorking}
                                  onClick={() => {
                                    setConfirmDeleteGroup(null);
                                    setGroupDraft({
                                      oldName: grp.name,
                                      name: grp.name,
                                      color: grp.color,
                                    });
                                  }}
                                  className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                >
                                  {t("kubeconfig.edit")}
                                </button>
                                <button
                                  type="button"
                                  disabled={clusterWorking}
                                  onClick={() =>
                                    setConfirmDeleteGroup(
                                      isConfirming ? null : grp.name,
                                    )
                                  }
                                  className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--status-danger)] hover:bg-[var(--bg-log-error)]"
                                >
                                  {t("kubeconfig.remove")}
                                </button>
                              </div>
                            </div>
                            {isConfirming && (
                              <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]">
                                <span className="text-[var(--text-secondary)]">
                                  {t("group.deleteConfirm")}
                                </span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={clusterWorking}
                                    onClick={() => setConfirmDeleteGroup(null)}
                                    className="rounded px-2 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                  >
                                    {t("common.cancel")}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={clusterWorking}
                                    onClick={() =>
                                      void handleDeleteGroup(grp.name)
                                    }
                                    className="rounded bg-[var(--status-danger)] px-2 py-0.5 font-medium text-white hover:brightness-110"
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
                </div>

                {/* 集群列表 */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold text-[var(--text-primary)]">
                      {t("home.title")}
                    </h3>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={clusterWorking || Boolean(switching)}
                        onClick={() =>
                          openClusterDialog({
                            kind: "add",
                            initialImport: "system",
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      >
                        <Import className="h-3 w-3" />
                        <span>{t("kubeconfig.importSystem")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={clusterWorking || Boolean(switching)}
                        onClick={() => openClusterDialog({ kind: "add" })}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--text-accent)] px-2.5 py-1 text-[11px] font-medium text-white transition hover:brightness-110 disabled:opacity-50"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{t("kubeconfig.newConnection")}</span>
                      </button>
                    </div>
                  </div>

                  {profiles.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--border-strong)] px-4 py-5 text-center text-[var(--text-muted)]">
                      {t("kubeconfig.emptyTitle")}
                    </div>
                  ) : (
                    <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4">
                      {profiles.map((profile) => {
                        const isActive = profile.id === activeClusterId;
                        const isConfirming = confirmDeleteId === profile.id;
                        const subtitle =
                          profile.server || profile.contextName || "";
                        const groupStyle = getGroupStyle(profile.group, groups);

                        return (
                          <li key={profile.id} className="space-y-2 py-3">
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className="truncate font-medium text-[var(--text-primary)]"
                                    data-tooltip={profile.name}
                                  >
                                    {profile.name}
                                  </span>
                                  {profile.group && groupStyle && (
                                    <span
                                      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${groupStyle.badge}`}
                                    >
                                      <span
                                        className={`h-1.5 w-1.5 rounded-full ${groupStyle.dot}`}
                                      />
                                      <span>{profile.group}</span>
                                    </span>
                                  )}
                                  {isActive && (
                                    <span className="shrink-0 rounded bg-[var(--bg-selected)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-accent)]">
                                      {t("kubeconfig.active")}
                                    </span>
                                  )}
                                </div>
                                {(subtitle || profile.note) && (
                                  <div
                                    className="mt-0.5 truncate font-mono-log text-[11px] text-[var(--text-muted)]"
                                    data-tooltip={
                                      profile.note
                                        ? `${profile.note}${subtitle ? `\n${subtitle}` : ""}`
                                        : subtitle
                                    }
                                  >
                                    {profile.note
                                      ? `${profile.note}${subtitle ? ` · ${subtitle}` : ""}`
                                      : subtitle}
                                  </div>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                {!isActive && (
                                  <button
                                    type="button"
                                    disabled={
                                      clusterWorking || Boolean(switching)
                                    }
                                    onClick={() => {
                                      setClusterError(null);
                                      void openCluster(profile.id, requestCurrentScrollTop())
                                        .then(() => closeSettings())
                                        .catch((reason) =>
                                          setClusterError(
                                            reason instanceof Error
                                              ? reason.message
                                              : String(reason),
                                          ),
                                        );
                                    }}
                                    className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-accent)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                                  >
                                    {t("kubeconfig.use")}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={
                                    clusterWorking || Boolean(switching)
                                  }
                                  onClick={() =>
                                    openClusterDialog({ kind: "edit", profile })
                                  }
                                  className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                >
                                  {t("kubeconfig.edit")}
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    clusterWorking || Boolean(switching)
                                  }
                                  onClick={() =>
                                    setConfirmDeleteId(
                                      isConfirming ? null : profile.id,
                                    )
                                  }
                                  className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--status-danger)] hover:bg-[var(--bg-log-error)] disabled:opacity-50"
                                >
                                  {t("kubeconfig.remove")}
                                </button>
                              </div>
                            </div>

                            {isConfirming && (
                              <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]">
                                <span className="text-[var(--text-secondary)]">
                                  {t(
                                    isActive
                                      ? "kubeconfig.removeActiveNote"
                                      : "kubeconfig.removeNote",
                                  )}
                                </span>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={clusterWorking}
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="rounded px-2 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                  >
                                    {t("common.cancel")}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={clusterWorking}
                                    onClick={() => {
                                      setClusterWorking(true);
                                      setClusterError(null);
                                      void removeKubeconfig(profile.id)
                                        .then((updated) => {
                                          applyKubeconfigPreferences(
                                            updated,
                                            requestCurrentScrollTop(),
                                          );
                                          setConfirmDeleteId(null);
                                        })
                                        .catch((reason) =>
                                          setClusterError(
                                            reason instanceof Error
                                              ? reason.message
                                              : String(reason),
                                          ),
                                        )
                                        .finally(() =>
                                          setClusterWorking(false),
                                        );
                                    }}
                                    className="rounded bg-[var(--status-danger)] px-2 py-0.5 font-medium text-white hover:brightness-110 disabled:opacity-50"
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
                </div>
              </div>
            )}

            {settingsTab === "about" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">
                        PodEcho
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                        <span>{t("settings.about.currentVersion")}</span>
                        <span className="font-mono-log rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-primary)]">
                          v{currentVersion || "—"}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {updateStatus === "up_to_date" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-ok)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-ok)]">
                          <CheckCircle2 className="h-3 w-3" />
                          {t("settings.about.upToDate")}
                        </span>
                      )}
                      {updateStatus === "available" && updateInfo && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-selected)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-accent)]">
                          <Download className="h-3 w-3" />
                          {t("settings.about.available", {
                            version: updateInfo.version,
                          })}
                        </span>
                      )}
                      {updateStatus === "downloading" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-selected)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-accent)]">
                          {t("settings.about.downloading", {
                            progress:
                              updateTotalBytes && updateTotalBytes > 0
                                ? `${Math.min(100, Math.round((updateDownloadedBytes / updateTotalBytes) * 100))}%`
                                : `${(updateDownloadedBytes / (1024 * 1024)).toFixed(1)} MB`,
                          })}
                        </span>
                      )}
                      {updateStatus === "downloaded" && updateInfo && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-ok)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-ok)]">
                          <CheckCircle2 className="h-3 w-3" />
                          {t("settings.about.readyToInstall", {
                            version: updateInfo.version,
                          })}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {updateStatus === "available" && (
                      <button
                        type="button"
                        onClick={() => void downloadUpdate()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-3 text-xs font-medium text-white transition hover:brightness-110"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t("update.btn.updateNow")}
                      </button>
                    )}

                    {updateStatus === "downloaded" && (
                      <button
                        type="button"
                        onClick={() => void installAndRelaunch()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-3 text-xs font-medium text-white transition hover:brightness-110"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {t("update.btn.installRestart")}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={
                        updateStatus === "checking" ||
                        updateStatus === "downloading" ||
                        updateStatus === "installing"
                      }
                      onClick={() =>
                        void checkForUpdates({
                          silent: false,
                          openDialogOnResult: false,
                        })
                      }
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition disabled:opacity-50 ${
                        updateStatus === "available" ||
                        updateStatus === "downloaded"
                          ? "border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          : "bg-[var(--text-accent)] text-white hover:brightness-110"
                      }`}
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          updateStatus === "checking" ? "animate-spin" : ""
                        }`}
                      />
                      {updateStatus === "checking"
                        ? t("settings.about.checking")
                        : t("settings.about.checkNow")}
                    </button>

                    {(updateStatus === "available" ||
                      updateStatus === "downloading" ||
                      updateStatus === "downloaded") && (
                      <button
                        type="button"
                        onClick={openUpdateDialog}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                      >
                        {t("update.btn.viewDetails")}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        void openExternalUrl(GITHUB_RELEASES_URL).catch(
                          () => {},
                        )
                      }
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {t("settings.about.openReleases")}
                    </button>
                  </div>

                  {updateStatus === "error" && (
                    <div className="mt-3 space-y-1.5 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--bg-log-error)] px-3 py-2.5 text-xs leading-relaxed text-[var(--status-danger)]">
                      <div>{t(getUpdateErrorMessageKey(updateErrorKind))}</div>
                      {updateErrorMessage && (
                        <details className="text-[11px] text-[var(--text-muted)]">
                          <summary className="cursor-pointer select-none hover:text-[var(--text-secondary)]">
                            {t("update.error.technicalDetails")}
                          </summary>
                          <div className="mt-1 break-all font-mono-log text-[11px]">
                            {updateErrorMessage}
                          </div>
                        </details>
                      )}
                    </div>
                  )}

                  {ignoredUpdateVersion && (
                    <div className="mt-3 flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
                      <span>
                        {t("settings.about.ignoredNote", {
                          version: ignoredUpdateVersion,
                        })}
                      </span>
                      <button
                        type="button"
                        onClick={() => setIgnoredUpdateVersion(null)}
                        className="font-medium text-[var(--text-accent)] hover:underline"
                      >
                        {t("settings.about.clearIgnored")}
                      </button>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4">
                  <div className="py-3.5">
                    <SettingRow title={t("settings.about.autoCheck")}>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoCheckUpdates}
                        onClick={() => setAutoCheckUpdates(!autoCheckUpdates)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                          autoCheckUpdates
                            ? "bg-[var(--text-accent)]"
                            : "bg-[var(--border-strong)]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                            autoCheckUpdates ? "translate-x-4.5" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </SettingRow>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

function SettingRow({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 font-medium text-[var(--text-primary)]">
        {title}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SegmentedChoices<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (val: T) => void;
}) {
  return (
    <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={`rounded-md px-2.5 py-0.5 transition ${
            value === opt.value
              ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

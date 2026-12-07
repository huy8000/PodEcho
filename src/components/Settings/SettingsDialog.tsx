import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Import,
  Palette,
  Plus,
  RotateCcw,
  Server,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { removeKubeconfig } from "../../api/tauri";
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
import { SelectMenu } from "../ui/SelectMenu";
import { requestCurrentScrollTop } from "../Workbench/logScroll";

export function SettingsDialog() {
  const { t } = useI18n();
  const {
    settingsOpen,
    settingsTab,
    themeMode,
    language,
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

  const customKubectlPath = preferences?.customKubectlPath ?? "";
  const profiles = preferences?.kubeconfigs ?? [];
  const activeClusterId = preferences?.activeKubeconfigId ?? null;

  const dialogRef = useRef<HTMLDialogElement>(null);
  const [kubectlInput, setKubectlInput] = useState("");
  const [savingEnv, setSavingEnv] = useState(false);
  const [envFeedback, setEnvFeedback] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [clusterWorking, setClusterWorking] = useState(false);
  const [clusterError, setClusterError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (settingsOpen) {
      if (!dialog.open) dialog.showModal();
      setKubectlInput(customKubectlPath);
      setEnvFeedback(null);
      setConfirmDeleteId(null);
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
      id: "environment",
      label: t("settings.tab.environment"),
      icon: <Wrench className="h-3.5 w-3.5 shrink-0" />,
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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="settings-dialog-title"
      onClose={closeSettings}
      onPointerDown={handlePointerDown}
      className="h-[540px] max-h-[85vh] w-[700px] max-w-[94vw] overflow-hidden"
    >
      <div className="flex h-full">
        {/* 左侧 macOS 风格导航栏 */}
        <aside className="flex w-[176px] shrink-0 flex-col gap-1 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3 select-none">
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
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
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
              className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
                    <SettingRow
                      title={t("settings.appearance")}
                      desc={t("settings.appearanceDesc")}
                    >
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
                    <SettingRow
                      title={t("settings.language")}
                      desc={t("settings.languageDesc")}
                    >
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
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-3">
                  <div className="font-medium text-[var(--text-primary)]">
                    {t("settings.uiFont")}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {t("settings.uiFontDesc")}
                  </p>
                </div>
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
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {t("kubeconfig.description")}
                  </p>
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
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      <Import className="h-3 w-3" />
                      <span>{t("kubeconfig.importSystem")}</span>
                    </button>
                    <button
                      type="button"
                      disabled={clusterWorking || Boolean(switching)}
                      onClick={() => openClusterDialog({ kind: "add" })}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--text-accent)] px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:brightness-110 disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{t("kubeconfig.newConnection")}</span>
                    </button>
                  </div>
                </div>

                {clusterError && (
                  <p role="alert" className="break-words text-[var(--status-danger)]">
                    {clusterError}
                  </p>
                )}

                {profiles.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-strong)] px-4 py-6 text-center text-[var(--text-muted)]">
                    {t("kubeconfig.emptyList")}
                  </div>
                ) : (
                  <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-4">
                    {profiles.map((profile) => {
                      const isActive = profile.id === activeClusterId;
                      const isConfirming = confirmDeleteId === profile.id;
                      const subtitle =
                        profile.server || profile.contextName || "";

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
                                {profile.group && (
                                  <span className="shrink-0 rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    {profile.group}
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
                                  disabled={clusterWorking || Boolean(switching)}
                                  onClick={() => {
                                    setClusterError(null);
                                    void openCluster(profile.id)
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
                                disabled={clusterWorking || Boolean(switching)}
                                onClick={() =>
                                  openClusterDialog({ kind: "edit", profile })
                                }
                                className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                              >
                                {t("kubeconfig.edit")}
                              </button>
                              <button
                                type="button"
                                disabled={clusterWorking || Boolean(switching)}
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
                                      .finally(() => setClusterWorking(false));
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
            )}

            {settingsTab === "environment" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-medium text-[var(--text-primary)]">
                      {t("settings.env.kubectlStatus")}
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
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

                  {envStatus?.ok && (
                    <dl className="mt-3 space-y-1.5 border-t border-[var(--border-subtle)] pt-3 text-[11px]">
                      <div className="flex justify-between gap-3">
                        <dt className="shrink-0 text-[var(--text-muted)]">
                          {t("settings.env.detectedPath")}
                        </dt>
                        <dd
                          className="font-mono-log truncate text-[var(--text-primary)]"
                          data-tooltip={envStatus.kubectlPath ?? ""}
                        >
                          {envStatus.kubectlPath ?? "-"}
                        </dd>
                      </div>
                      {envStatus.kubectlVersion && (
                        <div className="flex justify-between gap-3">
                          <dt className="shrink-0 text-[var(--text-muted)]">
                            {t("settings.env.version")}
                          </dt>
                          <dd className="font-mono-log text-[var(--text-secondary)]">
                            {envStatus.kubectlVersion}
                          </dd>
                        </div>
                      )}
                    </dl>
                  )}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void applyKubectlPath(kubectlInput.trim() || null);
                  }}
                  className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-4"
                >
                  <div>
                    <label
                      htmlFor="settings-kubectl-path"
                      className="font-medium text-[var(--text-primary)]"
                    >
                      {t("settings.env.customPath")}
                    </label>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {t("settings.env.customPathDesc")}
                    </p>
                  </div>
                  <input
                    id="settings-kubectl-path"
                    type="text"
                    value={kubectlInput}
                    disabled={savingEnv}
                    spellCheck={false}
                    onChange={(e) => setKubectlInput(e.target.value)}
                    placeholder="/opt/homebrew/bin/kubectl"
                    className="font-mono-log w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-secondary)]">
                      {envFeedback ?? ""}
                    </span>
                    <div className="flex items-center gap-2">
                      {customKubectlPath && (
                        <button
                          type="button"
                          disabled={savingEnv}
                          onClick={() => {
                            setKubectlInput("");
                            void applyKubectlPath(null);
                          }}
                          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        >
                          {t("settings.env.resetAuto")}
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={savingEnv}
                        className="rounded-lg bg-[var(--text-accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:brightness-110 disabled:opacity-50"
                      >
                        {savingEnv ? t("env.saving") : t("settings.env.saveCheck")}
                      </button>
                    </div>
                  </div>
                </form>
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
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="font-medium text-[var(--text-primary)]">{title}</div>
        {desc && (
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{desc}</p>
        )}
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

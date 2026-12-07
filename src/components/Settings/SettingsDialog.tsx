import { useEffect, useMemo, useRef } from "react";
import { RotateCcw, X } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  resolveLogFontStack,
  useSettingsStore,
  type LanguageMode,
  type LogFontPreset,
  type LogThemeMode,
  type ThemeMode,
} from "../../stores/settingsStore";
import { SelectMenu } from "../ui/SelectMenu";
import { KubeconfigSettings } from "./KubeconfigSettings";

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

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (settingsOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [settingsOpen]);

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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="settings-dialog-title"
      onClose={closeSettings}
      onPointerDown={handlePointerDown}
      className="w-[560px] max-w-[92vw]"
    >
      <div className="flex flex-col">
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1
              id="settings-dialog-title"
              className="text-sm font-semibold text-[var(--text-primary)]"
            >
              {t("settings.title")}
            </h1>
            <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => openSettings("general")}
                aria-pressed={settingsTab === "general"}
                className={`rounded-md px-2.5 py-0.5 transition ${
                  settingsTab === "general"
                    ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t("settings.tab.general")}
              </button>
              <button
                type="button"
                onClick={() => openSettings("log_style")}
                aria-pressed={settingsTab === "log_style"}
                className={`rounded-md px-2.5 py-0.5 transition ${
                  settingsTab === "log_style"
                    ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t("settings.tab.logStyle")}
              </button>
              <button
                type="button"
                onClick={() => openSettings("kubeconfig")}
                aria-pressed={settingsTab === "kubeconfig"}
                className={`rounded-md px-2.5 py-0.5 transition ${
                  settingsTab === "kubeconfig"
                    ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t("settings.tab.kubeconfig")}
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={closeSettings}
            className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title={t("common.close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="scroller max-h-[75vh] overflow-y-auto p-5 text-xs">
          {settingsTab === "general" ? (
            <div className="space-y-5">
              {/* 语言 */}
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

              {/* 黑白外观模式 */}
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

              {/* 界面字体默认跟随系统 */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-3">
                <div className="font-medium text-[var(--text-primary)]">
                  {t("settings.uiFont")}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {t("settings.uiFontDesc")}
                </p>
              </div>
            </div>
          ) : settingsTab === "log_style" ? (
            <div className="space-y-4">
              {/* 日志画布配色 */}
              <SettingRow title={t("settings.logTheme")}>
                <SegmentedChoices<LogThemeMode>
                  value={logTheme}
                  onChange={setLogTheme}
                  options={[
                    { value: "follow", label: t("settings.logTheme.follow") },
                    { value: "dark", label: t("settings.logTheme.dark") },
                    { value: "light", label: t("settings.logTheme.light") },
                  ]}
                />
              </SettingRow>

              {/* 日志字体 */}
              <div className="space-y-2">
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
                    className="w-48"
                  />
                </div>
                {logFontPreset === "custom" && (
                  <input
                    type="text"
                    value={logCustomFont}
                    onChange={(e) => setLogCustomFont(e.target.value)}
                    placeholder={t("settings.customFontPlaceholder")}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
                  />
                )}
              </div>

              {/* 字号与行高 */}
              <div className="grid grid-cols-2 gap-4">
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
                    onChange={(e) => setLogLineHeight(Number(e.target.value))}
                    className="w-full accent-[var(--text-accent)]"
                  />
                </label>
              </div>

              {/* 行显示项 */}
              <SettingRow title={t("settings.displayFields")}>
                <div className="flex items-center gap-4">
                  <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={logShowLineNumbers}
                      onChange={(e) => setLogShowLineNumbers(e.target.checked)}
                      className="accent-[var(--text-accent)]"
                    />
                    <span>{t("settings.showLineNumbers")}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={logShowTimestamp}
                      onChange={(e) => setLogShowTimestamp(e.target.checked)}
                      className="accent-[var(--text-accent)]"
                    />
                    <span>{t("settings.showTimestamp")}</span>
                  </label>
                </div>
              </SettingRow>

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
                      rowCls: "border-l-2 border-[var(--status-warn)] bg-[var(--bg-log-warn)]",
                      msg: "Redis connection pool latency high (84ms)",
                    },
                    {
                      id: 103,
                      ts: "13:16:42.019",
                      lvl: "ERR",
                      lvlCls: "text-[var(--status-danger)]",
                      rowCls: "border-l-2 border-[var(--status-danger)] bg-[var(--bg-log-error)]",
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
          ) : null}
          <div hidden={settingsTab !== "kubeconfig"}>
            <KubeconfigSettings />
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

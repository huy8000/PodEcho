import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import {
  AlertTriangle,
  Eraser,
  Lock,
  PlugZap,
  RefreshCw,
  Terminal as TerminalIcon,
  XCircle,
} from "lucide-react";
import {
  closeTerminalSession,
  resizeTerminalSession,
  startTerminalSession,
  writeTerminalInput,
} from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { formatKubectlError, type KubectlError } from "../../types/k8s";

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function ContainerTerminalTab() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    terminalTarget,
    preferences,
  } = useAppStore();

  const activeProfile = useMemo(
    () =>
      preferences?.kubeconfigs.find(
        (k) => k.id === preferences?.activeKubeconfigId,
      ) ?? null,
    [preferences],
  );
  const isReadOnly = Boolean(activeProfile?.readOnly);

  const logTheme = useSettingsStore((s) => s.logTheme);
  const themeMode = useSettingsStore((s) => s.themeMode);
  const isLightTerminal = useMemo(() => {
    if (logTheme === "light") return true;
    if (logTheme === "dark") return false;
    if (themeMode === "light") return true;
    if (themeMode === "dark") return false;
    return !document.documentElement.classList.contains("dark");
  }, [logTheme, themeMode]);

  const pods = useMemo(() => selectedTarget?.pods ?? [], [selectedTarget]);
  const [podName, setPodName] = useState(
    () => terminalTarget?.podName ?? pods[0]?.name ?? "",
  );
  const selectedPod = useMemo(
    () => pods.find((p) => p.name === podName) ?? pods[0] ?? null,
    [pods, podName],
  );
  const [containerName, setContainerName] = useState(
    () =>
      terminalTarget?.containerName ??
      selectedPod?.containers[0]?.name ??
      "",
  );
  const [shell, setShell] = useState<string>("auto");
  const [status, setStatus] = useState<
    "idle" | "connecting" | "connected" | "exited" | "error"
  >("idle");
  const [exitInfo, setExitInfo] = useState<{
    message: string | null;
    hint: string | null;
  } | null>(null);
  const [error, setError] = useState<KubectlError | null>(null);
  const [connectNonce, setConnectNonce] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (terminalTarget) {
      setPodName(terminalTarget.podName);
      setContainerName(terminalTarget.containerName);
    }
  }, [terminalTarget]);

  useEffect(() => {
    if (pods.length > 0 && !pods.some((p) => p.name === podName)) {
      setPodName(pods[0].name);
    }
  }, [pods, podName]);

  useEffect(() => {
    if (
      selectedPod &&
      !selectedPod.containers.some((c) => c.name === containerName)
    ) {
      setContainerName(selectedPod.containers[0]?.name ?? "");
    }
  }, [selectedPod, containerName]);

  const disconnect = useCallback(async () => {
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid !== null) {
      await closeTerminalSession(sid).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (isReadOnly || !containerRef.current || !selectedContext || !selectedNamespace || !podName || !containerName) {
      return;
    }

    let disposed = false;
    const host = containerRef.current;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily:
        "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      theme: isLightTerminal
        ? {
            background: "#ffffff",
            foreground: "#1e293b",
            cursor: "#0284c7",
            selectionBackground: "#bae6fd",
          }
        : {
            background: "#0b0f17",
            foreground: "#e5e7eb",
            cursor: "#38bdf8",
          },
      scrollback: 5000,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    fitAddon.fit();
    const rafId = requestAnimationFrame(() => {
      if (!disposed) fitAddon.fit();
    });
    term.focus();

    terminalRef.current = term;
    fitRef.current = fitAddon;

    setStatus("connecting");
    setExitInfo(null);
    setError(null);

    const encoder = new TextEncoder();
    const dataDisposable = term.onData((data) => {
      const sid = sessionIdRef.current;
      if (sid === null) return;
      const bytes = Array.from(encoder.encode(data));
      void writeTerminalInput(sid, bytes).catch(() => {});
    });

    const resizeObserver = new ResizeObserver(() => {
      if (disposed) return;
      fitAddon.fit();
      const sid = sessionIdRef.current;
      if (sid !== null && term.cols > 0 && term.rows > 0) {
        void resizeTerminalSession(sid, term.cols, term.rows).catch(() => {});
      }
    });
    resizeObserver.observe(host);

    void startTerminalSession(
      {
        context: selectedContext,
        namespace: selectedNamespace,
        podName,
        containerName,
        shell: shell === "auto" ? null : shell,
        cols: Math.max(20, term.cols || 80),
        rows: Math.max(5, term.rows || 24),
      },
      (event) => {
        if (disposed) return;
        if (event.type === "started") {
          sessionIdRef.current = event.sessionId;
          setStatus("connected");
          fitAddon.fit();
          if (term.cols > 0 && term.rows > 0) {
            void resizeTerminalSession(
              event.sessionId,
              term.cols,
              term.rows,
            ).catch(() => {});
          }
        } else if (event.type === "output") {
          term.write(decodeBase64ToBytes(event.dataBase64));
        } else if (event.type === "exited") {
          if (sessionIdRef.current === event.sessionId) {
            sessionIdRef.current = null;
          }
          setStatus("exited");
          setExitInfo({ message: event.message, hint: event.hint });
        } else if (event.type === "error") {
          setStatus("error");
          setError(event.error);
        }
      },
    )
      .then((sid) => {
        if (disposed) {
          void closeTerminalSession(sid).catch(() => {});
        } else {
          sessionIdRef.current = sid;
        }
      })
      .catch((err) => {
        if (disposed) return;
        const kerr: KubectlError =
          typeof err === "object" && err !== null && "kind" in err
            ? (err as KubectlError)
            : {
                kind: "command_failed",
                exit_code: null,
                detail: typeof err === "string" ? err : String(err),
              };
        setStatus("error");
        setError(kerr);
      });

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      dataDisposable.dispose();
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid !== null) {
        void closeTerminalSession(sid).catch(() => {});
      }
      term.dispose();
      terminalRef.current = null;
      fitRef.current = null;
    };
  }, [
    isReadOnly,
    selectedContext,
    selectedNamespace,
    podName,
    containerName,
    shell,
    connectNonce,
    isLightTerminal,
  ]);

  if (isReadOnly) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[var(--bg-window)] p-6">
        <div className="max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-500/15 text-[var(--status-warn)]">
            <Lock className="h-5 w-5" />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
            {t("term.readOnlyTitle")}
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            {t("term.readOnlyDesc")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
        isLightTerminal ? "bg-white" : "bg-[#0b0f17]"
      }`}
    >
      {/* 终端工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <TerminalIcon className="h-3.5 w-3.5 text-[var(--text-accent)]" />
            <span className="text-[11px] text-[var(--text-muted)]">
              {t("term.pod")}
            </span>
            <select
              value={podName}
              onChange={(e) => setPodName(e.target.value)}
              className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 font-mono-log text-[11px] text-[var(--text-primary)] outline-none"
            >
              {pods.map((p) => (
                <option key={p.uid} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">
              {t("term.container")}
            </span>
            <select
              value={containerName}
              onChange={(e) => setContainerName(e.target.value)}
              className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 font-mono-log text-[11px] text-[var(--text-primary)] outline-none"
            >
              {(selectedPod?.containers ?? []).map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">
              {t("term.shell")}
            </span>
            <select
              value={shell}
              onChange={(e) => setShell(e.target.value)}
              className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 font-mono-log text-[11px] text-[var(--text-primary)] outline-none"
            >
              <option value="auto">{t("term.shellAuto")}</option>
              <option value="/bin/bash">/bin/bash</option>
              <option value="/bin/sh">/bin/sh</option>
              <option value="/bin/ash">/bin/ash</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              status === "connected"
                ? "bg-emerald-500/15 text-[var(--status-ok)]"
                : status === "connecting"
                  ? "bg-sky-500/15 text-sky-400"
                  : status === "error"
                    ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                    : "bg-[var(--bg-window)] text-[var(--text-secondary)]"
            }`}
          >
            {status === "connected"
              ? t("term.status.connected")
              : status === "connecting"
                ? t("term.status.connecting")
                : status === "error"
                  ? t("term.status.error")
                  : t("term.status.exited")}
          </span>

          <button
            type="button"
            onClick={() => terminalRef.current?.clear()}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Eraser className="h-3 w-3" />
            <span>{t("term.clear")}</span>
          </button>

          {status === "connected" && (
            <button
              type="button"
              onClick={() => void disconnect()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 text-[11px] text-[var(--status-danger)] hover:bg-[var(--bg-log-error)]"
            >
              <PlugZap className="h-3 w-3" />
              <span>{t("term.disconnect")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setConnectNonce((n) => n + 1)}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-[11px] text-[var(--text-primary)] hover:border-[var(--text-accent)]"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{t("term.reconnect")}</span>
          </button>
        </div>
      </div>

      {/* 退出/错误提示横幅 */}
      {error && (
        <div className="flex items-start gap-2 border-b border-[var(--status-danger)]/30 bg-[var(--bg-log-error)] px-4 py-2 text-xs text-[var(--status-danger)]">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <span className="font-semibold">
              {formatKubectlError(error).title}:{" "}
            </span>
            <span>{formatKubectlError(error).detail}</span>
          </div>
        </div>
      )}

      {status === "exited" && exitInfo && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs">
          <div className="flex items-start gap-2 text-[var(--status-warn)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                {exitInfo.message ?? t("term.status.exited")}
              </div>
              {exitInfo.hint && (
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  {exitInfo.hint}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setConnectNonce((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--text-accent)] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
          >
            <RefreshCw className="h-3 w-3" />
            <span>{t("term.reconnect")}</span>
          </button>
        </div>
      )}

      {/* xterm 画布 */}
      <div
        ref={containerRef}
        className="min-h-0 flex-1 overflow-hidden p-2"
      />
    </div>
  );
}

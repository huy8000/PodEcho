import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Lock, RotateCcw, ShieldAlert, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

export function RestartConfirmDialog() {
  const { t } = useI18n();
  const {
    preferences,
    pendingRestart,
    setPendingRestartMode,
    closeRestartDialog,
    confirmRestart,
  } = useAppStore();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const [standaloneAck, setStandaloneAck] = useState(false);
  const [prodConfirmInput, setProdConfirmInput] = useState("");

  const activeProfile = useMemo(
    () =>
      preferences?.kubeconfigs.find(
        (k) => k.id === preferences?.activeKubeconfigId,
      ) ?? null,
    [preferences],
  );
  const isReadOnly = Boolean(activeProfile?.readOnly);
  const isProduction = Boolean(activeProfile?.isProduction);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (pendingRestart) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [pendingRestart]);

  useEffect(() => {
    setStandaloneAck(false);
    setProdConfirmInput("");
  }, [pendingRestart?.id, pendingRestart?.mode]);

  if (!pendingRestart) return null;

  const {
    context,
    namespace,
    kind,
    name,
    pods,
    mode,
    rolloutPermission,
    checkingRolloutPerm,
    podDeletePermission,
    checkingPodDeletePerm,
    executing,
    completedPods,
    error,
  } = pendingRestart;

  const isDeployment = kind === "Deployment";
  const activeMode = isDeployment ? mode : "direct";
  const activeChecking =
    activeMode === "rollout" ? checkingRolloutPerm : checkingPodDeletePerm;
  const activePermission =
    activeMode === "rollout" ? rolloutPermission : podDeletePermission;

  const blockedByPerm = !activeChecking && activePermission?.allowed !== true;
  const noPodsForDirect = activeMode === "direct" && pods.length === 0;
  const hasStandalone =
    activeMode === "direct" && pods.some((p) => !p.ownerKind);
  const isManagedRecreate =
    activeMode === "direct" && pods.length > 0 && !hasStandalone;

  const ownerLabel = (() => {
    const firstOwned = pods.find((p) => p.ownerKind && p.ownerName);
    if (firstOwned?.ownerKind && firstOwned.ownerName) {
      return `${firstOwned.ownerKind}/${firstOwned.ownerName}`;
    }
    return kind !== "Pod" ? `${kind}/${name}` : "";
  })();

  const targetSummary =
    activeMode === "direct" && pods.length > 0
      ? pods.length === 1
        ? pods[0].name
        : t("restart.multiPods", { count: pods.length })
      : name;

  const prodExpectedName =
    activeMode === "direct" && pods.length === 1 ? pods[0].name : name;
  const prodConfirmed = !isProduction || prodConfirmInput.trim() === prodExpectedName;
  const standaloneConfirmed = !hasStandalone || standaloneAck;

  const confirmDisabled =
    isReadOnly ||
    executing ||
    activeChecking ||
    blockedByPerm ||
    noPodsForDirect ||
    !standaloneConfirmed ||
    !prodConfirmed;

  const dialogTitle = hasStandalone
    ? t("restart.deleteStandaloneTitle")
    : isManagedRecreate
      ? t("restart.recreateTitle")
      : t("restart.title");

  const confirmBtnText = activeChecking
    ? t("restart.checkingPerm")
    : executing
      ? t("restart.executing")
      : hasStandalone
        ? t("restart.deleteStandaloneBtn")
        : isManagedRecreate
          ? t("restart.recreateBtn")
          : t("restart.confirmBtn");

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="restart-confirm-title"
      onClose={closeRestartDialog}
      className="w-[460px] max-w-[92vw]"
    >
      <div className="p-5">
        <div className="flex items-center gap-2.5">
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
              hasStandalone
                ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
                : "bg-[var(--bg-sidebar)] text-[var(--status-warn)]"
            }`}
          >
            {hasStandalone ? (
              <Trash2 className="h-4 w-4" />
            ) : (
              <RotateCcw className="h-4 w-4" />
            )}
          </div>
          <h1
            id="restart-confirm-title"
            className="text-base font-semibold leading-none text-[var(--text-primary)]"
          >
            {dialogTitle}
          </h1>
        </div>

        <dl className="mt-4 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2.5 text-xs">
          <div className="flex justify-between gap-3">
            <dt className="shrink-0 text-[var(--text-muted)]">Context</dt>
            <dd
              className="font-mono-log truncate font-medium text-[var(--text-primary)]"
              data-tooltip={context}
            >
              {context}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="shrink-0 text-[var(--text-muted)]">Namespace</dt>
            <dd
              className="font-mono-log truncate font-medium text-[var(--text-primary)]"
              data-tooltip={namespace}
            >
              {namespace}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="shrink-0 text-[var(--text-muted)]">{kind}</dt>
            <dd
              className="font-mono-log truncate font-semibold text-[var(--status-warn)]"
              data-tooltip={targetSummary}
            >
              {targetSummary}
            </dd>
          </div>
        </dl>

        {isDeployment && (
          <div className="mt-3 space-y-2">
            <label
              className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                activeMode === "rollout"
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)]/60"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <input
                type="radio"
                name="restart-mode"
                value="rollout"
                checked={activeMode === "rollout"}
                disabled={executing || completedPods > 0}
                onChange={() => setPendingRestartMode("rollout")}
                className="h-3.5 w-3.5 shrink-0 accent-[var(--text-accent)]"
              />
              <span className="text-xs font-medium text-[var(--text-primary)]">
                {t("restart.mode.rollout")}
              </span>
            </label>

            <label
              className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
                activeMode === "direct"
                  ? "border-[var(--text-accent)] bg-[var(--bg-selected)]/60"
                  : "border-[var(--border-subtle)] bg-[var(--bg-window)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <input
                type="radio"
                name="restart-mode"
                value="direct"
                checked={activeMode === "direct"}
                disabled={executing || completedPods > 0}
                onChange={() => setPendingRestartMode("direct")}
                className="h-3.5 w-3.5 shrink-0 accent-[var(--text-accent)]"
              />
              <span className="text-xs font-medium text-[var(--text-primary)]">
                {t("restart.mode.direct")}
              </span>
            </label>
          </div>
        )}

        {isReadOnly && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-[var(--status-warn)]">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("restart.readOnlyBlocked")}</span>
          </div>
        )}

        {isManagedRecreate && ownerLabel && (
          <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
            {t("restart.recreateDesc", { owner: ownerLabel })}
          </div>
        )}

        {hasStandalone && (
          <div className="mt-3 space-y-2 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--bg-log-error)] px-3 py-2.5 text-[11px] text-[var(--status-danger)]">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t("restart.deleteStandaloneDesc")}</span>
            </div>
            <label className="flex cursor-pointer items-center gap-2 font-medium text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={standaloneAck}
                disabled={executing}
                onChange={(e) => setStandaloneAck(e.target.checked)}
                className="h-3.5 w-3.5 shrink-0 accent-[var(--status-danger)]"
              />
              <span>{t("restart.deleteStandaloneAck")}</span>
            </label>
          </div>
        )}

        {isProduction && !isReadOnly && (
          <div className="mt-3 space-y-2 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--bg-log-error)] px-3 py-2.5 text-[11px]">
            <div className="flex items-start gap-2 font-medium text-[var(--status-danger)]">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t("restart.prodWarning")}</span>
            </div>
            <div className="space-y-1">
              <label
                htmlFor="prod-confirm-input"
                className="block text-[11px] text-[var(--text-primary)]"
              >
                {t("restart.prodTypeLabel", { target: prodExpectedName })}
              </label>
              <input
                id="prod-confirm-input"
                type="text"
                value={prodConfirmInput}
                disabled={executing}
                onChange={(e) => setProdConfirmInput(e.target.value)}
                placeholder={prodExpectedName}
                className="font-mono-log h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-2.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--status-danger)]"
              />
            </div>
          </div>
        )}

        {!isReadOnly && blockedByPerm && activePermission?.reason && (
          <p className="mt-3 text-[11px] text-[var(--status-danger)]">
            {activePermission.reason}
          </p>
        )}

        {error && (
          <p className="mt-3 text-[11px] text-[var(--status-danger)]">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={executing}
            onClick={closeRestartDialog}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => {
              void confirmRestart();
            }}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-50 ${
              activeMode === "direct"
                ? "bg-[var(--status-danger)] hover:brightness-110"
                : "bg-[var(--status-warn)] hover:brightness-110"
            }`}
          >
            {confirmBtnText}
          </button>
        </div>
      </div>
    </dialog>
  );
}

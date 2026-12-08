import { useState } from "react";
import { Check, LayoutGrid, LoaderCircle, Network, Plus } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { requestCurrentScrollTop } from "../Workbench/logScroll";

const actionClass =
  "rounded-md p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--text-accent)] disabled:opacity-50";

export function ConnectionList() {
  const { t } = useI18n();
  const preferences = useAppStore((state) => state.preferences);
  const switching = useAppStore((state) => state.switchingKubeconfig);
  const switchKubeconfig = useAppStore((state) => state.switchKubeconfig);
  const returnToClustersHome = useAppStore(
    (state) => state.returnToClustersHome,
  );
  const openClusterDialog = useSettingsStore(
    (state) => state.openClusterDialog,
  );
  const [failure, setFailure] = useState<{
    activeId: number | null;
    message: string;
  } | null>(null);
  const activeId = preferences?.activeKubeconfigId ?? null;
  const connections = preferences?.kubeconfigs ?? [];
  const switchingTo =
    switching &&
    connections.find((connection) => connection.id === switching.id);

  return (
    <section
      aria-label={t("kubeconfig.connections")}
      className="shrink-0 px-2.5 pb-2.5"
    >
      <div className="mb-0.5 flex items-center justify-between pl-1.5">
        <h2 className="text-[11px] font-semibold text-[var(--text-secondary)]">
          {t("kubeconfig.connections")}
        </h2>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => returnToClustersHome(requestCurrentScrollTop())}
            className={actionClass}
            aria-label={t("sidebar.backHome")}
            title={t("sidebar.backHome")}
          >
            <LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => openClusterDialog({ kind: "add" })}
            className={actionClass}
            disabled={!preferences || !!switching}
            aria-label={t("kubeconfig.newConnection")}
            title={t("kubeconfig.newConnection")}
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {connections.length === 0 ? (
        <button
          type="button"
          onClick={() =>
            openClusterDialog({ kind: "add", initialImport: "system" })
          }
          className="mt-1 flex h-7 w-full items-center gap-2 rounded-md border border-dashed border-[var(--border-strong)] px-2 text-left text-[11px] text-[var(--text-muted)] transition hover:border-[var(--text-accent)] hover:text-[var(--text-accent)]"
        >
          <Plus aria-hidden="true" className="h-3 w-3 shrink-0" />
          <span className="truncate">{t("kubeconfig.sidebarEmpty")}</span>
        </button>
      ) : (
        <ul className="scroller max-h-32 space-y-0.5 overflow-y-auto p-0.5">
          {connections.map(({ id, name, server, contextName, isProduction, readOnly }) => {
            const active = id === activeId;
            const pending = switching?.id === id;
            const tip =
              server || contextName ? `${name}\n${server ?? contextName}` : name;
            return (
              <li key={id}>
                <button
                  type="button"
                  title={tip}
                  aria-current={active ? "true" : undefined}
                  aria-disabled={active || !!switching || !preferences}
                  onClick={async () => {
                    if (active || switching || !preferences) return;
                    setFailure(null);
                    try {
                      await switchKubeconfig(id, requestCurrentScrollTop());
                    } catch (error) {
                      setFailure({
                        activeId,
                        message:
                          error instanceof Error ? error.message : String(error),
                      });
                    }
                  }}
                  className={`flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-[var(--text-accent)] ${
                    active
                      ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Network aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {isProduction && (
                    <span className="shrink-0 rounded bg-[var(--bg-log-error)] px-1 py-0.2 text-[9px] font-semibold text-[var(--status-danger)]">
                      {t("safety.badgeProd")}
                    </span>
                  )}
                  {readOnly && (
                    <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.2 text-[9px] font-semibold text-[var(--status-warn)]">
                      {t("safety.badgeReadOnly")}
                    </span>
                  )}
                  {pending ? (
                    <LoaderCircle
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none"
                    />
                  ) : (
                    active && (
                      <Check
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0"
                      />
                    )
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <span role="status" className="sr-only">
        {switchingTo
          ? t("kubeconfig.switchingTo", { name: switchingTo.name })
          : ""}
      </span>
      {failure?.activeId === activeId && (
        <p
          role="alert"
          className="mt-1.5 break-words px-1.5 text-[11px] leading-relaxed text-[var(--status-danger)]"
        >
          {failure.message}
        </p>
      )}
    </section>
  );
}

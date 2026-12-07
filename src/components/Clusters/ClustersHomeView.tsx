import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Import,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  Server,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { removeKubeconfig } from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";

export function ClustersHomeView() {
  const { t } = useI18n();
  const preferences = useAppStore((s) => s.preferences);
  const switching = useAppStore((s) => s.switchingKubeconfig);
  const openCluster = useAppStore((s) => s.openCluster);
  const applyKubeconfigPreferences = useAppStore(
    (s) => s.applyKubeconfigPreferences,
  );
  const openSettings = useSettingsStore((s) => s.openSettings);
  const openClusterDialog = useSettingsStore((s) => s.openClusterDialog);

  const [query, setQuery] = useState("");
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const profiles = preferences?.kubeconfigs ?? [];
  const lastActiveId = preferences?.activeKubeconfigId ?? null;

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const p of profiles) {
      if (p.group?.trim()) set.add(p.group.trim());
    }
    return Array.from(set);
  }, [profiles]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return profiles.filter((p) => {
      if (selectedGroup && (p.group?.trim() ?? "") !== selectedGroup) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.group?.toLowerCase().includes(q) ?? false) ||
        (p.note?.toLowerCase().includes(q) ?? false) ||
        (p.server?.toLowerCase().includes(q) ?? false) ||
        (p.contextName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [profiles, query, selectedGroup]);

  const handleOpenCluster = async (id: number) => {
    if (switching || deletingId !== null) return;
    setError(null);
    try {
      await openCluster(id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const handleDeleteCluster = async (id: number) => {
    if (deletingId !== null || switching) return;
    setDeletingId(id);
    setError(null);
    try {
      const updated = await removeKubeconfig(id);
      applyKubeconfigPreferences(updated);
      setConfirmDeleteId(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <main className="flex h-full flex-1 flex-col bg-[var(--bg-window)] select-none">
      {/* 顶部 macOS 红绿灯安全拖拽区：左上角保持留白，操作置于右侧 */}
      <header
        data-tauri-drag-region
        className="flex h-11 shrink-0 items-center justify-end gap-2 pl-[84px] pr-5"
      >
        {profiles.length > 3 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("home.searchPlaceholder")}
              className="h-7 w-48 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-6 text-xs text-[var(--text-primary)] outline-none transition focus:border-[var(--text-accent)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {profiles.length > 0 && (
          <button
            type="button"
            onClick={() => openClusterDialog({ kind: "add" })}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-[var(--text-accent)] px-2.5 text-xs font-medium text-white transition hover:brightness-110"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("kubeconfig.newConnection")}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => openSettings("general")}
          className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          title={t("sidebar.settings")}
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </header>

      {/* 主内容区 */}
      <div className="scroller flex-1 overflow-y-auto px-6 pb-8 pt-2">
        {profiles.length === 0 ? (
          <div className="flex h-full items-center justify-center pb-10">
            <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-7 text-center shadow-xs">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--bg-selected)] text-[var(--text-accent)]">
                <Server className="h-5 w-5" />
              </div>
              <h1 className="mt-4 text-base font-semibold text-[var(--text-primary)]">
                {t("kubeconfig.emptyTitle")}
              </h1>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                {t("kubeconfig.emptyDesc")}
              </p>

              <div className="mt-6 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() =>
                    openClusterDialog({ kind: "add", initialImport: "system" })
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--text-accent)] px-4 py-2.5 text-xs font-medium text-white transition hover:brightness-110"
                >
                  <Import className="h-4 w-4" />
                  <span>{t("kubeconfig.importSystem")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => openClusterDialog({ kind: "add" })}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-window)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t("kubeconfig.newConnection")}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-5xl space-y-4">
            {/* 主区标题与分组筛选 */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <h1 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
                  {t("home.title")}
                </h1>
                <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                  {profiles.length}
                </span>
              </div>

              {groups.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSelectedGroup(null)}
                    className={`rounded-lg px-2.5 py-1 text-xs transition ${
                      selectedGroup === null
                        ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {t("home.allGroups")}
                  </button>
                  {groups.map((grp) => (
                    <button
                      key={grp}
                      type="button"
                      onClick={() =>
                        setSelectedGroup(selectedGroup === grp ? null : grp)
                      }
                      className={`rounded-lg px-2.5 py-1 text-xs transition ${
                        selectedGroup === grp
                          ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {grp}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--bg-log-error)] px-3.5 py-2.5 text-xs text-[var(--status-danger)]"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{error}</span>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {filtered.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-strong)] py-12 text-center text-xs text-[var(--text-muted)]">
                {t("home.noSearchMatch")}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {filtered.map((profile) => {
                  const isOpening = switching?.id === profile.id;
                  const isLastOpened = profile.id === lastActiveId;
                  const isConfirmingDelete = confirmDeleteId === profile.id;
                  const isDeleting = deletingId === profile.id;

                  return (
                    <div
                      key={profile.id}
                      className="group relative flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition hover:border-[var(--border-strong)] hover:shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                              isLastOpened
                                ? "bg-[var(--bg-selected)] text-[var(--text-accent)]"
                                : "bg-[var(--bg-window)] text-[var(--text-secondary)]"
                            }`}
                          >
                            <Server className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <div
                              className="truncate text-sm font-semibold text-[var(--text-primary)]"
                              data-tooltip={profile.name}
                            >
                              {profile.name}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1">
                              {profile.group && (
                                <span className="rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                  {profile.group}
                                </span>
                              )}
                              {isLastOpened && (
                                <span className="rounded bg-[var(--bg-selected)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-accent)]">
                                  {t("home.lastOpened")}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                          <button
                            type="button"
                            disabled={Boolean(switching) || isDeleting}
                            onClick={() =>
                              openClusterDialog({ kind: "edit", profile })
                            }
                            className="rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            title={t("kubeconfig.edit")}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(switching) || isDeleting}
                            onClick={() =>
                              setConfirmDeleteId(
                                isConfirmingDelete ? null : profile.id,
                              )
                            }
                            className="rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-log-error)] hover:text-[var(--status-danger)]"
                            title={t("kubeconfig.remove")}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-3 space-y-1 text-[11px]">
                        {profile.note && (
                          <div
                            className="truncate text-[var(--text-secondary)]"
                            data-tooltip={profile.note}
                          >
                            {profile.note}
                          </div>
                        )}
                        {profile.server && (
                          <div
                            className="font-mono-log truncate text-[var(--text-secondary)]"
                            data-tooltip={profile.server}
                          >
                            {profile.server}
                          </div>
                        )}
                        {profile.contextName && (
                          <div
                            className="font-mono-log truncate text-[var(--text-muted)]"
                            data-tooltip={profile.contextName}
                          >
                            Context: {profile.contextName}
                          </div>
                        )}
                      </div>

                      {isConfirmingDelete ? (
                        <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--bg-log-error)] px-2.5 py-1.5 text-[11px]">
                          <span className="truncate text-[var(--status-danger)]">
                            {t("home.confirmDelete")}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-md px-2 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            >
                              {t("common.cancel")}
                            </button>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleDeleteCluster(profile.id)}
                              className="rounded-md bg-[var(--status-danger)] px-2 py-0.5 font-medium text-white hover:brightness-110 disabled:opacity-50"
                            >
                              {t("kubeconfig.remove")}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(switching) || isDeleting}
                          onClick={() => void handleOpenCluster(profile.id)}
                          className="mt-4 flex w-full items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--text-accent)]/60 hover:bg-[var(--bg-selected)]/40 hover:text-[var(--text-accent)] disabled:opacity-60"
                        >
                          <span>
                            {isOpening ? t("home.opening") : t("home.open")}
                          </span>
                          {isOpening ? (
                            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ArrowRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

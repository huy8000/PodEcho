import { useEffect, useState } from "react";
import { FolderOpen, Plus } from "lucide-react";
import {
  addKubeconfig,
  chooseKubeconfigFile,
  removeKubeconfig,
  renameKubeconfig,
} from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { requestCurrentScrollTop } from "../Workbench/logScroll";
import type { AppPreferences, KubeconfigProfile } from "../../types/k8s";

const buttonClass =
  "shrink-0 rounded-md px-2 py-1.5 font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--text-accent)] disabled:opacity-50";
const inputClass =
  "w-full min-w-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2 text-[var(--text-primary)] focus:border-[var(--text-accent)] focus:outline-none";

interface Draft {
  id: number | null;
  name: string;
  path: string;
  connectOnAdd?: boolean;
}

export function KubeconfigSettings() {
  const { t } = useI18n();
  const preferences = useAppStore((state) => state.preferences);
  const apply = useAppStore((state) => state.applyKubeconfigPreferences);
  const switchKubeconfig = useAppStore((state) => state.switchKubeconfig);
  const switching = useAppStore((state) => state.switchingKubeconfig);
  const editorRequest = useSettingsStore(
    (state) => state.kubeconfigEditorRequest,
  );
  const consumeKubeconfigEditorRequest = useSettingsStore(
    (state) => state.consumeKubeconfigEditorRequest,
  );
  const closeSettings = useSettingsStore((state) => state.closeSettings);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removeId, setRemoveId] = useState<number | null>(null);
  const [working, setWorking] = useState(false);
  const busy = working || switching !== null;
  const [error, setError] = useState<string | null>(null);
  const activeId = preferences?.activeKubeconfigId ?? null;
  const profiles = preferences?.kubeconfigs ?? [];

  useEffect(() => {
    if (editorRequest === 0) return;
    setDraft({ id: null, name: "", path: "", connectOnAdd: true });
    setRemoveId(null);
    setError(null);
    consumeKubeconfigEditorRequest();
  }, [editorRequest, consumeKubeconfigEditorRequest]);

  const run = async (operation: () => Promise<void>) => {
    setWorking(true);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setWorking(false);
    }
  };

  const mutate = (
    operation: () => Promise<AppPreferences>,
    onSuccess?: () => void,
  ) => {
    void run(async () => {
      const scrollTop = requestCurrentScrollTop();
      apply(await operation(), scrollTop);
      onSuccess?.();
    });
  };

  const edit = (profile?: KubeconfigProfile) => {
    setError(null);
    setRemoveId(null);
    setDraft(profile ? { ...profile } : { id: null, name: "", path: "" });
  };

  const browse = () => {
    void run(async () => {
      const path = await chooseKubeconfigFile();
      if (!path) return;
      setDraft(
        (current) =>
          current && {
            ...current,
            path,
            name: current.name || (path.split(/[\\/]/).at(-1) ?? ""),
          },
      );
    });
  };

  const isAdding = draft?.id === null;
  return (
    <section aria-labelledby="kubeconfig-title" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2
            id="kubeconfig-title"
            className="font-semibold text-[var(--text-primary)]"
          >
            {t("kubeconfig.title")}
          </h2>
          <p className="mt-1 max-w-[38ch] leading-relaxed text-[var(--text-secondary)]">
            {t("kubeconfig.description")}
          </p>
        </div>
        <button
          type="button"
          disabled={busy || !preferences}
          onClick={() => edit()}
          className={`${buttonClass} inline-flex items-center gap-1 border border-[var(--border-strong)] bg-[var(--bg-surface)]`}
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          {t("kubeconfig.add")}
        </button>
      </div>

      {draft && (
        <form
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-window)] p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const { id, name, path, connectOnAdd } = draft;
            if (id !== null) {
              mutate(
                () => renameKubeconfig(id, name),
                () => setDraft(null),
              );
              return;
            }
            void run(async () => {
              const scrollTop = requestCurrentScrollTop();
              const trimmedPath = path.trim();
              const updated = await addKubeconfig(name, trimmedPath);
              apply(updated, scrollTop);
              setDraft(null);
              if (connectOnAdd) {
                const added = updated.kubeconfigs.find(
                  (profile) => profile.path === trimmedPath,
                );
                if (added) await switchKubeconfig(added.id, scrollTop);
                closeSettings();
              }
            });
          }}
        >
          <div className="space-y-1">
            <label
              htmlFor="kubeconfig-name"
              className="font-medium text-[var(--text-primary)]"
            >
              {t("kubeconfig.name")}
            </label>
            <input
              id="kubeconfig-name"
              className={inputClass}
              value={draft.name}
              autoFocus
              required
              maxLength={80}
              disabled={busy}
              autoComplete="off"
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
            />
          </div>
          {isAdding && (
            <div className="space-y-1">
              <label
                htmlFor="kubeconfig-path"
                className="font-medium text-[var(--text-primary)]"
              >
                {t("kubeconfig.path")}
              </label>
              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <input
                  id="kubeconfig-path"
                  className={`${inputClass} font-mono-log`}
                  value={draft.path}
                  required
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("kubeconfig.pathPlaceholder")}
                  onChange={(event) =>
                    setDraft({ ...draft, path: event.target.value })
                  }
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={browse}
                  className={`${buttonClass} inline-flex items-center gap-1.5 border border-[var(--border-strong)]`}
                >
                  <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" />
                  {t("kubeconfig.browse")}
                </button>
              </div>
            </div>
          )}
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              disabled={busy}
              className={buttonClass}
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={
                busy || !draft.name.trim() || (isAdding && !draft.path.trim())
              }
              className={`${buttonClass} bg-[var(--bg-selected)] text-[var(--text-accent)]`}
            >
              {t(
                draft.connectOnAdd
                  ? "kubeconfig.addAndConnect"
                  : isAdding
                    ? "kubeconfig.add"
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

      <ul
        aria-label={t("kubeconfig.title")}
        className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]"
      >
        <li className="flex items-center justify-between gap-2 py-2.5">
          <div className="min-w-0">
            <div className="font-medium text-[var(--text-primary)]">
              {t("kubeconfig.system")}
            </div>
            <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {t("kubeconfig.systemDescription")}
            </div>
          </div>
          {activeId === null ? (
            <span className="shrink-0 px-2 font-medium text-[var(--text-accent)]">
              {t("kubeconfig.active")}
            </span>
          ) : (
            <button
              type="button"
              disabled={busy}
              className={buttonClass}
              onClick={() =>
                void run(() =>
                  switchKubeconfig(null, requestCurrentScrollTop()),
                )
              }
            >
              {t("kubeconfig.use")}
            </button>
          )}
        </li>
        {profiles.map((profile) => (
          <li key={profile.id} className="space-y-1 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
              <div className="min-w-0 flex-1 basis-44">
                <div
                  className="truncate font-medium text-[var(--text-primary)]"
                  title={profile.name}
                >
                  {profile.name}
                </div>
                <div
                  className="mt-0.5 truncate font-mono-log text-[11px] text-[var(--text-secondary)]"
                  title={profile.path}
                >
                  {profile.path}
                </div>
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
                        switchKubeconfig(profile.id, requestCurrentScrollTop()),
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
                  aria-label={t("kubeconfig.renameNamed", {
                    name: profile.name,
                  })}
                  onClick={() => edit(profile)}
                >
                  {t("kubeconfig.rename")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className={buttonClass}
                  aria-label={t("kubeconfig.removeNamed", {
                    name: profile.name,
                  })}
                  onClick={() => {
                    setDraft(null);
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
                      mutate(
                        () => removeKubeconfig(profile.id),
                        () => setRemoveId(null),
                      )
                    }
                  >
                    {t("kubeconfig.confirmRemove")}
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="leading-relaxed text-[var(--text-secondary)]">
        {t("kubeconfig.switchNote")}
      </p>
    </section>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { Box, CornerDownLeft, Search } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import type { PodItem, WorkloadKind } from "../../types/k8s";

interface SearchCandidate {
  id: string;
  uid: string;
  kind: WorkloadKind;
  name: string;
  subtitle: string;
  pods: PodItem[];
  relatedUids: string[];
  desiredReplicas?: number;
  readyReplicas?: number;
}

const KIND_BADGE: Record<WorkloadKind, string> = {
  Deployment: "text-[var(--text-accent)] bg-[var(--bg-selected)]",
  StatefulSet: "text-violet-600 dark:text-violet-400 bg-[var(--bg-window)]",
  Job: "text-[var(--status-warn)] bg-[var(--bg-window)]",
  Pod: "text-[var(--text-secondary)] bg-[var(--bg-window)]",
};

export function CommandPalette() {
  const { t } = useI18n();
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    resources,
    selectedContext,
    selectedNamespace,
    openTargetLogs,
  } = useAppStore();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const candidates = useMemo<SearchCandidate[]>(() => {
    if (!resources) return [];
    const list: SearchCandidate[] = [];

    if (resources.deployments.status === "loaded") {
      for (const d of resources.deployments.data) {
        if (d.pods.length > 0) {
          list.push({
            id: `deploy:${d.uid}`,
            uid: d.uid,
            kind: "Deployment",
            name: d.name,
            subtitle: `${d.readyReplicas}/${d.desiredReplicas} 就绪 · ${d.pods.length} 个 Pod`,
            pods: d.pods,
            relatedUids: d.relatedUids,
            desiredReplicas: d.desiredReplicas,
            readyReplicas: d.readyReplicas,
          });
        }
      }
    }
    if (resources.statefulsets.status === "loaded") {
      for (const s of resources.statefulsets.data) {
        if (s.pods.length > 0) {
          list.push({
            id: `sts:${s.uid}`,
            uid: s.uid,
            kind: "StatefulSet",
            name: s.name,
            subtitle: `${s.readyReplicas}/${s.desiredReplicas} 就绪 · ${s.pods.length} 个 Pod`,
            pods: s.pods,
            relatedUids: s.relatedUids,
            desiredReplicas: s.desiredReplicas,
            readyReplicas: s.readyReplicas,
          });
        }
      }
    }
    if (resources.jobs.status === "loaded") {
      for (const j of resources.jobs.data) {
        if (j.pods.length > 0) {
          list.push({
            id: `job:${j.uid}`,
            uid: j.uid,
            kind: "Job",
            name: j.name,
            subtitle: `${j.pods.length} 个 Pod`,
            pods: j.pods,
            relatedUids: j.relatedUids,
            desiredReplicas: j.desiredReplicas,
            readyReplicas: j.readyReplicas,
          });
        }
      }
    }
    for (const p of resources.allPods) {
      list.push({
        id: `pod:${p.uid}`,
        uid: p.uid,
        kind: "Pod",
        name: p.name,
        subtitle: `${p.phase} · ${p.readyContainers}/${p.totalContainers} 容器${p.ownerName ? ` · 属于 ${p.ownerKind}/${p.ownerName}` : ""}`,
        pods: [p],
        relatedUids: [p.uid],
      });
    }
    return list;
  }, [resources]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates.slice(0, 40);
    return candidates
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.kind.toLowerCase().includes(q),
      )
      .slice(0, 40);
  }, [candidates, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, commandPaletteOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (commandPaletteOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setQuery("");
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [commandPaletteOpen]);

  const handleSelect = async (item: SearchCandidate) => {
    setCommandPaletteOpen(false);
    await openTargetLogs({
      uid: item.uid,
      kind: item.kind,
      name: item.name,
      pods: item.pods,
      relatedUids: item.relatedUids,
      desiredReplicas: item.desiredReplicas,
      readyReplicas: item.readyReplicas,
      initialTab: "logs",
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((idx) =>
        filtered.length === 0 ? 0 : (idx + 1) % filtered.length,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((idx) =>
        filtered.length === 0 ? 0 : (idx - 1 + filtered.length) % filtered.length,
      );
    } else if (e.key === "Enter" && filtered[activeIndex]) {
      e.preventDefault();
      void handleSelect(filtered[activeIndex]);
    }
  };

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
      setCommandPaletteOpen(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label={t("cmd.ariaLabel")}
      onClose={() => setCommandPaletteOpen(false)}
      onPointerDown={handlePointerDown}
      className="w-[600px] max-w-[92vw]"
    >
      <div className="flex flex-col" onKeyDown={handleKeyDown}>
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-accent)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("cmd.placeholder", {
              context: selectedContext || "-",
              namespace: selectedNamespace || "-",
            })}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          <span className="kbd-chip">Esc</span>
        </div>

        <div className="scroller max-h-[360px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--text-muted)]">
              {t("cmd.empty")}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => void handleSelect(item)}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition ${
                    active
                      ? "bg-[var(--bg-selected)] text-[var(--text-accent)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Box className="h-4 w-4 shrink-0 opacity-65" />
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium" title={item.name}>
                        {item.name}
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-secondary)]" title={item.subtitle}>
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <div className="ml-3 flex shrink-0 items-center gap-2">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${KIND_BADGE[item.kind]}`}
                    >
                      {item.kind}
                    </span>
                    {active && <CornerDownLeft className="h-3.5 w-3.5 opacity-70" />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-window)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span className="kbd-chip">↑↓</span> {t("cmd.selectHint")}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="kbd-chip">↵</span> {t("cmd.openLogsHint")}
            </span>
          </div>
          <span>{t("cmd.totalCount", { count: filtered.length })}</span>
        </div>
      </div>
    </dialog>
  );
}

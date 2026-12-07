import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Search } from "lucide-react";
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

export function CommandPalette() {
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
            subtitle: `Deployment · ${d.readyReplicas}/${d.desiredReplicas} 就绪 · ${d.pods.length} 个 Pod`,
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
            subtitle: `StatefulSet · ${s.readyReplicas}/${s.desiredReplicas} 就绪 · ${s.pods.length} 个 Pod`,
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
            subtitle: `Job · ${j.pods.length} 个 Pod`,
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
        subtitle: `Pod · ${p.phase} · ${p.readyContainers}/${p.totalContainers} 容器${p.ownerName ? ` · 属于 ${p.ownerKind}/${p.ownerName}` : ""}`,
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

  // Safari/WebKit light-dismiss 兜底：点击遮罩层关闭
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
      aria-label="快速查找资源"
      onClose={() => setCommandPaletteOpen(false)}
      onPointerDown={handlePointerDown}
      className="w-[580px] max-w-[92vw]"
    >
      <div className="flex flex-col" onKeyDown={handleKeyDown}>
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`在 ${selectedContext || "-"} / ${selectedNamespace || "-"} 中搜索 Deployment、StatefulSet、Job 或 Pod...`}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          <span className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
            Esc
          </span>
        </div>

        <div className="scroller max-h-[360px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              未找到匹配的 Kubernetes 资源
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
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition ${
                    active
                      ? "bg-[var(--bg-selected)] text-[var(--text-accent)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Box className="h-4 w-4 shrink-0 opacity-70" />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{item.name}</div>
                      <div className="truncate text-xs text-[var(--text-secondary)]">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <span className="ml-3 shrink-0 rounded bg-[var(--bg-window)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                    {item.kind}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </dialog>
  );
}

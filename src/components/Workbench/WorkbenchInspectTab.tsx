import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import { describeResource, getResourceYaml } from "../../api/tauri";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";
import {
  formatKubectlError,
  type KubectlError,
  type ResourceDescribeResult,
  type ResourceYamlResult,
} from "../../types/k8s";

type InspectMode = "yaml" | "describe";

export function WorkbenchInspectTab() {
  const { t } = useI18n();
  const {
    selectedContext,
    selectedNamespace,
    selectedTarget,
    inspectTarget,
    networkTopology,
    copyTextToClipboard,
  } = useAppStore();

  const targetOptions = useMemo(() => {
    const opts: Array<{ kind: string; name: string; label: string }> = [];
    if (selectedTarget) {
      opts.push({
        kind: selectedTarget.kind,
        name: selectedTarget.name,
        label: `${selectedTarget.kind} / ${selectedTarget.name}`,
      });
      if (selectedTarget.kind !== "Pod") {
        for (const pod of selectedTarget.pods) {
          opts.push({
            kind: "Pod",
            name: pod.name,
            label: `Pod / ${pod.name}`,
          });
        }
      }
    }
    if (inspectTarget) {
      const exists = opts.some(
        (o) => o.kind === inspectTarget.kind && o.name === inspectTarget.name,
      );
      if (!exists) {
        opts.unshift({
          kind: inspectTarget.kind,
          name: inspectTarget.name,
          label: `${inspectTarget.kind} / ${inspectTarget.name}`,
        });
      }
    }
    if (networkTopology?.services.status === "loaded" && selectedTarget) {
      const podNames = new Set(selectedTarget.pods.map((p) => p.name));
      for (const svc of networkTopology.services.data) {
        if (svc.targetPods.some((tp) => podNames.has(tp.name))) {
          if (!opts.some((o) => o.kind === "Service" && o.name === svc.name)) {
            opts.push({
              kind: "Service",
              name: svc.name,
              label: `Service / ${svc.name}`,
            });
          }
        }
      }
    }
    return opts;
  }, [selectedTarget, inspectTarget, networkTopology]);

  const activeResource = useMemo(() => {
    if (inspectTarget) return inspectTarget;
    if (selectedTarget) {
      return { kind: selectedTarget.kind, name: selectedTarget.name };
    }
    return null;
  }, [inspectTarget, selectedTarget]);

  const [chosenKind, setChosenKind] = useState(activeResource?.kind ?? "");
  const [chosenName, setChosenName] = useState(activeResource?.name ?? "");
  const [mode, setMode] = useState<InspectMode>("yaml");
  const [hideManagedFields, setHideManagedFields] = useState(true);
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<KubectlError | null>(null);
  const [yamlResult, setYamlResult] = useState<ResourceYamlResult | null>(null);
  const [describeResult, setDescribeResult] =
    useState<ResourceDescribeResult | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (activeResource) {
      setChosenKind(activeResource.kind);
      setChosenName(activeResource.name);
      setRevealSecrets(false);
    }
  }, [activeResource]);

  const fetchContent = useCallback(async () => {
    if (!selectedContext || !selectedNamespace || !chosenKind || !chosenName) {
      return;
    }
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    setYamlResult(null);
    setDescribeResult(null);
    try {
      if (mode === "yaml") {
        const res = await getResourceYaml({
          context: selectedContext,
          namespace: selectedNamespace,
          kind: chosenKind,
          name: chosenName,
          revealSecrets,
          hideManagedFields,
        });
        if (requestIdRef.current !== reqId) return;
        setYamlResult(res);
      } else {
        const res = await describeResource({
          context: selectedContext,
          namespace: selectedNamespace,
          kind: chosenKind,
          name: chosenName,
        });
        if (requestIdRef.current !== reqId) return;
        setDescribeResult(res);
      }
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      const kerr: KubectlError =
        typeof err === "object" && err !== null && "kind" in err
          ? (err as KubectlError)
          : {
              kind: "command_failed",
              exit_code: null,
              detail: typeof err === "string" ? err : String(err),
            };
      setError(kerr);
    } finally {
      if (requestIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [
    selectedContext,
    selectedNamespace,
    chosenKind,
    chosenName,
    mode,
    revealSecrets,
    hideManagedFields,
  ]);

  useEffect(() => {
    void fetchContent();
  }, [fetchContent]);

  const rawText =
    mode === "yaml" ? (yamlResult?.yaml ?? "") : (describeResult?.output ?? "");

  const lines = useMemo(() => {
    if (!rawText) return [];
    const all = rawText.split("\n");
    const q = searchQuery.trim().toLowerCase();
    return all.map((line, index) => ({
      num: index + 1,
      text: line,
      matches: q.length > 0 && line.toLowerCase().includes(q),
    }));
  }, [rawText, searchQuery]);

  const matchCount = useMemo(
    () => lines.filter((l) => l.matches).length,
    [lines],
  );

  const isSecret = chosenKind.toLowerCase() === "secret";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-window)]">
      {/* 工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={`${chosenKind}::${chosenName}`}
            onChange={(e) => {
              const [k, n] = e.target.value.split("::");
              if (k && n) {
                setChosenKind(k);
                setChosenName(n);
                setRevealSecrets(false);
              }
            }}
            className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 text-xs font-medium text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
          >
            {targetOptions.map((opt) => (
              <option
                key={`${opt.kind}::${opt.name}`}
                value={`${opt.kind}::${opt.name}`}
              >
                {opt.label}
              </option>
            ))}
          </select>

          <div className="flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setMode("yaml")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 transition ${
                mode === "yaml"
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <FileCode2 className="h-3 w-3" />
              <span>{t("inspect.modeYaml")}</span>
            </button>
            <button
              type="button"
              onClick={() => setMode("describe")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 transition ${
                mode === "describe"
                  ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <FileText className="h-3 w-3" />
              <span>{t("inspect.modeDescribe")}</span>
            </button>
          </div>

          {mode === "yaml" && (
            <label className="flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
              <input
                type="checkbox"
                checked={hideManagedFields}
                onChange={(e) => setHideManagedFields(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--text-accent)]"
              />
              <span>{t("inspect.hideManagedFields")}</span>
            </label>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="flex h-7 w-48 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2 focus-within:border-[var(--text-accent)]">
            <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("inspect.searchPlaceholder")}
              className="min-w-0 flex-1 bg-transparent px-1.5 text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            />
            {searchQuery && (
              <>
                <span className="mr-1 text-[10px] text-[var(--text-muted)]">
                  {matchCount}
                </span>
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            disabled={!rawText}
            onClick={() =>
              void copyTextToClipboard(
                rawText,
                `${chosenKind}/${chosenName} ${mode.toUpperCase()}`,
              )
            }
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <Copy className="h-3 w-3" />
            <span>{t("common.copy")}</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchContent()}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            <span>{t("common.refresh")}</span>
          </button>
        </div>
      </div>

      {/* Secret 脱敏横幅 */}
      {mode === "yaml" && isSecret && yamlResult && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2 text-xs ${
            revealSecrets
              ? "bg-[var(--bg-log-error)] text-[var(--status-danger)]"
              : "bg-[var(--bg-surface)] text-[var(--status-warn)]"
          }`}
        >
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              {revealSecrets
                ? t("inspect.secretRevealedBanner")
                : t("inspect.secretRedactedBanner")}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setRevealSecrets((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-current/30 bg-[var(--bg-window)] px-2.5 py-1 text-[11px] font-medium transition hover:opacity-90"
          >
            {revealSecrets ? (
              <>
                <EyeOff className="h-3 w-3" />
                <span>{t("inspect.hideSecrets")}</span>
              </>
            ) : (
              <>
                <Eye className="h-3 w-3" />
                <span>{t("inspect.revealSecrets")}</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* 内容区 */}
      <div className="scroller flex-1 overflow-auto p-4">
        {loading && !rawText ? (
          <div className="py-16 text-center text-xs text-[var(--text-muted)]">
            {t("inspect.loading")}
          </div>
        ) : error ? (
          <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-[var(--status-danger)]/30 bg-[var(--bg-surface)] p-5">
            <div className="flex items-start gap-2.5 text-[var(--status-danger)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1 text-xs">
                <div className="font-semibold">
                  {formatKubectlError(error).title}
                </div>
                <p className="leading-relaxed text-[var(--text-secondary)]">
                  {formatKubectlError(error).detail}
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {mode === "yaml" &&
              isSecret &&
              revealSecrets &&
              yamlResult &&
              Object.keys(yamlResult.decodedSecrets).length > 0 && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {t("inspect.decodedPreview")}
                  </div>
                  <div className="space-y-1.5">
                    {Object.entries(yamlResult.decodedSecrets).map(([k, v]) => (
                      <div
                        key={k}
                        className="flex items-start justify-between gap-3 rounded-lg bg-[var(--bg-window)] px-2.5 py-1.5 font-mono-log text-[11px]"
                      >
                        <span className="shrink-0 font-semibold text-[var(--text-secondary)]">
                          {k}
                        </span>
                        <span className="break-all text-[var(--text-primary)]">
                          {v}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <pre className="font-mono-log overflow-x-auto p-3 text-[11.5px] leading-relaxed text-[var(--text-primary)]">
                {lines.map((line) => (
                  <div
                    key={line.num}
                    className={`flex gap-3 px-1.5 ${
                      line.matches ? "rounded bg-amber-500/20" : ""
                    }`}
                  >
                    <span className="w-9 shrink-0 select-none text-right text-[10px] text-[var(--text-muted)]">
                      {line.num}
                    </span>
                    <span className="whitespace-pre">{line.text || " "}</span>
                  </div>
                ))}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

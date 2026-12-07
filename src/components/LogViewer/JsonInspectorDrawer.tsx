import { useEffect, useMemo } from "react";
import { Ban, Check, Copy, Filter, History, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../stores/appStore";

interface FlattenedField {
  path: string;
  displayValue: string;
  rawScalar: string;
  valueType: "string" | "number" | "boolean" | "null";
}

function flattenJson(
  val: unknown,
  prefix = "",
  out: FlattenedField[] = [],
): FlattenedField[] {
  if (val === null || typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    const scalar = val === null ? "null" : String(val);
    const valueType =
      val === null
        ? "null"
        : typeof val === "string"
          ? "string"
          : typeof val === "number"
            ? "number"
            : "boolean";
    out.push({
      path: prefix || "(root)",
      displayValue: typeof val === "string" ? `"${val}"` : scalar,
      rawScalar: scalar,
      valueType,
    });
    return out;
  }

  if (Array.isArray(val)) {
    if (val.length === 0) {
      out.push({ path: prefix, displayValue: "[]", rawScalar: "[]", valueType: "null" });
      return out;
    }
    val.forEach((item, idx) => {
      flattenJson(item, prefix ? `${prefix}.${idx}` : String(idx), out);
    });
    return out;
  }

  if (typeof val === "object") {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length === 0 && prefix) {
      out.push({ path: prefix, displayValue: "{}", rawScalar: "{}", valueType: "null" });
      return out;
    }
    for (const [k, v] of entries) {
      const nextPath = prefix ? `${prefix}.${k}` : k;
      flattenJson(v, nextPath, out);
    }
  }
  return out;
}

export function JsonInspectorDrawer() {
  const { t } = useI18n();
  const {
    inspectedLogEntry,
    fieldFilter,
    openJsonInspector,
    setFieldFilter,
    addExcludeTerm,
    openContextWindow,
    copyTextToClipboard,
  } = useAppStore();

  useEffect(() => {
    if (!inspectedLogEntry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        openJsonInspector(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectedLogEntry, openJsonInspector]);

  const parsed = useMemo(() => {
    if (!inspectedLogEntry) return null;
    try {
      const obj = JSON.parse(inspectedLogEntry.message);
      return {
        pretty: JSON.stringify(obj, null, 2),
        fields: flattenJson(obj),
      };
    } catch {
      return null;
    }
  }, [inspectedLogEntry]);

  if (!inspectedLogEntry) return null;

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            {t("json.title")}
          </div>
          <div
            className="truncate text-[11px] text-[var(--text-muted)]"
            title={`#${inspectedLogEntry.id} · ${inspectedLogEntry.podName}/${inspectedLogEntry.containerName}`}
          >
            #{inspectedLogEntry.id} · {inspectedLogEntry.podName}/{inspectedLogEntry.containerName}
          </div>
        </div>
        <button
          type="button"
          onClick={() => openJsonInspector(null)}
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title={t("json.closeTooltip")}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 快捷操作条 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-window)] px-3.5 py-2 text-[11px]">
        <button
          type="button"
          onClick={() => void openContextWindow(inspectedLogEntry.id)}
          className="flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <History className="h-3 w-3" />
          <span>{t("json.contextBtn")}</span>
        </button>
        <button
          type="button"
          onClick={() =>
            void copyTextToClipboard(
              parsed ? parsed.pretty : inspectedLogEntry.message,
              t("json.copiedFull"),
            )
          }
          className="flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <Copy className="h-3 w-3" />
          <span>{t("json.copyBtn")}</span>
        </button>
      </div>

      {/* 字段列表（支持点击值精确匹配、排除、复制） */}
      <div className="scroller flex-1 overflow-y-auto px-3 py-2.5">
        {parsed ? (
          <div className="space-y-1">
            {parsed.fields.map((f) => {
              const isActiveFilter =
                fieldFilter?.key === f.path && fieldFilter?.value === f.rawScalar;
              return (
                <div
                  key={f.path}
                  className={`group rounded-md border px-2.5 py-1.5 text-xs transition ${
                    isActiveFilter
                      ? "border-[var(--text-accent)] bg-[var(--bg-selected)]"
                      : "border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-window)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-log text-[11px] font-medium text-[var(--text-secondary)]">
                      {f.path}
                    </span>
                    <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() =>
                          setFieldFilter(
                            isActiveFilter
                              ? null
                              : { key: f.path, value: f.rawScalar },
                          )
                        }
                        className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-accent)]"
                        title={
                          isActiveFilter
                            ? "取消此字段筛选"
                            : "在已加载日志中按此值精确匹配"
                        }
                      >
                        {isActiveFilter ? (
                          <Check className="h-3 w-3 text-[var(--text-accent)]" />
                        ) : (
                          <Filter className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void addExcludeTerm(f.rawScalar)}
                        className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-warn)]"
                        title="排除包含此值的日志"
                      >
                        <Ban className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void copyTextToClipboard(
                            f.rawScalar,
                            `已复制 ${f.path}`,
                          )
                        }
                        className="rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        title="复制字段值"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <div
                    className={`font-mono-log mt-0.5 break-all text-[11px] ${
                      f.valueType === "number"
                        ? "text-sky-600 dark:text-sky-400"
                        : f.valueType === "boolean"
                          ? "text-violet-600 dark:text-violet-400"
                          : f.valueType === "null"
                            ? "text-[var(--text-muted)]"
                            : "text-[var(--text-primary)]"
                    }`}
                  >
                    {f.displayValue}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <pre className="font-mono-log whitespace-pre-wrap break-all text-[11px] text-[var(--text-primary)]">
            {inspectedLogEntry.message}
          </pre>
        )}
      </div>
    </aside>
  );
}

import { useState } from "react";
import { AlertTriangle, FolderSearch } from "lucide-react";
import { useI18n } from "../../i18n";
import { formatKubectlError, type EnvironmentStatus } from "../../types/k8s";

interface EnvBannerProps {
  status: EnvironmentStatus;
  onSavePath: (path: string | null) => Promise<void>;
}

export function EnvBanner({ status, onSavePath }: EnvBannerProps) {
  const { t } = useI18n();
  const [customPath, setCustomPath] = useState(status.kubectlPath ?? "");
  const [saving, setSaving] = useState(false);

  if (status.ok) return null;

  const formatted = status.error
    ? formatKubectlError(status.error)
    : {
        title: "本机环境未就绪",
        detail: "未检测到 kubectl 可执行文件。",
      };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSavePath(customPath.trim() || null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto my-12 max-w-xl rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-sm">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--status-danger)]" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            {formatted.title}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
            {formatted.detail}
          </p>
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            提示：从访达启动图形应用时，若 `kubectl` 或云厂商凭据插件位于自定义目录，可在此手动指定 `kubectl` 的绝对路径。
          </p>

          <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
            <div className="relative flex-1">
              <FolderSearch className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
              <input
                type="text"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder="/opt/homebrew/bin/kubectl"
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-window)] py-1.5 pl-8 pr-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--text-accent)]"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[var(--text-accent)] px-3.5 py-1.5 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
            >
              {saving ? t("env.saving") : t("env.saveAndRetry")}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

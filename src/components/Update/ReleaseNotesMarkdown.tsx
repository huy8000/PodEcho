import type { ReactNode } from "react";
import { openExternalUrl } from "../../api/tauri";

interface ReleaseNotesMarkdownProps {
  content: string;
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${partIdx++}`;

    if (token.startsWith("**") && token.endsWith("**")) {
      const inner = token.slice(2, -2);
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--text-primary)]">
          {inner.includes("`") ? renderInline(inner, `${key}-b`) : inner}
        </strong>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="font-mono-log rounded bg-[var(--bg-hover)] px-1 py-0.5 text-[11px] text-[var(--text-primary)]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        const [, label, href] = linkMatch;
        nodes.push(
          <button
            key={key}
            type="button"
            onClick={() => void openExternalUrl(href)}
            className="text-[var(--text-accent)] underline underline-offset-2 transition hover:brightness-110"
          >
            {label}
          </button>,
        );
      } else {
        nodes.push(token);
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export function ReleaseNotesMarkdown({ content }: ReleaseNotesMarkdownProps) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) {
      blocks.push(
        <hr
          key={`hr-${blockIdx++}`}
          className="my-2.5 border-t border-[var(--border-subtle)]"
        />,
      );
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls =
        level <= 2
          ? "mt-1 mb-1.5 text-[13px] font-semibold text-[var(--text-primary)]"
          : level === 3
            ? "mt-2.5 mb-1 text-xs font-semibold text-[var(--text-primary)]"
            : "mt-2 mb-1 text-[11px] font-semibold text-[var(--text-primary)]";
      blocks.push(
        <div key={`h-${blockIdx++}`} className={cls}>
          {renderInline(text, `h-${blockIdx}`)}
        </div>,
      );
      i += 1;
      continue;
    }

    if (/^(\s*)([-*])\s+/.test(rawLine)) {
      const items: Array<{ indent: number; text: string }> = [];
      while (i < lines.length && /^(\s*)([-*])\s+/.test(lines[i])) {
        const m = /^(\s*)([-*])\s+(.+)$/.exec(lines[i]);
        if (m) {
          items.push({
            indent: m[1].length >= 2 ? 1 : 0,
            text: m[3],
          });
        }
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${blockIdx++}`} className="my-1 space-y-1">
          {items.map((item, idx) => (
            <li
              key={idx}
              className={`flex items-start gap-2 text-xs leading-relaxed text-[var(--text-secondary)] ${
                item.indent > 0 ? "pl-4" : "pl-0.5"
              }`}
            >
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]" />
              <span className="min-w-0 flex-1">
                {renderInline(item.text, `ul-${blockIdx}-${idx}`)}
              </span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: Array<{ num: string; text: string }> = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const m = /^(\d+)\.\s+(.+)$/.exec(lines[i].trim());
        if (m) {
          items.push({ num: m[1], text: m[2] });
        }
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${blockIdx++}`} className="my-1 space-y-1">
          {items.map((item, idx) => (
            <li
              key={idx}
              className="flex items-start gap-1.5 pl-0.5 text-xs leading-relaxed text-[var(--text-secondary)]"
            >
              <span className="w-4 shrink-0 font-medium text-[var(--text-muted)]">
                {item.num}.
              </span>
              <span className="min-w-0 flex-1">
                {renderInline(item.text, `ol-${blockIdx}-${idx}`)}
              </span>
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    const paragraphLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^(\s*)([-*])\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^-{3,}$/.test(lines[i].trim())
    ) {
      paragraphLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p
        key={`p-${blockIdx++}`}
        className="my-1 text-xs leading-relaxed text-[var(--text-secondary)]"
      >
        {renderInline(paragraphLines.join(" "), `p-${blockIdx}`)}
      </p>,
    );
  }

  return <div className="space-y-0.5">{blocks}</div>;
}

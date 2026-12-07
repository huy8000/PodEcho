import type {
  AppPreferences,
  ClusterGroup,
  ClusterGroupColor,
} from "../types/k8s";

export const GROUP_COLORS: ClusterGroupColor[] = [
  "blue",
  "emerald",
  "amber",
  "rose",
  "violet",
  "cyan",
  "slate",
];

export const GROUP_COLOR_STYLES: Record<
  ClusterGroupColor,
  { dot: string; badge: string; iconBg: string }
> = {
  blue: {
    dot: "bg-blue-500",
    badge:
      "border-blue-500/30 bg-blue-500/12 text-blue-600 dark:text-blue-400",
    iconBg: "bg-blue-500/12 text-blue-600 dark:text-blue-400",
  },
  emerald: {
    dot: "bg-emerald-500",
    badge:
      "border-emerald-500/30 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
    iconBg: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  },
  amber: {
    dot: "bg-amber-500",
    badge:
      "border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-400",
    iconBg: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
  },
  rose: {
    dot: "bg-rose-500",
    badge:
      "border-rose-500/30 bg-rose-500/12 text-rose-600 dark:text-rose-400",
    iconBg: "bg-rose-500/12 text-rose-600 dark:text-rose-400",
  },
  violet: {
    dot: "bg-violet-500",
    badge:
      "border-violet-500/30 bg-violet-500/12 text-violet-600 dark:text-violet-400",
    iconBg: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
  },
  cyan: {
    dot: "bg-cyan-500",
    badge:
      "border-cyan-500/30 bg-cyan-500/12 text-cyan-700 dark:text-cyan-400",
    iconBg: "bg-cyan-500/12 text-cyan-600 dark:text-cyan-400",
  },
  slate: {
    dot: "bg-slate-500",
    badge:
      "border-slate-500/30 bg-slate-500/12 text-slate-600 dark:text-slate-300",
    iconBg: "bg-slate-500/12 text-slate-600 dark:text-slate-300",
  },
};

export function normalizeGroupColor(color?: string | null): ClusterGroupColor {
  if (color && (GROUP_COLORS as string[]).includes(color)) {
    return color as ClusterGroupColor;
  }
  return "blue";
}

export function resolveClusterGroups(
  preferences: AppPreferences | null,
): ClusterGroup[] {
  const map = new Map<string, ClusterGroup>();
  for (const g of preferences?.clusterGroups ?? []) {
    if (g.name.trim()) {
      map.set(g.name, { name: g.name, color: normalizeGroupColor(g.color) });
    }
  }
  let autoIndex = map.size;
  for (const p of preferences?.kubeconfigs ?? []) {
    const name = p.group?.trim();
    if (name && !map.has(name)) {
      map.set(name, {
        name,
        color: GROUP_COLORS[autoIndex % 6],
      });
      autoIndex++;
    }
  }
  return Array.from(map.values());
}

export function getGroupStyle(
  groupName: string | null | undefined,
  groups: ClusterGroup[],
) {
  if (!groupName?.trim()) return null;
  const found = groups.find((g) => g.name === groupName.trim());
  const color = normalizeGroupColor(found?.color);
  return GROUP_COLOR_STYLES[color];
}

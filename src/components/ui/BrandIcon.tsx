export function BrandIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2.5"
        y="2.5"
        width="19"
        height="19"
        rx="5"
        fill="currentColor"
      />
      <circle cx="6.5" cy="6.8" r="1.1" fill="var(--bg-sidebar)" />
      <path
        d="M6.5 11.2H13.5M6.5 15.2H11.5"
        stroke="var(--bg-sidebar)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <rect
        x="15.2"
        y="12.6"
        width="2.1"
        height="4.4"
        rx="0.9"
        fill="var(--bg-sidebar)"
      />
    </svg>
  );
}

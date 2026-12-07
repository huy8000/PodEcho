export function BrandIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="3"
        y="4"
        width="18"
        height="16"
        rx="4.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M7.5 9.5H13.5M7.5 12.5H16.5M7.5 15.5H11.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="16.5" cy="9.5" r="1.1" fill="currentColor" />
    </svg>
  );
}

export function Logo({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="9" fill="currentColor" />
      <path
        d="M9.2 10.4h13.6a3.2 3.2 0 0 1 3.2 3.2v5.6a3.2 3.2 0 0 1-3.2 3.2h-7.3L10 26.2v-3.8h-.8a3.2 3.2 0 0 1-3.2-3.2v-5.6a3.2 3.2 0 0 1 3.2-3.2Z"
        fill="var(--bg-elev)"
      />
      <circle cx="12" cy="16.4" r="1.35" fill="currentColor" />
      <circle cx="16" cy="16.4" r="1.35" fill="currentColor" />
      <circle cx="20" cy="16.4" r="1.35" fill="currentColor" />
    </svg>
  );
}

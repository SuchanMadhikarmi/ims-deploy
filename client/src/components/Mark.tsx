export const Mark = ({ size = 28 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} className="shrink-0" aria-hidden>
    <rect width="24" height="24" rx="5" fill="var(--cta)" />
    <path d="M6 7h12v2.5H6zM6 11h8v2.5H6zM6 15h4v2.5H6z" fill="var(--cta-ink)" />
  </svg>
)

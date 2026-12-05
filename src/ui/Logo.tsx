/** Two overlapping play triangles: the same video, two viewers. */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="wt-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff5d73" />
          <stop offset="1" stopColor="#7c5cff" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#wt-grad)" />
      <path d="M11 9.5v13l10-6.5z" fill="#fff" />
      <path d="M15 9.5v13l10-6.5z" fill="#fff" fillOpacity=".45" />
    </svg>
  );
}

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <a href={href} className="flex items-center gap-2 font-semibold tracking-tight" aria-label="Watch Together home">
      <LogoMark />
      <span className="hidden sm:inline">Watch Together</span>
    </a>
  );
}

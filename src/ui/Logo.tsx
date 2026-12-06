/** A play mark and its echo, offset: the same frame on a second screen. Flat, one colour. */
export function LogoMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 4.5v15l11-7.5z" fill="var(--color-signal)" />
      <path d="M10 4.5v15l11-7.5z" fill="none" stroke="var(--color-signal)" strokeWidth="1.6" strokeLinejoin="round" opacity=".55" />
    </svg>
  );
}

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <a href={href} className="flex items-center gap-2 font-semibold tracking-tight" aria-label="Watch Together home">
      <LogoMark />
      <span className="hidden sm:inline land:hidden">Watch Together</span>
    </a>
  );
}

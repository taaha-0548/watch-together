/** Deterministic colour per name, so a person looks the same to everyone in the room. */
export function hueFor(key: string): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return h;
}
export const initialsOf = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ? [...parts[0]][0]! : "?";
  const second = parts.length > 1 ? [...parts[parts.length - 1]!][0]! : "";
  return (first + second).toUpperCase();
};
export const nameColor = (key: string) => `hsl(${hueFor(key)} 70% 72%)`;

export function Avatar({ name, size = 28, ring }: { name: string; size?: number; ring?: boolean }) {
  return (
    <span
      title={name}
      aria-label={name}
      className={`inline-grid shrink-0 select-none place-items-center rounded-full font-medium text-white ${ring ? "ring-2 ring-bg" : ""}`}
      style={{ width: size, height: size, fontSize: size * 0.4, background: `hsl(${hueFor(name)} 45% 38%)` }}
    >
      {initialsOf(name)}
    </span>
  );
}

export function AvatarStack({ names, max = 4 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  const extra = names.length - shown.length;
  return (
    <div className="flex items-center" aria-label={`${names.length} in the room`}>
      {shown.map((n, i) => (
        <span key={`${n}-${i}`} className={i ? "-ml-2" : ""}>
          <Avatar name={n} size={28} ring />
        </span>
      ))}
      {extra > 0 && (
        <span className="-ml-2 grid h-7 min-w-7 place-items-center rounded-full bg-raised px-1 text-xs ring-2 ring-bg">+{extra}</span>
      )}
    </div>
  );
}

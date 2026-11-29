export function FvPathIcon({
  d,
  className,
}: {
  d: string;
  className?: string;
}) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function FvCursor({
  className,
  path = "M2 1.5v14.2l3.6-3.4 2.3 5.4 2.4-1-2.3-5.3h5z",
}: {
  className?: string;
  path?: string;
}) {
  return (
    <svg className={className} viewBox="0 0 16 20" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export function FvCheck({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16">
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" />
    </svg>
  );
}

export function FvCheckCircle({
  className,
  size = 16,
}: {
  className?: string;
  size?: 16 | 24;
}) {
  return size === 24 ? (
    <svg className={className} viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.3 2.7 2.7L16 9.6" />
    </svg>
  ) : (
    <svg className={className} viewBox="0 0 16 16">
      <circle cx="8" cy="8" r="6.2" />
      <path d="m5.4 8.2 1.8 1.8 3.5-3.7" />
    </svg>
  );
}

export function FvSendArrow({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24">
      <path d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
}

export function FvCodexMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16">
      <ellipse cx="8" cy="8" rx="3.5" ry="6.3" />
      <ellipse cx="8" cy="8" rx="3.5" ry="6.3" transform="rotate(60 8 8)" />
      <ellipse cx="8" cy="8" rx="3.5" ry="6.3" transform="rotate(120 8 8)" />
    </svg>
  );
}

export const MODEL = "M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4";

export const MIC =
  "M12 3.5a3 3 0 0 0-3 3v4.5a3 3 0 0 0 6 0V6.5a3 3 0 0 0-3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3";

export const POINTER = "M5 2.5v17l4.6-4.2 2.8 6.3 2.9-1.3-2.7-6.1h6.2Z";

export const SPINNER = "M12 3.5a8.5 8.5 0 1 0 8.5 8.5";

export function Glyph({ d, className }: { d: string; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

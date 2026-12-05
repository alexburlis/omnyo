import type { ReactNode } from "react";

export function RowStateGlyph({
  scoped,
  failed,
  children,
}: {
  scoped: boolean;
  failed: boolean;
  children: ReactNode;
}) {
  if (scoped)
    return failed ? (
      <span className="shrink-0 text-destructive-text font-semibold" role="img" aria-label="Failed">
        !
      </span>
    ) : null;

  return children;
}

import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import type { ReactNode } from "react";

/**
 * The docked inspector: flush to the stage's right edge, no title bar. The
 * content's own header leads; the close button floats over its top-right
 * corner (`.stm-floating-body .stm-inspector-header` reserves room for it).
 * The button is opaque, so content scrolling beneath it stays visibly covered.
 */
export function FloatingPanel({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose(): void;
  children: ReactNode;
}) {
  return (
    <aside className="stm-floating-panel" aria-label={label}>
      <button
        type="button"
        className="stm-floating-close"
        aria-label={`Close ${label.toLowerCase()}`}
        title="Close"
        onClick={onClose}
      >
        <Icon name="X" fallback="CircleX" aria-hidden />
      </button>
      <div className="stm-floating-body">{children}</div>
    </aside>
  );
}

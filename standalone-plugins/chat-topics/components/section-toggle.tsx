import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import type { ReactNode } from "react";
import { chatCount } from "../lib/naming.ts";

interface SectionToggleProps {
  label: string;
  section?: string;
  count: number;
  more?: boolean;
  open: boolean;
  onToggle: () => void;
  project?: boolean;
  attention?: boolean;
  hideCount?: boolean;
  hint?: string | null;
  indicator?: ReactNode;
}

export function SectionToggle({
  label,
  section,
  count,
  more = false,
  open,
  onToggle,
  project = false,
  attention = false,
  hideCount = false,
  hint,
  indicator,
}: SectionToggleProps) {
  return (
    <button
      type="button"
      className={project ? "ct-section" : "ct-section ctf-shelf-toggle"}
      data-section={project ? section : undefined}
      data-feed-running={!project && section === "run" ? "" : undefined}
      aria-expanded={open}
      aria-label={[label, chatCount(count, more), hint].filter(Boolean).join(", ")}
      onClick={onToggle}
    >
      <span className="ct-section-name ctf-heading-label">{label}</span>
      <Icon name="ChevronRight" aria-hidden className="ct-section-fold" />
      {hint && (
        <span className="ctf-wait-whisper">
          {indicator}
          <span>{hint}</span>
        </span>
      )}
      {!hideCount && (
        <span
          className="ct-count ctf-heading-count"
          data-tone={attention ? "attention" : undefined}
        >
          {count}
          {more ? "+" : ""}
        </span>
      )}
    </button>
  );
}

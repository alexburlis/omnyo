import { useContext, useState, type ReactNode } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { ReferenceContext, referenceTypes } from "./message-reference-menu";
import {
  prettyBranch,
  referenceDate,
  type Reference,
} from "./message-references";

interface ReferenceProps {
  "data-kind": Reference["kind"];
  "data-value": string;
  "data-repo"?: string;
  "data-code"?: string;
}

interface ListProps {
  children?: ReactNode;
  "data-count": string;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "omnyo-reference": ReferenceProps;
      "omnyo-reference-list": ListProps;
    }
  }
}

const shortDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const longDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "full",
  timeZone: "UTC",
});

const monthDay = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

function basename(value: string) {
  return (
    value
      .replace(/[\\/]$/u, "")
      .split(/[\\/]/u)
      .at(-1) || value
  );
}

function referenceLabel({ kind, value, repo }: Reference, detailed: boolean) {
  switch (kind) {
    case "branch":
      return prettyBranch(value);
    case "file":
    case "folder":
    case "repo":
      return detailed ? value : basename(value);
    case "pr":
      return detailed && repo ? basename(repo) + value : value;
    case "commit":
      return value.slice(0, detailed ? 12 : 7);
    case "date": {
      const parsed = referenceDate(value);

      if (!parsed) return value;

      return (
        shortDate.format(parsed.date) +
        (detailed && parsed.year ? " " + parsed.year : "")
      );
    }

    default:
      return value;
  }
}

export function referenceDetail(ref: Reference) {
  if (ref.kind !== "date")
    return ref.repo
      ? "Repository unavailable · " + ref.repo
      : "Repository not specified";
  const parsed = referenceDate(ref.value);

  return (
    (parsed && (parsed.year ? longDate : monthDay).format(parsed.date)) ||
    undefined
  );
}

export const REFERENCE_CLASS =
  "inline cursor-pointer rounded-md bg-state-hover px-1 py-0.5 align-baseline text-xs font-medium text-foreground no-underline [box-decoration-break:clone] [overflow-wrap:anywhere] data-[message-reference=pr]:inline-block data-[message-reference=pr]:max-w-full data-[message-reference=pr]:leading-4 data-[message-reference=pr]:bg-timeline-accent/10 data-[message-reference=branch]:bg-success/10 hover:ring-1 hover:ring-inset hover:ring-border-seam focus-visible:outline-2 focus-visible:outline-ring";

export function ReferenceLabel({
  reference,
  children,
}: {
  reference: Reference;
  children?: ReactNode;
}) {
  const scope = useContext(ReferenceContext);
  const { kind, value } = reference;

  const label =
    kind === "folder" &&
    typeof children === "string" &&
    /^thr_[a-z\d]{10}--/iu.test(children)
      ? prettyBranch(children)
      : (children ?? referenceLabel(reference, scope?.detailed ?? true));

  return (
    <>
      <Icon
        name={referenceTypes[kind][1]}
        aria-hidden
        className={cn(
          "mr-1 inline size-3.5 align-[-0.18em]",
          kind === "branch"
            ? "text-success-foreground"
            : kind === "pr" || kind === "folder" || kind === "file"
              ? "text-timeline-accent"
              : "text-muted-foreground",
        )}
      />
      <span
        className={kind === "commit" ? "font-mono tabular-nums" : undefined}
      >
        {label}
      </span>
      {kind === "branch" &&
      scope?.detailed &&
      !children &&
      value.includes("/") &&
      !/^(?:origin\/)?thr_/u.test(value) &&
      typeof label === "string" &&
      !label.includes(" / ") ? (
        <span className="text-muted-foreground">
          {" "}
          · {value.split("/", 1)[0]}
        </span>
      ) : null}
    </>
  );
}

export function ReferenceList({ children, "data-count": count }: ListProps) {
  const scope = useContext(ReferenceContext);
  const [expanded, setExpanded] = useState(false);

  if (!scope || scope.detailed) return children;

  return (
    <>
      {expanded ? children : null}
      <button
        type="button"
        className="ml-1 rounded-full bg-state-hover px-1.5 text-xs font-medium tabular-nums hover:bg-state-active"
        aria-expanded={expanded}
        aria-label={
          expanded
            ? "Collapse references"
            : "Show " + count + " more references"
        }
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? "Less" : "+" + count}
      </button>
    </>
  );
}

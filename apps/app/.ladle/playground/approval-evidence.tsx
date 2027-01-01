import { Fragment } from "react";
import { Card } from "@omnyo/shared-ui/card";
import { DecisionHighlightedCode } from "@/components/thread/decision-view/DecisionCodeAndDiff";
import {
  evidenceRows,
  searchChange,
  type ApprovalKind,
} from "./approval-samples";

const labels = {
  file: "Proposed file change",
  scope: "Requested permissions",
  tool: "Tool details",
  proposal: "Watch details",
};

export function ApprovalEvidence({ kind }: { kind: ApprovalKind }) {
  return (
    <div
      role="group"
      aria-label={labels[kind]}
      data-approval-evidence={kind}
      className="min-w-0"
    >
      {kind === "file" ? (
        <DecisionHighlightedCode
          language="diff"
          label={searchChange.path}
          code={searchChange.patch}
          showCopy={false}
        />
      ) : (
        <Card
          variant="flat"
          className="rounded-xl border-(--material-line) bg-surface-raised px-3 py-2.5"
        >
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-sm leading-5 text-foreground">
            {evidenceRows[kind].map(([label, value, format]) => (
              <Fragment key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                  {format === "code" ? (
                    <code className="font-mono text-xs">{value}</code>
                  ) : (
                    value
                  )}
                </dd>
              </Fragment>
            ))}
          </dl>
        </Card>
      )}
    </div>
  );
}

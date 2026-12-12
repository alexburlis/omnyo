import type { ReactNode } from "react";

export function DecisionPanes({
  layout,
  contextPane,
  controls,
  footer,
}: {
  layout: "columns" | "stacked";
  contextPane: ReactNode;
  controls: ReactNode;
  footer: ReactNode;
}) {
  return layout === "columns" ? (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(340px,36%,440px)]">
      {contextPane}
      <div className="flex min-h-0 flex-col border-l border-border-hairline bg-surface-raised-solid">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-3.5">
          {controls}
        </div>
        {footer}
      </div>
    </div>
  ) : (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">
        {contextPane}
        {controls}
      </div>
      {footer}
    </div>
  );
}

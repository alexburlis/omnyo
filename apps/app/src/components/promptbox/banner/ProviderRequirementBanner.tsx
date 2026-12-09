import { useId, type ReactNode } from "react";
import { Notice } from "@omnyo/shared-ui/notice";

export function ProviderRequirementBanner({
  title,
  description,
  action,
}: {
  title: string;
  description: ReactNode;
  action: ReactNode;
}) {
  const titleId = useId();

  return (
    <div role="alert" className="min-w-0">
      <Notice
        tone="warning"
        aria-labelledby={titleId}
        heading={<span id={titleId}>{title}</span>}
        actions={action ? action : null}
      >
        <span className="text-muted-foreground">{description}</span>
      </Notice>
    </div>
  );
}

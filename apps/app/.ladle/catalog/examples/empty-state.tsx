import { Button } from "@omnyo/shared-ui/button";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { Icon } from "@omnyo/shared-ui/icon";

export function EmptyStateExample() {
  return (
    <div className="w-full rounded-2xl border border-border">
      <EmptyStateBlock
        icon="Workflow"
        title="No workflow runs yet"
        description="Runs appear here as soon as a workflow starts in this chat."
        actions={
          <Button size="sm" variant="outline">
            <Icon name="Plus" aria-hidden="true" />
            Start a workflow
          </Button>
        }
      />
    </div>
  );
}

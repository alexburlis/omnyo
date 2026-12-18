import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";

export function IconExample() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="ghost" size="icon" aria-label="Pin chat">
        <Icon name="Pin" aria-hidden="true" />
      </Button>
      <Button variant="ghost" size="icon" aria-label="Archive chat">
        <Icon name="Archive" aria-hidden="true" />
      </Button>
      <Button variant="outline">
        <Icon name="GitBranch" aria-hidden="true" />
        feat/design-system
      </Button>
      <Icon
        name="CircleCheck"
        aria-label="Tests passed"
        className="size-4 text-success-foreground"
      />
    </div>
  );
}

import { Icon } from "@omnyo/shared-ui/icon";

export function InterfacePreview({
  detailed,
  finished,
}: {
  detailed: boolean;
  finished: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-interface-preview={detailed ? "detailed" : "minimalist"}
      className="flex min-h-32 w-full flex-col gap-1 rounded-lg border border-border-hairline bg-background p-2 text-left text-xs leading-4 text-foreground"
    >
      <span className="self-end rounded-lg bg-secondary px-2 py-1 text-secondary-foreground">
        Check the files
      </span>
      {detailed ? (
        <span className="flex flex-col gap-1 text-muted-foreground">
          <span className="flex items-center gap-1">
            <Icon name="File" className="size-3" /> Read 4 files
          </span>
          <span className="flex items-center gap-1">
            <Icon name="Terminal" className="size-3" />{" "}
            {finished ? "Ran tests" : "Running tests"}
          </span>
        </span>
      ) : null}
      {!finished && !detailed ? <span>Checking the copies.</span> : null}
      <span className="flex flex-wrap items-center gap-1 text-muted-foreground">
        <Icon
          name={finished ? "CircleCheck" : "LoaderCircle"}
          className="size-3.5"
        />
        {finished
          ? detailed
            ? "Worked for 12s"
            : "Activity"
          : detailed
            ? "Working · 8s"
            : "Working"}
        <Icon name="ChevronRight" className="size-3" />
      </span>
      {finished ? <span>All four files match.</span> : null}
    </span>
  );
}

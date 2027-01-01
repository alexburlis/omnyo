import { Icon } from "@omnyo/shared-ui/icon";

export function parseMachineStart(title: string) {
  if (!title.startsWith("Started on ")) return null;
  const parts = title.slice("Started on ".length).split(" because ");

  if (parts.length !== 2 || !parts[0]) return null;
  const [destination, cause] = parts;

  const match = /^(.+?) (?:was full|could not run this chat \((.+)\))\.$/u.exec(
    cause,
  );

  if (!match) return null;

  const [, origin, problem] = match;

  switch (problem) {
    case undefined:
      return { destination, reason: `${origin} had no free chat slots` };
    case "high memory pressure":
      return { destination, reason: `${origin} was low on memory` };
    case "high utilization":
      return { destination, reason: `${origin} was busy` };
    default:
      return {
        destination,
        reason: `${origin} couldn’t run this chat (${problem})`,
      };
  }
}

export function TimelineMachineStart({
  destination,
  reason,
}: {
  destination: string;
  reason: string;
}) {
  return (
    <div className="@container flex items-center gap-3 text-center text-xs leading-5 text-muted-foreground before:h-px before:flex-1 before:bg-border-hairline after:h-px after:flex-1 after:bg-border-hairline">
      <p className="min-w-0 text-balance wrap-anywhere">
        <Icon
          name="Laptop"
          aria-hidden
          className="mr-1.5 inline-block size-3.5 align-[-2px]"
        />
        Chat started on{" "}
        <bdi className="font-medium text-foreground">{destination}</bdi>
        <span className="sr-only">. </span>
        <span
          aria-hidden
          className="mx-2 hidden text-subtle-foreground @lg:inline"
        >
          ·
        </span>
        <span className="block @lg:inline">{reason}</span>
      </p>
    </div>
  );
}

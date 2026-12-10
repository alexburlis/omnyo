import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useConnectionProblem } from "@/hooks/useConnectionProblem";
import { authorInitials } from "@/lib/initials";
import { DEFAULT_SOLO_TEAM_ME, useTeamMe } from "@/lib/team";

export function useAccountConnection() {
  const { data = DEFAULT_SOLO_TEAM_ME } = useTeamMe();
  const { status, problem } = useConnectionProblem();

  const connection =
    problem === null
      ? "connected"
      : status.failedAttempts > 0
        ? "problem"
        : "connecting";

  const label = problem?.label ?? `Connected to ${status.host ?? "the server"}`;

  return { data, connection, host: status.host ?? null, label };
}

export function AccountAvatar({
  size = "corner",
}: {
  size?: "corner" | "header";
}) {
  const { data, connection } = useAccountConnection();

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0",
        size === "header" ? "size-8" : "size-6",
      )}
    >
      <Avatar
        className={cn(
          "account-connection-avatar size-full",
          connection === "problem" && "grayscale",
        )}
      >
        <AvatarImage src={data.avatarUrl ?? undefined} alt="" />
        <AvatarFallback className="bg-state-active text-[9.5px] font-[650] text-foreground">
          {authorInitials(data.displayName)}
        </AvatarFallback>
      </Avatar>
      <span
        aria-hidden="true"
        data-connection={connection}
        className={cn(
          "account-connection-dot absolute -right-0.5 -bottom-0.5 size-2 rounded-full",
          connection === "connected" && "bg-success",
          connection === "connecting" && "motion-safe:animate-spin",
          connection === "problem" && "bg-subtle-foreground",
        )}
      >
        {connection === "problem" ? (
          <span className="absolute inset-x-0.5 top-[3px] h-0.5 bg-canvas" />
        ) : null}
      </span>
    </span>
  );
}

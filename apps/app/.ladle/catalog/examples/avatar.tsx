import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";

function initials(name: string): string {
  return name
    .split(" ")
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function AvatarExample({
  name = "Sam Rivera",
  avatarUrl,
}: {
  name?: string;
  avatarUrl?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Avatar className="size-6" aria-hidden="true">
        <AvatarImage src={avatarUrl} alt="" />
        <AvatarFallback className="text-2xs font-medium text-muted-foreground">
          {initials(name)}
        </AvatarFallback>
      </Avatar>
      <span className="text-sm">{name}</span>
    </div>
  );
}
